import { api } from '../api.js';
import { esc, icon, money, fmtDate, toast, modal } from '../ui.js';

const today = () => new Date().toISOString().slice(0, 10);

function fuelCardOptions(cards, selected = '') {
  return cards
    .filter((c) => c.status === 'active')
    .map((c) => `<option value="${c.id}" ${String(c.id) === String(selected) ? 'selected' : ''}>${esc(c.provider)} ···${esc(c.cardLast4)}${c.holder ? ` · ${esc(c.holder)}` : ''}</option>`)
    .join('');
}

function vehicleOptions(vehicles) {
  return `<option value="">— Select vehicle —</option>${vehicles
    .map((v) => `<option value="${v.id}">${esc(v.regNo)}${v.model ? ` · ${esc(v.model)}` : ''}</option>`)
    .join('')}`;
}

function statusBadge(status) {
  const cls = status === 'active' ? 'badge-success' : status === 'blocked' ? 'badge-warning' : 'badge-muted';
  return `<span class="badge ${cls}">${esc(status)}</span>`;
}

export async function renderFuelCards(ctx) {
  const params = ctx.route.query || {};
  const filters = {
    provider: String(params.provider || '').toUpperCase(),
    from: params.from || '',
    to: params.to || '',
  };
  ctx.view.innerHTML = '<div class="empty">Loading fuel cards…</div>';

  const query = new URLSearchParams();
  if (filters.provider) query.set('provider', filters.provider);
  if (filters.from) query.set('from', filters.from);
  if (filters.to) query.set('to', filters.to);

  const [meta, report] = await Promise.all([
    api.get('/api/fleet/fuel-cards'),
    api.get(`/api/fleet/fuel-report?${query.toString()}`),
  ]);
  const cards = meta.cards || [];
  const vehicles = meta.vehicles || [];
  const canManage = !!meta.canManage;
  const parentAccounts = meta.parentAccounts || [];
  const refresh = () => renderFuelCards(ctx);

  ctx.view.innerHTML = `
    <div class="page-head">
      <div><h1>Fuel Cards</h1><div class="sub">BPCL and HPCL fuel cards: recharges, fuel payments and vehicle-wise consumption</div></div>
      <div class="page-actions">
        ${canManage ? `<button class="btn" type="button" data-add-card>${icon('plus')} Add card</button>` : ''}
        ${canManage ? `<button class="btn btn-primary" type="button" data-add-fill>${icon('plus')} Record fuel fill</button>` : ''}
      </div>
    </div>

    <div class="card" style="margin-bottom:16px">
      <div class="card-head">
        <div><h3>Parent Accounts</h3><div class="sub">BPCL/HPCL parent accounts. Recharges/top-ups are recorded only here; the shared balance is spent through mapped fuel cards.</div></div>
        ${canManage ? `<button class="btn btn-primary" type="button" data-add-parent>${icon('plus')} Add parent account</button>` : ''}
      </div>
      <div style="overflow-x:auto">
        ${parentAccounts.length
          ? `<table class="tbl"><thead><tr>
              <th>Provider</th><th>Parent account</th><th>Account no</th><th>Status</th><th class="num">Cards</th>
              <th class="num">Recharged</th><th class="num">Fuel paid</th><th class="num">Shared balance</th><th></th>
            </tr></thead><tbody>
            ${parentAccounts.map((a) => `<tr>
              <td><b>${esc(a.provider)}</b></td>
              <td>${esc(a.name)}</td>
              <td class="small muted">${esc(a.accountNo || '—')}</td>
              <td>${statusBadge(a.status)}</td>
              <td class="num">${a.cardCount}</td>
              <td class="num">${money(a.totalRecharged)}</td>
              <td class="num">${money(a.totalSpent)}</td>
              <td class="num"><b class="${a.balance < 0 ? 'text-danger' : ''}">${money(a.balance)}</b></td>
              <td><button class="btn btn-sm" type="button" data-parent-view="${a.id}">View</button>
                ${canManage && a.status === 'active' ? `<button class="btn btn-sm btn-primary" type="button" data-parent-recharge="${a.id}">Recharge</button>` : ''}</td>
            </tr>`).join('')}
            </tbody></table>`
          : '<div class="empty">No parent accounts yet. Click "Add parent account" to create a BPCL/HPCL parent account.</div>'}
      </div>
    </div>

    <div class="card">
      <div class="card-head"><div><h3>Cards and balances</h3><div class="sub">Fuel payments are processed exclusively through assigned fuel cards; balance is shared at the parent account</div></div></div>
      <div style="overflow-x:auto">
        ${cards.length
          ? `<table class="tbl"><thead><tr>
              <th>Provider</th><th>Card</th><th>Holder</th><th>Status</th>
              <th class="num">Min balance</th>
              <th class="num">Recharged</th><th class="num">Fuel paid</th><th class="num">Balance</th><th></th>
            </tr></thead><tbody>
            ${cards.map((c) => `<tr>
              <td><b>${esc(c.provider)}</b></td>
              <td>···${esc(c.cardLast4)}</td>
              <td>${esc(c.holder || '—')}</td>
              <td>${statusBadge(c.status)}</td>
              <td class="num">${money(c.minBalance || 0)}</td>
              <td class="num">${money(c.totalRecharged)}</td>
              <td class="num">${money(c.totalSpent)}</td>
              <td class="num"><b class="${c.balance < 0 || (c.minBalance > 0 && c.balance <= c.minBalance) ? 'text-danger' : ''}">${money(c.balance)}</b></td>
              <td><button class="btn btn-sm" type="button" data-card-view="${c.id}">View</button>
                ${canManage ? `<button class="btn btn-sm btn-danger" type="button" data-card-delete="${c.id}">Delete</button>` : ''}</td>
            </tr>`).join('')}
            </tbody></table>`
          : '<div class="empty">No fuel cards yet. Click "Add card" to register a BPCL or HPCL card.</div>'}
      </div>
    </div>

    <div class="card" style="margin-top:16px">
      <div class="card-head"><div><h3>Vehicle-wise fuel report</h3><div class="sub">Fuel paid per vehicle, litres, and km per litre from odometer readings</div></div></div>
      <div class="form-section">
        <div class="form-grid">
          <div class="field"><label>Provider</label>
            <select class="select" name="provider">
              <option value="">All</option>
              <option value="BPCL" ${filters.provider === 'BPCL' ? 'selected' : ''}>BPCL</option>
              <option value="HPCL" ${filters.provider === 'HPCL' ? 'selected' : ''}>HPCL</option>
            </select></div>
          <div class="field"><label>From</label><input class="input" type="date" name="from" value="${esc(filters.from)}" /></div>
          <div class="field"><label>To</label><input class="input" type="date" name="to" value="${esc(filters.to)}" /></div>
          <div class="field"><label>&nbsp;</label><button class="btn" type="button" data-apply>Apply</button></div>
        </div>
      </div>
      <div style="overflow-x:auto">
        ${report.vehicles.length
          ? `<table class="tbl"><thead><tr>
              <th>Vehicle</th><th>Cards used</th><th class="num">Fills</th><th class="num">Litres</th>
              <th class="num">Fuel paid</th><th class="num">KM run</th><th class="num">KM / litre</th>
            </tr></thead><tbody>
            ${report.vehicles.map((v) => `<tr>
              <td><b>${esc(v.regNo || '—')}</b></td>
              <td>${esc(v.providers)}</td>
              <td class="num">${v.fills}</td>
              <td class="num">${Number(v.litres).toFixed(2)}</td>
              <td class="num">${money(v.amount)}</td>
              <td class="num">${v.kmRun == null ? '—' : v.kmRun}</td>
              <td class="num">${v.kmPerLitre == null ? '—' : v.kmPerLitre}</td>
            </tr>`).join('')}
            </tbody><tfoot><tr>
              <th>Total</th><th></th><th class="num">${report.totals.fills}</th>
              <th class="num">${Number(report.totals.litres).toFixed(2)}</th>
              <th class="num">${money(report.totals.amount)}</th><th></th><th></th>
            </tr></tfoot></table>`
          : '<div class="empty">No fuel fills in this period.</div>'}
      </div>
    </div>`;

  ctx.view.querySelector('[data-apply]')?.addEventListener('click', () => {
    const provider = ctx.view.querySelector('[name="provider"]').value;
    const from = ctx.view.querySelector('[name="from"]').value;
    const to = ctx.view.querySelector('[name="to"]').value;
    const qs = new URLSearchParams();
    if (provider) qs.set('provider', provider);
    if (from) qs.set('from', from);
    if (to) qs.set('to', to);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    window.location.hash = `#/fleet/fuel-cards${suffix}`;
  });

  ctx.view.querySelector('[data-add-card]')?.addEventListener('click', () => {
    modal({
      title: 'Add fuel card',
      subtitle: 'Only the last 4 digits are stored',
      body: `<div class="form-grid">
          <div class="field"><label>Provider<span class="req">*</span></label>
            <select class="select" data-f="provider">${(meta.providers || ['BPCL', 'HPCL']).map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join('')}</select></div>
          <div class="field"><label>Last 4 digits<span class="req">*</span></label><input class="input" data-f="cardLast4" maxlength="4" inputmode="numeric" /></div>
          <div class="field"><label>Parent account</label><select class="select" data-f="parentAccountId">
            <option value="">\u2014 No parent account \u2014</option>
            ${parentAccounts.filter((a) => a.status === 'active').map((a) => `<option value="${a.id}">${esc(a.provider)} \u00b7 ${esc(a.name)}</option>`).join('')}
          </select></div>
          <div class="field"><label>Minimum balance for reminder (₹)</label><input class="input" type="number" min="0" step="0.01" data-f="minBalance" placeholder="0" /></div>
          <div class="field span-2"><label>Card holder</label><input class="input" data-f="holder" placeholder="e.g. Transport Manager" /></div>
          <div class="field span-2"><label>Remarks</label><input class="input" data-f="remarks" /></div>
        </div>`,
      footer: '<button class="btn" data-modal-close>Cancel</button><button class="btn btn-primary" data-save>Add card</button>',
      onMount(el, close) {
        el.querySelector('[data-save]').addEventListener('click', async () => {
          const body = {};
          el.querySelectorAll('[data-f]').forEach((i) => { body[i.dataset.f] = i.value.trim(); });
          try {
            await api.post('/api/fleet/fuel-cards', body);
            close();
            toast('Fuel card added.');
            refresh();
          } catch (err) {
            toast(err.message || 'Could not add the card.', 'error');
          }
        });
      },
    });
  });

  const openRecharge = (cardId) => {
    modal({
      title: 'Record recharge',
      subtitle: 'Money loaded onto the card',
      body: `<div class="form-grid">
          <div class="field"><label>Card<span class="req">*</span></label><select class="select" data-f="cardId">${fuelCardOptions(cards, cardId)}</select></div>
          <div class="field"><label>Date<span class="req">*</span></label><input class="input" type="date" data-f="date" value="${today()}" /></div>
          <div class="field"><label>Amount (₹)<span class="req">*</span></label><input class="input" type="number" min="0.01" step="0.01" data-f="amount" /></div>
          <div class="field"><label>Reference / receipt no</label><input class="input" data-f="reference" /></div>
          <div class="field span-2"><label>Remarks</label><input class="input" data-f="remarks" /></div>
        </div>`,
      footer: '<button class="btn" data-modal-close>Cancel</button><button class="btn btn-primary" data-save>Save recharge</button>',
      onMount(el, close) {
        el.querySelector('[data-save]').addEventListener('click', async () => {
          const get = (k) => el.querySelector(`[data-f="${k}"]`).value.trim();
          try {
            await api.post(`/api/fleet/fuel-cards/${get('cardId')}/recharges`, {
              date: get('date'), amount: get('amount'), reference: get('reference'), remarks: get('remarks'),
            });
            close();
            toast('Recharge recorded.');
            refresh();
          } catch (err) {
            toast(err.message || 'Could not save the recharge.', 'error');
          }
        });
      },
    });
  };

  const openFill = (cardId) => {
    modal({
      title: 'Record fuel fill',
      subtitle: 'Fuel bought on a card for one vehicle',
      body: `<div class="form-grid">
          <div class="field"><label>Card<span class="req">*</span></label><select class="select" data-f="cardId">${fuelCardOptions(cards, cardId)}</select></div>
          <div class="field"><label>Vehicle<span class="req">*</span></label><select class="select" data-f="vehicleId">${vehicleOptions(vehicles)}</select></div>
          <div class="field"><label>Date<span class="req">*</span></label><input class="input" type="date" data-f="date" value="${today()}" /></div>
          <div class="field"><label>Odometer (km)</label><input class="input" type="number" min="0" step="0.1" data-f="odometerKm" /></div>
          <div class="field"><label>Litres<span class="req">*</span></label><input class="input" type="number" min="0.01" step="0.01" data-f="quantity" /></div>
          <div class="field"><label>Rate per litre (₹)<span class="req">*</span></label><input class="input" type="number" min="0.01" step="0.01" data-f="rate" /></div>
          <div class="field"><label>Amount (₹)</label><input class="input" type="number" min="0.01" step="0.01" data-f="amount" placeholder="Litres × rate if blank" /></div>
          <div class="field"><label>Bill / slip no</label><input class="input" data-f="billNo" /></div>
          <div class="field span-2"><label>Remarks</label><input class="input" data-f="remarks" /></div>
        </div>`,
      footer: '<button class="btn" data-modal-close>Cancel</button><button class="btn btn-primary" data-save>Save fill</button>',
      onMount(el, close) {
        el.querySelector('[data-save]').addEventListener('click', async () => {
          const get = (k) => el.querySelector(`[data-f="${k}"]`).value.trim();
          try {
            await api.post(`/api/fleet/fuel-cards/${get('cardId')}/fills`, {
              vehicleId: get('vehicleId'), date: get('date'), odometerKm: get('odometerKm'),
              quantity: get('quantity'), rate: get('rate'), amount: get('amount'), billNo: get('billNo'), remarks: get('remarks'),
            });
            close();
            toast('Fuel fill recorded.');
            refresh();
          } catch (err) {
            toast(err.message || 'Could not save the fill.', 'error');
          }
        });
      },
    });
  };

  ctx.view.querySelector('[data-add-fill]')?.addEventListener('click', () => openFill(''));

  ctx.view.querySelectorAll('[data-card-recharge]').forEach((btn) => {
    btn.addEventListener('click', () => openRecharge(btn.dataset.cardRecharge));
  });

  ctx.view.querySelectorAll('[data-card-delete]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const ok = window.confirm('Delete this fuel card? Its history is retained for audit, but it will be removed and can no longer be used for payments.');
      if (!ok) return;
      try {
        await api.del(`/api/fleet/fuel-cards/${btn.dataset.cardDelete}`);
        toast('Fuel card removed.');
        refresh();
      } catch (err) { toast(err.message || 'Could not remove the card.', 'error'); }
    });
  });

  ctx.view.querySelector('[data-add-parent]')?.addEventListener('click', () => {
    modal({
      title: 'Add parent account',
      subtitle: 'BPCL/HPCL parent account; map fuel cards to it',
      body: `<div class="form-grid">
          <div class="field"><label>Provider<span class="req">*</span></label>
            <select class="select" data-f="provider">${(meta.providers || ['BPCL', 'HPCL']).map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join('')}</select></div>
          <div class="field"><label>Parent account name<span class="req">*</span></label><input class="input" data-f="name" placeholder="e.g. NLAGC Transport BPCL" /></div>
          <div class="field span-2"><label>Account number</label><input class="input" data-f="accountNo" /></div>
          <div class="field span-2"><label>Remarks</label><input class="input" data-f="remarks" /></div>
        </div>`,
      footer: '<button class="btn" data-modal-close>Cancel</button><button class="btn btn-primary" data-save>Add parent account</button>',
      onMount(el, close) {
        el.querySelector('[data-save]').addEventListener('click', async () => {
          const body = {};
          el.querySelectorAll('[data-f]').forEach((i) => { body[i.dataset.f] = i.value.trim(); });
          try {
            await api.post('/api/fleet/fuel-parent-accounts', body);
            close(); toast('Parent account added.'); refresh();
          } catch (err) { toast(err.message || 'Could not add the parent account.', 'error'); }
        });
      },
    });
  });

  const openParentRecharge = (parentId) => {
    modal({
      title: 'Record recharge (parent account)',
      subtitle: 'Money loaded at the parent account; shared across mapped cards',
      body: `<div class="form-grid">
          <div class="field"><label>Date<span class="req">*</span></label><input class="input" type="date" data-f="date" value="${today()}" /></div>
          <div class="field"><label>Amount (₹)<span class="req">*</span></label><input class="input" type="number" min="0.01" step="0.01" data-f="amount" /></div>
          <div class="field"><label>Reference / receipt no</label><input class="input" data-f="reference" /></div>
          <div class="field span-2"><label>Remarks</label><input class="input" data-f="remarks" /></div>
        </div>`,
      footer: '<button class="btn" data-modal-close>Cancel</button><button class="btn btn-primary" data-save>Save recharge</button>',
      onMount(el, close) {
        el.querySelector('[data-save]').addEventListener('click', async () => {
          const get = (k) => el.querySelector(`[data-f="${k}"]`).value.trim();
          try {
            await api.post(`/api/fleet/fuel-parent-accounts/${parentId}/recharges`, {
              date: get('date'), amount: get('amount'), reference: get('reference'), remarks: get('remarks'),
            });
            close(); toast('Parent recharge recorded.'); refresh();
          } catch (err) { toast(err.message || 'Could not save the recharge.', 'error'); }
        });
      },
    });
  };

  ctx.view.querySelectorAll('[data-parent-recharge]').forEach((btn) => {
    btn.addEventListener('click', () => openParentRecharge(btn.dataset.parentRecharge));
  });

  ctx.view.querySelectorAll('[data-parent-view]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const { account, recharges } = await api.get(`/api/fleet/fuel-parent-accounts/${btn.dataset.parentView}`);
      modal({
        title: `${account.provider} · ${account.name}`,
        subtitle: `Shared balance ${money(account.balance)} · recharged ${money(account.totalRecharged)} · fuel paid ${money(account.totalSpent)}`,
        size: 'lg',
        body: `<h4>Mapped cards</h4>
          ${account.cards.length
            ? `<div style="overflow-x:auto"><table class="tbl"><thead><tr><th>Provider</th><th>Card</th><th>Holder</th><th class="num">Fuel paid</th></tr></thead><tbody>
                ${account.cards.map((c) => `<tr><td><b>${esc(c.provider)}</b></td><td>···${esc(c.cardLast4)}</td><td>${esc(c.holder || '—')}</td><td class="num">${money(c.totalSpent)}</td></tr>`).join('')}
               </tbody></table></div>`
            : '<div class="small muted">No cards mapped.</div>'}
          <h4 style="margin-top:14px">Parent recharges</h4>
          ${recharges.length
            ? `<div style="overflow-x:auto"><table class="tbl"><thead><tr><th>Date</th><th>Reference</th><th class="num">Amount</th></tr></thead><tbody>
                ${recharges.map((r) => `<tr><td>${fmtDate(r.date)}</td><td>${esc(r.reference || '—')}</td><td class="num">${money(r.amount)}</td></tr>`).join('')}
               </tbody></table></div>`
            : '<div class="small muted">No recharges yet.</div>'}`,
        footer: '<button class="btn" data-modal-close>Close</button>',
      });
    });
  });

  ctx.view.querySelectorAll('[data-card-view]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const detail = await api.get(`/api/fleet/fuel-cards/${btn.dataset.cardView}`);
      const c = detail.card;
      modal({
        title: `${c.provider} ···${c.cardLast4}`,
        subtitle: `Balance ${money(c.balance)} · recharged ${money(c.totalRecharged)} · fuel paid ${money(c.totalSpent)}`,
        size: 'lg',
        body: `<h4>Recharges</h4>
          ${detail.recharges.length
            ? `<div style="overflow-x:auto"><table class="tbl"><thead><tr><th>Date</th><th>Reference</th><th class="num">Amount</th></tr></thead><tbody>
                ${detail.recharges.map((r) => `<tr><td>${fmtDate(r.date)}</td><td>${esc(r.reference || '—')}</td><td class="num">${money(r.amount)}</td></tr>`).join('')}
               </tbody></table></div>`
            : '<div class="small muted">No recharges yet.</div>'}
          <h4 style="margin-top:14px">Fuel fills</h4>
          ${detail.fills.length
            ? `<div style="overflow-x:auto"><table class="tbl"><thead><tr><th>Date</th><th>Vehicle</th><th class="num">Litres</th><th class="num">Rate</th><th class="num">Amount</th><th class="num">Odometer</th><th>Bill</th></tr></thead><tbody>
                ${detail.fills.map((f) => `<tr><td>${fmtDate(f.date)}</td><td>${esc(f.vehicleRegNo || '—')}</td><td class="num">${f.quantity ?? '—'}</td><td class="num">${f.rate ?? '—'}</td><td class="num">${money(f.amount)}</td><td class="num">${f.odometerKm ?? '—'}</td><td>${esc(f.billNo || '—')}</td></tr>`).join('')}
               </tbody></table></div>`
            : '<div class="small muted">No fuel fills yet.</div>'}`,
        footer: '<button class="btn" data-modal-close>Close</button>',
      });
    });
  });
}
