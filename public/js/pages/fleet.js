import { api } from '../api.js';
import { can } from '../state.js';
import { navigate, withQuery } from '../router.js';
import { chooseMapLocation } from '../osm-picker.js';
import {
  esc, icon, statusBadge, emptyState, toast, field, modal, confirmDialog, actionDialog,
  fmtDate, serializeForm, readFileAsBase64,
} from '../ui.js';

const BOOKING_STATUS = {
  PENDING: 'Pending',
  FORWARDED: 'Forwarded',
  HOLD: 'Hold',
  SENIOR_APPROVAL: 'Senior Approval',
  ASSIGNED: 'Assigned',
  STARTED: 'In progress',
  PENDING_VERIFICATION: 'Awaiting verification',
  REJECTED: 'Rejected',
  COMPLETED: 'Completed',
};

const TRAVEL_CATEGORY_OPTIONS = [
  ['OFFICIAL_DUTY', 'Official Duty'],
  ['SITE_VISIT', 'Site Visit'],
  ['AIRPORT_PICKUP_DROP', 'Airport Pickup/Drop'],
  ['PRAYER_PICKUP', 'Prayer Pickup'],
  ['VIP_MOVEMENT', 'VIP Movement'],
  ['MATERIAL_TRANSPORTATION', 'Material Transportation'],
  ['MINISTRY', 'Ministry'],
  ['GUEST', 'Guest Movement'],
  ['PASTORAL', 'Pastoral Visit'],
  ['EVENT', 'Event / Programme'],
  ['COMMUNITY_OUTREACH', 'Community Outreach'],
  ['VOLUNTEER', 'Volunteer Transport'],
  ['MISSION_TRIP', 'Mission Trip'],
  ['OTHERS', 'Others'],
];
const PRIORITY_OPTIONS = [
  ['NORMAL', 'Normal'],
  ['URGENT', 'Urgent'],
  ['EMERGENCY', 'Emergency'],
];

/* Departments, Employees and Users are common ABMDAS masters maintained in the
   People & Organization group. Fleet Masters only owns trip-specific data. */
const MASTER_MODELS = {
  vehicles: {
    label: 'Vehicles',
    singular: 'Vehicle',
    columns: ['Registration', 'Model', 'Seats', 'Unit', 'Linked asset', 'Compliance', 'Status'],
  },
  mapPoints: {
    label: 'Map Points',
    singular: 'Map Point',
    columns: ['Name', 'Address', 'Unit', 'Map link', 'Status'],
  },
};

function badge(status, forwardedAt) {
  const effective = status === 'PENDING' && forwardedAt ? 'FORWARDED' : status;
  return statusBadge(effective, BOOKING_STATUS[effective] || status);
}

function localDateTime(date) {
  const d = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return d.toISOString().slice(0, 16);
}

function defaultStart() {
  const d = new Date();
  d.setHours(d.getHours() + 1, 0, 0, 0);
  return localDateTime(d);
}

function defaultEnd() {
  const d = new Date();
  d.setHours(d.getHours() + 3, 0, 0, 0);
  return localDateTime(d);
}

/* ------------------------------ Bookings ---------------------------- */


/* Transport Manager: record a vehicle trip directly, without a prior booking
   request. Vehicle + driver assigned immediately; opening odometer auto-fetched
   (closing km of most recent completed trip) and editable with a recorded reason.

   Save & New keeps the operator in the Direct Trip module: it saves the current
   trip and immediately opens a fresh form, retaining only the repetitive header
   fields (vehicle, driver, journey date/time, pickup and passenger count).
   Save & Close saves and returns to the booking list. */
const DIRECT_TRIP_DEFAULTS_KEY = 'abmdas.fleet.directTripDefaults';

