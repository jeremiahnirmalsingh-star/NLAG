'use strict';

/**
 * Payment register: approved vendor bills and vendor advances are listed for
 * payment, selected, and exported to Excel by the Administrative Assistant.
 * Printing (exporting) a selection records a batch and removes those items
 * from the pending list. Batches are kept, so any past batch can be exported
 * again by its date.
 */

const zlib = require('node:zlib');
const { HttpError } = require('../http');

/* Keep this module free of top-level util/shared imports: server/db.js loads it
   while the database module is still initialising, and those helpers import db
   back. Loading them lazily avoids a circular dependency. */
function nowIso() {
  return new Date().toISOString();
}

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

const PRINT_ROLES = ['admin_assistant', 'administrator', 'super_admin'];

function ensurePaymentRegisterSchema(db) {
  const addColumn = (table, column, definition) => {
    const exists = db.prepare(`PRAGMA table_info(${table})`).all().some((r) => r.name === column);
    if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  };
  addColumn('bills', 'payment_print_batch_id', 'INTEGER REFERENCES payment_print_batches(id)');
  addColumn('advances', 'payment_print_batch_id', 'INTEGER REFERENCES payment_print_batches(id)');
  addColumn('payment_print_items', 'reason', "TEXT NOT NULL DEFAULT ''");
  addColumn('payment_print_items', 'unit', "TEXT NOT NULL DEFAULT ''");
  addColumn('payment_print_items', 'retention_withheld', 'REAL NOT NULL DEFAULT 0');
  addColumn('payment_print_items', 'hold_withheld', 'REAL NOT NULL DEFAULT 0');
  addColumn('payment_print_items', 'credit_note', 'REAL NOT NULL DEFAULT 0');
}

function createPaymentRegisterTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS payment_print_batches (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      printed_at      TEXT NOT NULL,
      printed_by      INTEGER REFERENCES users(id),
      printed_by_name TEXT NOT NULL DEFAULT '',
      item_count      INTEGER NOT NULL DEFAULT 0,
      total_to_pay    REAL NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS payment_print_items (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id        INTEGER NOT NULL REFERENCES payment_print_batches(id),
      serial          INTEGER NOT NULL,
      item_type       TEXT NOT NULL CHECK (item_type IN ('bill','advance')),
      item_id         INTEGER NOT NULL,
      vendor_name     TEXT NOT NULL DEFAULT '',
      invoice_number  TEXT NOT NULL DEFAULT '',
      invoice_date    TEXT NOT NULL DEFAULT '',
      unit            TEXT NOT NULL DEFAULT '',
      reason          TEXT NOT NULL DEFAULT '',
      retention_withheld REAL NOT NULL DEFAULT 0,
      hold_withheld      REAL NOT NULL DEFAULT 0,
      credit_note        REAL NOT NULL DEFAULT 0,
      total_invoice   REAL,
      advance_paid    REAL NOT NULL DEFAULT 0,
      amount_to_pay   REAL NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_payment_print_items_batch ON payment_print_items(batch_id);
  `);
}

function canPrint(user) {
  return !!user && PRINT_ROLES.includes(user.role_code);
}

function requirePrinter(ctx) {
  if (!canPrint(ctx.user)) throw new HttpError(403, 'Only the Administrative Assistant or Administrator can print the payment register.');
}

/* Same deduction rules as bill payables: advance, withheld retention and hold,
   and any credit note reduce the amount payable. */
function billDeductions(b) {
  const retentionWithheld = round2(Math.max((Number(b.retention_amount) || 0) - (Number(b.retention_released_amount) || 0), 0));
  const holdWithheld = round2(Math.max((Number(b.hold_amount) || 0) - (Number(b.hold_released_amount) || 0), 0));
  const creditNote = round2(Number(b.credit_note_amount) || 0);
  return { retentionWithheld, holdWithheld, creditNote };
}

function billPayable(b) {
  const { retentionWithheld, holdWithheld, creditNote } = billDeductions(b);
  return round2(
    (Number(b.net_amount) || 0) - (Number(b.advance_adjusted) || 0) - retentionWithheld - holdWithheld - creditNote
  );
}

function pendingItems(db) {
  const bills = db.prepare(
    `SELECT b.id, b.invoice_number, b.invoice_date, b.net_amount, b.advance_adjusted, b.retention_amount,
            b.retention_released_amount, b.hold_amount, b.hold_released_amount, b.credit_note_amount,
            b.particulars, b.description, v.name AS vendor_name, un.name AS unit_name, b.approved_at
       FROM bills b JOIN vendors v ON v.id = b.vendor_id LEFT JOIN units un ON un.id = b.unit_id
      WHERE b.status = 'approved' AND b.payment_print_batch_id IS NULL
      ORDER BY b.approved_at, b.id`
  ).all().map((b) => ({
    type: 'bill',
    id: b.id,
    unit: b.unit_name || '',
    vendorName: b.vendor_name,
    invoiceNumber: b.invoice_number || '',
    invoiceDate: b.invoice_date || '',
    reason: [b.particulars, b.description].filter(Boolean).join(' — '),
    totalInvoice: round2(b.net_amount),
    advancePaid: round2(b.advance_adjusted),
    ...billDeductions(b),
    amountToPay: billPayable(b),
  }));
  const advances = db.prepare(
    `SELECT a.id, a.advance_no, a.advance_date, a.amount, a.purpose, v.name AS vendor_name, un.name AS unit_name
       FROM advances a JOIN vendors v ON v.id = a.vendor_id LEFT JOIN units un ON un.id = a.unit_id
      WHERE a.status = 'Open' AND a.payment_print_batch_id IS NULL
      ORDER BY a.approved_at, a.id`
  ).all().map((a) => ({
    type: 'advance',
    id: a.id,
    unit: a.unit_name || '',
    vendorName: a.vendor_name,
    invoiceNumber: a.advance_no,
    invoiceDate: a.advance_date || '',
    reason: a.purpose || 'Vendor advance',
    totalInvoice: null,
    advancePaid: round2(a.amount),
    retentionWithheld: 0,
    holdWithheld: 0,
    creditNote: 0,
    amountToPay: round2(a.amount),
  }));
  return [...bills, ...advances];
}

/* ---------------------- Minimal .xlsx writer ----------------------- */
function xmlEscape(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function colName(index) {
  let n = index + 1;
  let s = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function sheetXml(rows) {
  const body = rows.map((row, r) => {
    const cells = row.map((value, c) => {
      const ref = `${colName(c)}${r + 1}`;
      if (value === null || value === undefined || value === '') return '';
      if (typeof value === 'number') return `<c r="${ref}"><v>${value}</v></c>`;
      return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(value)}</t></is></c>`;
    }).join('');
    return `<row r="${r + 1}">${cells}</row>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body}</sheetData></worksheet>`;
}

