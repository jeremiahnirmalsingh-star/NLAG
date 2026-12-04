import { api } from '../api.js';
import { navigate, withQuery } from '../router.js';
import { esc, icon, field, toast } from '../ui.js';

const dateOnly = (value) => (value ? String(value).slice(0, 10) : '');

const FALLBACK_CATALOG = [
  {
    key: 'booking',
    title: 'B. Booking Reports',
    reports: [
      { type: 'booking-register', title: 'Vehicle Request Register' },
      { type: 'booking-summary', title: 'Vehicle Booking Summary' },
    ],
  },
];

let catalogCache = null;

async function loadCatalog() {
  if (catalogCache) return catalogCache;
  try {
    const res = await api.get('/api/fleet/reports/catalog');
    catalogCache = Array.isArray(res.groups) ? res.groups : FALLBACK_CATALOG;
  } catch {
    catalogCache = FALLBACK_CATALOG;
  }
  return catalogCache;
}

function allReports(groups) {
  return groups.flatMap((group) => (group.reports || []).map((report) => ({ ...report, group: group.key, groupTitle: group.title })));
}

function reportQuery(report, filters) {
  return withQuery('/fleet/reports', {
    report,
    from: filters.from,
    to: filters.to,
    vehicle: filters.vehicle,
    driver: filters.driver,
    department: filters.department,
  });
}