function readDirectTripDefaults() {
  try {
    const raw = sessionStorage.getItem(DIRECT_TRIP_DEFAULTS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function rememberDirectTripDefaults(values) {
  try {
    sessionStorage.setItem(DIRECT_TRIP_DEFAULTS_KEY, JSON.stringify(values));
  } catch {
    /* Session storage is optional; the form still works without it. */
  }
}

function openDirectTrip(ctx, meta, options = {}) {
  const vehicles = (meta.vehicles || []).filter((v) => v.active !== false);
  const drivers = meta.drivers || [];
  const retained = { ...readDirectTripDefaults(), ...(options.retain || {}) };
  const today = new Date(new Date().getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const selected = (value, fallback = '') => (value == null || value === '' ? fallback : value);
  const vehicleValue = selected(retained.vehicleId);
  const driverValue = selected(retained.driverId);
  const journeyDate = selected(retained.journeyDate, today);
  const startTime = selected(retained.startTime, '09:00');
  const pickupName = selected(retained.pickupName);
  const passengers = selected(retained.passengers, '1');

  modal({
    title: 'Direct trip',
    subtitle: 'Create and record a trip without a prior vehicle booking request. Use Save & New to continue with the next trip.',
    size: 'lg',
    body: `<div class="form-grid">
        <div class="field"><label>Vehicle<span class="req">*</span></label>
          <select class="select" name="vehicleId" data-f="vehicleId" required>
            <option value="">— Select vehicle —</option>
            ${vehicles.map((v) => `<option value="${v.id}" ${String(v.id) === String(vehicleValue) ? 'selected' : ''}>${esc(v.regNo || v.reg_no)} ${esc(v.model || '')}</option>`).join('')}
          </select></div>
        <div class="field"><label>Driver<span class="req">*</span></label>
          <select class="select" name="driverId" data-f="driverId" required>
            <option value="">— Select driver —</option>
            ${drivers.map((d) => `<option value="${d.id}" ${String(d.id) === String(driverValue) ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}
          </select></div>
        <div class="field span-2"><label>Purpose<span class="req">*</span></label><input class="input" data-f="purpose" required placeholder="Purpose of the trip" /></div>
        <div class="field span-2"><label>Destination<span class="req">*</span></label><input class="input" data-f="destination" required placeholder="Destination" /></div>
        <div class="field"><label>Journey date<span class="req">*</span></label><input class="input" type="date" data-f="journeyDate" value="${esc(journeyDate)}" required /></div>
        <div class="field"><label>Start time<span class="req">*</span></label><input class="input" type="time" data-f="startTime" value="${esc(startTime)}" required /></div>
        <div class="field"><label>End date</label><input class="input" type="date" data-f="endDate" value="${esc(today)}" /></div>
        <div class="field"><label>End time</label><input class="input" type="time" data-f="endTime" /></div>
        <div class="field"><label>Pickup</label><input class="input" data-f="pickupName" value="${esc(pickupName)}" placeholder="Pickup location" /></div>
        <div class="field"><label>Persons</label><input class="input" type="number" min="1" data-f="passengers" value="${esc(passengers)}" /></div>
        <div class="field"><label>Opening odometer (km)</label>
          <input class="input" type="number" min="0" step="0.1" data-f="startKm" data-opening placeholder="Auto from last completed trip" />
          <div class="small muted" data-opening-hint>Auto-populated from closing km of the vehicle's most recent completed trip.</div></div>
        <div class="field"><label>Closing odometer (km)</label><input class="input" type="number" min="0" step="0.1" data-f="endKm" data-closing /></div>
        <div class="field span-2"><label class="row" style="gap:8px;align-items:center">
            <input type="checkbox" data-close-trip /> Create and close the trip on this form (Transport Manager, not driver)
          </label></div>
        <div class="field span-2" data-close-reason hidden><label>Closing remarks</label><input class="input" data-f="closureRemarks" placeholder="Closing remarks / verification note" /></div>
        <div class="field span-2" data-reason-wrap hidden><label>Reason for modifying opening odometer<span class="req">*</span></label>
          <input class="input" data-f="startKmOverrideReason" placeholder="Reason for modifying the automatically fetched opening reading" /></div>
        <div class="field span-2"><label>Remarks</label><input class="input" data-f="remarks" /></div>
      </div>`,
    footer: `<button class="btn" data-modal-close>Cancel</button>
      <button class="btn" data-save-close>Save &amp; Close</button>
      <button class="btn btn-primary" data-save-new>Save &amp; New</button>`,
    onMount(el, close) {
      const vehicleSelect = el.querySelector('[data-f="vehicleId"]');
      const opening = el.querySelector('[data-opening]');
      const hint = el.querySelector('[data-opening-hint]');
      const reasonWrap = el.querySelector('[data-reason-wrap]');
      let autoKm = null;

      async function refreshOpening() {
        const vehicleId = vehicleSelect.value;
        autoKm = null;
        if (vehicleId) {
          try {
            const s = await api.get(`/api/fleet/odometer-suggestion?vehicleId=${vehicleId}`);
            autoKm = s.autoOpeningKm == null ? null : Number(s.autoOpeningKm);
          } catch { autoKm = null; }
        }
        opening.value = autoKm == null ? '' : String(autoKm);
        opening.dataset.auto = autoKm == null ? '' : String(autoKm);
        hint.textContent = autoKm == null
          ? 'No completed trip found; enter opening reading manually.'
          : `Auto-populated from closing km ${autoKm} of most recent completed trip. Editing requires a reason.`;
        syncReason();
      }
      function syncReason() {
        const val = opening.value === '' ? null : Number(opening.value);
        const modified = autoKm != null && val != null && Number(val) !== Number(autoKm);
        reasonWrap.toggleAttribute('hidden', !modified);
      }
      vehicleSelect.addEventListener('change', refreshOpening);
      opening.addEventListener('input', syncReason);
      if (vehicleSelect.value) refreshOpening();

      /* Continuous entry: land the cursor on the first field the operator still
         has to fill for the next trip. */
      const firstEmpty = el.querySelector('[data-f="purpose"]');
      (vehicleSelect.value && el.querySelector('[data-f="driverId"]').value ? firstEmpty : vehicleSelect)?.focus();

      let saving = false;
      async function submit(mode) {
        if (saving) return;
        const body = {};
        el.querySelectorAll('[data-f]').forEach((i) => { const v = i.value.trim(); if (v !== '') body[i.dataset.f] = v; });
        if (!body.vehicleId || !body.driverId) { toast('Select a vehicle and driver.', 'error'); return; }
        if (!body.purpose) { toast('Purpose is required.', 'error'); return; }
        if (!body.destination) { toast('Destination is required.', 'error'); return; }
        const modified = autoKm != null && body.startKm != null && Number(body.startKm) !== Number(autoKm);
        if (modified && !body.startKmOverrideReason) { toast('Reason is required to modify the opening odometer reading.', 'error'); return; }
        /* Create and close the trip on the same form. */
        const closeTrip = el.querySelector('[data-close-trip]')?.checked;
        if (closeTrip) {
          if (body.endKm == null) { toast('A closing odometer reading is required to close the trip.', 'error'); return; }
          body.closeTrip = true;
        }

        const nextDefaults = {
          vehicleId: body.vehicleId,
          driverId: body.driverId,
          journeyDate: body.journeyDate || journeyDate,
          startTime: body.startTime || startTime,
          pickupName: body.pickupName || '',
          passengers: body.passengers || passengers,
        };

        saving = true;
        const buttons = el.querySelectorAll('[data-save-new], [data-save-close]');
        buttons.forEach((b) => { b.disabled = true; });
        const label = 'Saving…';
        const active = el.querySelector(mode === 'new' ? '[data-save-new]' : '[data-save-close]');
        if (active) active.textContent = label;
        try {
          const res = await api.post('/api/fleet/trips', body);
          rememberDirectTripDefaults(nextDefaults);
          close();
          toast(res.closed ? `Direct trip ${res.bookingNo} created and closed.` : `Direct trip ${res.bookingNo} created.`);

          /* Keep the list behind the dialog current, so Cancel after Save & New
             also returns to an up-to-date booking page. */
          options.onSaved?.();

          if (mode === 'new') {
            /* Stay in the Direct Trip module and open a clean form for the next trip. */
            openDirectTrip(ctx, meta, { retain: nextDefaults, onSaved: options.onSaved });
          }
        } catch (err) {
          saving = false;
          buttons.forEach((b) => { b.disabled = false; });
          if (active) active.textContent = mode === 'new' ? 'Save & New' : 'Save & Close';
          toast(err.message || 'Could not create the trip.', 'error');
        }
      }

      el.querySelector('[data-save-new]').addEventListener('click', () => submit('new'));
      el.querySelector('[data-save-close]').addEventListener('click', () => submit('close'));
      const closeTripCheck = el.querySelector('[data-close-trip]');
      closeTripCheck?.addEventListener('change', () => {
        el.querySelector('[data-close-reason]')?.toggleAttribute('hidden', !closeTripCheck.checked);
      });
    },
  });
}

export async function renderBookings(ctx) {
  ctx.view.innerHTML = '<div class="empty">Loading vehicle bookings…</div>';
  const [meta, res] = await Promise.all([
    api.get('/api/fleet/meta'),
    api.get('/api/fleet/bookings'),
  ]);
  const bookings = res.bookings || [];
  const p = meta.permissions || {};
  const driverView = !p.manageBookings && !p.seniorApprove && !!meta.viewer?.employeeId;

  ctx.view.innerHTML = `
    <div class="page-head">
      <div><h1>Vehicle Bookings</h1><div class="sub">${driverView ? 'Trips where you are the allotted driver' : 'Request, assign and track fleet trips for NLAGC departments'}</div></div>
      <div class="page-actions">
        <a class="btn" href="#/fleet/masters">${icon('gear')} Fleet Masters</a>
        ${p.create ? `<a class="btn btn-primary" href="#/fleet/bookings/new">${icon('plus')} New Booking</a>` : ''}
        ${p.manageBookings ? `<button class="btn" type="button" data-direct-trip>${icon('send')} Direct trip</button>` : ''}
      </div>
    </div>
    <div class="card">
      ${bookings.length
        ? `<div class="table-wrap"><table class="table">
            <thead><tr><th>Trip request</th><th>Requester</th><th>Route</th><th>Trip start</th><th>Persons</th><th>Allotment</th><th>Status</th><th></th></tr></thead>
            <tbody>${bookings.map((b) => `<tr>
              <td><a href="#/fleet/bookings/${b.id}"><b>${esc(b.bookingNo)}</b></a><div class="small muted">${esc(b.departmentName || '—')}</div></td>
              <td>${esc(b.requesterName || '—')}</td>
              <td>${esc(b.pickupName)} → ${esc(b.dropName)}<div class="small muted">${esc(b.travelCategoryLabel || b.travelCategory || '')}${b.priority && b.priority !== 'NORMAL' ? ` · ${esc(b.priorityLabel || b.priority)}` : ''}</div><div class="small muted">${esc(b.purpose)}</div></td>
              <td>${esc(fmtDate(b.startAt, true))}</td>
              <td>${b.passengers}</td>
              <td>${b.vehicleRegNo
                ? `${esc(b.vehicleRegNo)}<div class="small muted">${esc(meta.viewer?.employeeId && b.driverId === meta.viewer.employeeId ? `You · ${b.driverName}` : (b.driverName || '—'))}</div>`
                : '—'}</td>
              <td>${badge(b.status, b.forwardedAt)}${meta.viewer?.employeeId && b.driverId === meta.viewer.employeeId ? '<div class="small">Assigned to you</div>' : ''}</td>
              <td class="actions"><a class="btn btn-sm btn-ghost" href="#/fleet/bookings/${b.id}" title="View booking">${icon('eye')}</a></td>
            </tr>`).join('')}</tbody>
          </table></div>`
        : emptyState(
            'No vehicle bookings yet',
            'Booking requests raised through Fleet Desk will appear here.',
            p.create ? '<a class="btn btn-sm btn-primary" href="#/fleet/bookings/new">New Booking</a>' : '',
            'car'
          )}
    </div>`;
  ctx.view.querySelector('[data-direct-trip]')?.addEventListener('click', () => openDirectTrip(ctx, meta, { onSaved: () => renderBookings(ctx) }));
}

export async function renderBookingForm(ctx) {
  const meta = await api.get('/api/fleet/meta');
  const departments = meta.departments || [];
  const mapPoints = meta.mapPoints || [];
  const picked = { pickup: null, drop: null };

  const savedPointField = (kind, label) => `
    ${field({
      label, name: `${kind}PointId`, type: 'select', value: '',
      options: [
        { value: '', label: '— Type address / search map —' },
        ...mapPoints.map((point) => ({ value: point.id, label: point.name })),
      ],
      hint: 'Optional. Saved points are maintained in Fleet Masters → Map Points.',
    })}`;

  const addressField = (kind, label, placeholder) => `
    <div class="field span-2">
      <label>${label} <span class="req">*</span></label>
      <div class="location-picker">
        <input class="input" name="${kind}Address" value="" required placeholder="${esc(placeholder)}" />
        <div class="location-actions">
          <button type="button" class="btn btn-sm" data-search-map="${kind}" title="Search and select the place on an OpenStreetMap map">${icon('search')} Search on map</button>
          <button type="button" class="btn btn-sm" data-open-map="${kind}" title="Open this address in Google Maps">${icon('external')} Open in Google Maps</button>
        </div>
      </div>
      <input type="hidden" name="${kind}Name" value="" />
      <input type="hidden" name="${kind}Id" value="" />
      <input type="hidden" name="${kind}Lat" value="" />
      <input type="hidden" name="${kind}Lng" value="" />
      <input type="hidden" name="${kind}MapsUrl" value="" />
      <div class="hint">Type the address, choose a saved map point, or use <b>Search on map</b> to pick it from OpenStreetMap. Coordinates are optional for typed addresses.</div>
    </div>`;

  const initialStart = defaultStart();
  const journeyDefault = initialStart.slice(0, 10);
  const timeDefault = initialStart.slice(11, 16);
  const departmentDefault = meta.viewer?.departmentId
    || departments.find((d) => d.name === meta.viewer?.department)?.id
    || '';
  const categories = meta.travelCategories
    ? meta.travelCategories.map((item) => ({ value: item.value, label: item.label }))
    : TRAVEL_CATEGORY_OPTIONS.map(([value, label]) => ({ value, label }));
  const priorities = meta.priorities
    ? meta.priorities.map((item) => ({ value: item.value, label: item.label }))
    : PRIORITY_OPTIONS.map(([value, label]) => ({ value, label }));

  ctx.view.innerHTML = `
    <div class="page-head">
      <div><h1>New Vehicle Booking</h1><div class="sub">Request transport for an official trip</div></div>
      <div class="page-actions"><a class="btn" href="#/fleet">${icon('arrowLeft')} Back to bookings</a></div>
    </div>
    <div class="card" style="max-width:820px">
      <form id="fleet-booking-form" class="form-section">
        <div class="form-grid">
          ${field({ label: 'Employee name', name: 'employeeNameDisplay', value: meta.viewer?.name || '', attrs: 'readonly' })}
          ${field({ label: 'Employee ID', name: 'employeeCodeDisplay', value: meta.viewer?.employeeCode || '', attrs: 'readonly' })}
          ${field({ label: 'Department', name: 'departmentId', type: 'select', value: departmentDefault, options: [{ value: '', label: '— Optional —' }, ...departments.filter((d) => d.active).map((d) => ({ value: d.id, label: d.name }))] })}
          ${field({ label: 'Mobile', name: 'mobileDisplay', value: meta.viewer?.mobile || '', attrs: 'readonly' })}
          ${field({ label: 'Number of persons', name: 'passengers', type: 'number', value: 1, required: true, attrs: 'min="1" max="60"' })}
          ${field({ label: 'Travel category', name: 'travelCategory', type: 'select', value: 'OFFICIAL_DUTY', options: categories, required: true })}
          ${field({ label: 'Journey date', name: 'journeyDate', type: 'date', value: journeyDefault, required: true })}
          ${field({ label: 'Start time', name: 'startTime', type: 'time', value: timeDefault, required: true })}
          ${field({ label: 'Expected return date & time', name: 'expectedReturnAt', type: 'datetime-local', value: defaultEnd(), required: true })}
          ${field({ label: 'Priority', name: 'priority', type: 'select', value: 'NORMAL', options: priorities, required: true })}
          <div class="field">
            <label>Return required</label>
            <label class="check-line"><input type="checkbox" name="returnRequired" /> Yes, a return trip is required</label>
          </div>
          <div class="field">
            <label>Senior approval</label>
            <label class="check-line"><input type="checkbox" name="seniorApprovalRequired" /> Forward for senior management approval</label>
            <div class="hint">Automatic for VIP Movement and Emergency trips.</div>
          </div>
          ${field({ label: 'Senior approval reason', name: 'seniorApprovalReason', type: 'select', span: true, options: [
            { value: '', label: '— Not applicable —' },
            { value: 'Long distance / outstation', label: 'Long distance / outstation' },
            { value: 'Cost limit', label: 'Cost limit' },
            { value: 'Custom scenario', label: 'Custom scenario' },
          ] })}
          ${savedPointField('pickup', 'Saved pickup point')}
          ${savedPointField('drop', 'Saved drop point')}
          ${addressField('pickup', 'Pickup address', 'e.g. NLAGC Main Gate, Bengaluru')}
          ${addressField('drop', 'Drop address', 'e.g. Kempegowda International Airport, Bengaluru')}
          ${field({ label: 'Purpose', name: 'purpose', type: 'textarea', required: true, span: true, placeholder: 'Reason for the trip' })}
          ${field({ label: 'Special remarks', name: 'specialRemarks', type: 'textarea', span: true, placeholder: 'Passenger needs, luggage, instructions for the driver, etc.' })}
          <input type="hidden" name="startAt" value="${esc(initialStart)}" />
          <input type="hidden" name="endAt" value="${esc(defaultEnd())}" />
        </div>
        <div class="alert alert-danger hidden" data-err></div>
        <div class="form-actions"><button class="btn btn-primary" type="submit">${icon('send')} Submit request</button></div>
      </form>
    </div>`;

  const form = ctx.view.querySelector('#fleet-booking-form');
  if (!form) return;

  const fillFromPoint = (kind, point) => {
    picked[kind] = {
      name: point.name, address: point.address || point.name,
      lat: point.lat, lng: point.lng, mapsUrl: point.mapsUrl || '',
    };
    form.querySelector(`[name="${kind}Address"]`).value = picked[kind].address;
    form.querySelector(`[name="${kind}Name"]`).value = point.name;
    form.querySelector(`[name="${kind}Id"]`).value = point.id;
    form.querySelector(`[name="${kind}Lat"]`).value = point.lat == null ? '' : point.lat;
    form.querySelector(`[name="${kind}Lng"]`).value = point.lng == null ? '' : point.lng;
    form.querySelector(`[name="${kind}MapsUrl"]`).value = picked[kind].mapsUrl;
  };

  ['pickup', 'drop'].forEach((kind) => {
    form.querySelector(`[name="${kind}PointId"]`)?.addEventListener('change', (event) => {
      const point = mapPoints.find((item) => String(item.id) === String(event.target.value));
      if (!point) {
        form.querySelector(`[name="${kind}Id"]`).value = '';
        return;
      }
      fillFromPoint(kind, point);
    });
  });

  form.querySelectorAll('[data-search-map]').forEach((button) => {
    button.addEventListener('click', async () => {
      const kind = button.dataset.searchMap;
      const value = await chooseMapLocation({
        title: kind === 'pickup' ? 'Search pickup location' : 'Search drop location',
        initial: picked[kind],
      });
      if (!value) return;
      picked[kind] = value;
      form.querySelector(`[name="${kind}PointId"]`).value = '';
      form.querySelector(`[name="${kind}Address"]`).value = value.address;
      form.querySelector(`[name="${kind}Name"]`).value = value.name;
      form.querySelector(`[name="${kind}Id"]`).value = '';
      form.querySelector(`[name="${kind}Lat"]`).value = value.lat;
      form.querySelector(`[name="${kind}Lng"]`).value = value.lng;
      form.querySelector(`[name="${kind}MapsUrl"]`).value = value.mapsUrl;
    });
  });

  form.querySelectorAll('[data-open-map]').forEach((button) => {
    button.addEventListener('click', () => {
      const kind = button.dataset.openMap;
      const address = form.querySelector(`[name="${kind}Address"]`).value.trim();
      if (!address) {
        toast('Enter the address first.', 'error');
        return;
      }
      const url = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
      window.open(url, '_blank', 'noopener,noreferrer');
    });
  });

  /* Editing a typed address after a map selection invalidates its coordinates. */
  form.querySelectorAll('input[name$="Address"]').forEach((input) => {
    input.addEventListener('input', () => {
      const kind = input.name.replace('Address', '');
      if (picked[kind] && input.value.trim() !== picked[kind].address) {
        picked[kind] = null;
        form.querySelector(`[name="${kind}PointId"]`).value = '';
        ['Id', 'Name', 'Lat', 'Lng', 'MapsUrl'].forEach((suffix) => {
          form.querySelector(`[name="${kind}${suffix}"]`).value = '';
        });
      }
    });
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = ctx.view.querySelector('[data-err]');
    err.classList.add('hidden');
    const data = serializeForm(form);
    data.passengers = Number(data.passengers) || 0;
    data.startAt = `${data.journeyDate}T${data.startTime}`;
    data.endAt = data.expectedReturnAt;
    data.pickupName = data.pickupName || data.pickupAddress.trim();
    data.dropName = data.dropName || data.dropAddress.trim();
    if (!data.pickupName || !data.dropName) {
      err.textContent = 'Enter both pickup and drop addresses.';
      err.classList.remove('hidden');
      return;
    }
    try {
      const res = await api.post('/api/fleet/bookings', data);
      toast(res.requiresSeniorApproval
        ? `Booking ${res.bookingNo} sent for senior management approval.`
        : `Booking ${res.bookingNo} submitted.`);
      navigate(`/fleet/bookings/${res.id}`);
    } catch (e2) {
      err.textContent = e2.message;
      err.classList.remove('hidden');
    }
  });
}

export async function renderBookingDetail(ctx, options = {}) {
  const id = Number(options.id);
  ctx.view.innerHTML = '<div class="empty">Loading booking…</div>';
  const [res, meta] = await Promise.all([
    api.get(`/api/fleet/bookings/${id}`),
    api.get('/api/fleet/meta'),
  ]);
  const b = res.booking;
  const p = meta.permissions || {};
  const canManage = !!p.manageBookings;
  const canSeniorApprove = !!p.seniorApprove;
  const isRequester = b.requesterId === meta.viewer?.id;
  const isAssignedToMe = !!meta.viewer?.employeeId && b.driverId === meta.viewer.employeeId;
  let availability = null;
  if (canManage && b.status === 'PENDING') {
    availability = (await api.get(`/api/fleet/bookings/${id}/availability`)).availability;
  }

  const routeLink = (() => {
    const point = (value, name) => (value && value.lat != null && value.lng != null
      ? `${value.lat},${value.lng}` : encodeURIComponent(name || ''));
    const origin = point(b.pickup, b.pickupAddress || b.pickupName);
    const destination = point(b.drop, b.dropAddress || b.dropName);
    return `https://www.google.com/maps/dir/?api=1&origin=${origin}&destination=${destination}`;
  })();

  const refresh = () => renderBookingDetail(ctx, { id });
  const act = async (action, body, message) => {
    try {
      await api.patch(`/api/fleet/bookings/${id}`, { action, ...(body || {}) });
      toast(message);
      await refresh();
    } catch (err) {
      toast(err.message || 'Action failed.', 'error');
    }
  };
  const seniorAct = async (action, remarks, message) => {
    try {
      await api.patch(`/api/fleet/bookings/${id}/senior`, { action, remarks });
      toast(message);
      await refresh();
    } catch (err) {
      toast(err.message || 'Action failed.', 'error');
    }
  };

  const isTripActor = canManage || isAssignedToMe;
  const tripChecklist = meta.tripChecklist || [];
  const updateTypes = meta.tripUpdateTypes || [];
  const opAct = async (path, body, message) => {
    try {
      await api.post(path, body);
      toast(message);
      await refresh();
    } catch (err) {
      toast(err.message || 'Action failed.', 'error');
    }
  };
  const uploadSelfie = async (form) => {
    const input = form?.querySelector('[data-selfie]');
    const file = input?.files?.[0];
    if (!file) return '';
    const image = await readFileAsBase64(file);
    if (image.size > 5 * 1024 * 1024) throw new Error('Selfie must be 5 MB or smaller.');
    const uploaded = await api.post('/api/fleet/photos', {
      fileName: image.name,
      mimeType: image.mime,
      data: image.data,
      category: 'SELFIE',
    });
    return uploaded.url;
  };
  const gpsFields = (latName = 'gpsLat', lngName = 'gpsLng') => `
    ${field({ label: 'Latitude', name: latName, type: 'number', attrs: 'step="any"', placeholder: 'Optional' })}
    ${field({ label: 'Longitude', name: lngName, type: 'number', attrs: 'step="any"', placeholder: 'Optional' })}
    <div class="field span-2">
      <button type="button" class="btn btn-sm" data-current-gps data-lat="${latName}" data-lng="${lngName}">${icon('car')} Use current location</button>
      <div class="hint">GPS is optional. Both latitude and longitude must be supplied together.</div>
    </div>`;
  const selfieField = () => `
    <div class="field span-2">
      <label>Driver selfie <span class="muted">(optional)</span></label>
      <input class="input" type="file" accept="image/jpeg,image/png,image/webp" data-selfie />
      <div class="hint">JPEG, PNG or WebP, up to 5 MB.</div>
    </div>`;

  const checklistHtml = (b.startChecklist || []).length
    ? `<div class="help-block"><b>Trip-start checklist</b><ul class="check-list">${b.startChecklist.map((item) => `<li>${esc(item)}</li>`).join('')}</ul>
         Fuel: ${esc(b.startFuelLevel || '—')} · Condition: ${esc(b.startCondition || '—')}
         ${b.startSelfieUrl ? ` · <a href="${esc(b.startSelfieUrl)}" target="_blank" rel="noopener noreferrer">Selfie</a>` : ''}</div>`
    : '';
  const updateHtml = (res.updates || []).length
    ? `<div class="timeline">${res.updates.map((u) => `
        <div class="timeline-item">
          <div class="small muted">${esc(fmtDate(u.createdAt, true))} · ${esc(u.createdByName || 'Driver')}</div>
          <b>${esc(u.type.replace(/_/g, ' '))}</b>${u.locationName ? ` · ${esc(u.locationName)}` : ''}
          ${u.passengers != null ? ` · ${u.passengers} passenger(s)` : ''}
          ${u.remarks ? `<div>${esc(u.remarks)}</div>` : ''}
        </div>`).join('')}</div>`
    : emptyState('No trip updates yet', 'Progress and prayer-pickup updates will appear here.', '', 'message');
  const issueAccidentLinks = `
    <div class="form-actions">
      <a class="btn btn-sm" href="#/fleet/issues?tripId=${b.id}">${icon('alert')} Report vehicle issue</a>
      <a class="btn btn-sm btn-danger" href="#/fleet/accidents?tripId=${b.id}">${icon('alert')} Report accident</a>
    </div>`;

  ctx.view.innerHTML = `
    <div class="page-head">
      <div><h1>${esc(b.bookingNo)} ${badge(b.status, b.forwardedAt)}</h1>
        <div class="sub">Requested by ${esc(b.requesterName || '—')} · ${esc(b.departmentName || 'No department')}</div></div>
      <div class="page-actions">
        <a class="btn" href="#/fleet">${icon('arrowLeft')} Back to bookings</a>
        <a class="btn" href="#/documents?entityType=fleet_booking&amp;entityId=${b.id}">${icon('file')} Documents</a>
      </div>
    </div>

    ${b.status === 'PENDING' && b.forwardedAt ? `<div class="alert alert-info">Forwarded to the Transport Department head/incharge on ${esc(fmtDate(b.forwardedAt, true))} for vehicle and driver allotment.</div>` : ''}
    ${b.status === 'SENIOR_APPROVAL' ? `<div class="alert alert-info">Awaiting senior management approval${b.seniorApprovalReason ? `: ${esc(b.seniorApprovalReason)}` : ''}.</div>` : ''}
    ${b.status === 'HOLD' ? `<div class="alert alert-danger">${b.seniorReturned ? 'Returned by senior management' : 'Held by Transport'} for clarification: ${esc(b.holdReason || '—')}${isRequester && !canManage ? `<br />Resubmit the request${b.seniorReturned ? ' for senior review' : ' to Transport'} after adding the clarification.` : ''}</div>` : ''}
    ${b.transportApprovedAt ? `<div class="alert alert-success">Approved by Transport on ${esc(fmtDate(b.transportApprovedAt, true))}.</div>` : ''}
    ${b.seniorApprovedAt ? `<div class="alert alert-success">Approved by senior management on ${esc(fmtDate(b.seniorApprovedAt, true))}.${b.seniorDecisionRemarks ? ` ${esc(b.seniorDecisionRemarks)}` : ''}</div>` : ''}
    ${isAssignedToMe && b.status !== 'REJECTED' ? `<div class="alert alert-success">This trip is allotted to you. Vehicle ${esc(b.vehicleRegNo || '—')} · ${esc(fmtDate(b.startAt, true))}. The full trip details are shown below.</div>` : ''}
    ${b.status === 'STARTED' ? `<div class="alert alert-info">Trip in progress since ${esc(fmtDate(b.startedAt, true))}. Prayer pickups recorded: <b>${b.prayerPickupCount || 0}</b>.</div>` : ''}
    ${b.status === 'PENDING_VERIFICATION' ? `<div class="alert alert-info">Driver closed this trip at ${esc(b.endKm ?? '—')} km on ${esc(fmtDate(b.closedAt, true))}. Transport verification is required.</div>` : ''}
    ${b.status === 'COMPLETED' && b.verifiedAt ? `<div class="alert alert-success">Closure verified by Transport on ${esc(fmtDate(b.verifiedAt, true))}${b.verificationRemarks ? `: ${esc(b.verificationRemarks)}` : ''}.</div>` : ''}

    <div class="two-col">
      <div>
        <div class="card">
          <div class="card-head"><div><h3>Trip details</h3></div></div>
          <div class="form-section">
            <div class="detail-grid">
              <div><div class="label muted">Employee</div><div>${esc(b.requesterName || '—')}${b.employeeId ? ` · ${esc(b.employeeId)}` : ''}</div>${b.mobile ? `<div class="small muted">${esc(b.mobile)}</div>` : ''}</div>
              <div><div class="label muted">Travel category</div><div>${esc(b.travelCategoryLabel || b.travelCategory || '—')}</div></div>
              <div><div class="label muted">Pickup</div><div>${esc(b.pickupName || '—')}</div>${b.pickupAddress ? `<div class="small muted">${esc(b.pickupAddress)}</div>` : ''}</div>
              <div><div class="label muted">Drop</div><div>${esc(b.dropName || '—')}</div>${b.dropAddress ? `<div class="small muted">${esc(b.dropAddress)}</div>` : ''}</div>
              <div><div class="label muted">Journey date &amp; start</div><div>${esc(b.journeyDate || (b.startAt ? b.startAt.slice(0, 10) : '—'))}${b.startTime ? ` · ${esc(b.startTime)}` : ''}</div></div>
              <div><div class="label muted">Expected return</div><div>${esc(b.expectedReturnAt ? fmtDate(b.expectedReturnAt, true) : (b.endAt ? fmtDate(b.endAt, true) : '—'))}</div><div class="small muted">${b.returnRequired ? 'Return trip required' : 'No return trip'}</div></div>
              <div><div class="label muted">Persons</div><div>${b.passengers}</div></div>
              <div><div class="label muted">Priority</div><div>${esc(b.priorityLabel || b.priority || '—')}</div></div>
              <div><div class="label muted">Purpose</div><div>${esc(b.purpose || '—')}</div></div>
              ${b.specialRemarks ? `<div><div class="label muted">Special remarks</div><div>${esc(b.specialRemarks)}</div></div>` : ''}
              ${b.seniorApprovalReason ? `<div><div class="label muted">Senior approval reason</div><div>${esc(b.seniorApprovalReason)}</div></div>` : ''}
            </div>
            <a class="btn btn-sm" href="${esc(routeLink)}" target="_blank" rel="noopener noreferrer">${icon('external')} View route on Google Maps</a>
          </div>
        </div>

        ${['ASSIGNED', 'STARTED', 'PENDING_VERIFICATION', 'COMPLETED'].includes(b.status) ? `
        <div class="card">
          <div class="card-head"><div><h3>${isAssignedToMe ? 'Your assigned trip' : 'Assignment'}</h3></div></div>
          <div class="form-section">
            <div class="detail-grid">
              <div><div class="label muted">Vehicle</div><div>${esc(b.vehicleRegNo ? `${b.vehicleRegNo} · ${b.vehicleModel}` : '—')}</div></div>
              <div><div class="label muted">Driver</div><div>${esc(b.driverName || '—')}</div></div>
              <div><div class="label muted">Assigned at</div><div>${esc(b.assignedAt ? fmtDate(b.assignedAt, true) : '—')}</div></div>
              <div><div class="label muted">Completed at</div><div>${esc(b.completedAt ? fmtDate(b.completedAt, true) : '—')}</div></div>
              <div><div class="label muted">Odometer</div><div>${b.startKm == null && b.endKm == null ? '—' : `${esc(b.startKm ?? '—')} → ${esc(b.endKm ?? '—')} km`}</div></div>
              <div><div class="label muted">Distance</div><div>${b.distanceKm == null ? '—' : `${Number(b.distanceKm).toLocaleString('en-IN', { maximumFractionDigits: 2 })} km`}</div></div>
            </div>
            ${checklistHtml}
            ${b.closureRemarks ? `<div class="help-block"><b>Closure remarks:</b> ${esc(b.closureRemarks)}</div>` : ''}
            ${b.remarks ? `<div class="help-block">${esc(b.remarks)}</div>` : ''}
          </div>
        </div>` : ''}
      </div>

      <div>
        ${canSeniorApprove && b.status === 'SENIOR_APPROVAL' ? `
        <div class="card">
          <div class="card-head"><div><h3>Senior management approval</h3><div class="sub">Review the request and record a decision</div></div></div>
          <div class="form-section">
            ${b.seniorApprovalReason ? `<div class="alert alert-info">Reason: ${esc(b.seniorApprovalReason)}</div>` : ''}
            <div class="form-actions">
              <button class="btn btn-primary" type="button" data-senior="approve">${icon('check')} Approve</button>
              <button class="btn btn-danger" type="button" data-senior="reject">${icon('x')} Reject</button>
              <button class="btn" type="button" data-senior="return">${icon('undo')} Return for clarification</button>
            </div>
          </div>
        </div>` : ''}

        ${b.status === 'HOLD' && (canManage || isRequester) ? `
        <div class="card">
          <div class="card-head"><div><h3>Resubmit request</h3></div></div>
          <div class="form-section">
            <button class="btn btn-primary" type="button" data-resubmit>${icon('send')} Resubmit ${b.seniorReturned ? 'for senior review' : 'to Transport'}</button>
          </div>
        </div>` : ''}

        ${canManage && b.status === 'PENDING' ? `
        <div class="card">
          <div class="card-head"><div><h3>Transport approval</h3><div class="sub">Approve, hold or forward before allotment</div></div></div>
          <div class="form-section">
            <div class="form-actions">
              <button class="btn btn-primary" type="button" data-transport="approve" ${b.transportApprovedAt ? 'disabled' : ''}>${icon('check')} ${b.transportApprovedAt ? 'Approved' : 'Approve'}</button>
              <button class="btn" type="button" data-transport="hold">${icon('clock')} Hold for clarification</button>
              <button class="btn" type="button" data-transport="forward">${icon('send')} Forward to senior management</button>
            </div>
          </div>
        </div>` : ''}

        ${canManage && b.status === 'PENDING' ? `
        <div class="card">
          <div class="card-head"><div><h3>Assign vehicle & driver</h3><div class="sub">Only resources free for this time slot are listed</div></div></div>
          <div class="form-section">
            ${availability && !availability.vehicles.length || availability && !availability.drivers.length
              ? '<div class="alert alert-danger">No free vehicle or driver is available for this time slot. Adjust the trip time, add a vehicle in Fleet Masters, or mark an employee as a driver in their Employee record.</div>' : ''}
            <form id="fleet-assign-form" class="form-grid">
              ${field({
                label: 'Vehicle', name: 'vehicleId', type: 'select', required: true,
                options: [
                  { value: '', label: '— Select vehicle —' },
                  ...(availability ? availability.vehicles.map((v) => ({ value: v.id, label: `${v.regNo} · ${v.model} (${v.seats} seats)` })) : []),
                ],
              })}
              ${field({
                label: 'Driver', name: 'driverId', type: 'select', required: true,
                options: [
                  { value: '', label: '— Select driver —' },
                  ...(availability ? availability.drivers.map((d) => ({ value: d.id, label: `${d.name}${d.employeeCode ? ` · ${d.employeeCode}` : ''}` })) : []),
                ],
              })}
              ${field({
                label: 'Starting km', name: 'startKm', type: 'number',
                attrs: 'min="0" step="0.01"',
                hint: 'Optional. Needed to apportion vehicle costs to this trip.',
              })}
              <div class="field span-2 form-actions">
                <button class="btn btn-primary" type="submit">${icon('check')} Assign trip</button>
                <button class="btn btn-danger" type="button" data-reject>${icon('x')} Reject request</button>
              </div>
            </form>
          </div>
        </div>` : ''}

        ${b.status === 'ASSIGNED' && isTripActor ? `
        <div class="card">
          <div class="card-head"><div><h3>Start trip</h3><div class="sub">Every checklist item must be completed before the trip can start</div></div></div>
          <div class="form-section">
            <form id="fleet-start-form" class="form-grid">
              <div class="field span-2">
                <label>Pre-start checklist <span class="req">*</span></label>
                ${tripChecklist.map((item) => `
                  <label class="check-line"><input type="checkbox" name="checklist" value="${esc(item.value)}" /> ${esc(item.label)}</label>`).join('')}
              </div>
              ${field({ label: 'Starting fuel level', name: 'fuelLevel', type: 'text', required: true, placeholder: 'e.g. 3/4 tank, 45 litres' })}
              ${field({ label: 'Starting km', name: 'startKm', type: 'number', value: b.startKm ?? '', attrs: 'min="0" step="0.01"', required: true })}
              ${field({ label: 'Vehicle condition', name: 'condition', type: 'textarea', span: true, required: true, placeholder: 'Note any existing damage or defect' })}
              ${gpsFields()}
              ${selfieField()}
              <div class="field span-2 form-actions">
                <button class="btn btn-primary" type="submit">${icon('car')} Start trip</button>
              </div>
            </form>
          </div>
        </div>` : ''}

        ${b.status === 'STARTED' && isTripActor ? `
        <div class="card">
          <div class="card-head"><div><h3>During trip</h3><div class="sub">Record progress, fuel, halts, arrivals and prayer-pickup counts</div></div></div>
          <div class="form-section">
            <form id="fleet-update-form" class="form-grid">
              ${field({
                label: 'Update type', name: 'updateType', type: 'select', required: true, value: 'PROGRESS',
                options: updateTypes.map((item) => ({ value: item.value, label: item.label })),
              })}
              ${field({ label: 'Location', name: 'locationName', placeholder: 'Current place or landmark' })}
              ${gpsFields('latitude', 'longitude')}
              ${field({ label: 'Passengers at location', name: 'passengers', type: 'number', attrs: 'min="0" max="1000"' })}
              ${field({ label: 'Prayer pickup count', name: 'count', type: 'number', attrs: 'min="1" max="1000"', hint: 'Used only when the update type is Prayer pickup.' })}
              ${field({ label: 'Remarks', name: 'remarks', type: 'textarea', span: true, placeholder: 'Traffic, delays, passenger needs, etc.' })}
              <div class="field span-2 form-actions">
                <button class="btn btn-primary" type="submit">${icon('message')} Add update</button>
              </div>
            </form>
          </div>
        </div>
        <div class="card">
          <div class="card-head"><div><h3>Close trip</h3><div class="sub">Submits the closure to Transport for verification</div></div></div>
          <div class="form-section">
            <form id="fleet-close-form" class="form-grid">
              ${field({ label: 'Closing km', name: 'endKm', type: 'number', value: b.endKm ?? '', attrs: 'min="0" step="0.01"', required: true })}
              ${field({ label: 'Closure location', name: 'locationName', value: b.dropName || '', placeholder: 'Where the trip ended' })}
              ${gpsFields()}
              ${field({ label: 'Closure remarks', name: 'remarks', type: 'textarea', span: true, placeholder: 'Final note about the trip' })}
              <div class="field span-2 form-actions">
                <button class="btn btn-primary" type="submit">${icon('checkCircle')} Submit for verification</button>
              </div>
            </form>
          </div>
        </div>
        <div class="card">
          <div class="card-head"><div><h3>Trip timeline</h3><div class="sub">${(res.updates || []).length} update(s)</div></div></div>
          <div class="form-section">${updateHtml}</div>
        </div>` : ''}

        ${b.status === 'PENDING_VERIFICATION' && canManage ? `
        <div class="card">
          <div class="card-head"><div><h3>Verify trip closure</h3><div class="sub">Confirm the closing km and final report before completion</div></div></div>
          <div class="form-section">
            <div class="help-block"><b>Closed at:</b> ${esc(b.endKm ?? '—')} km · ${esc(fmtDate(b.closedAt, true))}<br />${esc(b.closureRemarks || 'No closure remarks')}</div>
            <div class="form-actions">
              <button class="btn btn-primary" type="button" data-verify="verify">${icon('checkCircle')} Verify &amp; complete</button>
              <button class="btn" type="button" data-verify="return">${icon('undo')} Return for correction</button>
            </div>
          </div>
        </div>` : ''}

        ${['ASSIGNED', 'STARTED', 'PENDING_VERIFICATION', 'COMPLETED'].includes(b.status) && isTripActor ? `
        <div class="card">
          <div class="card-head"><div><h3>Report from this trip</h3></div></div>
          <div class="form-section">${issueAccidentLinks}</div>
        </div>` : ''}
      </div>
    </div>`;

  ctx.view.querySelector('#fleet-assign-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const data = serializeForm(form);
    if (!data.vehicleId || !data.driverId) {
      toast('Choose both a vehicle and a driver.', 'error');
      return;
    }
    await act('assign', {
      vehicleId: Number(data.vehicleId),
      driverId: Number(data.driverId),
      startKm: data.startKm,
    }, 'Trip assigned.');
  });
  ctx.view.querySelector('[data-reject]')?.addEventListener('click', async () => {
    const answer = await actionDialog({
      title: 'Reject booking request',
      subtitle: `Booking ${b.bookingNo}`,
      requireComment: true,
      confirmText: 'Reject request',
      danger: true,
    });
    if (answer) await act('reject', { remarks: answer.comments }, 'Booking request rejected.');
  });
  ctx.view.querySelector('#fleet-start-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const checklist = [...form.querySelectorAll('[name="checklist"]:checked')].map((input) => input.value);
    if (checklist.length !== tripChecklist.length) {
      toast('Complete every checklist item before starting the trip.', 'error');
      return;
    }
    try {
      const values = serializeForm(form);
      const selfieUrl = await uploadSelfie(form);
      await opAct(`/api/fleet/trips/${id}/start`, {
        checklist,
        fuelLevel: values.fuelLevel,
        condition: values.condition,
        startKm: values.startKm,
        gpsLat: values.gpsLat,
        gpsLng: values.gpsLng,
        selfieUrl,
        locationName: b.pickupName || b.pickupAddress,
      }, 'Trip started. Checklist and fuel level recorded.');
    } catch (err) {
      toast(err.message || 'Could not start the trip.', 'error');
    }
  });

  ctx.view.querySelector('#fleet-update-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const values = serializeForm(event.currentTarget);
    await opAct(`/api/fleet/trips/${id}/updates`, {
      updateType: values.updateType,
      locationName: values.locationName,
      latitude: values.latitude,
      longitude: values.longitude,
      passengers: values.passengers,
      count: values.count,
      remarks: values.remarks,
    }, 'Trip update recorded.');
  });

  ctx.view.querySelector('#fleet-close-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const values = serializeForm(event.currentTarget);
    const ok = await confirmDialog({
      title: 'Submit trip closure',
      message: `Close ${b.bookingNo} at ${values.endKm} km and send it to Transport for verification?`,
      confirmText: 'Submit closure',
    });
    if (!ok) return;
    await opAct(`/api/fleet/trips/${id}/close`, {
      endKm: values.endKm,
      locationName: values.locationName,
      gpsLat: values.gpsLat,
      gpsLng: values.gpsLng,
      remarks: values.remarks,
    }, 'Closure submitted for Transport verification.');
  });

  ctx.view.querySelectorAll('[data-verify]').forEach((button) => {
    button.addEventListener('click', async () => {
      const action = button.dataset.verify;
      let remarks = '';
      if (action === 'verify') {
        const answer = await actionDialog({
          title: 'Verify trip closure',
          subtitle: `Booking ${b.bookingNo} · ${b.endKm ?? '—'} km`,
          confirmText: 'Verify & complete',
        });
        if (!answer) return;
        remarks = answer.comments || '';
      } else {
        const answer = await actionDialog({
          title: 'Return closure for correction',
          subtitle: `Booking ${b.bookingNo}`,
          requireComment: true,
          confirmText: 'Return closure',
        });
        if (!answer) return;
        remarks = answer.comments;
      }
      try {
        const res = await api.patch(`/api/fleet/trips/${id}/verify`, { action, remarks });
        toast(action === 'verify' ? 'Trip verified and completed.' : 'Closure returned to the driver.');
        if (action === 'verify') await refresh();
        else if (res.status === 'STARTED') await refresh();
      } catch (err) {
        toast(err.message || 'Verification failed.', 'error');
      }
    });
  });

  ctx.view.querySelectorAll('[data-current-gps]').forEach((button) => {
    button.addEventListener('click', () => {
      if (!navigator.geolocation) {
        toast('This browser does not support location access.', 'error');
        return;
      }
      button.disabled = true;
      navigator.geolocation.getCurrentPosition(
        (position) => {
          const form = button.closest('form');
          const latField = form?.querySelector(`[name="${button.dataset.lat}"]`);
          const lngField = form?.querySelector(`[name="${button.dataset.lng}"]`);
          if (latField && lngField) {
            latField.value = Number(position.coords.latitude).toFixed(6);
            lngField.value = Number(position.coords.longitude).toFixed(6);
            toast('Current location captured.');
          }
          button.disabled = false;
        },
        (err) => {
          button.disabled = false;
          toast(err.message || 'Could not capture your location.', 'error');
        },
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
      );
    });
  });

  ctx.view.querySelectorAll('[data-transport]').forEach((button) => {
    button.addEventListener('click', async () => {
      const action = button.dataset.transport;
      if (action === 'approve') {
        await act('approve', {}, 'Booking approved by Transport.');
        return;
      }
      const answer = await actionDialog({
        title: action === 'hold' ? 'Hold for clarification' : 'Forward for senior approval',
        subtitle: `Booking ${b.bookingNo}`,
        requireComment: true,
        confirmText: action === 'hold' ? 'Hold request' : 'Forward request',
      });
      if (!answer) return;
      await act(
        action === 'hold' ? 'hold' : 'forward-senior',
        { remarks: answer.comments },
        action === 'hold' ? 'Booking held for clarification.' : 'Booking forwarded to senior management.'
      );
    });
  });

  ctx.view.querySelectorAll('[data-senior]').forEach((button) => {
    button.addEventListener('click', async () => {
      const action = button.dataset.senior;
      if (action === 'approve') {
        await seniorAct('approve', '', 'Booking approved by senior management.');
        return;
      }
      const answer = await actionDialog({
        title: action === 'reject' ? 'Reject booking' : 'Return for clarification',
        subtitle: `Booking ${b.bookingNo}`,
        requireComment: true,
        confirmText: action === 'reject' ? 'Reject booking' : 'Return request',
        danger: action === 'reject',
      });
      if (!answer) return;
      await seniorAct(
        action === 'reject' ? 'reject' : 'return',
        answer.comments,
        action === 'reject' ? 'Booking rejected.' : 'Booking returned for clarification.'
      );
    });
  });

  ctx.view.querySelector('[data-resubmit]')?.addEventListener('click', async () => {
    try {
      const res = await api.post(`/api/fleet/bookings/${id}/resubmit`, {});
      toast(res.status === 'SENIOR_APPROVAL'
        ? 'Booking resubmitted for senior review.'
        : 'Booking resubmitted to Transport.');
      await refresh();
    } catch (err) {
      toast(err.message || 'Action failed.', 'error');
    }
  });
}

