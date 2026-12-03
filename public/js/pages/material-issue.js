import { api } from '../api.js';
import { state, can } from '../state.js';
import {
  esc, icon, num, fmtDate, toast, emptyState,
} from '../ui.js';

function todayInput() {
  const d = new Date();
  const offset = d.getTimezoneOffset();
  return new Date(d.getTime() - offset * 60000).toISOString().slice(0, 10);
}

export async function render(ctx) {
  ctx.view.innerHTML = `<div class="empty">Loading material issue\u2026</div>`;

  let meta; let employees; let requests;
  try {
    [meta, employees, requests] = await Promise.all([
      api.get('/api/procurement/stock/meta'),
      api.get('/api/procurement/stock/employees').then((r) => r.employees || []).catch(() => []),
      api.get('/api/procurement/stock/requests').then((r) => r.requests || []).catch(() => []),
    ]);
  } catch (e) {
    ctx.view.innerHTML = `<div class="alert alert-danger">${esc(e.message)}</div>`;
    return;
  }

  const stores = meta.stores || [];
  const items = meta.items || [];
  const me = state.user || {};

  ctx.view.innerHTML = `
    <div class="page-head">
      <div><h1>Material Issue</h1><div class="sub">Issue materials from store \u2014 directly or against an approved material request</div></div>
    </div>
    <div id="mi-alert" class="alert alert-danger hidden"></div>

    <form id="mi-form" autocomplete="off">
      <div class="grid grid-2" style="align-items:start">
        <div class="stack">
          <div class="card">
            <div class="card-head"><div><h3>Issue Source</h3><div class="sub">Direct issue or against a material request</div></div></div>
            <div class="form-section">
              <div class="form-grid">
                <div class="field span-2"><label>Issue mode<span class="req">*</span></label>
                  <select class="select" name="mode" data-mode>
                    <option value="direct" selected>Direct issue (no material request)</option>
                    <option value="mr">Against material request</option>
                  </select>
                </div>
                <div class="field" data-mr-wrap hidden><label>Material Request reference<span class="req">*</span></label>
                  <select class="select" name="requisitionId" data-mr>
                    <option value="">\u2014 Select approved material request \u2014</option>
                    ${requests.map((r) => `<option value="${r.id}">${esc(r.requisitionNo)}${r.departmentName ? ` \u00b7 ${esc(r.departmentName)}` : ''}${r.requestedByName ? ` \u00b7 ${esc(r.requestedByName)}` : ''}</option>`).join('')}
                  </select>
                  <input class="input mt-8" data-mr-search placeholder="Search material request..." />
                  <div class="hint">Requested items and quantities are auto-populated; issue full or partial quantities.</div>
                </div>
              </div>
            </div>
          </div>

          <div class="card">
            <div class="card-head"><div><h3>Issue Details</h3><div class="sub">Store, date, recipient, remarks and issuing person</div></div></div>
            <div class="form-section">
              <div class="form-grid">
                <div class="field"><label>Store<span class="req">*</span></label>
                  <select class="select" name="storeId" data-store>
                    <option value="">\u2014 Select store \u2014</option>
                    ${stores.map((s) => `<option value="${s.id}">${esc(s.name)} (${esc(s.code)})</option>`).join('')}
                  </select></div>
                <div class="field"><label>Bin</label><select class="select" name="binId" data-bin><option value="">\u2014 Unassigned \u2014</option></select></div>
                <div class="field"><label>Issue date<span class="req">*</span></label><input class="input" type="date" name="issueDate" value="${todayInput()}" /></div>
                <div class="field"><label>Recipient<span class="req">*</span></label>
                  <select class="select" name="issuedTo" data-recipient>
                    <option value="">\u2014 Select recipient \u2014</option>
                    ${employees.map((e) => `<option value="${e.id}">${esc(e.name)}${e.department ? ` \u00b7 ${esc(e.department)}` : ''}</option>`).join('')}
                  </select></div>
                <div class="field span-2"><label>Recipient details</label><input class="input" name="recipientDetails" placeholder="Department / location / additional recipient details" /></div>
                <div class="field"><label>Issuing person<span class="req">*</span></label>
                  <select class="select" name="issuedBy" data-issuer>
                    ${employees.map((e) => `<option value="${e.id}" ${Number(e.id) === Number(me.id) ? 'selected' : ''}>${esc(e.name)}</option>`).join('')}
                  </select></div>
                <div class="field"><label>Issuing person name</label><input class="input" name="issuedByName" value="${esc(me.name || '')}" placeholder="Name of person issuing" /></div>
                <div class="field span-2"><label>Remarks</label><textarea class="textarea" name="remarks" rows="2"></textarea></div>
              </div>
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><div><h3>Guidance</h3></div></div>
          <div class="form-section">
            <div class="hint">Issued quantities reduce inventory stock immediately. Stock must be available in the selected store. When a material request is used, issued quantities link back to it for traceability.</div>
          </div>
        </div>
      </div>

      <div class="card mt-16">
        <div class="card-head"><div><h3>Items to Issue</h3><div class="sub">Select items and quantities</div></div></div>
        <div class="table-wrap">
          <table class="tbl">
            <thead><tr><th>Item</th><th class="num">Requested</th><th class="num">Issued</th><th class="num">Remaining</th><th style="width:110px">Issue qty<span class="req">*</span></th><th style="width:110px">Unit cost</th><th>Remarks</th><th></th></tr></thead>
            <tbody id="mi-lines"></tbody>
          </table>
        </div>
        <div class="row" style="padding:10px 14px;justify-content:space-between">
          <button class="btn btn-sm" type="button" id="mi-add">+ Add item</button>
          <button class="btn btn-primary" type="button" data-save>${icon('check')} Issue materials</button>
        </div>
      </div>
    </form>`;

  const form = document.getElementById('mi-form');
  const alertBox = document.getElementById('mi-alert');
  const linesBody = form.querySelector('#mi-lines');
  const storeSelect = form.querySelector('[data-store]');
  const binSelect = form.querySelector('[data-bin]');
  const modeSelect = form.querySelector('[data-mode]');
  const mrSelect = form.querySelector('[data-mr]');
  const mrWrap = form.querySelector('[data-mr-wrap]');
  const mrSearch = form.querySelector('[data-mr-search]');
  const issuerSelect = form.querySelector('[data-issuer]');

  let lines = [];
  let mrMode = false;

  function itemOptions(selected) {
    return `<option value="">\u2014 Select item \u2014</option>${items
      .map((i) => `<option value="${i.id}" ${String(i.id) === String(selected) ? 'selected' : ''}>${esc(i.name)} (${esc(i.itemCode)})</option>`).join('')}`;
  }

  function renderLines() {
    if (!lines.length) {
      linesBody.innerHTML = `<tr><td colspan="8"><div class="empty small" style="padding:16px">${mrMode ? 'Select a material request to auto-populate items.' : 'No items added.'}</div></td></tr>`;
      return;
    }
    linesBody.innerHTML = lines.map((l, idx) => `<tr>
      <td>${l.mrLocked
        ? `<span class="strong">${esc(l.itemName)}</span>`
        : `<select class="select" data-item="${idx}">${itemOptions(l.itemId)}</select>`}</td>
      <td class="num">${l.requested != null ? num(l.requested) : '\u2014'}</td>
      <td class="num">${l.issued != null ? num(l.issued) : '\u2014'}</td>
      <td class="num">${l.remaining != null ? num(l.remaining) : '\u2014'}</td>
      <td><input class="input" type="number" min="0" step="0.01" data-qty="${idx}" value="${esc(l.quantity)}" ${l.remaining != null ? `max="${l.remaining}"` : ''} /></td>
      <td><input class="input" type="number" min="0" step="0.01" data-cost="${idx}" value="${esc(l.unitCost)}" /></td>
      <td><input class="input" data-remark="${idx}" value="${esc(l.remarks || '')}" placeholder="line remarks" /></td>
      <td class="actions">${l.mrLocked ? '' : `<button class="btn btn-sm btn-ghost" type="button" data-remove="${idx}">${icon('x')}</button>`}</td>
    </tr>`).join('');
  }

  function currentUnitStoreFilter() { return null; }

  function refreshBins() {
    const storeId = storeSelect.value;
    const store = stores.find((s) => String(s.id) === String(storeId));
    binSelect.innerHTML = `<option value="">\u2014 Unassigned \u2014</option>${(store?.bins || []).map((b) => `<option value="${b.id}">${esc(b.name)} (${esc(b.code)})</option>`).join('')}`;
  }
  storeSelect.addEventListener('change', refreshBins);
  refreshBins();
  void currentUnitStoreFilter;

  document.getElementById('mi-add').addEventListener('click', () => {
    lines.push({ itemId: '', itemName: '', quantity: 1, unitCost: 0, remarks: '', requested: null, issued: null, remaining: null, mrLocked: false, requisitionItemId: null });
    renderLines();
  });

  linesBody.addEventListener('change', (e) => {
    const t = e.target;
    if (t.matches('[data-item]')) {
      const idx = Number(t.dataset.item);
      const id = Number(t.value);
      const item = items.find((i) => Number(i.id) === id);
      lines[idx].itemId = t.value;
      lines[idx].itemName = item ? item.name : '';
      if (item && !lines[idx].unitCost) lines[idx].unitCost = item.standardCost || 0;
      renderLines();
    }
  });

  linesBody.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-remove]');
    if (!btn) return;
    lines.splice(Number(btn.dataset.remove), 1);
    renderLines();
  });

  /* ------- Material request mode ------- */
  function filterMr() {
    const q = (mrSearch.value || '').trim().toLowerCase();
    [...mrSelect.options].forEach((opt, i) => {
      if (i === 0) { opt.hidden = false; return; }
      opt.hidden = q ? !opt.textContent.toLowerCase().includes(q) : false;
    });
  }
  mrSearch?.addEventListener('input', filterMr);

  modeSelect.addEventListener('change', () => {
    mrMode = modeSelect.value === 'mr';
    mrWrap.toggleAttribute('hidden', !mrMode);
    if (!mrMode) {
      lines = [];
      renderLines();
      mrSelect.value = '';
    } else if (!lines.length) {
      renderLines();
    }
  });

  mrSelect.addEventListener('change', () => {
    const id = Number(mrSelect.value);
    const req = requests.find((r) => Number(r.id) === id);
    if (!req) { lines = []; renderLines(); return; }
    lines = req.items.map((l) => ({
      itemId: l.itemId,
      itemName: l.itemName,
      quantity: l.remainingQuantity,
      unitCost: 0,
      remarks: l.description || '',
      requested: l.requestedQuantity,
      issued: l.issuedQuantity,
      remaining: l.remainingQuantity,
      mrLocked: true,
      requisitionItemId: l.requisitionItemId,
    }));
    renderLines();
  });

  renderLines();

  /* ------- Save ------- */
  form.querySelector('[data-save]').addEventListener('click', async () => {
    alertBox.classList.add('hidden');
    const showError = (message) => { alertBox.textContent = message; alertBox.classList.remove('hidden'); window.scrollTo({ top: 0, behavior: 'smooth' }); };

    if (!storeSelect.value) return showError('Select a store.');
    if (!form.issueDate.value) return showError('Issue date is required.');
    if (!form.issuedTo.value) return showError('Select the recipient.');
    if (!issuerSelect.value) return showError('Select the issuing person.');
    const requisitionId = mrMode ? (mrSelect.value || null) : null;
    if (mrMode && !requisitionId) return showError('Select a material request.');

    /* Collect current input values. */
    linesBody.querySelectorAll('[data-qty]').forEach((inp) => {
      const idx = Number(inp.dataset.qty);
      lines[idx].quantity = inp.value;
      const costInp = linesBody.querySelector(`[data-cost="${idx}"]`);
      lines[idx].unitCost = costInp ? costInp.value : lines[idx].unitCost;
      const remInp = linesBody.querySelector(`[data-remark="${idx}"]`);
      lines[idx].remarks = remInp ? remInp.value : lines[idx].remarks;
    });

    const payloadLines = lines
      .filter((l) => Number(l.quantity) > 0)
      .map((l) => ({
        itemId: l.itemId,
        quantity: Number(l.quantity),
        unitCost: Number(l.unitCost) || 0,
        remarks: l.remarks || null,
        requisitionItemId: mrMode ? l.requisitionItemId : null,
      }))
      .filter((l) => l.itemId);

    if (!payloadLines.length) return showError('Add at least one item with a quantity.');

    const body = {
      storeId: storeSelect.value,
      binId: binSelect.value || null,
      issueDate: form.issueDate.value || null,
      issuedTo: form.issuedTo.value,
      recipientDetails: form.recipientDetails.value.trim() || null,
      issuedBy: issuerSelect.value || null,
      issuedByName: form.issuedByName.value.trim() || null,
      remarks: form.remarks.value.trim(),
      requisitionId,
      lines: payloadLines,
    };

    try {
      const res = await api.post('/api/procurement/stock/issues', body);
      toast(`Material issued \u2014 ${res.issueNo}.`);
      /* reset */
      lines = [];
      renderLines();
      form.remarks.value = '';
      if (mrMode) { mrSelect.value = ''; }
    } catch (e) {
      showError(e.message || 'Unable to issue materials.');
    }
  });
}

void can;
