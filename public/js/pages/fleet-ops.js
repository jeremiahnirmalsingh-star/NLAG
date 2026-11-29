import { api } from '../api.js';
import { withQuery } from '../router.js';
import {
  esc, icon, toast, field, modal, confirmDialog, serializeForm, emptyState,
  statusBadge, fmtDate,
} from '../ui.js';

const money = (value) => `₹${Number(value || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const num = (value) => Number(value || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const labelFor = (categories, value) => categories.find((c) => c.value === value)?.label || value;

const otherCost = (costs) => ['REPAIR', 'TYRE', 'TAX', 'OTHER']
  .reduce((sum, key) => sum + (Number(costs?.[key]) || 0), 0);

export async function renderOperations(ctx) {
  ctx.view.innerHTML = '<div class="empty">Loading fleet operations…</div>';
  const tab = ctx.route.query.tab || 'trips';
  const [meta, costs, expensesRes, bookingsRes, fuelCardsRes] = await Promise.all([
    api.get('/api/fleet/meta'),
    api.get('/api/fleet/trip-costs'),
    api.get('/api/fleet/expenses'),
    api.get('/api/fleet/bookings'),
    api.get('/api/fleet/fuel-cards').catch(() => ({ cards: [] })),
  ]);

  const canManage = !!meta.permissions?.manageBookings;
  const fuelCards = (fuelCardsRes.cards || []).filter((c) => c.status === 'active');
  const PAYMENT_METHODS = [
    { value: 'fuel_card', label: 'Fuel card (BPCL / HPCL)' },
    { value: 'cash', label: 'Cash' },
    { value: 'credit_card', label: 'Credit card' },
    { value: 'other', label: 'Other' },
  ];
  const categories = expensesRes.categories || [];
  const vehicles = expensesRes.vehicles || meta.vehicles || [];
  const expenses = expensesRes.expenses || [];
  const rows = costs.rows || [];
  const totals = costs.totals || {};
  const unallocated = costs.unallocated || [];
  const pendingTrips = costs.pendingTrips || [];
  const vehicleSummary = costs.vehicles || [];
  const liveTrips = (bookingsRes.bookings || []).filter((trip) => ['STARTED', 'PENDING_VERIFICATION'].includes(trip.status));

  const tabs = [
    ['live', 'Live trips'],
    ['trips', 'Trips & cost'],
    ['expenses', 'Expenses'],
    ['summary', 'Vehicle summary'],
  ].map(([key, label]) => `
    <a class="btn btn-sm ${key === tab ? 'btn-primary' : ''}"
       href="#${withQuery('/fleet/operations', { tab: key })}">${label}</a>`).join('');

  let content = '';

  if (tab === 'live') {
    content = `
      <div class="alert alert-info">In-progress trips and driver closures awaiting Transport verification. Open a booking to see its checklist, timeline, prayer-pickup counts and closure details.</div>
      <div class="card">
        <div class="card-head"><div><h3>Live trips</h3><div class="sub">${liveTrips.length} trip${liveTrips.length === 1 ? '' : 's'}</div></div></div>
        ${liveTrips.length
          ? `<div class="table-wrap"><table class="table">
              <thead><tr><th>Booking</th><th>Status</th><th>Requester</th><th>Route</th><th>Vehicle / driver</th><th>Prayer pickups</th><th>Reading</th></tr></thead>
              <tbody>${liveTrips.map((trip) => `<tr>
                <td><a href="#/fleet/bookings/${trip.id}"><b>${esc(trip.bookingNo)}</b></a><div class="small muted">${esc(fmtDate(trip.startAt, true))}</div></td>
                <td>${statusBadge(trip.status, trip.status === 'STARTED' ? 'In progress' : 'Awaiting verification')}</td>
                <td>${esc(trip.requesterName || '—')}<div class="small muted">${esc(trip.departmentName || '—')}</div></td>
                <td>${esc(trip.pickupName || trip.pickupAddress || '—')} → ${esc(trip.dropName || trip.dropAddress || '—')}</td>
                <td>${esc(trip.vehicleRegNo || '—')}<div class="small muted">${esc(trip.driverName || '—')}</div></td>
                <td class="num">${num(trip.prayerPickupCount || 0)}</td>
                <td>${trip.startKm == null ? '—' : num(trip.startKm)} → ${trip.endKm == null ? '—' : num(trip.endKm)} km</td>
              </tr>`).join('')}</tbody>
            </table></div>`
          : emptyState('No live trips', 'Trips will appear here once an allotted driver starts them.', '', 'car')}
      </div>`;
  } else if (tab === 'expenses') {
    content = `
      <div class="alert alert-info">Expenses are recorded against a vehicle only. They are shared across that vehicle’s measured trips by kilometres run — no booking link is required.</div>
      <div class="card">
        <div class="card-head">
          <div><h3>Vehicle expenses</h3><div class="sub">${expenses.length} entry${expenses.length === 1 ? '' : 'ies'}</div></div>
          ${canManage ? `<button class="btn btn-sm btn-primary" data-add-expense>${icon('plus')} Add expense</button>` : ''}
        </div>
        ${expenses.length
          ? `<div class="table-wrap"><table class="table">
              <thead><tr><th>Date</th><th>Vehicle</th><th>Category</th><th>Details</th><th class="num">Odometer</th><th class="num">Amount</th>${canManage ? '<th></th>' : ''}</tr></thead>
              <tbody>${expenses.map((expense) => {
                const detail = [
                  expense.category === 'FUEL' && expense.quantity
                    ? `${num(expense.quantity)} L${expense.rate ? ` @ ${money(expense.rate)}` : ''}` : '',
                  expense.vendor,
                  expense.billNo ? `Bill ${expense.billNo}` : '',
                ].filter(Boolean).join(' · ');
                return `<tr>
                  <td>${esc(expense.date)}</td>
                  <td>${esc(expense.vehicleRegNo || '—')}</td>
                  <td>${esc(labelFor(categories, expense.category))}</td>
                  <td>${detail ? esc(detail) : '<span class="muted">—</span>'}</td>
                  <td class="num">${expense.odometerKm == null ? '—' : num(expense.odometerKm)}</td>
                  <td class="num"><b>${money(expense.amount)}</b></td>
                  ${canManage ? `<td class="actions">
                    <button class="btn btn-sm btn-ghost" data-edit-expense="${expense.id}" title="Edit">${icon('edit')}</button>
                    <button class="btn btn-sm btn-ghost" data-delete-expense="${expense.id}" title="Remove">${icon('trash')}</button>
                  </td>` : ''}
                </tr>`;
              }).join('')}</tbody>
            </table></div>`
          : emptyState('No vehicle expenses yet', 'Add fuel, driver charges, toll, service and other running costs here.', canManage ? '<button class="btn btn-sm btn-primary" data-add-expense>Add expense</button>' : '', 'card')}
      </div>`;
  } else if (tab === 'summary') {
    content = `
      <div class="card">
        <div class="card-head"><div><h3>Vehicle summary</h3><div class="sub">Lifetime apportionment across measured trips</div></div></div>
        ${vehicleSummary.length
          ? `<div class="table-wrap"><table class="table">
              <thead><tr><th>Vehicle</th><th class="num">Trips with km</th><th class="num">Km run</th><th class="num">Expenses</th><th class="num">Cost / km</th></tr></thead>
              <tbody>${vehicleSummary.map((v) => `<tr>
                <td><b>${esc(v.regNo)}</b><div class="small muted">${esc(v.model || '')}</div></td>
                <td class="num">${v.trips}</td>
                <td class="num">${num(v.distanceKm)}</td>
                <td class="num">${money(v.expenseTotal)}</td>
                <td class="num">${v.costPerKm ? money(v.costPerKm) : '—'}</td>
              </tr>`).join('')}</tbody>
            </table></div>`
          : emptyState('No vehicles yet', 'Add a vehicle in Fleet Masters first.', '', 'car')}
      </div>`;
  } else {
    content = `
      <div class="card" style="margin-bottom:12px">
        <div class="form-section">
          <div class="detail-grid">
            <div><div class="label muted">Measured trips</div><b>${totals.trips || 0}</b></div>
            <div><div class="label muted">Total km</div><b>${num(totals.distanceKm)}</b></div>
            <div><div class="label muted">Total apportioned cost</div><b>${money(totals.totalCost)}</b></div>
            <div><div class="label muted">Overall cost / km</div><b>${totals.costPerKm ? money(totals.costPerKm) : '—'}</b></div>
          </div>
        </div>
      </div>
      <div class="alert alert-info">For each vehicle, total expenses are divided by the kilometres recorded on its completed trips. Every trip receives its share of fuel, driver charges, toll, service and other costs.</div>
      <div class="card">
        <div class="card-head"><div><h3>Trip cost by booking</h3><div class="sub">Only completed trips with both km readings are apportioned</div></div></div>
        ${rows.length
          ? `<div class="table-wrap"><table class="table">
              <thead><tr>
                <th>Booking</th><th>Vehicle</th><th>Trip</th><th class="num">km</th>
                <th class="num">Fuel</th><th class="num">Driver</th><th class="num">Toll</th>
                <th class="num">Service</th><th class="num">Other</th>
                <th class="num">Total</th><th class="num">₹/km</th>${canManage ? '<th></th>' : ''}
              </tr></thead>
              <tbody>${rows.map((row) => `<tr>
                <td><a href="#/fleet/bookings/${row.id}"><b>${esc(row.bookingNo)}</b></a><div class="small muted">${esc(row.departmentName || '—')}</div></td>
                <td>${esc(row.vehicleRegNo || '—')}</td>
                <td>${esc(row.purpose || '—')}<div class="small muted">${esc(row.driverName || '—')}</div></td>
                <td class="num">${num(row.distanceKm)}</td>
                <td class="num">${money(row.costs.FUEL)}</td>
                <td class="num">${money(row.costs.DRIVER)}</td>
                <td class="num">${money(row.costs.TOLL)}</td>
                <td class="num">${money(row.costs.SERVICE)}</td>
                <td class="num">${money(otherCost(row.costs))}</td>
                <td class="num"><b>${money(row.totalCost)}</b></td>
                <td class="num">${num(row.costPerKm)}</td>
                ${canManage ? `<td class="actions"><button class="btn btn-sm btn-ghost" data-edit-km="${row.id}" title="Edit km readings">${icon('edit')}</button></td>` : ''}
              </tr>`).join('')}</tbody>
            </table></div>`
          : emptyState('No trip costs yet', 'Complete a trip and record its starting and closing km. Then add vehicle expenses to see the cost split.', '', 'car')}
      </div>
      ${pendingTrips.length ? `
        <div class="card" style="margin-bottom:12px">
          <div class="card-head"><div><h3>Not yet apportioned — trips</h3><div class="sub">These trips have no usable km readings yet. Enter the readings to include them in the cost split.</div></div></div>
          <div class="table-wrap"><table class="table">
            <thead><tr><th>Booking</th><th>Status</th><th>Vehicle</th><th>Trip</th><th>Readings</th>${canManage ? '<th></th>' : ''}</tr></thead>
            <tbody>${pendingTrips.map((trip) => `<tr>
              <td><a href="#/fleet/bookings/${trip.id}"><b>${esc(trip.bookingNo)}</b></a><div class="small muted">${esc(trip.departmentName || '—')}</div></td>
              <td>${esc(trip.status)}</td>
              <td>${esc(trip.vehicleRegNo || '—')}</td>
              <td>${esc(trip.purpose || '—')}<div class="small muted">${esc(trip.driverName || '—')}</div></td>
              <td>${trip.startKm == null || trip.endKm == null ? 'Incomplete' : `${num(trip.startKm)} → ${num(trip.endKm)} km`}</td>
              ${canManage ? `<td class="actions"><button class="btn btn-sm btn-ghost" data-edit-pending-km="${trip.id}" title="Enter km readings">${icon('edit')}</button></td>` : ''}
            </tr>`).join('')}</tbody>
          </table></div>
        </div>` : ''}
      ${unallocated.length ? `
        <div class="card">
          <div class="card-head"><div><h3>Not yet apportioned — expenses</h3><div class="sub">No measured trips are available for these vehicles yet · ${money(totals.unallocatedAmount)}</div></div></div>
          <div class="table-wrap"><table class="table">
            <thead><tr><th>Date</th><th>Vehicle</th><th>Category</th><th class="num">Amount</th></tr></thead>
            <tbody>${unallocated.map((expense) => `<tr>
              <td>${esc(expense.date)}</td>
              <td>${esc(expense.vehicleRegNo || '—')}</td>
              <td>${esc(labelFor(categories, expense.category))}</td>
              <td class="num">${money(expense.amount)}</td>
            </tr>`).join('')}</tbody>
          </table></div>
        </div>` : ''}`;
  }

  ctx.view.innerHTML = `
    <div class="page-head">
      <div><h1>Fleet Operations</h1><div class="sub">Vehicle expenses and per-trip costs shared by kilometres used</div></div>
      <div class="page-actions"><a class="btn" href="#/fleet">${icon('arrowLeft')} Back to bookings</a></div>
    </div>
    <div class="page-actions" style="margin-bottom:12px">${tabs}</div>
    ${content}`;

  const refresh = () => renderOperations(ctx);

  /* ----------------------------- Expenses ---------------------------- */
  const openExpenseForm = (record) => {
    const today = new Date().toISOString().slice(0, 10);
    modal({
      title: `${record ? 'Edit' : 'Add'} vehicle expense`,
      size: 'wide',
      body: `<form id="fleet-expense-form"><div class="form-grid">
        ${field({
          label: 'Vehicle', name: 'vehicleId', type: 'select', required: true,
          value: record?.vehicleId || '',
          options: [{ value: '', label: '— Select vehicle —' }, ...vehicles.map((v) => ({ value: v.id, label: v.regNo }))],
        })}
        ${field({ label: 'Date', name: 'date', type: 'date', value: record?.date || today, required: true })}
        ${field({
          label: 'Category', name: 'category', type: 'select', required: true,
          value: record?.category || 'FUEL',
          options: categories.map((c) => ({ value: c.value, label: c.label })),
        })}
        ${field({ label: 'Amount (₹)', name: 'amount', type: 'number', value: record?.amount ?? '', required: true, attrs: 'min="0.01" step="0.01"' })}
        ${field({ label: 'Quantity / litres', name: 'quantity', type: 'number', value: record?.quantity ?? '', attrs: 'min="0" step="0.01"' })}
        ${field({ label: 'Rate per unit (₹)', name: 'rate', type: 'number', value: record?.rate ?? '', attrs: 'min="0" step="0.01"' })}
        ${field({ label: 'Vendor / garage / driver', name: 'vendor', value: record?.vendor || '', placeholder: 'e.g. Indian Oil, MG Road garage' })}
        ${field({ label: 'Bill / reference no.', name: 'billNo', value: record?.billNo || '' })}
        ${field({ label: 'Odometer (km)', name: 'odometerKm', type: 'number', value: record?.odometerKm ?? '', attrs: 'min="0" step="0.01"', required: record?.category === 'FUEL', hint: record?.category === 'FUEL' ? 'Required for fuel; cannot be below the last reading for this vehicle.' : '' })}
        ${field({
          label: 'Payment method', name: 'paymentMethod', type: 'select',
          value: record?.paymentMethod || 'cash',
          options: PAYMENT_METHODS,
        })}
        <div class="field" data-fuel-card-field>
          ${field({
            label: 'Fuel card', name: 'fuelCardId', type: 'select',
            value: record?.fuelCardId || '',
            options: [{ value: '', label: '— Select card —' }, ...fuelCards.map((c) => ({ value: c.id, label: `${c.provider} ···${c.cardLast4}` }))],
          })}
          <div class="hint" data-card-balance>Card balance is shown for fuel-card payments. <a href="#/fleet/fuel-cards">Manage cards</a></div>
        </div>
        ${field({ label: 'Remarks', name: 'remarks', type: 'textarea', span: true, value: record?.remarks || '', placeholder: 'Optional details' })}
      </div><div class="alert alert-danger hidden" data-err></div></form>`,
      footer: `<button class="btn" data-modal-close>Cancel</button><button class="btn btn-primary" data-save>Save expense</button>`,
      onMount(el, close) {
        const formEl = el.querySelector('#fleet-expense-form');
        const cardField = el.querySelector('[data-fuel-card-field]');
        const balanceLine = el.querySelector('[data-card-balance]');
        const paymentSel = el.querySelector('[name="paymentMethod"]');
        const cardSel = el.querySelector('[name="fuelCardId"]');
        const amountInput = el.querySelector('[name="amount"]');
        const qtyInput = el.querySelector('[name="quantity"]');
        const rateInput = el.querySelector('[name="rate"]');
        const odoInput = el.querySelector('[name="odometerKm"]');
        const catSel = el.querySelector('[name="category"]');
        const vehicleSel = el.querySelector('[name="vehicleId"]');

        const cardBalance = (id) => {
          const c = fuelCards.find((x) => String(x.id) === String(id));
          return c ? Number(c.balance) || 0 : null;
        };

        const syncCardField = () => {
          const show = paymentSel.value === 'fuel_card';
          cardField.style.display = show ? '' : 'none';
          if (balanceLine) {
            const manage = 'Card balance is shown for fuel-card payments. <a href="#/fleet/fuel-cards">Manage cards</a>';
            if (!show) { balanceLine.innerHTML = manage; return; }
            const bal = cardBalance(cardSel.value);
            if (bal == null) { balanceLine.innerHTML = `Pick a card to see its balance. ${manage}`; return; }
            const amount = Number(amountInput.value) || 0;
            const after = bal - amount;
            const warn = after < 0 ? ` <b>Would exceed balance by ${money(-after)}.</b>` : '';
            balanceLine.innerHTML = `Balance ${money(bal)} · after this payment ${money(after)}.${warn} ${manage}`;
          }
        };

        const syncOdometerRequired = () => {
          const fuel = catSel.value === 'FUEL';
          odoInput.required = fuel;
          odoInput.setAttribute('aria-required', fuel ? 'true' : 'false');
        };

        /* Fuel total = litres × rate. Manual amount is only editable for non-fuel. */
        const autoCalcFuelAmount = () => {
          if (catSel.value !== 'FUEL') return;
          const q = Number(qtyInput.value) || 0;
          const r = Number(rateInput.value) || 0;
          amountInput.value = q > 0 && r > 0 ? String(Math.round(q * r * 100) / 100) : amountInput.value;
          syncCardField();
        };

        paymentSel.addEventListener('change', syncCardField);
        cardSel.addEventListener('change', syncCardField);
        amountInput.addEventListener('input', syncCardField);
        catSel.addEventListener('change', () => { syncOdometerRequired(); syncCardField(); });
        qtyInput.addEventListener('input', autoCalcFuelAmount);
        rateInput.addEventListener('input', autoCalcFuelAmount);
        syncOdometerRequired();
        syncCardField();

        /* Odometer not below the last reading for this vehicle. */
        const lastOdometerFor = (vehicleId) => {
          let max = null;
          for (const e of expenses) {
            if (String(e.vehicleId) === String(vehicleId) && e.odometerKm != null && e.id !== record?.id) {
              max = max == null ? Number(e.odometerKm) : Math.max(max, Number(e.odometerKm));
            }
          }
          return max;
        };
        vehicleSel.addEventListener('change', syncOdometerRequired);

        el.querySelector('[data-save]').addEventListener('click', async () => {
          const err = el.querySelector('[data-err]');
          err.classList.add('hidden');
          const values = serializeForm(formEl);

          if (values.category === 'FUEL') {
            if (values.odometerKm === '' || values.odometerKm == null) {
              err.textContent = 'Odometer is required for fuel expenses.';
              err.classList.remove('hidden');
              return;
            }
            const km = Number(values.odometerKm);
            const last = lastOdometerFor(values.vehicleId);
            if (last != null && km < last) {
              err.textContent = `Odometer ${km} is below the last reading (${last}) for this vehicle.`;
              err.classList.remove('hidden');
              return;
            }
            /* Recompute total from litres × rate. */
            const q = Number(values.quantity) || 0;
            const r = Number(values.rate) || 0;
            if (q > 0 && r > 0) values.amount = String(Math.round(q * r * 100) / 100);
          }

          if (values.paymentMethod === 'fuel_card' && !values.fuelCardId) {
            err.textContent = 'Choose the fuel card used for this payment.';
            err.classList.remove('hidden');
            return;
          }

          try {
            if (record) await api.put(`/api/fleet/expenses/${record.id}`, values);
            else await api.post('/api/fleet/expenses', values);
            close();
            toast('Expense saved.');
            await refresh();
          } catch (e) {
            err.textContent = e.message;
            err.classList.remove('hidden');
          }
        });
      },
    });
  };

  ctx.view.querySelector('[data-add-expense]')?.addEventListener('click', () => openExpenseForm(null));
  ctx.view.querySelectorAll('[data-edit-expense]').forEach((button) => {
    button.addEventListener('click', () => {
      const record = expenses.find((e) => e.id === Number(button.dataset.editExpense));
      if (record) openExpenseForm(record);
    });
  });
  ctx.view.querySelectorAll('[data-delete-expense]').forEach((button) => {
    button.addEventListener('click', async () => {
      const record = expenses.find((e) => e.id === Number(button.dataset.deleteExpense));
      if (!record) return;
      const ok = await confirmDialog({
        title: 'Remove expense',
        message: `Remove ${labelFor(categories, record.category)} of ${money(record.amount)} dated ${record.date}?`,
        confirmText: 'Remove',
        danger: true,
      });
      if (!ok) return;
      try {
        await api.del(`/api/fleet/expenses/${record.id}`);
        toast('Expense removed.');
        await refresh();
      } catch (e) {
        toast(e.message || 'Could not remove the expense.', 'error');
      }
    });
  });

  /* ------------------------------- km -------------------------------- */
  const openKmForm = (row) => {
    modal({
      title: 'Edit km readings',
      subtitle: `${row.bookingNo} · ${row.vehicleRegNo}`,
      body: `<form id="fleet-km-form"><div class="form-grid">
        ${field({ label: 'Starting km', name: 'startKm', type: 'number', value: row.startKm ?? '', required: true, attrs: 'min="0" step="0.01"' })}
        ${field({ label: 'Closing km', name: 'endKm', type: 'number', value: row.endKm ?? '', required: true, attrs: 'min="0" step="0.01"' })}
      </div><div class="alert alert-danger hidden" data-err></div></form>`,
      footer: `<button class="btn" data-modal-close>Cancel</button><button class="btn btn-primary" data-save>Save readings</button>`,
      onMount(el, close) {
        el.querySelector('[data-save]').addEventListener('click', async () => {
          const err = el.querySelector('[data-err]');
          err.classList.add('hidden');
          const values = serializeForm(el.querySelector('#fleet-km-form'));
          const start = Number(values.startKm);
          const end = Number(values.endKm);
          if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
            err.textContent = 'Closing km must be a number not less than starting km.';
            err.classList.remove('hidden');
            return;
          }
          try {
            await api.patch(`/api/fleet/bookings/${row.id}`, { action: 'odometer', startKm: start, endKm: end });
            close();
            toast('Km readings saved. Costs recalculated.');
            await refresh();
          } catch (e) {
            err.textContent = e.message;
            err.classList.remove('hidden');
          }
        });
      },
    });
  };

  ctx.view.querySelectorAll('[data-edit-km]').forEach((button) => {
    button.addEventListener('click', () => {
      const row = rows.find((r) => r.id === Number(button.dataset.editKm));
      if (row) openKmForm(row);
    });
  });
  ctx.view.querySelectorAll('[data-edit-pending-km]').forEach((button) => {
    button.addEventListener('click', () => {
      const row = pendingTrips.find((r) => r.id === Number(button.dataset.editPendingKm));
      if (row) openKmForm(row);
    });
  });
}