/* ------------------------------- Masters ---------------------------- */

const VEHICLE_EXPIRIES = [
  ['Registration', 'registrationExpiryDate'],
  ['Insurance', 'insuranceExpiryDate'],
  ['Permit', 'permitExpiryDate'],
  ['Road tax', 'roadTaxExpiryDate'],
  ['Pollution', 'pollutionExpiryDate'],
];

function complianceCell(record) {
  const dates = VEHICLE_EXPIRIES
    .map(([label, key]) => ({ label, date: record[key] }))
    .filter((item) => item.date)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
  if (!dates.length) return '—';
  const next = dates[0];
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = Math.ceil((new Date(`${next.date}T00:00:00`).getTime() - today.getTime()) / 86400000);
  const tone = days < 0 ? 'rejected' : days <= 30 ? 'pending' : 'active';
  const label = days < 0 ? 'Expired' : days <= 30 ? 'Due soon' : 'Valid';
  return `${esc(next.label)} ${esc(next.date)} <span class="badge ${tone}">${label}</span>`;
}

function masterFields(model, record, meta = {}) {
  const v = (key, fallback = '') => (record ? record[key] ?? fallback : fallback);
  const activeOptions = [
    { value: 1, label: 'Active' },
    { value: 0, label: 'Inactive' },
  ];
  const unitField = () => field({
    label: 'Unit', name: 'unitId', type: 'select',
    value: record ? (v('unitId', '') ?? '') : (meta.defaultUnitId ?? ''),
    options: [
      { value: '', label: '— All units —' },
      ...(meta.units || []).map((u) => ({ value: u.id, label: u.name })),
    ],
    hint: 'A point or vehicle assigned to one unit is hidden from other units. All units is shared.',
  });
  if (model === 'areas' || model === 'mapPoints') {
    return `
      ${field({ label: 'Name', name: 'name', value: v('name'), required: true })}
      ${field({
        label: 'Common address', name: 'addressId', type: 'select', value: v('addressId', ''),
        options: [{ value: '', label: '— Not linked —' }, ...(meta.addresses || []).map((a) => ({ value: a.id, label: a.label }))],
        hint: 'Selecting an address fills the fields below. It is maintained once in People & Organization.',
      })}
      ${field({ label: 'Address', name: 'address', value: v('address') })}
      ${field({ label: 'Latitude', name: 'lat', value: v('lat', ''), attrs: 'step="any"' })}
      ${field({ label: 'Longitude', name: 'lng', value: v('lng', ''), attrs: 'step="any"' })}
      ${field({ label: 'Google Maps link', name: 'mapsUrl', value: v('mapsUrl'), span: true, placeholder: 'https://maps.google.com/…' })}
      ${unitField()}
      ${field({ label: 'Status', name: 'active', type: 'select', value: v('active', 1), options: activeOptions })}`;
  }
  if (model === 'vehicles') {
    const fuelOptions = ['', 'Petrol', 'Diesel', 'CNG', 'Electric', 'Hybrid', 'Other']
      .map((value) => ({ value, label: value || '— Not specified —' }));
    return `
      ${field({ label: 'Registration number', name: 'regNo', value: v('regNo'), required: true, placeholder: 'NL-01-AB-1234' })}
      ${field({ label: 'Model', name: 'model', value: v('model'), required: true })}
      ${field({ label: 'Seats', name: 'seats', type: 'number', value: v('seats', 4), required: true, attrs: 'min="1" max="100"' })}
      ${field({
        label: 'Vehicle category', name: 'vehicleCategory', type: 'select', value: v('vehicleCategory', ''),
        options: [
          { value: '', label: '— Not specified —' },
          ...['Two Wheeler', 'Car', 'SUV / MPV', 'Van', 'Mini Bus', 'Bus', 'Truck', 'Ambulance', 'Other']
            .map((value) => ({ value, label: value })),
        ],
      })}
      ${field({
        label: 'Ownership', name: 'ownership', type: 'select', value: v('ownership', 'OWNED'),
        options: [
          { value: 'OWNED', label: 'Owned' },
          { value: 'LEASED', label: 'Leased' },
          { value: 'HIRED', label: 'Hired' },
          { value: 'DONATED', label: 'Donated' },
          { value: 'OTHER', label: 'Other' },
        ],
      })}
      ${field({
        label: 'Linked asset', name: 'assetId', type: 'select', value: v('assetId', ''),
        options: [{ value: '', label: '— Not linked —' }, ...(meta.assets || []).map((a) => ({ value: a.id, label: `${a.code} · ${a.name}` }))],
        hint: 'Optional. Links this vehicle to the common fixed-asset register.',
      })}
      ${unitField()}
      ${field({ label: 'Status', name: 'status', type: 'select', value: v('status', 'ACTIVE'), options: [{ value: 'ACTIVE', label: 'Active' }, { value: 'IN_SERVICE', label: 'In service' }] })}
      ${field({ label: 'Availability', name: 'active', type: 'select', value: v('active', 1), options: activeOptions })}

      <div class="span-2 section-title">Vehicle identity</div>
      ${field({ label: 'Engine number', name: 'engineNo', value: v('engineNo'), placeholder: 'Engine number' })}
      ${field({ label: 'Chassis number', name: 'chassisNo', value: v('chassisNo'), placeholder: 'Chassis / VIN number' })}
      ${field({ label: 'Fuel type', name: 'fuelType', type: 'select', value: v('fuelType', ''), options: fuelOptions })}
      ${field({ label: 'Vehicle registered date', name: 'registeredDate', type: 'date', value: v('registeredDate', '') })}

      <div class="span-2 section-title">Registration & statutory documents</div>
      ${field({ label: 'Registration expiry date', name: 'registrationExpiryDate', type: 'date', value: v('registrationExpiryDate', ''), hint: 'Renewal reminders are sent to the configured approvers.' })}
      ${field({ label: 'Insurance policy number', name: 'insurancePolicyNo', value: v('insurancePolicyNo') })}
      ${field({ label: 'Insurer', name: 'insurer', value: v('insurer') })}
      ${field({ label: 'Insurance from date', name: 'insuranceDate', type: 'date', value: v('insuranceDate', '') })}
      ${field({ label: 'Insurance expiry date', name: 'insuranceExpiryDate', type: 'date', value: v('insuranceExpiryDate', '') })}
      ${field({ label: 'Permit number', name: 'permitNo', value: v('permitNo') })}
      ${field({ label: 'Permit authority', name: 'permitAuthority', value: v('permitAuthority') })}
      ${field({ label: 'Permit from date', name: 'permitDate', type: 'date', value: v('permitDate', '') })}
      ${field({ label: 'Permit expiry date', name: 'permitExpiryDate', type: 'date', value: v('permitExpiryDate', '') })}
      ${field({ label: 'Road tax receipt number', name: 'roadTaxNo', value: v('roadTaxNo') })}
      ${field({ label: 'Road tax paid date', name: 'roadTaxDate', type: 'date', value: v('roadTaxDate', '') })}
      ${field({ label: 'Road tax expiry date', name: 'roadTaxExpiryDate', type: 'date', value: v('roadTaxExpiryDate', '') })}
      ${field({ label: 'Pollution certificate number', name: 'pollutionCertNo', value: v('pollutionCertNo') })}
      ${field({ label: 'Pollution certificate date', name: 'pollutionCertDate', type: 'date', value: v('pollutionCertDate', '') })}
      ${field({ label: 'Pollution certificate expiry', name: 'pollutionExpiryDate', type: 'date', value: v('pollutionExpiryDate', '') })}`;
  }
  return '';
}