function zipStored(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8');
    const data = Buffer.from(file.data, 'utf8');
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, centralBuf, end]);
}

function registerXlsx(items, title) {
  const header = [
    'Sl No', 'Unit', 'Vendor Name', 'Invoice Number', 'Invoice Date', 'Reason for Payment',
    'Total Invoice Value', 'Advance Paid', 'Retention Withheld', 'Hold Withheld', 'Credit Note',
    'Amount to be Paid',
  ];
  const rows = [[title], [], header];
  items.forEach((item, index) => {
    rows.push([
      item.serial ?? index + 1,
      item.unit || '',
      item.vendorName,
      item.invoiceNumber,
      item.invoiceDate ? formatDate(item.invoiceDate) : '',
      item.reason || '',
      item.totalInvoice ?? '',
      item.advancePaid,
      item.retentionWithheld ?? 0,
      item.holdWithheld ?? 0,
      item.creditNote ?? 0,
      item.amountToPay,
    ]);
  });
  const total = items.reduce((sum, i) => sum + (Number(i.amountToPay) || 0), 0);
  rows.push(['', 'Total', '', '', '', '', '', '', '', '', '', round2(total)]);
  return zipStored([
    { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>' },
    { name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
    { name: 'xl/workbook.xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Payment Register" sheetId="1" r:id="rId1"/></sheets></workbook>' },
    { name: 'xl/_rels/workbook.xml.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>' },
    { name: 'xl/worksheets/sheet1.xml', data: sheetXml(rows) },
  ]);
}

function formatDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso));
  return m ? `${m[3]}-${m[2]}-${m[1]}` : String(iso);
}

function batchItems(db, batchId) {
  return db.prepare('SELECT * FROM payment_print_items WHERE batch_id = ? ORDER BY serial').all(batchId).map((r) => ({
    serial: r.serial,
    unit: r.unit,
    vendorName: r.vendor_name,
    retentionWithheld: r.retention_withheld,
    holdWithheld: r.hold_withheld,
    creditNote: r.credit_note,
    invoiceNumber: r.invoice_number,
    invoiceDate: r.invoice_date,
    reason: r.reason,
    totalInvoice: r.total_invoice,
    advancePaid: r.advance_paid,
    amountToPay: r.amount_to_pay,
  }));
}