function csvCell(value) {
  const raw = value == null ? '' : String(value);
  return /[",\n\r]/.test(raw) ? `"${raw.replace(/"/g, '""')}"` : raw;
}

function downloadCsv(report) {
  const csv = [
    (report.header || []).map(csvCell).join(','),
    ...(report.rows || []).map((row) => row.map(csvCell).join(',')),
  ].join('\r\n');
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `fleet-${report.type || 'report'}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  toast(`${report.title || 'Report'} downloaded as CSV.`);
}

function catalogue(groups, current, filters) {
  return groups.map((group) => {
    const open = (group.reports || []).some((report) => report.type === current);
    return `
      <details class="fleet-report-group" ${open ? 'open' : ''}>
        <summary>${esc(group.title)} <span class="muted">(${(group.reports || []).length})</span></summary>
        <div class="fleet-report-links">
          ${(group.reports || []).map((report) => `
            <a class="fleet-report-link ${report.type === current ? 'active' : ''}"
               data-report-name="${esc(`${group.title} ${report.title}`.toLowerCase())}"
               href="#${reportQuery(report.type, filters)}">
              ${esc(report.title)}${report.planned ? ' <span class="fleet-report-planned">needs data</span>' : ''}
            </a>`).join('')}
        </div>
      </details>`;
  }).join('');
}

export async function renderReports(ctx) {
  ctx.view.innerHTML = '<div class="empty">Loading fleet reports…</div>';

  const [groups, meta] = await Promise.all([
    loadCatalog(),
    api.get('/api/fleet/meta').catch(() => ({})),
  ]);
  const reports = allReports(groups);

  const filters = {
    from: ctx.route.query.from || '',
    to: ctx.route.query.to || '',
    vehicle: ctx.route.query.vehicle || '',
    driver: ctx.route.query.driver || '',
    department: ctx.route.query.department || '',
  };
  const current = reports.some((report) => report.type === ctx.route.query.report)
    ? ctx.route.query.report
    : (reports[0]?.type || 'booking-register');

  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value) query.set(key, value);
  const report = await api
    .get(`/api/fleet/reports/${encodeURIComponent(current)}${query.toString() ? `?${query}` : ''}`)
    .catch((error) => ({ type: current, title: 'Report unavailable', header: ['Error'], rows: [[error.message]], count: 1 }));

  const vehicles = (meta.vehicles || []).filter((vehicle) => vehicle.active !== false);
  const drivers = meta.drivers || [];
  const departments = meta.departments || [];
  const dateLabel = filters.from || filters.to
    ? `${filters.from || 'Beginning'} to ${filters.to || 'Today'}`
    : 'All dates';
  const vehicleLabel = filters.vehicle
    ? (vehicles.find((vehicle) => String(vehicle.id) === String(filters.vehicle))?.regNo || '—')
    : 'All vehicles';
  const driverLabel = filters.driver
    ? (drivers.find((driver) => String(driver.id) === String(filters.driver))?.name || '—')
    : 'All drivers';
  const departmentLabel = filters.department
    ? (departments.find((department) => String(department.id) === String(filters.department))?.name || '—')
    : 'All departments';

  const rows = report.rows || [];
  const header = report.header || [];
  const table = `
    <table class="rp-table">
      <thead><tr>${header.map((cell) => `<th>${esc(cell)}</th>`).join('')}</tr></thead>
      <tbody>${rows.length
        ? rows.map((row) => `<tr>${row.map((cell) => `<td>${esc(cell == null ? '' : cell)}</td>`).join('')}</tr>`).join('')
        : `<tr><td colspan="${header.length || 1}">No records in this period.</td></tr>`}</tbody>
    </table>`;

  ctx.view.innerHTML = `
    <div class="page-head no-print">
      <div><h1>Fleet Reports</h1><div class="sub">A–T fleet registers, compliance, cost and management reports</div></div>
      <div class="page-actions">
        <a class="btn" href="#/fleet">${icon('arrowLeft')} Back to bookings</a>
        <button class="btn" data-csv>${icon('download')} Download CSV</button>
        <button class="btn btn-primary" data-print>${icon('file')} Print report</button>
      </div>
    </div>

    <div class="card no-print">
      <div class="form-section">
        <form id="fleet-report-filters" class="form-grid">
          ${field({ label: 'From date', name: 'from', type: 'date', value: filters.from })}
          ${field({ label: 'To date', name: 'to', type: 'date', value: filters.to })}
          ${field({
            label: 'Vehicle', name: 'vehicle', type: 'select', value: filters.vehicle,
            options: [
              { value: '', label: '— All vehicles —' },
              ...vehicles.map((vehicle) => ({ value: vehicle.id, label: vehicle.regNo })),
            ],
          })}
          ${field({
            label: 'Driver', name: 'driver', type: 'select', value: filters.driver,
            options: [
              { value: '', label: '— All drivers —' },
              ...drivers.map((driver) => ({ value: driver.id, label: driver.name })),
            ],
          })}
          ${field({
            label: 'Department', name: 'department', type: 'select', value: filters.department,
            options: [
              { value: '', label: '— All departments —' },
              ...departments.map((department) => ({ value: department.id, label: department.name })),
            ],
          })}
        </form>
      </div>
    </div>

    <div class="fleet-report-layout no-print">
      <div class="card fleet-report-catalogue">
        <div class="form-section">
          <label class="field">
            <span>Find a report</span>
            <input type="search" id="fleet-report-search" placeholder="Search reports…" autocomplete="off">
          </label>
        </div>
        <div class="fleet-report-groups">${catalogue(groups, current, filters)}</div>
      </div>
      <div class="fleet-report-hint muted small">
        <p><b>${esc(report.title || 'Report')}</b></p>
        <p>${report.planned
          ? 'This report is listed but needs additional data capture before it can run.'
          : `${rows.length} record(s) for the selected filters.`}</p>
        <p>Reports marked <span class="fleet-report-planned">needs data</span> will start working once the missing information is recorded against vehicles, drivers or trips.</p>
      </div>
    </div>

    <div class="print-report print-landscape">
      <div class="report-sheet">
        <div class="report-header">
          <div class="org">
            <h2>New Life Assembly of God Community</h2>
            <p>Fleet Desk · ${esc(report.title || 'Fleet report')}</p>
          </div>
          <div class="report-meta">
            <div><b>Period</b><span>${esc(dateLabel)}</span></div>
            <div><b>Vehicle</b><span>${esc(vehicleLabel)}</span></div>
            <div><b>Driver</b><span>${esc(driverLabel)}</span></div>
            <div><b>Department</b><span>${esc(departmentLabel)}</span></div>
            <div><b>Generated</b><span>${esc(new Date().toLocaleString('en-IN'))}</span></div>
          </div>
        </div>
        <div class="report-title">${esc(report.title || 'Report')}</div>
        ${report.planned ? `<div class="rp-section"><p class="small"><b>Not available yet.</b> ${esc(report.note || '')}</p></div>` : ''}
        ${table}
        <div class="rp-section">
          <p class="small muted">${esc(report.note || '')} Generated from ABMDAS Fleet Desk records for the selected unit scope.</p>
        </div>
      </div>
    </div>`;

  ctx.view.querySelector('[data-print]')?.addEventListener('click', () => window.print());
  ctx.view.querySelector('[data-csv]')?.addEventListener('click', () => downloadCsv(report));

  ctx.view.querySelector('#fleet-report-filters')?.addEventListener('change', (event) => {
    const form = event.currentTarget;
    navigate(reportQuery(current, {
      from: form.elements.from.value,
      to: form.elements.to.value,
      vehicle: form.elements.vehicle.value,
      driver: form.elements.driver.value,
      department: form.elements.department.value,
    }));
  });

  ctx.view.querySelector('#fleet-report-search')?.addEventListener('input', (event) => {
    const term = event.currentTarget.value.trim().toLowerCase();
    ctx.view.querySelectorAll('.fleet-report-group').forEach((group) => {
      let visible = 0;
      group.querySelectorAll('.fleet-report-link').forEach((link) => {
        const match = !term || (link.dataset.reportName || '').includes(term);
        link.style.display = match ? '' : 'none';
        if (match) visible += 1;
      });
      group.style.display = visible ? '' : 'none';
      if (term) group.open = visible > 0;
    });
  });
}