function masterValues(model, form) {
  const data = serializeForm(form);
  const out = {};
  for (const [key, value] of Object.entries(data)) {
    const column = key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
    out[column] = value;
  }
  if (model === 'vehicles') out.seats = Number(out.seats) || 0;
  if (model === 'areas' || model === 'mapPoints') {
    for (const key of ['lat', 'lng']) {
      out[key] = out[key] === '' ? null : Number(out[key]);
      if (out[key] !== null && !Number.isFinite(out[key])) out[key] = null;
    }
  }
  for (const key of ['address_id', 'asset_id', 'unit_id']) {
    if (key in out) out[key] = out[key] === '' || out[key] == null ? null : Number(out[key]);
  }
  out.active = Number(out.active) ? 1 : 0;
  return out;
}

function masterCell(model, record, meta = {}) {
  const unit = (() => {
    if (record.unitId == null) return 'All units';
    return esc((meta.units || []).find((u) => String(u.id) === String(record.unitId))?.name || `#${record.unitId}`);
  })();
  if (model === 'areas' || model === 'mapPoints') {
    return [
      record.name,
      record.address || '—',
      unit,
      record.mapsUrl ? `<a href="${esc(record.mapsUrl)}" target="_blank" rel="noopener noreferrer">${icon('external')}</a>` : '—',
      record.active ? 'Active' : 'Inactive',
    ];
  }
  if (model === 'vehicles') {
    const asset = record.assetId
      ? esc((meta.assets || []).find((a) => String(a.id) === String(record.assetId))?.code || `#${record.assetId}`)
      : '—';
    return [record.regNo, record.model, record.seats, unit, asset, complianceCell(record), `${record.status}${record.active ? '' : ' · Inactive'}`];
  }
  return [];
}

