import { api } from '../api.js';
import { state } from '../state.js';
import {
  esc, icon, money, num, fmtDate, emptyState, toast, confirmDialog,
} from '../ui.js';

const PRINT_ROLES = ['admin_assistant', 'administrator', 'super_admin'];
const TYPE_LABEL = { bill: 'Bill', advance: 'Advance' };

function downloadUrl(batchId) {
  return `/api/payment-register/batches/${batchId}/xlsx`;
}

function triggerDownload(url) {
  const a = document.createElement('a');
  a.href = url;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export async function render(ctx) {
  const role = state.user?.roleCode || state.user?.role_code;
  if (!PRINT_ROLES.includes(role)) {
    ctx.view.innerHTML = emptyState('Not available', 'The payment register is available to the Administrative Assistant and Administrator.', '', 'lock');
    return;
  }
  ctx.view.innerHTML = '<div class="empty">Loading payment register…</div>';

  const today = new Date().toISOString().slice(0, 10);
  const monthAgo = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
  const [pending, batches] = await Promise.all([
    api.get('/api/payment-register/pending'),
    api.get(`/api/payment-register/batches?from=${monthAgo}&to=${today}`),
  ]);
  const items = pending.items || [];

  ctx.view.innerHTML = `
    <div class="page-head">
      <div><h1>Payment Register</h1>
        <div class="sub">Approved bills and vendor advances ready for payment. Printed items leave this list and can be reprinted by date.</div></div>
    </div>

    <div class="card">
      <div class="card-head">
        <div><h3>Ready for payment</h3><div class="sub">Tick the items to print. Pending total ${money(pending.total || 0)}</div></div>
        <div class="actions">
          <span class="badge-plain" data-selected-count>0 selected · ${money(0)}</span>
          <button class="btn btn-primary btn-sm" type="button" data-print disabled>${icon('file')} Print Excel</button>
        </div>
      </div>
      <div class="table-wrap">
        ${items.length
          ? `<table class="tbl">
              <thead><tr>
                <th style="width:34px"><input type="checkbox" data-select-all aria-label="Select all" /></th>
                <th>Sl No</th><th>Type</th><th>Unit</th><th>Vendor Name</th><th>Invoice Number</th><th>Invoice Date</th><th>Reason for Payment</th>
                <th class="num">Total Invoice Value</th><th class="num">Advance Paid</th><th class="num">Retention</th><th class="num">Hold</th><th class="num">Credit Note</th><th class="num">Amount to be Paid</th>
              </tr></thead>
              <tbody>${items.map((item) => `<tr>
                <td><input type="checkbox" data-select data-type="${item.type}" data-id="${item.id}" data-amount="${item.amountToPay}" aria-label="Select ${esc(item.invoiceNumber)}" /></td>
                <td>${item.serial}</td>
                <td><span class="badge-plain">${TYPE_LABEL[item.type] || item.type}</span></td>
                <td>${esc(item.unit || '—')}</td>
                <td>${esc(item.vendorName)}</td>
                <td>${esc(item.invoiceNumber)}</td>
                <td>${item.invoiceDate ? fmtDate(item.invoiceDate) : '—'}</td>
                <td>${esc(item.reason || '—')}</td>
                <td class="num">${item.totalInvoice == null ? '—' : money(item.totalInvoice)}</td>
                <td class="num">${money(item.advancePaid)}</td>
                <td class="num">${money(item.retentionWithheld || 0)}</td>
                <td class="num">${money(item.holdWithheld || 0)}</td>
                <td class="num">${money(item.creditNote || 0)}</td>
                <td class="num strong">${money(item.amountToPay)}</td>
              </tr>`).join('')}</tbody>
            </table>`
          : emptyState('Nothing to pay', 'Approved bills and advances appear here once they are fully approved. Printed items are removed.', '', 'checkCircle')}
      </div>
    </div>

    <div class="card mt-16">
      <div class="card-head">
        <div><h3>Printed batches</h3><div class="sub">Reprint any earlier batch by date</div></div>
        <div class="actions">
          <label class="small">From <input class="input" type="date" data-from value="${monthAgo}" /></label>
          <label class="small">To <input class="input" type="date" data-to value="${today}" /></label>
          <button class="btn btn-sm" type="button" data-filter>${icon('search')} Show</button>
        </div>
      </div>
      <div class="table-wrap" data-batches>
        ${renderBatches(batches.batches || [])}
      </div>
    </div>`;

  const updateSelection = () => {
    const boxes = [...ctx.view.querySelectorAll('[data-select]')];
    const picked = boxes.filter((b) => b.checked);
    const total = picked.reduce((s, b) => s + Number(b.dataset.amount || 0), 0);
    ctx.view.querySelector('[data-selected-count]').textContent = `${picked.length} selected · ${money(total)}`;
    ctx.view.querySelector('[data-print]').disabled = picked.length === 0;
    const all = ctx.view.querySelector('[data-select-all]');
    if (all) all.checked = boxes.length > 0 && picked.length === boxes.length;
  };
  ctx.view.querySelectorAll('[data-select]').forEach((b) => b.addEventListener('change', updateSelection));
  ctx.view.querySelector('[data-select-all]')?.addEventListener('change', (event) => {
    ctx.view.querySelectorAll('[data-select]').forEach((b) => { b.checked = event.target.checked; });
    updateSelection();
  });

  ctx.view.querySelector('[data-print]')?.addEventListener('click', async () => {
    const selected = [...ctx.view.querySelectorAll('[data-select]:checked')]
      .map((b) => ({ type: b.dataset.type, id: Number(b.dataset.id) }));
    const ok = await confirmDialog({
      title: 'Print payment register',
      message: `Print ${selected.length} item(s) to Excel? They will be removed from the pending list. You can reprint the batch later by date.`,
      confirmText: 'Print and remove',
    });
    if (!ok) return;
    try {
      const res = await api.post('/api/payment-register/print', { items: selected });
      toast(`Batch ${res.batchId} printed (${res.count} item(s)).`);
      triggerDownload(downloadUrl(res.batchId));
      await render(ctx);
    } catch (err) {
      toast(err.message || 'Could not print the payment register.', 'error');
    }
  });

  ctx.view.querySelector('[data-filter]')?.addEventListener('click', async () => {
    const from = ctx.view.querySelector('[data-from]').value;
    const to = ctx.view.querySelector('[data-to]').value;
    const res = await api.get(`/api/payment-register/batches?from=${from}&to=${to}`);
    ctx.view.querySelector('[data-batches]').innerHTML = renderBatches(res.batches || []);
  });
}

function renderBatches(batches) {
  if (!batches.length) return '<div class="empty">No printed batches in this period.</div>';
  return `<table class="tbl">
    <thead><tr><th>Batch</th><th>Printed</th><th>Printed by</th><th class="num">Items</th><th class="num">Total to pay</th><th></th></tr></thead>
    <tbody>${batches.map((b) => `<tr>
      <td>#${b.id}</td>
      <td>${fmtDate(b.printedAt)}</td>
      <td>${esc(b.printedBy || '—')}</td>
      <td class="num">${num(b.itemCount)}</td>
      <td class="num strong">${money(b.totalToPay)}</td>
      <td><a class="btn btn-sm" href="${downloadUrl(b.id)}">${icon('file')} Reprint Excel</a></td>
    </tr>`).join('')}</tbody>
  </table>`;
}