function registerRoutes(router) {
  router.get('/api/payment-register/pending', async (ctx) => {
    requirePrinter(ctx);
    const items = pendingItems(ctx.db).map((item, index) => ({ ...item, serial: index + 1 }));
    return { items, total: round2(items.reduce((s, i) => s + i.amountToPay, 0)) };
  });

  router.post('/api/payment-register/print', async (ctx) => {
    requirePrinter(ctx);
    const selected = Array.isArray((ctx.body || {}).items) ? ctx.body.items : [];
    if (!selected.length) throw new HttpError(400, 'Select at least one bill or advance to print.');
    const pending = pendingItems(ctx.db);
    const chosen = selected.map((s) => pending.find((p) => p.type === s.type && p.id === Number(s.id)));
    if (chosen.some((c) => !c)) throw new HttpError(400, 'One or more selected items are no longer pending. Refresh and try again.');

    const { transaction } = require('../procurement/shared');
    const now = nowIso();
    let batchId = null;
    transaction(ctx.db, () => {
      const total = round2(chosen.reduce((s, c) => s + c.amountToPay, 0));
      const batch = ctx.db
        .prepare('INSERT INTO payment_print_batches(printed_at, printed_by, printed_by_name, item_count, total_to_pay) VALUES (?,?,?,?,?)')
        .run(now, ctx.user.id, ctx.user.name || '', chosen.length, total);
      batchId = Number(batch.lastInsertRowid);
      const insert = ctx.db.prepare(
        `INSERT INTO payment_print_items(batch_id, serial, item_type, item_id, unit, vendor_name, invoice_number, invoice_date,
           reason, total_invoice, advance_paid, retention_withheld, hold_withheld, credit_note, amount_to_pay)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      );
      chosen.forEach((item, index) => {
        insert.run(batchId, index + 1, item.type, item.id, item.unit || '', item.vendorName, item.invoiceNumber, item.invoiceDate,
          item.reason || '', item.totalInvoice, item.advancePaid, item.retentionWithheld || 0, item.holdWithheld || 0,
          item.creditNote || 0, item.amountToPay);
        const table = item.type === 'bill' ? 'bills' : 'advances';
        ctx.db.prepare(`UPDATE ${table} SET payment_print_batch_id = ? WHERE id = ?`).run(batchId, item.id);
      });
    });
    return { batchId, count: chosen.length };
  });

  router.get('/api/payment-register/batches', async (ctx) => {
    requirePrinter(ctx);
    const q = ctx.query || {};
    const from = /^\d{4}-\d{2}-\d{2}$/.test(String(q.from || '')) ? q.from : '';
    const to = /^\d{4}-\d{2}-\d{2}$/.test(String(q.to || '')) ? q.to : '';
    const where = [];
    const params = [];
    if (from) { where.push('substr(printed_at, 1, 10) >= ?'); params.push(from); }
    if (to) { where.push('substr(printed_at, 1, 10) <= ?'); params.push(to); }
    const rows = ctx.db
      .prepare(`SELECT * FROM payment_print_batches ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT 200`)
      .all(...params);
    return {
      batches: rows.map((r) => ({
        id: r.id,
        printedAt: r.printed_at,
        printedBy: r.printed_by_name,
        itemCount: r.item_count,
        totalToPay: round2(r.total_to_pay),
      })),
    };
  });

  router.get('/api/payment-register/batches/:id/xlsx', async (ctx) => {
    requirePrinter(ctx);
    const batch = ctx.db.prepare('SELECT * FROM payment_print_batches WHERE id = ?').get(Number(ctx.params.id));
    if (!batch) throw new HttpError(404, 'Payment register batch not found.');
    const day = String(batch.printed_at).slice(0, 10);
    const body = registerXlsx(batchItems(ctx.db, batch.id), `Payment Register ${day}`);
    return {
      __raw: {
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        headers: { 'Content-Disposition': `attachment; filename="payment-register-${day}-${batch.id}.xlsx"` },
        body,
      },
    };
  });
}

module.exports = {
  ensurePaymentRegisterSchema,
  createPaymentRegisterTables,
  registerPaymentRegisterRoutes: registerRoutes,
  canPrint,
  billPayable,
  registerXlsx,
  zipStored,
};