export async function renderMasters(ctx) {
  const model = MASTER_MODELS[ctx.route.query.model] ? ctx.route.query.model : 'vehicles';
  const config = MASTER_MODELS[model];
  ctx.view.innerHTML = '<div class="empty">Loading fleet masters…</div>';
  const meta = await api.get('/api/fleet/meta');
  const res = await api.get(`/api/fleet/masters/${model}`);
  const records = res.records || [];
  const canEdit = !!meta.permissions.manageMasters;

  const tabs = Object.entries(MASTER_MODELS).map(([key, value]) => `
    <a class="btn btn-sm ${key === model ? 'btn-primary' : ''}" href="#${withQuery('/fleet/masters', { model: key })}">${value.label}</a>`).join('');

  ctx.view.innerHTML = `
    <div class="page-head">
      <div><h1>Fleet Masters</h1><div class="sub">Maintain vehicles and saved trip map points. Pickup and drop addresses can still be typed or searched on OpenStreetMap, so saved points are never mandatory.</div></div>
      <div class="page-actions"><a class="btn" href="#/fleet">${icon('arrowLeft')} Back to bookings</a></div>
    </div>
    <div class="alert alert-info">Departments and drivers come from the shared <a href="#/employees">Employees</a> and <a href="#/org">Organization</a> masters. Mark an employee as a driver in their employee record.</div>
    ${model === 'vehicles' ? '<div class="alert alert-info">Expiry dates on the vehicle form generate reminders on the <a href="#/alerts">Alerts</a> page for the configured approval roles, transport incharge/head and administration department.</div>' : ''}
    <div class="page-actions" style="margin-bottom:12px">${tabs}</div>
    <div class="card">
      <div class="card-head">
        <div><h3>${config.label}</h3><div class="sub">${records.length} record${records.length === 1 ? '' : 's'}</div></div>
        ${canEdit ? `<button class="btn btn-sm btn-primary" data-add>${icon('plus')} Add ${config.singular}</button>` : ''}
      </div>
      ${records.length
        ? `<div class="table-wrap"><table class="table">
            <thead><tr>${config.columns.map((c) => `<th>${esc(c)}</th>`).join('')}${canEdit ? '<th></th>' : ''}</tr></thead>
            <tbody>${records.map((r) => `<tr>
              ${masterCell(model, r, meta).map((value) => `<td>${value}</td>`).join('')}
              ${canEdit ? `<td class="actions">
                <button class="btn btn-sm btn-ghost" data-edit="${r.id}" title="Edit">${icon('edit')}</button>
                <button class="btn btn-sm btn-ghost" data-delete="${r.id}" title="Remove">${icon('trash')}</button>
              </td>` : ''}
            </tr>`).join('')}</tbody>
          </table></div>`
        : emptyState(`No ${config.label.toLowerCase()} yet`, canEdit ? `Add the first ${config.singular.toLowerCase()} to start using Fleet Desk.` : 'Ask the transport incharge to add fleet masters.', canEdit ? `<button class="btn btn-sm btn-primary" data-add>Add ${config.singular}</button>` : '', 'car')}
    </div>`;

  const openForm = (record) => {
    modal({
      title: `${record ? 'Edit' : 'Add'} ${config.singular}`,
      size: 'wide',
      body: `<form id="fleet-master-form"><div class="form-grid">${masterFields(model, record, meta)}</div>
        ${model === 'mapPoints' || model === 'areas'
          ? '<div class="form-actions"><button type="button" class="btn btn-sm" data-pick-point>Search on map</button></div>' : ''}
        <div class="alert alert-danger hidden" data-err></div></form>`,
      footer: `<button class="btn" data-modal-close>Cancel</button><button class="btn btn-primary" data-save>Save</button>`,
      onMount(el, close) {
        const form = el.querySelector('#fleet-master-form');
        form?.querySelector('[name="addressId"]')?.addEventListener('change', (e) => {
          const address = (meta.addresses || []).find((a) => String(a.id) === String(e.target.value));
          if (!address) return;
          const line = [address.label, address.city].filter(Boolean).join(', ');
          form.querySelector('[name="address"]').value = line;
          form.querySelector('[name="lat"]').value = address.lat == null ? '' : address.lat;
          form.querySelector('[name="lng"]').value = address.lng == null ? '' : address.lng;
          form.querySelector('[name="mapsUrl"]').value = address.mapsUrl || '';
        });
        el.querySelector('[data-pick-point]')?.addEventListener('click', async () => {
          const value = await chooseMapLocation({
            title: 'Search map point',
            initial: {
              name: form.querySelector('[name="name"]').value,
              address: form.querySelector('[name="address"]').value,
              lat: form.querySelector('[name="lat"]').value,
              lng: form.querySelector('[name="lng"]').value,
              mapsUrl: form.querySelector('[name="mapsUrl"]').value,
            },
          });
          if (!value) return;
          form.querySelector('[name="address"]').value = value.address;
          form.querySelector('[name="lat"]').value = value.lat == null ? '' : value.lat;
          form.querySelector('[name="lng"]').value = value.lng == null ? '' : value.lng;
          form.querySelector('[name="mapsUrl"]').value = value.mapsUrl || '';
          if (!form.querySelector('[name="name"]').value) form.querySelector('[name="name"]').value = value.name;
        });
        el.querySelector('[data-save]').addEventListener('click', async () => {
          const err = el.querySelector('[data-err]');
          err.classList.add('hidden');
          const values = masterValues(model, form);
          try {
            if (record) await api.put(`/api/fleet/masters/${model}/${record.id}`, values);
            else await api.post(`/api/fleet/masters/${model}`, values);
            close();
            toast(`${config.singular} saved.`);
            await renderMasters(ctx);
          } catch (e) {
            err.textContent = e.message;
            err.classList.remove('hidden');
          }
        });
      },
    });
  };

  ctx.view.querySelectorAll('[data-add]').forEach((b) => b.addEventListener('click', () => openForm(null)));
  ctx.view.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => {
    openForm(records.find((r) => r.id === Number(b.dataset.edit)));
  }));
  ctx.view.querySelectorAll('[data-delete]').forEach((b) => b.addEventListener('click', async () => {
    const record = records.find((r) => r.id === Number(b.dataset.delete));
    const ok = await confirmDialog({
      title: `Remove ${config.singular}`,
      message: `Remove ${record.name || record.regNo}? Existing bookings are not affected.`,
      confirmText: 'Remove',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.del(`/api/fleet/masters/${model}/${record.id}`);
      toast(`${config.singular} removed.`);
      await renderMasters(ctx);
    } catch (e) {
      toast(e.message || 'Could not remove record.', 'error');
    }
  }));
}
