'use strict';

/**
 * Fleet Reports engine.
 *
 * Every report is server-side, unit-scoped and exportable as CSV. The catalog
 * groups the reports the same way the transport desk thinks about the fleet:
 * masters, bookings, allocation, trips, kilometres, fuel, maintenance, spares,
 * tyres, drivers, compliance, accidents, cost, vendors, GPS, approvals, assets,
 * dashboards, audit and church/institution usage.
 *
 * A report that needs data the ERP does not capture yet is still listed, marked
 * `planned`, and explains exactly what has to be recorded before it can run.
 */

const { HttpError } = require('../http');
const { round2 } = require('../util');

const R = (type, title) => ({ type, title });
const P = (type, title, note) => ({ type, title, planned: true, note });
const G = (key, title, reports) => ({ key, title, reports });

const CATALOG = [
  G('master', 'A. Master Reports', [
    R('vehicle-master', 'Vehicle Master Register'),
    R('vehicle-category', 'Vehicle Category Report'),
    R('vehicle-capacity', 'Vehicle Capacity Report'),
    R('vehicle-ownership', 'Vehicle Ownership Report'),
    R('driver-master', 'Driver Master Register'),
    P('vendor-vehicle', 'Vendor Vehicle Register', 'Record the owning/leasing vendor on each vehicle (a vendor field on Fleet Masters).'),
    R('route-master', 'Route Master Report'),
    R('fuel-station-master', 'Fuel Station / Fuel Account Master'),
    R('vehicle-documents', 'Vehicle Document Register'),
    R('driver-licenses', 'Driver License Register'),
  ]),
  G('booking', 'B. Booking Reports', [
    R('booking-register', 'Vehicle Request Register'),
    R('booking-summary', 'Vehicle Booking Summary'),
    R('booking-open', 'Open Booking Report'),
    R('booking-closed', 'Closed Booking Report'),
    R('booking-cancelled', 'Cancelled / Rejected Booking Report'),
    R('booking-approval-pending', 'Booking Approval Pending Report'),
    R('booking-transport-approved', 'Transport Head Approval Report'),
    R('booking-management-approved', 'Management Approval Report'),
    R('booking-rejected', 'Rejected Requests Report'),
    R('booking-by-department', 'Department-wise Booking Report'),
    R('booking-by-user', 'User-wise Booking Report'),
    R('booking-by-event', 'Event / Travel Category Report'),
  ]),
  G('allocation', 'C. Vehicle Allocation Reports', [
    R('allocation-register', 'Vehicle Allocation Register'),
    R('allocation-pending', 'Allocation Pending Report'),
    R('allocation-history', 'Allocation History Report'),
    R('driver-allocation', 'Driver Allocation Report'),
    R('vehicle-availability', 'Vehicle Availability Report'),
    R('vehicle-occupancy', 'Vehicle Occupancy Report'),
    R('vehicle-utilization', 'Vehicle Utilization Report'),
    R('vehicle-standby', 'Standby Vehicle Report'),
  ]),
  G('trip', 'D. Trip Reports', [
    R('trip-register', 'Trip Sheet Register'),
    R('trip-daily', 'Daily Trip Report'),
    R('trip-monthly', 'Monthly Trip Report'),
    R('trip-by-vehicle', 'Vehicle-wise Trip Report'),
    R('trip-by-driver', 'Driver-wise Trip Report'),
    R('trip-by-route', 'Route-wise Trip Report'),
    R('trip-by-passenger', 'Passenger-wise Trip Report'),
    R('trip-by-department', 'Department-wise Trip Report'),
    R('trip-long-distance', 'Long Distance Trip Report'),
    R('trip-night', 'Night Travel Report'),
    P('trip-interstate', 'Interstate Travel Report', 'Capture the origin/destination state or an interstate flag on the booking.'),
    R('trip-local', 'Local Travel Report'),
    R('trip-outstation', 'Outstation Trip Report'),
    R('trip-history', 'Travel History Report'),
    R('trip-exceptions', 'Trip Exception Report'),
  ]),
  G('km', 'E. Kilometer Reports', [
    R('odometer-register', 'Odometer Register'),
    R('km-daily', 'Daily Kilometer Report'),
    R('km-vehicle-summary', 'Vehicle Kilometer Summary'),
    R('km-excess', 'Excess Running Report'),
    R('km-low-usage', 'Low Usage Vehicle Report'),
    R('km-correction-log', 'Kilometer Correction Log'),
    R('km-by-driver', 'Driver-wise Kilometer Report'),
    R('km-by-route', 'Route-wise Kilometer Analysis'),
  ]),
  G('fuel', 'F. Fuel Management Reports', [
    R('fuel-issue-register', 'Fuel Issue Register'),
    R('fuel-consumption', 'Fuel Consumption Report'),
    R('fuel-by-vehicle', 'Vehicle-wise Fuel Consumption'),
    R('fuel-by-driver', 'Driver-wise Fuel Consumption'),
    R('fuel-monthly', 'Monthly Fuel Summary'),
    R('fuel-cost', 'Fuel Cost Report'),
    R('fuel-efficiency', 'Fuel Efficiency Report'),
    R('fuel-mileage', 'Mileage Report'),
    R('fuel-variance', 'Fuel Variance Report'),
    R('fuel-theft', 'Fuel Theft Exception Report'),
    R('fuel-trend', 'Fuel Trend Analysis'),
    R('fuel-station', 'Fuel Station-wise Consumption'),
    R('fuel-purchase', 'Fuel Purchase / Recharge Register'),
    R('fuel-avg-kmpl', 'Average KM per Litre Report'),
  ]),
  G('maintenance', 'G. Maintenance Reports', [
    R('maintenance-register', 'Maintenance Register'),
    P('maintenance-preventive', 'Preventive Maintenance Schedule', 'Capture a service interval (km / months) per vehicle or category.'),
    R('breakdown-register', 'Breakdown Register'),
    R('service-history', 'Vehicle Service History'),
    R('workshop-report', 'Workshop Report'),
    P('service-due', 'Service Due Report', 'Capture the next-service odometer/date or a preventive-maintenance schedule.'),
    P('amc', 'AMC Report', 'Capture AMC vendor, period and contract value on the vehicle.'),
    P('warranty', 'Warranty Report', 'Capture warranty start/end on the vehicle (asset warranty dates are available if the vehicle is asset-linked).'),
    R('maintenance-cost', 'Maintenance Cost Report'),
    R('repeat-breakdown', 'Repeat Breakdown Report'),
    P('maintenance-budget', 'Maintenance Budget Report', 'Capture an annual maintenance budget by unit or vehicle.'),
    R('work-order-register', 'Work Order Register'),
    R('work-order-completion', 'Work Order Completion Report'),
  ]),
  G('spares', 'H. Spare Parts Reports', [
    P('spare-consumption', 'Spare Consumption Report', 'Spare parts are not captured. Link repair expenses to spare items or the stores issue register.'),
    P('spare-inventory', 'Spare Inventory Report', 'Maintain a spare-parts store (item, quantity, reorder level).'),
    P('spare-purchase', 'Spare Purchase Report', 'Record spare purchases with item, quantity and vendor.'),
    P('spare-slow-moving', 'Slow Moving Spare Report', 'Requires spare-parts inventory with issue dates.'),
    P('spare-non-moving', 'Non-moving Spare Report', 'Requires spare-parts inventory with issue dates.'),
    P('spare-critical', 'Critical Spare Report', 'Requires a criticality flag on spare items.'),
    P('spare-issue', 'Spare Issue Register', 'Requires a spare-parts issue register linked to vehicles/workshops.'),
    P('spare-cost', 'Spare Cost Analysis', 'Requires spare purchases/issues by vehicle.'),
  ]),
  G('tyres', 'I. Tyre Reports', [
    P('tyre-register', 'Tyre Register', 'Capture tyre serial number, position and vehicle fitment.'),
    P('tyre-installation', 'Tyre Installation Report', 'Capture tyre fitment/removal events per vehicle.'),
    R('tyre-replacement', 'Tyre Replacement Report'),
    P('tyre-life', 'Tyre Life Analysis', 'Capture tyre serial, fitment km and removal km.'),
    R('tyre-cost', 'Tyre Cost Report'),
    P('tyre-rotation', 'Tyre Rotation Report', 'Capture tyre position changes.'),
    P('tyre-scrap', 'Tyre Scrap Report', 'Capture tyre removal reason and scrap date.'),
  ]),
  G('driver', 'J. Driver Reports', [
    R('driver-attendance', 'Driver Attendance Report'),
    R('driver-roster', 'Driver Duty Roster'),
    R('driver-leave', 'Driver Leave Report'),
    R('driver-overtime', 'Driver Overtime Report'),
    R('driver-performance', 'Driver Performance Report'),
    R('driver-violation', 'Driver Violation Report'),
    P('driver-training', 'Driver Training Report', 'Capture driver training programmes and completion.'),
    P('driver-reward', 'Driver Reward / Penalty Report', 'Capture rewards/penalties against a driver.'),
    P('driver-medical', 'Driver Medical Validity Report', 'Capture medical fitness certificate dates on the driver profile.'),
    R('driver-license-expiry', 'Driver License Expiry Report'),
  ]),
  G('compliance', 'K. Compliance Reports', [
    R('compliance-insurance', 'Insurance Expiry Report'),
    R('compliance-permit', 'Permit Expiry Report'),
    R('compliance-fc', 'FC (Registration) Expiry Report'),
    R('compliance-pollution', 'Pollution Certificate Expiry Report'),
    R('compliance-road-tax', 'Road Tax Due Report'),
    R('compliance-national-permit', 'National Permit Report'),
    R('compliance-renewal', 'Document Renewal Report'),
    R('compliance-dashboard', 'Compliance Dashboard'),
  ]),
  G('accident', 'L. Accident Reports', [
    R('accident-register', 'Accident Register'),
    R('incident-register', 'Incident / Vehicle Issue Report'),
    P('accident-cost', 'Accident Cost Report', 'Capture repair estimate/actual cost and insurance claim on the accident.'),
    R('driver-incident', 'Driver Incident Report'),
    R('vehicle-damage', 'Vehicle Damage Report'),
    P('insurance-claim', 'Insurance Claim Report', 'Capture claim number, amount and settlement status.'),
    R('accident-trend', 'Accident Trend Analysis'),
  ]),
  G('cost', 'M. Cost Reports', [
    R('cost-vehicle-sheet', 'Vehicle Cost Sheet'),
    R('cost-operating', 'Vehicle Operating Cost Report'),
    R('cost-per-km', 'Cost per KM Report'),
    R('cost-monthly', 'Monthly Expense Report'),
    R('cost-annual', 'Annual Expense Report'),
    R('cost-fleet-summary', 'Fleet Cost Summary'),
    R('cost-fuel-vs-maintenance', 'Fuel vs Maintenance Cost'),
    R('cost-by-department', 'Department-wise Cost Allocation'),
    R('cost-driver', 'Driver Cost Analysis'),
    R('cost-lifecycle', 'Vehicle Life Cycle Cost'),
  ]),
  G('vendor', 'N. Vendor Reports', [
    R('vendor-performance', 'Vendor Performance Report'),
    R('vendor-payment', 'Vendor Payment Report'),
    R('vendor-workshop', 'Workshop Performance Report'),
    R('vendor-fuel', 'Fuel Vendor Report'),
    R('vendor-service-history', 'Vendor Service History'),
  ]),
  G('gps', 'O. GPS Reports', [
    R('gps-live', 'Live Tracking Report'),
    R('gps-movement', 'Vehicle Movement Report'),
    R('gps-stop-duration', 'Stop Duration Report'),
    P('gps-idle', 'Idle Time Report', 'Requires engine/telematics idle data. The app records GPS snapshots, not a live feed.'),
    P('gps-over-speed', 'Over Speed Report', 'Requires a telematics speed feed.'),
    P('gps-route-deviation', 'Route Deviation Report', 'Requires a planned route and live telematics.'),
    P('gps-geofence', 'Geo-fence Violation Report', 'Requires geo-fence masters and live telematics.'),
    R('gps-location-history', 'Vehicle Location History'),
    R('gps-travel-time', 'Travel Time Analysis'),
  ]),
  G('approval', 'P. Approval Workflow Reports', [
    R('approval-pending-user', 'Pending at User Level'),
    R('approval-pending-transport', 'Pending at Transport Head'),
    R('approval-pending-management', 'Pending at Management'),
    R('approval-turnaround', 'Approval Turnaround Time Report'),
    R('approval-ageing', 'Request Ageing Report'),
    R('approval-escalation', 'Escalation Report'),
  ]),
  G('asset', 'Q. Asset Management Reports', [
    R('asset-register', 'Fleet Asset Register'),
    P('asset-depreciation', 'Vehicle Depreciation Report', 'Capture acquisition cost, capitalisation date and depreciation method.'),
    R('asset-replacement', 'Vehicle Replacement Due Report'),
    R('asset-age', 'Asset Age Analysis'),
    P('asset-valuation', 'Fleet Asset Valuation Report', 'Capture acquisition cost and depreciation.'),
  ]),
  G('dash', 'R. Dashboard & MIS Reports', [
    R('dash-daily', 'Daily Fleet Dashboard'),
    R('dash-monthly', 'Monthly MIS Dashboard'),
    R('dash-vehicle-status', 'Vehicle Status Dashboard'),
    R('dash-fuel', 'Fuel Dashboard'),
    R('dash-maintenance', 'Maintenance Dashboard'),
    R('dash-compliance', 'Compliance Dashboard'),
    R('dash-driver', 'Driver Dashboard'),
    R('dash-efficiency', 'Fleet Efficiency Dashboard'),
    R('dash-top-utilized', 'Top 10 Utilized Vehicles'),
    R('dash-top-fuel', 'Top 10 Fuel Consumers'),
    R('dash-top-costly', 'Top 10 Costly Vehicles'),
    R('dash-idle', 'Idle Vehicle Dashboard'),
    R('dash-executive', 'Executive Management Dashboard'),
  ]),
  G('audit', 'S. Audit Reports', [
    R('audit-vehicle', 'Vehicle Audit Log'),
    R('audit-fuel', 'Fuel Audit Report'),
    R('audit-approval', 'Approval Audit Report'),
    R('audit-odometer', 'Odometer Change Log'),
    R('audit-user-activity', 'User Activity Log'),
    R('audit-master', 'Master Change Log'),
    R('audit-deleted', 'Deleted Records Report'),
  ]),
  G('church', 'T. Church / Institution Reports', [
    R('church-ministry', 'Ministry Vehicle Usage Report'),
    R('church-guest', 'Guest Vehicle Usage Report'),
    R('church-pastoral', 'Pastoral Vehicle Usage Report'),
    R('church-event', 'Event-wise Transportation Report'),
    R('church-outreach', 'Community Outreach Vehicle Report'),
    R('church-volunteer', 'Volunteer Transportation Report'),
    R('church-mission', 'Mission Trip Vehicle Report'),
    R('church-department-utilization', 'Department-wise Fleet Utilization Report'),
  ]),
];

const REPORT_MAP = new Map();
for (const group of CATALOG) {
  for (const report of group.reports) REPORT_MAP.set(report.type, { ...report, group: group.key });
}

/* Hidden alias kept so the original five report links and any saved bookmarks
   continue to work after the catalog was expanded. */
REPORT_MAP.set('audit-all', { type: 'audit-all', title: 'Fleet Audit History', group: 'audit' });

const ALIASES = {
  bookings: 'booking-register',
  attendance: 'driver-attendance',
  issues: 'incident-register',
  accidents: 'accident-register',
  audit: 'audit-all',
};

const DAY = 24 * 60 * 60 * 1000;

function catalog() {
  return CATALOG;
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function day(value) {
  return value ? String(value).slice(0, 10) : '';
}

function month(value) {
  return value ? String(value).slice(0, 7) : '';
}

function year(value) {
  return value ? String(value).slice(0, 4) : '';
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function r2(value) {
  return round2(num(value));
}

function daysBetween(from, to) {
  if (!from || !to) return null;
  return Math.round((new Date(`${to}T00:00:00Z`) - new Date(`${from}T00:00:00Z`)) / DAY);
}

function hoursBetween(from, to) {
  if (!from || !to) return null;
  const diff = new Date(to).getTime() - new Date(from).getTime();
  return Number.isFinite(diff) && diff >= 0 ? round2(diff / 3600000) : null;
}

function isoDay(value) {
  if (!value) return '';
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString().slice(0, 10) : day(value);
}

function unitClause(column, unitIds) {
  const ids = [...new Set((unitIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!ids.length) return '0';
  return `(${column} IS NULL OR ${column} IN (${ids.join(',')}))`;
}

function employeeUnitClause(unitIds) {
  const ids = [...new Set((unitIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!ids.length) return '0';
  const list = ids.join(',');
  return `(EXISTS (SELECT 1 FROM employee_units eu WHERE eu.employee_id = e.id AND eu.unit_id IN (${list}))
    OR (NOT EXISTS (SELECT 1 FROM employee_units eu WHERE eu.employee_id = e.id) AND e.unit_id IN (${list})))`;
}

function readDate(value) {
  const raw = String(value || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : '';
}

function readFilters(query = {}) {
  return {
    from: readDate(query.from),
    to: readDate(query.to),
    vehicleId: Number(query.vehicle) || null,
    driverId: Number(query.driver) || null,
    departmentId: Number(query.department) || null,
    category: String(query.category || '').trim(),
  };
}

function inRange(value, filters) {
  const date = isoDay(value);
  if (!date) return true;
  if (filters.from && date < filters.from) return false;
  if (filters.to && date > filters.to) return false;
  return true;
}

function matchesVehicle(row, filters) {
  return !filters.vehicleId || String(row.vehicleId || '') === String(filters.vehicleId);
}

function matchesDriver(row, filters) {
  return !filters.driverId || String(row.driverId || '') === String(filters.driverId);
}

function matchesDepartment(row, filters) {
  return !filters.departmentId || String(row.departmentId || '') === String(filters.departmentId);
}

function tripMatch(trip, filters) {
  return inRange(trip.startAt, filters)
    && matchesVehicle(trip, filters)
    && matchesDriver(trip, filters)
    && matchesDepartment(trip, filters);
}

function expenseMatch(expense, filters) {
  return inRange(expense.date, filters)
    && matchesVehicle(expense, filters)
    && (!filters.category || expense.category === filters.category);
}

function attendanceMatch(row, filters) {
  return inRange(row.date, filters) && matchesDriver(row, filters);
}

function issueMatch(row, filters) {
  return inRange(row.reportedAt, filters)
    && matchesVehicle(row, filters)
    && matchesDriver(row, filters);
}

function accidentMatch(row, filters) {
  return inRange(row.occurredAt, filters)
    && matchesVehicle(row, filters)
    && matchesDriver(row, filters);
}

function tripKm(trip) {
  return Math.max(0, r2(trip.distanceKm));
}

function sum(rows, read) {
  return round2(rows.reduce((total, row) => total + num(read(row)), 0));
}

function groupRows(rows, keyFn) {
  const map = new Map();
  for (const row of rows) {
    const key = keyFn(row) || '—';
    const list = map.get(key) || [];
    list.push(row);
    map.set(key, list);
  }
  return [...map.entries()];
}

function tripSummary(trips) {
  const completed = trips.filter((trip) => trip.status === 'COMPLETED');
  return {
    total: trips.length,
    completed: completed.length,
    open: trips.filter((trip) => !['COMPLETED', 'REJECTED'].includes(trip.status)).length,
    rejected: trips.filter((trip) => trip.status === 'REJECTED').length,
    km: sum(completed, tripKm),
    passengers: completed.reduce((total, trip) => total + num(trip.passengers), 0),
  };
}

function list(title, header, rows, extra = {}) {
  return {
    title,
    header,
    rows: rows.map((row) => row.map((cell) => (cell === undefined || cell === null ? '' : cell))),
    ...extra,
  };
}

function statusRows(rows) {
  return rows.map((row) => [
    row.label, row.requests, row.completed, row.km, row.passengers,
  ]);
}

function tag(value) {
  return String(value || '').trim();
}

function vehicleLabel(vehicle) {
  if (!vehicle) return '—';
  return vehicle.regNo || vehicle.reg_no || `#${vehicle.id}`;
}

function driverLabel(driver) {
  if (!driver) return '—';
  return driver.name || driver.driverName || `#${driver.id}`;
}

function expiryStatus(date) {
  if (!date) return '';
  const days = daysBetween(today(), date);
  if (days === null) return '';
  if (days < 0) return 'Expired';
  if (days <= 30) return 'Due soon';
  return 'Valid';
}

function expiryCell(date) {
  const days = date ? daysBetween(today(), date) : null;
  return days === null ? '' : days;
}

/* ------------------------------------------------------------------ */
/* Data loading                                                        */
/* ------------------------------------------------------------------ */

function loadVehicles(db, unitIds) {
  return db
    .prepare(
      `SELECT v.*, a.asset_code, a.asset_name, u.name AS unit_name
         FROM fleet_vehicles v
         LEFT JOIN assets a ON a.id = v.asset_id
         LEFT JOIN units u ON u.id = v.unit_id
        WHERE v.deleted_at IS NULL AND ${unitClause('v.unit_id', unitIds)}
        ORDER BY v.reg_no COLLATE NOCASE`
    )
    .all()
    .map((row) => ({
      id: row.id,
      regNo: row.reg_no,
      model: row.model,
      seats: num(row.seats),
      status: row.status,
      active: !!row.active,
      vehicleCategory: row.vehicle_category || '',
      ownership: row.ownership || 'OWNED',
      fuelType: row.fuel_type || '',
      engineNo: row.engine_no || '',
      chassisNo: row.chassis_no || '',
      registeredDate: row.registered_date || '',
      registrationExpiryDate: row.registration_expiry_date || '',
      insurancePolicyNo: row.insurance_policy_no || '',
      insurer: row.insurer || '',
      insuranceDate: row.insurance_date || '',
      insuranceExpiryDate: row.insurance_expiry_date || '',
      permitNo: row.permit_no || '',
      permitAuthority: row.permit_authority || '',
      permitDate: row.permit_date || '',
      permitExpiryDate: row.permit_expiry_date || '',
      roadTaxNo: row.road_tax_no || '',
      roadTaxDate: row.road_tax_date || '',
      roadTaxExpiryDate: row.road_tax_expiry_date || '',
      pollutionCertNo: row.pollution_cert_no || '',
      pollutionCertDate: row.pollution_cert_date || '',
      pollutionExpiryDate: row.pollution_expiry_date || '',
      odometerKm: row.odometer_km == null ? null : num(row.odometer_km),
      assetId: row.asset_id || null,
      assetCode: row.asset_code || '',
      assetName: row.asset_name || '',
      unitId: row.unit_id || null,
      unitName: row.unit_name || '',
    }));
}

function loadDrivers(db, unitIds) {
  return db
    .prepare(
      `SELECT e.id, e.employee_code, e.name, e.mobile, e.designation, e.status,
              e.department_id, d.name AS department_name, e.unit_id,
              p.license_no, p.license_expiry, p.active AS driver_active
         FROM employees e
         JOIN employee_driver_profiles p ON p.employee_id = e.id
         LEFT JOIN departments d ON d.id = e.department_id
        WHERE e.deleted_at IS NULL AND p.active = 1 AND ${employeeUnitClause(unitIds)}
        ORDER BY e.name COLLATE NOCASE`
    )
    .all()
    .map((row) => ({
      id: row.id,
      employeeCode: row.employee_code || '',
      name: row.name || '',
      mobile: row.mobile || '',
      designation: row.designation || '',
      status: row.status || '',
      departmentId: row.department_id || null,
      departmentName: row.department_name || '',
      unitId: row.unit_id || null,
      licenseNo: row.license_no || '',
      licenseExpiry: row.license_expiry || '',
      active: !!row.driver_active,
    }));
}

function loadTrips(db, unitIds, filters, viewAll, viewerDriverId) {
  const viewerClause = viewAll
    ? ''
    : ' AND (t.requester_id = ? OR (? IS NOT NULL AND t.driver_id = ?))';
  const params = viewAll ? [] : [filters.viewerUserId || 0, viewerDriverId, viewerDriverId];
  return db
    .prepare(
      `SELECT t.*, v.reg_no, v.model, v.seats,
              d.name AS department_name,
              e.name AS driver_name, e.employee_code AS driver_code,
              ru.name AS requester_name,
              su.name AS started_by_name,
              cu.name AS closed_by_name,
              vu.name AS verified_by_name
         FROM fleet_trips t
         LEFT JOIN fleet_vehicles v ON v.id = t.vehicle_id
         LEFT JOIN departments d ON d.id = t.department_id
         LEFT JOIN employees e ON e.id = t.driver_id
         LEFT JOIN users ru ON ru.id = t.requester_id
         LEFT JOIN users su ON su.id = t.started_by
         LEFT JOIN users cu ON cu.id = t.closed_by
         LEFT JOIN users vu ON vu.id = t.verified_by
        WHERE ${unitClause('t.unit_id', unitIds)}${viewerClause}
        ORDER BY t.start_at DESC, t.id DESC`
    )
    .all(...params)
    .map((row) => {
      const startKm = row.start_km == null ? null : num(row.start_km);
      const endKm = row.end_km == null ? null : num(row.end_km);
      const distanceKm = startKm != null && endKm != null && endKm > startKm ? round2(endKm - startKm) : null;
      return {
        id: row.id,
        bookingNo: row.booking_no,
        requesterId: row.requester_id,
        requesterName: row.requester_name || '',
        departmentId: row.department_id || null,
        departmentName: row.department_name || '',
        pickupName: row.pickup_name || '',
        dropName: row.drop_name || '',
        route: `${row.pickup_name || '—'} → ${row.drop_name || '—'}`,
        startAt: row.start_at,
        endAt: row.end_at,
        day: isoDay(row.start_at),
        passengers: num(row.passengers),
        purpose: row.purpose || '',
        employeeId: row.employee_id || '',
        mobile: row.mobile || '',
        travelCategory: row.travel_category || 'OTHERS',
        journeyDate: row.journey_date || '',
        startTime: row.start_time || '',
        returnRequired: !!row.return_required,
        expectedReturnAt: row.expected_return_at || '',
        priority: row.priority || 'NORMAL',
        specialRemarks: row.special_remarks || '',
        status: row.status,
        vehicleId: row.vehicle_id || null,
        vehicleRegNo: row.reg_no || '',
        vehicleModel: row.model || '',
        seats: num(row.seats),
        driverId: row.driver_id || null,
        driverName: row.driver_name || '',
        driverCode: row.driver_code || '',
        startKm,
        endKm,
        distanceKm,
        startedAt: row.started_at || '',
        closedAt: row.closed_at || '',
        completedAt: row.completed_at || '',
        assignedAt: row.assigned_at || '',
        forwardedAt: row.forwarded_at || '',
        transportApprovedAt: row.transport_approved_at || '',
        seniorApprovedAt: row.senior_approved_at || '',
        createdAt: row.created_at || '',
        holdReason: row.hold_reason || '',
        closureRemarks: row.closure_remarks || '',
        prayerPickupCount: num(row.prayer_pickup_count),
        unitId: row.unit_id || null,
        startGpsLat: row.start_gps_lat == null ? null : num(row.start_gps_lat),
        startGpsLng: row.start_gps_lng == null ? null : num(row.start_gps_lng),
        closureGpsLat: row.closure_gps_lat == null ? null : num(row.closure_gps_lat),
        closureGpsLng: row.closure_gps_lng == null ? null : num(row.closure_gps_lng),
      };
    });
}

function loadExpenses(db, unitIds) {
  return db
    .prepare(
      `SELECT x.*, v.reg_no, v.model,
              fc.card_last4, fc.provider AS card_provider,
              fp.id AS parent_id, fp.name AS parent_name, fp.provider AS parent_provider
         FROM fleet_vehicle_expenses x
         LEFT JOIN fleet_vehicles v ON v.id = x.vehicle_id
         LEFT JOIN fuel_cards fc ON fc.id = x.fuel_card_id
         LEFT JOIN fuel_parent_accounts fp ON fp.id = fc.parent_account_id
        WHERE x.deleted_at IS NULL AND ${unitClause('x.unit_id', unitIds)}
        ORDER BY x.expense_date DESC, x.id DESC`
    )
    .all()
    .map((row) => ({
      id: row.id,
      vehicleId: row.vehicle_id,
      vehicleRegNo: row.reg_no || '',
      vehicleModel: row.model || '',
      date: row.expense_date,
      day: day(row.expense_date),
      category: row.category,
      amount: round2(num(row.amount)),
      quantity: row.quantity == null ? null : num(row.quantity),
      rate: row.rate == null ? null : num(row.rate),
      vendor: row.vendor || '',
      billNo: row.bill_no || '',
      odometerKm: row.odometer_km == null ? null : num(row.odometer_km),
      remarks: row.remarks || '',
      paymentMethod: row.payment_method || 'cash',
      fuelCardId: row.fuel_card_id || null,
      cardLast4: row.card_last4 || '',
      provider: row.card_provider || row.parent_provider || '',
      parentId: row.parent_id || null,
      parentName: row.parent_name || '',
      unitId: row.unit_id || null,
    }));
}

function loadAttendance(db, unitIds) {
  return db
    .prepare(
      `SELECT a.*, e.name AS driver_name, e.employee_code AS driver_code
         FROM fleet_driver_attendance a
         LEFT JOIN employees e ON e.id = a.driver_id
        WHERE a.deleted_at IS NULL AND ${unitClause('a.unit_id', unitIds)}
        ORDER BY a.attendance_date DESC, a.id DESC`
    )
    .all()
    .map((row) => ({
      id: row.id,
      driverId: row.driver_id,
      driverName: row.driver_name || '',
      driverCode: row.driver_code || '',
      date: row.attendance_date,
      day: day(row.attendance_date),
      checkIn: row.check_in,
      checkOut: row.check_out,
      hours: round2(num(row.hours)),
      extraHours: round2(num(row.extra_hours)),
      status: row.status,
      shiftStatus: row.shift_status || 'ON_DUTY',
      remarks: row.remarks || '',
      unitId: row.unit_id || null,
    }));
}

function loadIssues(db, unitIds) {
  return db
    .prepare(
      `SELECT i.*, v.reg_no, t.booking_no, t.driver_id,
              e.name AS driver_name,
              au.name AS assigned_name, ru.name AS reported_name, cu.name AS resolved_name
         FROM fleet_trip_issues i
         LEFT JOIN fleet_vehicles v ON v.id = i.vehicle_id
         LEFT JOIN fleet_trips t ON t.id = i.trip_id
         LEFT JOIN employees e ON e.id = t.driver_id
         LEFT JOIN users au ON au.id = i.assigned_to
         LEFT JOIN users ru ON ru.id = i.reported_by
         LEFT JOIN users cu ON cu.id = i.resolved_by
        WHERE i.deleted_at IS NULL AND ${unitClause('i.unit_id', unitIds)}
        ORDER BY i.reported_at DESC, i.id DESC`
    )
    .all()
    .map((row) => ({
      id: row.id,
      tripId: row.trip_id || null,
      bookingNo: row.booking_no || '',
      vehicleId: row.vehicle_id,
      vehicleRegNo: row.reg_no || '',
      driverId: row.driver_id || null,
      driverName: row.driver_name || '',
      issueType: row.issue_type,
      severity: row.severity,
      description: row.description || '',
      locationName: row.location_name || '',
      status: row.status,
      assignedToName: row.assigned_name || '',
      resolutionRemarks: row.resolution_remarks || '',
      reportedByName: row.reported_name || '',
      resolvedByName: row.resolved_name || '',
      reportedAt: row.reported_at,
      resolvedAt: row.resolved_at || '',
      unitId: row.unit_id || null,
    }));
}

function loadAccidents(db, unitIds) {
  return db
    .prepare(
      `SELECT a.*, v.reg_no, t.booking_no, t.driver_id,
              e.name AS driver_name, ru.name AS reported_name, cu.name AS closed_name
         FROM fleet_accidents a
         LEFT JOIN fleet_vehicles v ON v.id = a.vehicle_id
         LEFT JOIN fleet_trips t ON t.id = a.trip_id
         LEFT JOIN employees e ON e.id = t.driver_id
         LEFT JOIN users ru ON ru.id = a.reported_by
         LEFT JOIN users cu ON cu.id = a.closed_by
        WHERE a.deleted_at IS NULL AND ${unitClause('a.unit_id', unitIds)}
        ORDER BY a.occurred_at DESC, a.id DESC`
    )
    .all()
    .map((row) => ({
      id: row.id,
      tripId: row.trip_id || null,
      bookingNo: row.booking_no || '',
      vehicleId: row.vehicle_id,
      vehicleRegNo: row.reg_no || '',
      driverId: row.driver_id || null,
      driverName: row.driver_name || '',
      occurredAt: row.occurred_at,
      day: isoDay(row.occurred_at),
      locationName: row.location_name || '',
      latitude: row.latitude == null ? null : num(row.latitude),
      longitude: row.longitude == null ? null : num(row.longitude),
      description: row.description || '',
      injuries: row.injuries || '',
      policeReportNo: row.police_report_no || '',
      severity: row.severity,
      status: row.status,
      closureRemarks: row.closure_remarks || '',
      reportedByName: row.reported_name || '',
      closedByName: row.closed_name || '',
      closedAt: row.closed_at || '',
      unitId: row.unit_id || null,
    }));
}

function loadUpdates(db, unitIds) {
  return db
    .prepare(
      `SELECT u.*, t.booking_no, t.vehicle_id, v.reg_no, t.driver_id, e.name AS driver_name
         FROM fleet_trip_updates u
         JOIN fleet_trips t ON t.id = u.trip_id
         LEFT JOIN fleet_vehicles v ON v.id = t.vehicle_id
         LEFT JOIN employees e ON e.id = t.driver_id
        WHERE ${unitClause('t.unit_id', unitIds)}
        ORDER BY u.created_at DESC, u.id DESC`
    )
    .all()
    .map((row) => ({
      id: row.id,
      tripId: row.trip_id,
      bookingNo: row.booking_no || '',
      updateType: row.update_type,
      locationName: row.location_name || '',
      latitude: row.latitude == null ? null : num(row.latitude),
      longitude: row.longitude == null ? null : num(row.longitude),
      passengers: row.passengers == null ? null : num(row.passengers),
      remarks: row.remarks || '',
      createdAt: row.created_at,
      day: isoDay(row.created_at),
      vehicleId: row.vehicle_id || null,
      vehicleRegNo: row.reg_no || '',
      driverId: row.driver_id || null,
      driverName: row.driver_name || '',
    }));
}

function loadFuelAccounts(db, unitIds) {
  const parents = db
    .prepare(
      `SELECT p.*, u.name AS unit_name
         FROM fuel_parent_accounts p
         LEFT JOIN units u ON u.id = p.unit_id
        WHERE p.deleted_at IS NULL AND ${unitClause('p.unit_id', unitIds)}
        ORDER BY p.provider, p.name`
    )
    .all();
  const cards = db
    .prepare(
      `SELECT c.*, p.name AS parent_name, p.provider AS parent_provider
         FROM fuel_cards c
         LEFT JOIN fuel_parent_accounts p ON p.id = c.parent_account_id
        WHERE c.deleted_at IS NULL AND ${unitClause('c.unit_id', unitIds)}
        ORDER BY c.provider, c.card_last4`
    )
    .all();
  const recharges = db
    .prepare(
      `SELECT r.*, p.name AS parent_name, p.provider
         FROM fuel_parent_recharges r
         JOIN fuel_parent_accounts p ON p.id = r.parent_account_id
        WHERE r.deleted_at IS NULL AND ${unitClause('p.unit_id', unitIds)}
        ORDER BY r.recharge_date DESC, r.id DESC`
    )
    .all();
  const legacy = db
    .prepare(
      `SELECT r.*, c.card_last4, c.provider, c.parent_account_id
         FROM fuel_card_recharges r
         JOIN fuel_cards c ON c.id = r.card_id
        WHERE r.deleted_at IS NULL AND ${unitClause('c.unit_id', unitIds)}
        ORDER BY r.recharge_date DESC, r.id DESC`
    )
    .all();
  return {
    parents: parents.map((row) => ({
      id: row.id,
      provider: row.provider,
      name: row.name,
      accountNo: row.account_no || '',
      status: row.status,
      remarks: row.remarks || '',
      unitId: row.unit_id || null,
      unitName: row.unit_name || '',
    })),
    cards: cards.map((row) => ({
      id: row.id,
      provider: row.provider,
      cardLast4: row.card_last4,
      holder: row.holder || '',
      status: row.status,
      minBalance: round2(num(row.min_balance)),
      parentAccountId: row.parent_account_id || null,
      parentName: row.parent_name || '',
      unitId: row.unit_id || null,
    })),
    recharges: recharges.map((row) => ({
      id: row.id,
      date: row.recharge_date,
      amount: round2(num(row.amount)),
      reference: row.reference || '',
      remarks: row.remarks || '',
      parentId: row.parent_account_id,
      parentName: row.parent_name || '',
      provider: row.provider || '',
      cardLast4: '',
      source: 'parent',
    })).concat(legacy.map((row) => ({
      id: row.id,
      date: row.recharge_date,
      amount: round2(num(row.amount)),
      reference: row.reference || '',
      remarks: row.remarks || '',
      parentId: row.parent_account_id || null,
      parentName: '',
      provider: row.provider || '',
      cardLast4: row.card_last4 || '',
      source: 'card',
    }))),
  };
}

function loadAudit(db, unitIds) {
  return db
    .prepare(
      `SELECT a.*, u.name AS user_name
         FROM audit_logs a
         LEFT JOIN users u ON u.id = a.user_id
        WHERE (a.entity_type LIKE 'fleet_%' OR a.entity_type LIKE 'fuel_%')
        ORDER BY a.created_at DESC, a.id DESC
        LIMIT 4000`
    )
    .all()
    .map((row) => ({
      id: row.id,
      userId: row.user_id,
      userName: row.user_name || '',
      action: row.action,
      entityType: row.entity_type,
      entityId: row.entity_id,
      oldValue: row.old_value || '',
      newValue: row.new_value || '',
      createdAt: row.created_at,
      day: isoDay(row.created_at),
    }));
}

function loadData(db, unitIds, user, options) {
  const filters = readFilters(options.query);
  filters.viewerUserId = user?.id || 0;
  const viewAll = !!options.viewAll;
  return {
    db,
    unitIds,
    user,
    filters,
    viewAll,
    vehicles: loadVehicles(db, unitIds),
    drivers: loadDrivers(db, unitIds),
    trips: loadTrips(db, unitIds, filters, viewAll, options.driverId ?? null),
    expenses: loadExpenses(db, unitIds),
    attendance: loadAttendance(db, unitIds),
    issues: loadIssues(db, unitIds),
    accidents: loadAccidents(db, unitIds),
    updates: loadUpdates(db, unitIds),
    ...loadFuelAccounts(db, unitIds),
    audit: loadAudit(db, unitIds),
  };
}

/* Per-vehicle kilometres from completed trips. */
function kmByVehicle(trips) {
  const map = new Map();
  for (const trip of trips) {
    if (trip.status !== 'COMPLETED' || !trip.distanceKm) continue;
    map.set(trip.vehicleId, round2((map.get(trip.vehicleId) || 0) + tripKm(trip)));
  }
  return map;
}

/* Apportion a set of expenses across trips of the same vehicle by distance.
   Returns rows keyed by an arbitrary trip attribute (driver, department...). */
function apportionExpenses(expenses, trips, keyFn) {
  const byVehicle = new Map();
  for (const trip of trips) {
    if (trip.status !== 'COMPLETED' || !trip.vehicleId || !trip.distanceKm) continue;
    const list = byVehicle.get(trip.vehicleId) || [];
    list.push(trip);
    byVehicle.set(trip.vehicleId, list);
  }
  const map = new Map();
  const add = (key, amount, quantity, km, tripId) => {
    const entry = map.get(key) || { key, amount: 0, quantity: 0, km: 0, tripIds: new Set() };
    entry.amount += amount;
    entry.quantity += quantity;
    entry.km += km;
    if (tripId != null) entry.tripIds.add(tripId);
    map.set(key, entry);
  };
  for (const expense of expenses) {
    const targets = byVehicle.get(expense.vehicleId) || [];
    const totalKm = targets.reduce((total, trip) => total + tripKm(trip), 0);
    if (!targets.length || totalKm <= 0) {
      add(keyFn({ key: 'Unallocated' }) || 'Unallocated', expense.amount, num(expense.quantity), 0);
      continue;
    }
    for (const trip of targets) {
      const share = tripKm(trip) / totalKm;
      add(keyFn(trip) || '—', expense.amount * share, num(expense.quantity) * share, tripKm(trip), trip.id);
    }
  }
  return [...map.values()].map((row) => ({
    key: row.key,
    amount: round2(row.amount),
    quantity: round2(row.quantity),
    km: round2(row.km),
    trips: row.tripIds.size,
  })).sort((a, b) => b.amount - a.amount);
}

function fuelRows(data) {
  return data.expenses.filter((expense) => expense.category === 'FUEL' && expenseMatch(expense, data.filters));
}

function maintenanceRows(data) {
  return data.expenses.filter(
    (expense) => ['SERVICE', 'REPAIR'].includes(expense.category) && expenseMatch(expense, data.filters)
  );
}

function tyreRows(data) {
  return data.expenses.filter((expense) => expense.category === 'TYRE' && expenseMatch(expense, data.filters));
}

function vehicleExpenseMap(expenses) {
  const map = new Map();
  for (const expense of expenses) {
    const entry = map.get(expense.vehicleId) || {};
    entry[expense.category] = round2((entry[expense.category] || 0) + expense.amount);
    map.set(expense.vehicleId, entry);
  }
  return map;
}

const BUILDERS = {};

/* ------------------------------------------------------------------ */
/* A. Master reports                                                   */
/* ------------------------------------------------------------------ */

Object.assign(BUILDERS, {
  'vehicle-master': (data) => list(
    'Vehicle Master Register',
    ['Reg No', 'Model', 'Category', 'Ownership', 'Seats', 'Fuel', 'Status', 'Unit', 'Asset', 'Odometer', 'Engine No', 'Chassis No', 'Registered'],
    data.vehicles.map((v) => [
      v.regNo, v.model, v.vehicleCategory || '—', v.ownership, v.seats, v.fuelType || '—',
      v.active ? v.status : `${v.status} · Inactive`, v.unitName || 'All units',
      v.assetCode ? `${v.assetCode} · ${v.assetName}` : '—',
      v.odometerKm == null ? '—' : v.odometerKm, v.engineNo || '—', v.chassisNo || '—',
      v.registeredDate || '—',
    ])
  ),

  'vehicle-category': (data) => {
    const groups = groupRows(data.vehicles, (v) => v.vehicleCategory || 'Uncategorised');
    return list(
      'Vehicle Category Report',
      ['Category', 'Vehicles', 'Active', 'In Service', 'Total Seats', 'Owned', 'Leased / Hired'],
      groups.map(([name, rows]) => [
        name, rows.length, rows.filter((v) => v.active).length,
        rows.filter((v) => v.status === 'IN_SERVICE').length,
        sum(rows, (v) => v.seats),
        rows.filter((v) => v.ownership === 'OWNED').length,
        rows.filter((v) => ['LEASED', 'HIRED'].includes(v.ownership)).length,
      ]).sort((a, b) => b[1] - a[1])
    );
  },

  'vehicle-capacity': (data) => list(
    'Vehicle Capacity Report',
    ['Reg No', 'Model', 'Category', 'Seats', 'Ownership', 'Status', 'Unit'],
    [...data.vehicles].sort((a, b) => b.seats - a.seats).map((v) => [
      v.regNo, v.model, v.vehicleCategory || '—', v.seats, v.ownership,
      v.active ? v.status : `${v.status} · Inactive`, v.unitName || 'All units',
    ])
  ),

  'vehicle-ownership': (data) => {
    const groups = groupRows(data.vehicles, (v) => v.ownership || 'OWNED');
    return list(
      'Vehicle Ownership Report',
      ['Ownership', 'Vehicles', 'Active', 'In Service', 'Total Seats'],
      groups.map(([name, rows]) => [
        name, rows.length, rows.filter((v) => v.active).length,
        rows.filter((v) => v.status === 'IN_SERVICE').length,
        sum(rows, (v) => v.seats),
      ]).sort((a, b) => b[1] - a[1])
    );
  },

  'driver-master': (data) => list(
    'Driver Master Register',
    ['Code', 'Name', 'Department', 'Mobile', 'Designation', 'License No', 'License Expiry', 'Status'],
    data.drivers.map((d) => [
      d.employeeCode, d.name, d.departmentName || '—', d.mobile || '—', d.designation || '—',
      d.licenseNo || '—', d.licenseExpiry || '—', d.status || '—',
    ])
  ),

  'route-master': (data) => {
    const trips = data.trips.filter((trip) => tripMatch(trip, data.filters));
    const groups = groupRows(trips, (trip) => trip.route);
    return list(
      'Route Master Report',
      ['Route', 'Trips', 'Completed', 'Km', 'Passengers', 'Last Trip'],
      groups.map(([name, rows]) => [
        name, rows.length, rows.filter((r) => r.status === 'COMPLETED').length,
        sum(rows.filter((r) => r.status === 'COMPLETED'), tripKm),
        rows.reduce((total, row) => total + row.passengers, 0),
        rows.map((row) => row.day).filter(Boolean).sort().pop() || '—',
      ]).sort((a, b) => b[1] - a[1])
    );
  },

  'fuel-station-master': (data) => {
    const spendByParent = new Map();
    const spendByCard = new Map();
    for (const expense of data.expenses.filter((e) => e.category === 'FUEL')) {
      if (expense.parentId) spendByParent.set(expense.parentId, round2((spendByParent.get(expense.parentId) || 0) + expense.amount));
      if (expense.fuelCardId) spendByCard.set(expense.fuelCardId, round2((spendByCard.get(expense.fuelCardId) || 0) + expense.amount));
    }
    const rechargeByParent = new Map();
    for (const recharge of data.recharges) {
      if (recharge.parentId) rechargeByParent.set(recharge.parentId, round2((rechargeByParent.get(recharge.parentId) || 0) + recharge.amount));
    }
    const rows = data.parents.map((parent) => {
      const cards = data.cards.filter((card) => card.parentAccountId === parent.id);
      const recharged = rechargeByParent.get(parent.id) || 0;
      const spent = spendByParent.get(parent.id) || 0;
      return [
        parent.provider, parent.name, parent.accountNo || '—', cards.length,
        recharged, spent, round2(recharged - spent), parent.status,
      ];
    });
    if (!rows.length) {
      const groups = groupRows(data.cards, (card) => card.provider || 'Fuel card');
      return list(
        'Fuel Station / Fuel Account Master',
        ['Provider', 'Parent Account', 'Account No', 'Cards', 'Recharged', 'Spent', 'Balance', 'Status'],
        groups.map(([provider, cards]) => [
          provider, 'No parent account', '—', cards.length,
          sum(data.recharges.filter((r) => r.provider === provider), (r) => r.amount),
          sum(cards, (c) => spendByCard.get(c.id) || 0), '—', '—',
        ])
      );
    }
    return list(
      'Fuel Station / Fuel Account Master',
      ['Provider', 'Parent Account', 'Account No', 'Cards', 'Recharged', 'Spent', 'Balance', 'Status'],
      rows
    );
  },

  'vehicle-documents': (data) => {
    const docs = [
      ['Registration / FC', 'registrationExpiryDate', ''],
      ['Insurance', 'insuranceExpiryDate', 'insurancePolicyNo'],
      ['Permit', 'permitExpiryDate', 'permitNo'],
      ['Road Tax', 'roadTaxExpiryDate', 'roadTaxNo'],
      ['Pollution Certificate', 'pollutionExpiryDate', 'pollutionCertNo'],
    ];
    const rows = [];
    for (const vehicle of data.vehicles) {
      for (const [label, dateKey, numberKey] of docs) {
        const expiry = vehicle[dateKey];
        if (!expiry && !(numberKey && vehicle[numberKey])) continue;
        rows.push([
          vehicle.regNo, label, numberKey ? (vehicle[numberKey] || '—') : '—',
          '', expiry || '—', expiryCell(expiry), expiryStatus(expiry) || 'Not recorded',
        ]);
      }
    }
    return list(
      'Vehicle Document Register',
      ['Vehicle', 'Document', 'Number', 'Issued', 'Expiry', 'Days Left', 'Status'],
      rows.sort((a, b) => String(a[4]).localeCompare(String(b[4])))
    );
  },

  'driver-licenses': (data) => list(
    'Driver License Register',
    ['Code', 'Driver', 'Department', 'License No', 'Expiry', 'Days Left', 'Status'],
    data.drivers.filter((d) => d.licenseNo || d.licenseExpiry).map((d) => [
      d.employeeCode, d.name, d.departmentName || '—', d.licenseNo || '—',
      d.licenseExpiry || '—', expiryCell(d.licenseExpiry), expiryStatus(d.licenseExpiry) || 'Not recorded',
    ])
  ),
});

/* ------------------------------------------------------------------ */
/* B. Booking reports                                                  */
/* ------------------------------------------------------------------ */

function bookingRows(trips, data) {
  return trips.filter((trip) => tripMatch(trip, data.filters));
}

function bookingList(title, data) {
  const trips = bookingRows(data.trips, data);
  return list(
    title,
    ['Booking', 'Date', 'Status', 'Requester', 'Department', 'Route', 'Passengers', 'Vehicle', 'Driver', 'Travel Category', 'Priority'],
    trips.map((trip) => [
      trip.bookingNo, trip.day, trip.status, trip.requesterName || '—', trip.departmentName || '—',
      trip.route, trip.passengers, trip.vehicleRegNo || '—', trip.driverName || '—',
      trip.travelCategory, trip.priority,
    ])
  );
}

Object.assign(BUILDERS, {
  'booking-register': (data) => bookingList('Vehicle Request Register', data),

  'booking-summary': (data) => {
    const trips = bookingRows(data.trips, data);
    const groups = groupRows(trips, (trip) => trip.status);
    return list(
      'Vehicle Booking Summary',
      ['Status', 'Requests', 'Passengers', 'Distance Km', '% of Requests'],
      groups.map(([status, rows]) => [
        status, rows.length, rows.reduce((total, row) => total + row.passengers, 0),
        sum(rows.filter((row) => row.status === 'COMPLETED'), tripKm),
        trips.length ? round2((rows.length / trips.length) * 100) : 0,
      ]).sort((a, b) => b[1] - a[1])
    );
  },

  'booking-open': (data) => list(
    'Open Booking Report',
    ['Booking', 'Date', 'Status', 'Requester', 'Department', 'Route', 'Vehicle', 'Driver', 'Age Days', 'Priority'],
    bookingRows(data.trips, data)
      .filter((trip) => !['COMPLETED', 'REJECTED'].includes(trip.status))
      .map((trip) => [
        trip.bookingNo, trip.day, trip.status, trip.requesterName || '—', trip.departmentName || '—',
        trip.route, trip.vehicleRegNo || '—', trip.driverName || '—',
        daysBetween(trip.day, today()), trip.priority,
      ])
  ),

  'booking-closed': (data) => bookingList('Closed Booking Report', {
    ...data,
    trips: data.trips.filter((trip) => trip.status === 'COMPLETED'),
  }),

  'booking-cancelled': (data) => bookingList('Cancelled / Rejected Booking Report', {
    ...data,
    trips: data.trips.filter((trip) => trip.status === 'REJECTED'),
  }),

  'booking-approval-pending': (data) => list(
    'Booking Approval Pending Report',
    ['Booking', 'Date', 'Status', 'Requester', 'Department', 'Route', 'Vehicle', 'Forwarded', 'Age Days'],
    bookingRows(data.trips, data)
      .filter((trip) => ['PENDING', 'HOLD', 'SENIOR_APPROVAL'].includes(trip.status))
      .map((trip) => [
        trip.bookingNo, trip.day, trip.status, trip.requesterName || '—', trip.departmentName || '—',
        trip.route, trip.vehicleRegNo || '—', trip.forwardedAt ? day(trip.forwardedAt) : '—',
        daysBetween(trip.day, today()),
      ])
  ),

  'booking-transport-approved': (data) => list(
    'Transport Head Approval Report',
    ['Booking', 'Date', 'Status', 'Requester', 'Department', 'Route', 'Transport Approved At', 'Vehicle', 'Driver'],
    bookingRows(data.trips, data)
      .filter((trip) => trip.transportApprovedAt)
      .map((trip) => [
        trip.bookingNo, trip.day, trip.status, trip.requesterName || '—', trip.departmentName || '—',
        trip.route, trip.transportApprovedAt, trip.vehicleRegNo || '—', trip.driverName || '—',
      ])
  ),

  'booking-management-approved': (data) => list(
    'Management Approval Report',
    ['Booking', 'Date', 'Status', 'Requester', 'Department', 'Route', 'Management Approved At', 'Vehicle', 'Driver'],
    bookingRows(data.trips, data)
      .filter((trip) => trip.seniorApprovedAt)
      .map((trip) => [
        trip.bookingNo, trip.day, trip.status, trip.requesterName || '—', trip.departmentName || '—',
        trip.route, trip.seniorApprovedAt, trip.vehicleRegNo || '—', trip.driverName || '—',
      ])
  ),

  'booking-rejected': (data) => list(
    'Rejected Requests Report',
    ['Booking', 'Date', 'Requester', 'Department', 'Route', 'Reason / Remarks'],
    bookingRows(data.trips, data)
      .filter((trip) => trip.status === 'REJECTED')
      .map((trip) => [
        trip.bookingNo, trip.day, trip.requesterName || '—', trip.departmentName || '—',
        trip.route, trip.remarks || trip.holdReason || '—',
      ])
  ),

  'booking-by-department': (data) => {
    const groups = groupRows(bookingRows(data.trips, data), (trip) => trip.departmentName);
    return list(
      'Department-wise Booking Report',
      ['Department', 'Requests', 'Completed', 'Rejected', 'Km', 'Passengers', 'Avg Km / Trip'],
      groups.map(([name, rows]) => {
        const completed = rows.filter((row) => row.status === 'COMPLETED');
        const km = sum(completed, tripKm);
        return [
          name, rows.length, completed.length, rows.filter((row) => row.status === 'REJECTED').length,
          km, rows.reduce((total, row) => total + row.passengers, 0),
          completed.length ? round2(km / completed.length) : 0,
        ];
      }).sort((a, b) => b[1] - a[1])
    );
  },

  'booking-by-user': (data) => {
    const groups = groupRows(bookingRows(data.trips, data), (trip) => trip.requesterName);
    return list(
      'User-wise Booking Report',
      ['Requester', 'Requests', 'Completed', 'Rejected', 'Km', 'Passengers', 'Last Request'],
      groups.map(([name, rows]) => [
        name, rows.length, rows.filter((row) => row.status === 'COMPLETED').length,
        rows.filter((row) => row.status === 'REJECTED').length,
        sum(rows.filter((row) => row.status === 'COMPLETED'), tripKm),
        rows.reduce((total, row) => total + row.passengers, 0),
        rows.map((row) => row.day).filter(Boolean).sort().pop() || '—',
      ]).sort((a, b) => b[1] - a[1])
    );
  },

  'booking-by-event': (data) => {
    const groups = groupRows(bookingRows(data.trips, data), (trip) => trip.travelCategory);
    return list(
      'Event / Travel Category Report',
      ['Travel Category', 'Requests', 'Completed', 'Km', 'Passengers'],
      groups.map(([name, rows]) => [
        name, rows.length, rows.filter((row) => row.status === 'COMPLETED').length,
        sum(rows.filter((row) => row.status === 'COMPLETED'), tripKm),
        rows.reduce((total, row) => total + row.passengers, 0),
      ]).sort((a, b) => b[1] - a[1])
    );
  },
});

/* ------------------------------------------------------------------ */
/* C. Allocation reports                                               */
/* ------------------------------------------------------------------ */

Object.assign(BUILDERS, {
  'allocation-register': (data) => list(
    'Vehicle Allocation Register',
    ['Booking', 'Allocated At', 'Start', 'End', 'Vehicle', 'Driver', 'Department', 'Status'],
    bookingRows(data.trips, data)
      .filter((trip) => trip.vehicleId)
      .map((trip) => [
        trip.bookingNo, trip.assignedAt || '—', trip.startAt, trip.endAt,
        trip.vehicleRegNo, trip.driverName || '—', trip.departmentName || '—', trip.status,
      ])
  ),

  'allocation-pending': (data) => list(
    'Allocation Pending Report',
    ['Booking', 'Requested On', 'Status', 'Requester', 'Department', 'Route', 'Passengers', 'Priority'],
    bookingRows(data.trips, data)
      .filter((trip) => !trip.vehicleId && ['PENDING', 'HOLD', 'SENIOR_APPROVAL'].includes(trip.status))
      .map((trip) => [
        trip.bookingNo, trip.day, trip.status, trip.requesterName || '—', trip.departmentName || '—',
        trip.route, trip.passengers, trip.priority,
      ])
  ),

  'allocation-history': (data) => list(
    'Allocation History Report',
    ['Booking', 'Allocated At', 'Vehicle', 'Driver', 'Start', 'End', 'Status'],
    bookingRows(data.trips, data)
      .filter((trip) => trip.assignedAt)
      .map((trip) => [
        trip.bookingNo, trip.assignedAt, trip.vehicleRegNo || '—', trip.driverName || '—',
        trip.startAt, trip.endAt, trip.status,
      ])
  ),

  'driver-allocation': (data) => {
    const groups = groupRows(
      bookingRows(data.trips, data).filter((trip) => trip.driverId),
      (trip) => trip.driverName
    );
    return list(
      'Driver Allocation Report',
      ['Driver', 'Allocations', 'Completed', 'Km', 'Last Allocated', 'Status'],
      groups.map(([name, rows]) => [
        name, rows.length, rows.filter((row) => row.status === 'COMPLETED').length,
        sum(rows.filter((row) => row.status === 'COMPLETED'), tripKm),
        rows.map((row) => row.assignedAt || row.day).filter(Boolean).sort().pop() || '—',
        rows.some((row) => ['ASSIGNED', 'STARTED', 'PENDING_VERIFICATION'].includes(row.status))
          ? 'On duty' : 'Available',
      ]).sort((a, b) => b[1] - a[1])
    );
  },

  'vehicle-availability': (data) => {
    const now = new Date().toISOString();
    const activeTrips = data.trips.filter((trip) => ['ASSIGNED', 'STARTED', 'PENDING_VERIFICATION'].includes(trip.status));
    return list(
      'Vehicle Availability Report',
      ['Vehicle', 'Model', 'Seats', 'Status', 'Current Booking', 'Current Driver', 'Next Booking'],
      data.vehicles.filter((vehicle) => vehicle.active).map((vehicle) => {
        const current = activeTrips.find(
          (trip) => trip.vehicleId === vehicle.id && trip.startAt <= now && trip.endAt >= now
        );
        const next = activeTrips
          .filter((trip) => trip.vehicleId === vehicle.id && trip.startAt > now)
          .sort((a, b) => String(a.startAt).localeCompare(String(b.startAt)))[0];
        return [
          vehicle.regNo, vehicle.model, vehicle.seats,
          vehicle.status === 'IN_SERVICE' ? 'In service' : (current ? 'Allocated' : 'Available'),
          current ? current.bookingNo : '—', current ? current.driverName || '—' : '—',
          next ? `${next.bookingNo} · ${day(next.startAt)}` : '—',
        ];
      })
    );
  },

  'vehicle-occupancy': (data) => list(
    'Vehicle Occupancy Report',
    ['Booking', 'Date', 'Vehicle', 'Model', 'Seats', 'Passengers', 'Occupancy %', 'Driver', 'Department'],
    bookingRows(data.trips, data)
      .filter((trip) => trip.vehicleId)
      .map((trip) => [
        trip.bookingNo, trip.day, trip.vehicleRegNo, trip.vehicleModel,
        trip.seats, trip.passengers,
        trip.seats > 0 ? round2((trip.passengers / trip.seats) * 100) : 0,
        trip.driverName || '—', trip.departmentName || '—',
      ])
  ),

  'vehicle-utilization': (data) => {
    const trips = bookingRows(data.trips, data);
    return list(
      'Vehicle Utilization Report',
      ['Vehicle', 'Model', 'Trips', 'Completed', 'Km', 'Passengers', 'Avg Km / Trip', 'Utilization Days'],
      data.vehicles.map((vehicle) => {
        const rows = trips.filter((trip) => trip.vehicleId === vehicle.id);
        const completed = rows.filter((trip) => trip.status === 'COMPLETED');
        const km = sum(completed, tripKm);
        return [
          vehicle.regNo, vehicle.model, rows.length, completed.length, km,
          rows.reduce((total, row) => total + row.passengers, 0),
          completed.length ? round2(km / completed.length) : 0,
          new Set(completed.map((row) => row.day)).size,
        ];
      }).sort((a, b) => b[4] - a[4])
    );
  },

  'vehicle-standby': (data) => {
    const trips = bookingRows(data.trips, data);
    const used = new Set(trips.filter((trip) => trip.vehicleId).map((trip) => trip.vehicleId));
    return list(
      'Standby Vehicle Report',
      ['Vehicle', 'Model', 'Category', 'Seats', 'Status', 'Last Trip'],
      data.vehicles.filter((vehicle) => !used.has(vehicle.id)).map((vehicle) => {
        const last = data.trips
          .filter((trip) => trip.vehicleId === vehicle.id)
          .map((trip) => trip.day).filter(Boolean).sort().pop();
        return [
          vehicle.regNo, vehicle.model, vehicle.vehicleCategory || '—', vehicle.seats,
          vehicle.active ? vehicle.status : `${vehicle.status} · Inactive`, last || 'Never used',
        ];
      })
    );
  },
});

/* ------------------------------------------------------------------ */
/* D. Trip reports                                                     */
/* ------------------------------------------------------------------ */

function tripRegister(title, data, predicate) {
  return list(
    title,
    ['Booking', 'Date', 'Status', 'Vehicle', 'Driver', 'From', 'To', 'Start Km', 'End Km', 'Km', 'Passengers', 'Department'],
    bookingRows(data.trips, data)
      .filter(predicate || (() => true))
      .map((trip) => [
        trip.bookingNo, trip.day, trip.status, trip.vehicleRegNo || '—', trip.driverName || '—',
        trip.pickupName || '—', trip.dropName || '—',
        trip.startKm == null ? '—' : trip.startKm, trip.endKm == null ? '—' : trip.endKm,
        trip.distanceKm == null ? '—' : trip.distanceKm, trip.passengers, trip.departmentName || '—',
      ])
  );
}

function tripGroupReport(title, data, keyFn, label) {
  const groups = groupRows(bookingRows(data.trips, data), keyFn);
  return list(
    title,
    [label, 'Trips', 'Completed', 'Km', 'Passengers', 'Avg Km / Trip', 'Last Trip'],
    groups.map(([name, rows]) => {
      const completed = rows.filter((row) => row.status === 'COMPLETED');
      const km = sum(completed, tripKm);
      return [
        name, rows.length, completed.length, km,
        rows.reduce((total, row) => total + row.passengers, 0),
        completed.length ? round2(km / completed.length) : 0,
        rows.map((row) => row.day).filter(Boolean).sort().pop() || '—',
      ];
    }).sort((a, b) => b[3] - a[3])
  );
}

function startHour(trip) {
  const value = String(trip.startAt || '');
  const match = value.match(/T(\d{2}):/);
  return match ? Number(match[1]) : null;
}

Object.assign(BUILDERS, {
  'trip-register': (data) => tripRegister('Trip Sheet Register', data),
  'trip-daily': (data) => tripGroupReport('Daily Trip Report', data, (trip) => trip.day, 'Date'),
  'trip-monthly': (data) => tripGroupReport('Monthly Trip Report', data, (trip) => month(trip.startAt), 'Month'),
  'trip-by-vehicle': (data) => tripGroupReport('Vehicle-wise Trip Report', data, (trip) => trip.vehicleRegNo, 'Vehicle'),
  'trip-by-driver': (data) => tripGroupReport('Driver-wise Trip Report', data, (trip) => trip.driverName, 'Driver'),
  'trip-by-route': (data) => tripGroupReport('Route-wise Trip Report', data, (trip) => trip.route, 'Route'),
  'trip-by-passenger': (data) => tripGroupReport(
    'Passenger-wise Trip Report', data,
    (trip) => `${trip.passengers} passenger${trip.passengers === 1 ? '' : 's'}`,
    'Passenger Band'
  ),
  'trip-by-department': (data) => tripGroupReport('Department-wise Trip Report', data, (trip) => trip.departmentName, 'Department'),
  'trip-long-distance': (data) => tripRegister('Long Distance Trip Report', data, (trip) => tripKm(trip) >= 100),
  'trip-night': (data) => tripRegister(
    'Night Travel Report', data,
    (trip) => {
      const hour = startHour(trip);
      return hour !== null && (hour >= 20 || hour < 6);
    }
  ),
  'trip-local': (data) => tripRegister('Local Travel Report', data, (trip) => tripKm(trip) > 0 && tripKm(trip) <= 50),
  'trip-outstation': (data) => tripRegister(
    'Outstation Trip Report', data,
    (trip) => trip.returnRequired || tripKm(trip) > 100
  ),
  'trip-history': (data) => tripRegister('Travel History Report', data),
  'trip-exceptions': (data) => list(
    'Trip Exception Report',
    ['Booking', 'Date', 'Status', 'Vehicle', 'Driver', 'Exception'],
    bookingRows(data.trips, data).flatMap((trip) => {
      const exceptions = [];
      if (trip.status === 'REJECTED') exceptions.push('Rejected');
      if (trip.status === 'COMPLETED' && trip.distanceKm == null) exceptions.push('Missing odometer readings');
      if (trip.status === 'COMPLETED' && !trip.driverId) exceptions.push('No driver recorded');
      if (trip.status === 'COMPLETED' && !trip.vehicleId) exceptions.push('No vehicle recorded');
      if (trip.status === 'PENDING_VERIFICATION') exceptions.push('Awaiting transport verification');
      return exceptions.map((reason) => [
        trip.bookingNo, trip.day, trip.status, trip.vehicleRegNo || '—',
        trip.driverName || '—', reason,
      ]);
    })
  ),
});

/* ------------------------------------------------------------------ */
/* E. Kilometer reports                                                */
/* ------------------------------------------------------------------ */

Object.assign(BUILDERS, {
  'odometer-register': (data) => {
    const lastTrip = new Map();
    for (const trip of data.trips) {
      if (!trip.vehicleId) continue;
      const current = lastTrip.get(trip.vehicleId);
      if (!current || String(trip.startAt) > String(current.startAt)) lastTrip.set(trip.vehicleId, trip);
    }
    return list(
      'Odometer Register',
      ['Vehicle', 'Model', 'Master Odometer', 'Last Trip End Km', 'Last Trip Date', 'Difference'],
      data.vehicles.map((vehicle) => {
        const trip = lastTrip.get(vehicle.id);
        const master = vehicle.odometerKm;
        const lastEnd = trip && trip.endKm != null ? trip.endKm : null;
        return [
          vehicle.regNo, vehicle.model, master == null ? '—' : master,
          lastEnd == null ? '—' : lastEnd, trip ? trip.day : '—',
          master != null && lastEnd != null ? round2(master - lastEnd) : '—',
        ];
      })
    );
  },

  'km-daily': (data) => {
    const groups = groupRows(
      bookingRows(data.trips, data).filter((trip) => trip.status === 'COMPLETED'),
      (trip) => trip.day
    );
    return list(
      'Daily Kilometer Report',
      ['Date', 'Trips', 'Km', 'Passengers', 'Avg Km / Trip', 'Vehicles Used'],
      groups.map(([name, rows]) => [
        name, rows.length, sum(rows, tripKm),
        rows.reduce((total, row) => total + row.passengers, 0),
        rows.length ? round2(sum(rows, tripKm) / rows.length) : 0,
        new Set(rows.map((row) => row.vehicleId).filter(Boolean)).size,
      ]).sort((a, b) => String(b[0]).localeCompare(String(a[0])))
    );
  },

  'km-vehicle-summary': (data) => {
    const trips = bookingRows(data.trips, data);
    return list(
      'Vehicle Kilometer Summary',
      ['Vehicle', 'Model', 'Trips', 'Km', 'Avg Km / Trip', 'Longest Trip', 'Last End Km'],
      data.vehicles.map((vehicle) => {
        const completed = trips.filter((trip) => trip.vehicleId === vehicle.id && trip.status === 'COMPLETED' && trip.distanceKm);
        const km = sum(completed, tripKm);
        return [
          vehicle.regNo, vehicle.model, completed.length, km,
          completed.length ? round2(km / completed.length) : 0,
          completed.length ? Math.max(...completed.map(tripKm)) : 0,
          completed.length ? completed.sort((a, b) => String(b.startAt).localeCompare(String(a.startAt)))[0].endKm : '—',
        ];
      }).sort((a, b) => b[3] - a[3])
    );
  },

  'km-excess': (data) => tripRegister(
    'Excess Running Report', data,
    (trip) => trip.status === 'COMPLETED' && tripKm(trip) > 150
  ),

  'km-low-usage': (data) => {
    const trips = bookingRows(data.trips, data);
    return list(
      'Low Usage Vehicle Report',
      ['Vehicle', 'Model', 'Category', 'Trips', 'Km', 'Last Trip'],
      data.vehicles.map((vehicle) => {
        const rows = trips.filter((trip) => trip.vehicleId === vehicle.id && trip.status === 'COMPLETED');
        return [
          vehicle.regNo, vehicle.model, vehicle.vehicleCategory || '—', rows.length,
          sum(rows, tripKm),
          rows.map((row) => row.day).filter(Boolean).sort().pop() || 'Never used',
        ];
      }).filter((row) => num(row[3]) === 0 || num(row[4]) < 50)
    );
  },

  'km-correction-log': (data) => {
    const rows = data.audit.filter((entry) => {
      if (data.filters.from && entry.day < data.filters.from) return false;
      if (data.filters.to && entry.day > data.filters.to) return false;
      return entry.entityType === 'fleet_trip_odometer'
        || /odometer|start_km|end_km/i.test(`${entry.oldValue} ${entry.newValue}`);
    });
    return list(
      'Kilometer Correction Log',
      ['Timestamp', 'User', 'Action', 'Entity', 'Previous', 'New'],
      rows.map((entry) => [
        entry.createdAt, entry.userName || `#${entry.userId || ''}`, entry.action,
        `${entry.entityType} #${entry.entityId || ''}`, entry.oldValue || '—', entry.newValue || '—',
      ])
    );
  },

  'km-by-driver': (data) => tripGroupReport('Driver-wise Kilometer Report', data, (trip) => trip.driverName, 'Driver'),
  'km-by-route': (data) => tripGroupReport('Route-wise Kilometer Analysis', data, (trip) => trip.route, 'Route'),
});

/* ------------------------------------------------------------------ */
/* F. Fuel reports                                                     */
/* ------------------------------------------------------------------ */

function completedTrips(data) {
  return bookingRows(data.trips, data).filter((trip) => trip.status === 'COMPLETED');
}

function vehicleFuelEfficiency(data) {
  const trips = completedTrips(data);
  const fuel = fuelRows(data);
  return data.vehicles.map((vehicle) => {
    const fills = fuel.filter((expense) => expense.vehicleId === vehicle.id);
    const vehicleTrips = trips.filter((trip) => trip.vehicleId === vehicle.id);
    const km = sum(vehicleTrips, tripKm);
    const litres = sum(fills, (fill) => fill.quantity);
    const amount = sum(fills, (fill) => fill.amount);
    return {
      vehicle,
      fills: fills.length,
      litres: round2(litres),
      amount: round2(amount),
      km: round2(km),
      kmPerLitre: litres > 0 ? round2(km / litres) : 0,
      costPerKm: km > 0 ? round2(amount / km) : 0,
      rate: litres > 0 ? round2(amount / litres) : 0,
    };
  });
}

Object.assign(BUILDERS, {
  'fuel-issue-register': (data) => list(
    'Fuel Issue Register',
    ['Date', 'Vehicle', 'Litres', 'Rate', 'Amount', 'Odometer', 'Provider', 'Card', 'Vendor', 'Bill No'],
    fuelRows(data).map((fill) => [
      fill.date, fill.vehicleRegNo || '—', fill.quantity == null ? '—' : fill.quantity,
      fill.rate == null ? '—' : fill.rate, fill.amount,
      fill.odometerKm == null ? '—' : fill.odometerKm, fill.provider || '—',
      fill.cardLast4 ? `•••• ${fill.cardLast4}` : '—', fill.vendor || '—', fill.billNo || '—',
    ])
  ),

  'fuel-consumption': (data) => {
    const rows = vehicleFuelEfficiency(data);
    const total = {
      litres: sum(rows, (row) => row.litres),
      amount: sum(rows, (row) => row.amount),
      km: sum(rows, (row) => row.km),
    };
    return list(
      'Fuel Consumption Report',
      ['Vehicle', 'Model', 'Fills', 'Litres', 'Amount', 'Km', 'KM / Litre', 'Cost / KM'],
      rows.map((row) => [
        row.vehicle.regNo, row.vehicle.model, row.fills, row.litres, row.amount,
        row.km, row.kmPerLitre || '—', row.costPerKm || '—',
      ]).concat([[
        'Fleet total', '', sum(rows, (row) => row.fills), total.litres, total.amount,
        total.km, total.litres > 0 ? round2(total.km / total.litres) : '—',
        total.km > 0 ? round2(total.amount / total.km) : '—',
      ]])
    );
  },

  'fuel-by-vehicle': (data) => list(
    'Vehicle-wise Fuel Consumption',
    ['Vehicle', 'Model', 'Fills', 'Litres', 'Amount', 'KM', 'KM / Litre', 'Cost / KM'],
    vehicleFuelEfficiency(data)
      .filter((row) => row.fills)
      .sort((a, b) => b.amount - a.amount)
      .map((row) => [
        row.vehicle.regNo, row.vehicle.model, row.fills, row.litres, row.amount,
        row.km, row.kmPerLitre || '—', row.costPerKm || '—',
      ])
  ),

  'fuel-by-driver': (data) => {
    const groups = apportionExpenses(fuelRows(data), completedTrips(data), (trip) => trip.driverName);
    return list(
      'Driver-wise Fuel Consumption',
      ['Driver', 'Amount', 'Litres', 'Km', 'Cost / KM', 'KM / Litre'],
      groups.map((row) => [
        row.key, row.amount, row.quantity, row.km,
        row.km > 0 ? round2(row.amount / row.km) : '—',
        row.quantity > 0 ? round2(row.km / row.quantity) : '—',
      ])
    );
  },

  'fuel-monthly': (data) => {
    const groups = groupRows(fuelRows(data), (fill) => month(fill.date));
    return list(
      'Monthly Fuel Summary',
      ['Month', 'Fills', 'Litres', 'Amount', 'Avg Rate', 'Vehicles'],
      groups.map(([name, rows]) => {
        const litres = sum(rows, (row) => row.quantity);
        return [
          name || '—', rows.length, round2(litres), sum(rows, (row) => row.amount),
          litres > 0 ? round2(sum(rows, (row) => row.amount) / litres) : '—',
          new Set(rows.map((row) => row.vehicleId)).size,
        ];
      }).sort((a, b) => String(b[0]).localeCompare(String(a[0])))
    );
  },

  'fuel-cost': (data) => {
    const rows = vehicleFuelEfficiency(data);
    return list(
      'Fuel Cost Report',
      ['Vehicle', 'Model', 'Fills', 'Litres', 'Fuel Cost', 'KM', 'Cost / KM'],
      rows.filter((row) => row.fills).sort((a, b) => b.amount - a.amount).map((row) => [
        row.vehicle.regNo, row.vehicle.model, row.fills, row.litres, row.amount,
        row.km, row.costPerKm || '—',
      ]).concat([[
        'Total', '', sum(rows, (row) => row.fills), sum(rows, (row) => row.litres),
        sum(rows, (row) => row.amount), sum(rows, (row) => row.km),
        sum(rows, (row) => row.km) > 0 ? round2(sum(rows, (row) => row.amount) / sum(rows, (row) => row.km)) : '—',
      ]])
    );
  },

  'fuel-efficiency': (data) => list(
    'Fuel Efficiency Report',
    ['Vehicle', 'Model', 'Fills', 'Litres', 'KM', 'KM / Litre', 'Cost / KM', 'Rating'],
    vehicleFuelEfficiency(data).filter((row) => row.fills && row.km > 0).map((row) => [
      row.vehicle.regNo, row.vehicle.model, row.fills, row.litres, row.km,
      row.kmPerLitre, row.costPerKm,
      row.kmPerLitre >= 12 ? 'Good' : row.kmPerLitre >= 8 ? 'Average' : 'Review',
    ]).sort((a, b) => b[5] - a[5])
  ),

  'fuel-mileage': (data) => list(
    'Mileage Report',
    ['Vehicle', 'Model', 'KM', 'Litres', 'Mileage (KM/L)', 'Cost / KM', 'Last Odometer'],
    vehicleFuelEfficiency(data).filter((row) => row.fills).map((row) => {
      const fills = fuelRows(data).filter((fill) => fill.vehicleId === row.vehicle.id && fill.odometerKm != null);
      const last = fills.sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
      return [
        row.vehicle.regNo, row.vehicle.model, row.km, row.litres,
        row.kmPerLitre || '—', row.costPerKm || '—', last ? last.odometerKm : '—',
      ];
    })
  ),

  'fuel-variance': (data) => {
    const rows = vehicleFuelEfficiency(data).filter((row) => row.fills && row.km > 0 && row.litres > 0);
    const fleet = rows.length ? round2(rows.reduce((total, row) => total + row.kmPerLitre, 0) / rows.length) : 0;
    return list(
      'Fuel Variance Report',
      ['Vehicle', 'Model', 'KM / Litre', 'Fleet Average', 'Variance', 'Status'],
      rows.map((row) => [
        row.vehicle.regNo, row.vehicle.model, row.kmPerLitre, fleet,
        round2(row.kmPerLitre - fleet),
        row.kmPerLitre < fleet * 0.8 ? 'Below fleet average' : 'Normal',
      ]).sort((a, b) => a[4] - b[4])
    );
  },

  'fuel-theft': (data) => {
    const rows = [];
    const byVehicle = new Map();
    for (const fill of fuelRows(data)) {
      const list = byVehicle.get(fill.vehicleId) || [];
      list.push(fill);
      byVehicle.set(fill.vehicleId, list);
    }
    for (const [vehicleId, fills] of byVehicle) {
      const vehicle = data.vehicles.find((item) => item.id === vehicleId);
      const sorted = [...fills].sort((a, b) => String(a.date).localeCompare(String(b.date)));
      let previousOdometer = null;
      for (const fill of sorted) {
        const issues = [];
        if (fill.odometerKm != null && previousOdometer != null && fill.odometerKm < previousOdometer) issues.push('Odometer lower than previous fill');
        if (num(fill.quantity) > 200) issues.push('Unusually large fill (>200 L)');
        const sameDay = sorted.filter((other) => other !== fill && other.date === fill.date);
        if (sameDay.length) issues.push('Multiple fills on the same day');
        if (issues.length) {
          rows.push([
            fill.date, vehicle ? vehicle.regNo : `#${vehicleId}`, fill.quantity == null ? '—' : fill.quantity,
            fill.amount, fill.odometerKm == null ? '—' : fill.odometerKm,
            [...new Set(issues)].join('; '),
          ]);
        }
        if (fill.odometerKm != null) previousOdometer = fill.odometerKm;
      }
    }
    return list(
      'Fuel Theft Exception Report',
      ['Date', 'Vehicle', 'Litres', 'Amount', 'Odometer', 'Exception'],
      rows
    );
  },

  'fuel-trend': (data) => {
    const trips = completedTrips(data);
    const groups = groupRows(fuelRows(data), (fill) => month(fill.date));
    return list(
      'Fuel Trend Analysis',
      ['Month', 'Fills', 'Litres', 'Amount', 'Avg Rate', 'KM', 'KM / Litre'],
      groups.map(([name, rows]) => {
        const litres = sum(rows, (row) => row.quantity);
        const amount = sum(rows, (row) => row.amount);
        const vehicleIds = new Set(rows.map((row) => row.vehicleId));
        const km = sum(trips.filter((trip) => vehicleIds.has(trip.vehicleId)), tripKm);
        return [
          name || '—', rows.length, round2(litres), amount,
          litres > 0 ? round2(amount / litres) : '—', km,
          litres > 0 ? round2(km / litres) : '—',
        ];
      }).sort((a, b) => String(a[0]).localeCompare(String(b[0])))
    );
  },

  'fuel-station': (data) => {
    const groups = groupRows(fuelRows(data), (fill) => fill.vendor || fill.provider || 'Not recorded');
    return list(
      'Fuel Station-wise Consumption',
      ['Station / Vendor', 'Fills', 'Litres', 'Amount', 'Avg Rate', 'Vehicles'],
      groups.map(([name, rows]) => {
        const litres = sum(rows, (row) => row.quantity);
        return [
          name, rows.length, round2(litres), sum(rows, (row) => row.amount),
          litres > 0 ? round2(sum(rows, (row) => row.amount) / litres) : '—',
          new Set(rows.map((row) => row.vehicleId)).size,
        ];
      }).sort((a, b) => b[3] - a[3])
    );
  },

  'fuel-purchase': (data) => {
    const transactions = data.recharges.filter((recharge) => inRange(recharge.date, data.filters));
    return list(
      'Fuel Purchase / Recharge Register',
      ['Date', 'Provider', 'Parent Account', 'Card', 'Amount', 'Reference', 'Source', 'Remarks'],
      transactions.map((recharge) => [
        recharge.date, recharge.provider || '—', recharge.parentName || '—',
        recharge.cardLast4 ? `•••• ${recharge.cardLast4}` : '—', recharge.amount,
        recharge.reference || '—', recharge.source === 'parent' ? 'Parent top-up' : 'Card top-up',
        recharge.remarks || '—',
      ]).concat([['Total', '', '', '', sum(transactions, (row) => row.amount), '', '', '']])
    );
  },

  'fuel-avg-kmpl': (data) => {
    const rows = vehicleFuelEfficiency(data).filter((row) => row.fills && row.litres > 0 && row.km > 0);
    const totalLitres = sum(rows, (row) => row.litres);
    const totalKm = sum(rows, (row) => row.km);
    return list(
      'Average KM per Litre Report',
      ['Vehicle', 'Model', 'KM', 'Litres', 'KM / Litre'],
      rows.map((row) => [row.vehicle.regNo, row.vehicle.model, row.km, row.litres, row.kmPerLitre])
        .concat([['Fleet average', '', totalKm, totalLitres, totalLitres > 0 ? round2(totalKm / totalLitres) : '—']])
    );
  },
});

/* ------------------------------------------------------------------ */
/* G. Maintenance reports                                              */
/* ------------------------------------------------------------------ */

function downtimeHours(issue) {
  return hoursBetween(issue.reportedAt, issue.resolvedAt) || 0;
}

Object.assign(BUILDERS, {
  'maintenance-register': (data) => list(
    'Maintenance Register',
    ['Date', 'Vehicle', 'Category', 'Vendor', 'Bill No', 'Amount', 'Odometer', 'Remarks'],
    maintenanceRows(data).map((expense) => [
      expense.date, expense.vehicleRegNo || '—', expense.category, expense.vendor || '—',
      expense.billNo || '—', expense.amount, expense.odometerKm == null ? '—' : expense.odometerKm,
      expense.remarks || '—',
    ])
  ),

  'breakdown-register': (data) => list(
    'Breakdown Register',
    ['Reported', 'Vehicle', 'Trip', 'Type', 'Severity', 'Description', 'Location', 'Status', 'Downtime (hrs)'],
    data.issues.filter((issue) => issueMatch(issue, data.filters)).map((issue) => [
      issue.reportedAt, issue.vehicleRegNo || '—', issue.bookingNo || '—', issue.issueType,
      issue.severity, issue.description, issue.locationName || '—', issue.status,
      issue.resolvedAt ? downtimeHours(issue) : '—',
    ])
  ),

  'service-history': (data) => list(
    'Vehicle Service History',
    ['Vehicle', 'Date', 'Category', 'Vendor', 'Bill No', 'Amount', 'Odometer', 'Remarks'],
    maintenanceRows(data)
      .sort((a, b) => String(a.date).localeCompare(String(b.date)))
      .map((expense) => [
        expense.vehicleRegNo || '—', expense.date, expense.category, expense.vendor || '—',
        expense.billNo || '—', expense.amount, expense.odometerKm == null ? '—' : expense.odometerKm,
        expense.remarks || '—',
      ])
  ),

  'workshop-report': (data) => {
    const groups = groupRows(maintenanceRows(data), (expense) => expense.vendor || 'Not recorded');
    return list(
      'Workshop Report',
      ['Workshop / Vendor', 'Jobs', 'Vehicles', 'Amount', 'Avg Job Value', 'Last Job'],
      groups.map(([name, rows]) => [
        name, rows.length, new Set(rows.map((row) => row.vehicleId)).size,
        sum(rows, (row) => row.amount),
        rows.length ? round2(sum(rows, (row) => row.amount) / rows.length) : 0,
        rows.map((row) => row.date).filter(Boolean).sort().pop() || '—',
      ]).sort((a, b) => b[3] - a[3])
    );
  },

  'maintenance-cost': (data) => {
    const expenses = maintenanceRows(data);
    return list(
      'Maintenance Cost Report',
      ['Vehicle', 'Model', 'Jobs', 'Service', 'Repair', 'Total', 'KM', 'Cost / KM'],
      data.vehicles.map((vehicle) => {
        const rows = expenses.filter((expense) => expense.vehicleId === vehicle.id);
        const service = sum(rows.filter((row) => row.category === 'SERVICE'), (row) => row.amount);
        const repair = sum(rows.filter((row) => row.category === 'REPAIR'), (row) => row.amount);
        const km = sum(completedTrips(data).filter((trip) => trip.vehicleId === vehicle.id), tripKm);
        return [
          vehicle.regNo, vehicle.model, rows.length, service, repair, round2(service + repair),
          km, km > 0 ? round2((service + repair) / km) : '—',
        ];
      }).sort((a, b) => b[5] - a[5])
    );
  },

  'repeat-breakdown': (data) => {
    const issues = data.issues.filter((issue) => issueMatch(issue, data.filters) && issue.issueType === 'MECHANICAL');
    const groups = groupRows(issues, (issue) => issue.vehicleRegNo);
    return list(
      'Repeat Breakdown Report',
      ['Vehicle', 'Breakdowns', 'Critical', 'Open', 'Total Downtime (hrs)', 'Last Breakdown'],
      groups.filter(([, rows]) => rows.length > 1).map(([name, rows]) => [
        name, rows.length, rows.filter((row) => ['HIGH', 'CRITICAL'].includes(row.severity)).length,
        rows.filter((row) => !['RESOLVED', 'CLOSED'].includes(row.status)).length,
        round2(rows.reduce((total, row) => total + downtimeHours(row), 0)),
        rows.map((row) => row.reportedAt).filter(Boolean).sort().pop() || '—',
      ]).sort((a, b) => b[1] - a[1])
    );
  },

  'work-order-register': (data) => list(
    'Work Order Register',
    ['Reported', 'Vehicle', 'Type', 'Severity', 'Status', 'Assigned To', 'Resolved At', 'Downtime (hrs)'],
    data.issues.filter((issue) => issueMatch(issue, data.filters)).map((issue) => [
      issue.reportedAt, issue.vehicleRegNo || '—', issue.issueType, issue.severity, issue.status,
      issue.assignedToName || '—', issue.resolvedAt || '—',
      issue.resolvedAt ? downtimeHours(issue) : '—',
    ])
  ),

  'work-order-completion': (data) => list(
    'Work Order Completion Report',
    ['Reported', 'Resolved', 'Vehicle', 'Type', 'Severity', 'Status', 'Downtime (hrs)', 'Resolution'],
    data.issues
      .filter((issue) => issueMatch(issue, data.filters) && issue.resolvedAt)
      .map((issue) => [
        issue.reportedAt, issue.resolvedAt, issue.vehicleRegNo || '—', issue.issueType,
        issue.severity, issue.status, downtimeHours(issue), issue.resolutionRemarks || '—',
      ])
  ),
});

/* ------------------------------------------------------------------ */
/* I. Tyre reports                                                     */
/* ------------------------------------------------------------------ */

Object.assign(BUILDERS, {
  'tyre-replacement': (data) => list(
    'Tyre Replacement Report',
    ['Date', 'Vehicle', 'Vendor', 'Bill No', 'Amount', 'Odometer', 'Remarks'],
    tyreRows(data).map((expense) => [
      expense.date, expense.vehicleRegNo || '—', expense.vendor || '—', expense.billNo || '—',
      expense.amount, expense.odometerKm == null ? '—' : expense.odometerKm, expense.remarks || '—',
    ])
  ),

  'tyre-cost': (data) => list(
    'Tyre Cost Report',
    ['Vehicle', 'Model', 'Replacements', 'Amount', 'KM', 'Cost / KM'],
    data.vehicles.map((vehicle) => {
      const rows = tyreRows(data).filter((expense) => expense.vehicleId === vehicle.id);
      const km = sum(completedTrips(data).filter((trip) => trip.vehicleId === vehicle.id), tripKm);
      const amount = sum(rows, (row) => row.amount);
      return [
        vehicle.regNo, vehicle.model, rows.length, amount, km,
        km > 0 ? round2(amount / km) : '—',
      ];
    }).sort((a, b) => b[3] - a[3])
  ),
});

/* ------------------------------------------------------------------ */
/* J. Driver reports                                                   */
/* ------------------------------------------------------------------ */

function driverStats(data) {
  const trips = bookingRows(data.trips, data);
  const attendance = data.attendance.filter((row) => attendanceMatch(row, data.filters));
  const issues = data.issues.filter((issue) => issueMatch(issue, data.filters));
  const accidents = data.accidents.filter((accident) => accidentMatch(accident, data.filters));
  return data.drivers.map((driver) => {
    const driverTrips = trips.filter((trip) => trip.driverId === driver.id);
    const completed = driverTrips.filter((trip) => trip.status === 'COMPLETED');
    const driverAttendance = attendance.filter((row) => row.driverId === driver.id);
    return {
      driver,
      trips: driverTrips,
      completed,
      km: sum(completed, tripKm),
      passengers: completed.reduce((total, trip) => total + trip.passengers, 0),
      attendance: driverAttendance,
      extraHours: sum(driverAttendance, (row) => row.extraHours),
      presentDays: new Set(driverAttendance.map((row) => row.date)).size,
      issues: issues.filter((issue) => issue.driverId === driver.id),
      accidents: accidents.filter((accident) => accident.driverId === driver.id),
    };
  });
}

Object.assign(BUILDERS, {
  'driver-attendance': (data) => list(
    'Driver Attendance Report',
    ['Date', 'Driver', 'Code', 'Check In', 'Check Out', 'Hours', 'Extra Hours', 'Shift', 'Status', 'Remarks'],
    data.attendance.filter((row) => attendanceMatch(row, data.filters)).map((row) => [
      row.date, row.driverName || '—', row.driverCode || '—', row.checkIn || '—', row.checkOut || '—',
      row.hours, row.extraHours, row.shiftStatus, row.status, row.remarks || '—',
    ])
  ),

  'driver-roster': (data) => list(
    'Driver Duty Roster',
    ['Driver', 'Code', 'Department', 'Latest Date', 'Shift', 'Check In', 'Check Out', 'Status'],
    driverStats(data).map((stat) => {
      const latest = [...stat.attendance].sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
      return [
        stat.driver.name, stat.driver.employeeCode, stat.driver.departmentName || '—',
        latest ? latest.date : '—', latest ? latest.shiftStatus : 'Not marked',
        latest ? latest.checkIn || '—' : '—', latest ? latest.checkOut || '—' : '—',
        latest ? latest.status : '—',
      ];
    })
  ),

  'driver-leave': (data) => list(
    'Driver Leave Report',
    ['Date', 'Driver', 'Code', 'Department', 'Shift', 'Status', 'Remarks'],
    data.attendance
      .filter((row) => attendanceMatch(row, data.filters) && row.shiftStatus === 'LEAVE')
      .map((row) => {
        const driver = data.drivers.find((item) => item.id === row.driverId);
        return [
          row.date, row.driverName || '—', row.driverCode || '—',
          driver ? driver.departmentName || '—' : '—', row.shiftStatus, row.status, row.remarks || '—',
        ];
      })
  ),

  'driver-overtime': (data) => list(
    'Driver Overtime Report',
    ['Driver', 'Code', 'Days Present', 'Total Hours', 'Extra Hours', 'Overtime Days', 'Department'],
    driverStats(data).filter((stat) => stat.extraHours > 0).map((stat) => [
      stat.driver.name, stat.driver.employeeCode, stat.presentDays,
      sum(stat.attendance, (row) => row.hours), stat.extraHours,
      stat.attendance.filter((row) => num(row.extraHours) > 0).length,
      stat.driver.departmentName || '—',
    ]).sort((a, b) => b[4] - a[4])
  ),

  'driver-performance': (data) => list(
    'Driver Performance Report',
    ['Driver', 'Code', 'Trips', 'Completed', 'KM', 'Passengers', 'Issues', 'Accidents', 'Extra Hours', 'Rating'],
    driverStats(data).map((stat) => {
      const score = stat.completed.length * 2 + stat.km / 100 - stat.accidents.length * 5 - stat.issues.length;
      return [
        stat.driver.name, stat.driver.employeeCode, stat.trips.length, stat.completed.length,
        stat.km, stat.passengers, stat.issues.length, stat.accidents.length, stat.extraHours,
        score >= 20 ? 'Excellent' : score >= 8 ? 'Good' : score >= 0 ? 'Average' : 'Review',
      ];
    }).sort((a, b) => b[4] - a[4])
  ),

  'driver-violation': (data) => list(
    'Driver Violation Report',
    ['Driver', 'Date', 'Type', 'Vehicle', 'Severity / Description', 'Status'],
    driverStats(data).flatMap((stat) => [
      ...stat.accidents.map((accident) => [
        stat.driver.name, accident.day, 'Accident', accident.vehicleRegNo || '—',
        `${accident.severity} · ${accident.description || ''}`, accident.status,
      ]),
      ...stat.issues.filter((issue) => ['HIGH', 'CRITICAL'].includes(issue.severity)).map((issue) => [
        stat.driver.name, isoDay(issue.reportedAt), `Issue · ${issue.issueType}`,
        issue.vehicleRegNo || '—', `${issue.severity} · ${issue.description || ''}`, issue.status,
      ]),
    ])
  ),

  'driver-license-expiry': (data) => list(
    'Driver License Expiry Report',
    ['Driver', 'Code', 'Department', 'License No', 'Expiry', 'Days Left', 'Status'],
    data.drivers.filter((driver) => driver.licenseExpiry).map((driver) => [
      driver.name, driver.employeeCode, driver.departmentName || '—', driver.licenseNo || '—',
      driver.licenseExpiry, expiryCell(driver.licenseExpiry), expiryStatus(driver.licenseExpiry),
    ]).sort((a, b) => String(a[4]).localeCompare(String(b[4])))
  ),
});

/* ------------------------------------------------------------------ */
/* K. Compliance reports                                               */
/* ------------------------------------------------------------------ */

const COMPLIANCE_DOCS = [
  { key: 'compliance-insurance', title: 'Insurance Expiry Report', label: 'Insurance', date: 'insuranceExpiryDate', number: 'insurancePolicyNo' },
  { key: 'compliance-permit', title: 'Permit Expiry Report', label: 'Permit', date: 'permitExpiryDate', number: 'permitNo' },
  { key: 'compliance-fc', title: 'FC (Registration) Expiry Report', label: 'Registration / FC', date: 'registrationExpiryDate', number: '' },
  { key: 'compliance-pollution', title: 'Pollution Certificate Expiry Report', label: 'Pollution Certificate', date: 'pollutionExpiryDate', number: 'pollutionCertNo' },
  { key: 'compliance-road-tax', title: 'Road Tax Due Report', label: 'Road Tax', date: 'roadTaxExpiryDate', number: 'roadTaxNo' },
];

function complianceRows(data, doc) {
  return data.vehicles
    .filter((vehicle) => vehicle[doc.date])
    .filter((vehicle) => inRange(vehicle[doc.date], data.filters))
    .map((vehicle) => [
      vehicle.regNo, vehicle.model, doc.number ? vehicle[doc.number] || '—' : '—',
      vehicle[doc.date], expiryCell(vehicle[doc.date]), expiryStatus(vehicle[doc.date]),
      vehicle.unitName || 'All units',
    ])
    .sort((a, b) => String(a[3]).localeCompare(String(b[3])));
}

for (const doc of COMPLIANCE_DOCS) {
  BUILDERS[doc.key] = (data) => list(
    doc.title,
    ['Vehicle', 'Model', 'Number', 'Expiry', 'Days Left', 'Status', 'Unit'],
    complianceRows(data, doc)
  );
}

Object.assign(BUILDERS, {
  'compliance-national-permit': (data) => list(
    'National Permit Report',
    ['Vehicle', 'Model', 'Permit No', 'Authority', 'Expiry', 'Days Left', 'Status'],
    data.vehicles.filter((vehicle) => vehicle.permitNo || vehicle.permitExpiryDate).map((vehicle) => [
      vehicle.regNo, vehicle.model, vehicle.permitNo || '—', vehicle.permitAuthority || '—',
      vehicle.permitExpiryDate || '—', expiryCell(vehicle.permitExpiryDate),
      expiryStatus(vehicle.permitExpiryDate) || 'Not recorded',
    ])
  ),

  'compliance-renewal': (data) => {
    const rows = [];
    for (const vehicle of data.vehicles) {
      for (const doc of COMPLIANCE_DOCS) {
        const expiry = vehicle[doc.date];
        if (!expiry || !inRange(expiry, data.filters)) continue;
        const status = expiryStatus(expiry);
        if (status === 'Expired' || status === 'Due soon') {
          rows.push([
            vehicle.regNo, doc.label, doc.number ? vehicle[doc.number] || '—' : '—',
            expiry, expiryCell(expiry), status,
          ]);
        }
      }
    }
    return list(
      'Document Renewal Report',
      ['Vehicle', 'Document', 'Number', 'Expiry', 'Days Left', 'Status'],
      rows.sort((a, b) => String(a[3]).localeCompare(String(b[3])))
    );
  },

  'compliance-dashboard': (data) => {
    const rows = [];
    for (const doc of COMPLIANCE_DOCS) {
      const vehicles = data.vehicles.filter((vehicle) => vehicle[doc.date]);
      const expired = vehicles.filter((vehicle) => expiryStatus(vehicle[doc.date]) === 'Expired').length;
      const due = vehicles.filter((vehicle) => expiryStatus(vehicle[doc.date]) === 'Due soon').length;
      const valid = vehicles.length - expired - due;
      rows.push([doc.label, vehicles.length, expired, due, valid, vehicles.length - expired]);
    }
    const licenses = data.drivers.filter((driver) => driver.licenseExpiry);
    rows.push([
      'Driver License',
      licenses.length,
      licenses.filter((driver) => expiryStatus(driver.licenseExpiry) === 'Expired').length,
      licenses.filter((driver) => expiryStatus(driver.licenseExpiry) === 'Due soon').length,
      licenses.filter((driver) => expiryStatus(driver.licenseExpiry) === 'Valid').length,
      licenses.filter((driver) => expiryStatus(driver.licenseExpiry) !== 'Expired').length,
    ]);
    return list(
      'Compliance Dashboard',
      ['Document', 'Recorded', 'Expired', 'Due in 30 days', 'Valid', 'Compliant'],
      rows
    );
  },
});

/* ------------------------------------------------------------------ */
/* L. Accident reports                                                 */
/* ------------------------------------------------------------------ */

Object.assign(BUILDERS, {
  'accident-register': (data) => list(
    'Accident Register',
    ['Date', 'Vehicle', 'Trip', 'Driver', 'Location', 'Severity', 'Injuries', 'Police Report', 'Status'],
    data.accidents.filter((accident) => accidentMatch(accident, data.filters)).map((accident) => [
      accident.day, accident.vehicleRegNo || '—', accident.bookingNo || '—', accident.driverName || '—',
      accident.locationName || '—', accident.severity, accident.injuries || '—',
      accident.policeReportNo || '—', accident.status,
    ])
  ),

  'incident-register': (data) => list(
    'Incident / Vehicle Issue Report',
    ['Reported', 'Vehicle', 'Trip', 'Driver', 'Type', 'Severity', 'Description', 'Status'],
    data.issues.filter((issue) => issueMatch(issue, data.filters)).map((issue) => [
      issue.reportedAt, issue.vehicleRegNo || '—', issue.bookingNo || '—', issue.driverName || '—',
      issue.issueType, issue.severity, issue.description || '—', issue.status,
    ])
  ),

  'driver-incident': (data) => {
    const accidents = data.accidents.filter((accident) => accidentMatch(accident, data.filters));
    const issues = data.issues.filter((issue) => issueMatch(issue, data.filters) && issue.driverId);
    const groups = groupRows(
      [
        ...accidents.map((row) => ({ driverName: row.driverName, driverId: row.driverId, kind: 'Accident', severity: row.severity })),
        ...issues.map((row) => ({ driverName: row.driverName, driverId: row.driverId, kind: 'Issue', severity: row.severity })),
      ],
      (row) => row.driverName
    );
    return list(
      'Driver Incident Report',
      ['Driver', 'Total Incidents', 'Accidents', 'Issues', 'Critical / High'],
      groups.map(([name, rows]) => [
        name, rows.length, rows.filter((row) => row.kind === 'Accident').length,
        rows.filter((row) => row.kind === 'Issue').length,
        rows.filter((row) => ['HIGH', 'CRITICAL'].includes(row.severity)).length,
      ]).sort((a, b) => b[1] - a[1])
    );
  },

  'vehicle-damage': (data) => {
    const accidents = data.accidents.filter((accident) => accidentMatch(accident, data.filters));
    const groups = groupRows(accidents, (accident) => accident.vehicleRegNo);
    return list(
      'Vehicle Damage Report',
      ['Vehicle', 'Accidents', 'Severe', 'Injuries Reported', 'Open Cases', 'Last Accident'],
      groups.map(([name, rows]) => [
        name, rows.length, rows.filter((row) => ['HIGH', 'CRITICAL'].includes(row.severity)).length,
        rows.filter((row) => String(row.injuries || '').trim()).length,
        rows.filter((row) => row.status !== 'CLOSED').length,
        rows.map((row) => row.day).filter(Boolean).sort().pop() || '—',
      ]).sort((a, b) => b[1] - a[1])
    );
  },

  'accident-trend': (data) => {
    const groups = groupRows(
      data.accidents.filter((accident) => accidentMatch(accident, data.filters)),
      (accident) => month(accident.occurredAt)
    );
    return list(
      'Accident Trend Analysis',
      ['Month', 'Accidents', 'Severe', 'Injuries', 'Closed', 'Vehicles'],
      groups.map(([name, rows]) => [
        name || '—', rows.length, rows.filter((row) => ['HIGH', 'CRITICAL'].includes(row.severity)).length,
        rows.filter((row) => String(row.injuries || '').trim()).length,
        rows.filter((row) => row.status === 'CLOSED').length,
        new Set(rows.map((row) => row.vehicleId)).size,
      ]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))
    );
  },
});

/* ------------------------------------------------------------------ */
/* M. Cost reports                                                     */
/* ------------------------------------------------------------------ */

const COST_CATEGORIES = ['FUEL', 'DRIVER', 'TOLL', 'SERVICE', 'REPAIR', 'TYRE', 'TAX', 'OTHER'];

function filteredExpenses(data) {
  return data.expenses.filter((expense) => expenseMatch(expense, data.filters));
}

function vehicleCostSheet(data) {
  const expenses = filteredExpenses(data);
  const trips = completedTrips(data);
  return data.vehicles.map((vehicle) => {
    const rows = expenses.filter((expense) => expense.vehicleId === vehicle.id);
    const byCategory = {};
    for (const category of COST_CATEGORIES) {
      byCategory[category] = sum(rows.filter((row) => row.category === category), (row) => row.amount);
    }
    const total = sum(rows, (row) => row.amount);
    const km = sum(trips.filter((trip) => trip.vehicleId === vehicle.id), tripKm);
    return {
      vehicle, rows, byCategory, total, km,
      costPerKm: km > 0 ? round2(total / km) : 0,
      tripCount: trips.filter((trip) => trip.vehicleId === vehicle.id).length,
    };
  });
}

Object.assign(BUILDERS, {
  'cost-vehicle-sheet': (data) => list(
    'Vehicle Cost Sheet',
    ['Vehicle', 'Model', 'Fuel', 'Driver', 'Toll', 'Service', 'Repair', 'Tyre', 'Tax', 'Other', 'Total', 'KM', 'Cost / KM'],
    vehicleCostSheet(data).map((row) => [
      row.vehicle.regNo, row.vehicle.model, row.byCategory.FUEL, row.byCategory.DRIVER,
      row.byCategory.TOLL, row.byCategory.SERVICE, row.byCategory.REPAIR, row.byCategory.TYRE,
      row.byCategory.TAX, row.byCategory.OTHER, row.total, row.km,
      row.costPerKm || '—',
    ]).sort((a, b) => b[10] - a[10])
  ),

  'cost-operating': (data) => {
    const expenses = filteredExpenses(data);
    const total = sum(expenses, (expense) => expense.amount);
    return list(
      'Vehicle Operating Cost Report',
      ['Category', 'Entries', 'Amount', '% of Total', 'Vehicles'],
      COST_CATEGORIES.map((category) => {
        const rows = expenses.filter((expense) => expense.category === category);
        const amount = sum(rows, (row) => row.amount);
        return [
          category, rows.length, amount,
          total > 0 ? round2((amount / total) * 100) : 0,
          new Set(rows.map((row) => row.vehicleId)).size,
        ];
      }).concat([['Total', expenses.length, total, 100, new Set(expenses.map((row) => row.vehicleId)).size]])
    );
  },

  'cost-per-km': (data) => list(
    'Cost per KM Report',
    ['Vehicle', 'Model', 'Total Cost', 'KM', 'Cost / KM', 'Trips', 'Status'],
    vehicleCostSheet(data).filter((row) => row.total > 0 || row.km > 0).map((row) => [
      row.vehicle.regNo, row.vehicle.model, row.total, row.km, row.costPerKm || '—',
      row.tripCount, row.costPerKm >= 20 ? 'High' : row.costPerKm > 0 ? 'Normal' : 'No running',
    ]).sort((a, b) => b[4] - a[4])
  ),

  'cost-monthly': (data) => {
    const groups = groupRows(filteredExpenses(data), (expense) => month(expense.date));
    return list(
      'Monthly Expense Report',
      ['Month', 'Entries', 'Fuel', 'Maintenance', 'Tyres', 'Other', 'Total'],
      groups.map(([name, rows]) => {
        const category = (key) => sum(rows.filter((row) => row.category === key), (row) => row.amount);
        const fuel = category('FUEL');
        const maintenance = round2(category('SERVICE') + category('REPAIR'));
        const tyres = category('TYRE');
        const total = sum(rows, (row) => row.amount);
        return [name || '—', rows.length, fuel, maintenance, tyres, round2(total - fuel - maintenance - tyres), total];
      }).sort((a, b) => String(a[0]).localeCompare(String(b[0])))
    );
  },

  'cost-annual': (data) => {
    const groups = groupRows(filteredExpenses(data), (expense) => year(expense.date));
    return list(
      'Annual Expense Report',
      ['Year', 'Entries', 'Fuel', 'Maintenance', 'Tyres', 'Other', 'Total'],
      groups.map(([name, rows]) => {
        const category = (key) => sum(rows.filter((row) => row.category === key), (row) => row.amount);
        const fuel = category('FUEL');
        const maintenance = round2(category('SERVICE') + category('REPAIR'));
        const tyres = category('TYRE');
        const total = sum(rows, (row) => row.amount);
        return [name || '—', rows.length, fuel, maintenance, tyres, round2(total - fuel - maintenance - tyres), total];
      }).sort((a, b) => String(a[0]).localeCompare(String(b[0])))
    );
  },

  'cost-fleet-summary': (data) => {
    const sheet = vehicleCostSheet(data);
    const expenses = filteredExpenses(data);
    const total = sum(expenses, (row) => row.amount);
    const km = sum(sheet, (row) => row.km);
    const trips = completedTrips(data);
    return list(
      'Fleet Cost Summary',
      ['Metric', 'Value'],
      [
        ['Vehicles', data.vehicles.length],
        ['Active vehicles', data.vehicles.filter((vehicle) => vehicle.active).length],
        ['Trips completed', trips.length],
        ['Kilometres run', km],
        ['Fuel cost', sum(expenses.filter((row) => row.category === 'FUEL'), (row) => row.amount)],
        ['Maintenance cost', sum(expenses.filter((row) => ['SERVICE', 'REPAIR'].includes(row.category)), (row) => row.amount)],
        ['Tyre cost', sum(expenses.filter((row) => row.category === 'TYRE'), (row) => row.amount)],
        ['Other cost', sum(expenses.filter((row) => !['FUEL', 'SERVICE', 'REPAIR', 'TYRE'].includes(row.category)), (row) => row.amount)],
        ['Total operating cost', total],
        ['Cost per KM', km > 0 ? round2(total / km) : '—'],
        ['Average cost per trip', trips.length ? round2(total / trips.length) : '—'],
      ]
    );
  },

  'cost-fuel-vs-maintenance': (data) => list(
    'Fuel vs Maintenance Cost',
    ['Vehicle', 'Model', 'Fuel', 'Maintenance', 'Total', 'Fuel %', 'Maintenance %'],
    vehicleCostSheet(data).map((row) => {
      const fuel = row.byCategory.FUEL;
      const maintenance = round2(row.byCategory.SERVICE + row.byCategory.REPAIR + row.byCategory.TYRE);
      const total = round2(fuel + maintenance);
      return [
        row.vehicle.regNo, row.vehicle.model, fuel, maintenance, total,
        total > 0 ? round2((fuel / total) * 100) : 0,
        total > 0 ? round2((maintenance / total) * 100) : 0,
      ];
    }).filter((row) => row[4] > 0).sort((a, b) => b[4] - a[4])
  ),

  'cost-by-department': (data) => {
    const groups = apportionExpenses(filteredExpenses(data), completedTrips(data), (trip) => trip.departmentName);
    return list(
      'Department-wise Cost Allocation',
      ['Department', 'Operating Cost', 'KM', 'Cost / KM', 'Trips'],
      groups.map((row) => [
        row.key, row.amount, row.km,
        row.km > 0 ? round2(row.amount / row.km) : '—', row.trips,
      ])
    );
  },

  'cost-driver': (data) => {
    const groups = apportionExpenses(filteredExpenses(data), completedTrips(data), (trip) => trip.driverName);
    return list(
      'Driver Cost Analysis',
      ['Driver', 'Operating Cost', 'KM', 'Cost / KM', 'Litres'],
      groups.map((row) => [
        row.key, row.amount, row.km,
        row.km > 0 ? round2(row.amount / row.km) : '—', row.quantity,
      ])
    );
  },

  'cost-lifecycle': (data) => {
    const sheet = vehicleCostSheet(data);
    const allTrips = data.trips.filter((trip) => trip.vehicleId);
    return list(
      'Vehicle Life Cycle Cost',
      ['Vehicle', 'Model', 'Registered', 'Age (yrs)', 'Total Cost', 'KM', 'Cost / KM', 'First Trip', 'Last Trip'],
      sheet.map((row) => {
        const trips = allTrips.filter((trip) => trip.vehicleId === row.vehicle.id).sort((a, b) => String(a.startAt).localeCompare(String(b.startAt)));
        return [
          row.vehicle.regNo, row.vehicle.model, row.vehicle.registeredDate || '—',
          row.vehicle.registeredDate
            ? round2((Date.now() - new Date(`${row.vehicle.registeredDate.slice(0, 10)}T00:00:00Z`).getTime()) / (365.25 * DAY))
            : '—',
          row.total, row.km, row.costPerKm || '—',
          trips.length ? trips[0].day : '—', trips.length ? trips[trips.length - 1].day : '—',
        ];
      }).sort((a, b) => b[4] - a[4])
    );
  },
});

/* ------------------------------------------------------------------ */
/* N. Vendor reports                                                   */
/* ------------------------------------------------------------------ */

Object.assign(BUILDERS, {
  'vendor-performance': (data) => {
    const groups = groupRows(filteredExpenses(data), (expense) => expense.vendor || 'Not recorded');
    return list(
      'Vendor Performance Report',
      ['Vendor', 'Transactions', 'Vehicles', 'Total Amount', 'Avg Value', 'Categories', 'Last Transaction'],
      groups.map(([name, rows]) => [
        name, rows.length, new Set(rows.map((row) => row.vehicleId)).size,
        sum(rows, (row) => row.amount),
        rows.length ? round2(sum(rows, (row) => row.amount) / rows.length) : 0,
        [...new Set(rows.map((row) => row.category))].join(', '),
        rows.map((row) => row.date).filter(Boolean).sort().pop() || '—',
      ]).sort((a, b) => b[3] - a[3])
    );
  },

  'vendor-payment': (data) => list(
    'Vendor Payment Report',
    ['Date', 'Vendor', 'Vehicle', 'Category', 'Bill No', 'Amount', 'Payment Method', 'Remarks'],
    filteredExpenses(data)
      .filter((expense) => expense.vendor)
      .sort((a, b) => String(a.date).localeCompare(String(b.date)))
      .map((expense) => [
        expense.date, expense.vendor, expense.vehicleRegNo || '—', expense.category,
        expense.billNo || '—', expense.amount, expense.paymentMethod, expense.remarks || '—',
      ])
  ),

  'vendor-workshop': (data) => {
    const groups = groupRows(maintenanceRows(data), (expense) => expense.vendor || 'Not recorded');
    return list(
      'Workshop Performance Report',
      ['Workshop', 'Jobs', 'Vehicles', 'Amount', 'Avg Job Value', 'First Job', 'Last Job'],
      groups.map(([name, rows]) => [
        name, rows.length, new Set(rows.map((row) => row.vehicleId)).size,
        sum(rows, (row) => row.amount),
        rows.length ? round2(sum(rows, (row) => row.amount) / rows.length) : 0,
        rows.map((row) => row.date).filter(Boolean).sort()[0] || '—',
        rows.map((row) => row.date).filter(Boolean).sort().pop() || '—',
      ]).sort((a, b) => b[3] - a[3])
    );
  },

  'vendor-fuel': (data) => {
    const groups = groupRows(fuelRows(data), (fill) => fill.vendor || fill.provider || 'Not recorded');
    return list(
      'Fuel Vendor Report',
      ['Vendor / Provider', 'Fills', 'Litres', 'Amount', 'Avg Rate', 'Vehicles'],
      groups.map(([name, rows]) => {
        const litres = sum(rows, (row) => row.quantity);
        return [
          name, rows.length, round2(litres), sum(rows, (row) => row.amount),
          litres > 0 ? round2(sum(rows, (row) => row.amount) / litres) : '—',
          new Set(rows.map((row) => row.vehicleId)).size,
        ];
      }).sort((a, b) => b[3] - a[3])
    );
  },

  'vendor-service-history': (data) => list(
    'Vendor Service History',
    ['Vendor', 'Date', 'Vehicle', 'Category', 'Bill No', 'Amount', 'Odometer'],
    maintenanceRows(data)
      .sort((a, b) => String(a.vendor).localeCompare(String(b.vendor)) || String(a.date).localeCompare(String(b.date)))
      .map((expense) => [
        expense.vendor || 'Not recorded', expense.date, expense.vehicleRegNo || '—',
        expense.category, expense.billNo || '—', expense.amount,
        expense.odometerKm == null ? '—' : expense.odometerKm,
      ])
  ),
});

/* ------------------------------------------------------------------ */
/* O. GPS reports                                                      */
/* ------------------------------------------------------------------ */

function gpsCell(lat, lng) {
  if (lat == null || lng == null) return '—';
  return `${lat}, ${lng}`;
}

Object.assign(BUILDERS, {
  'gps-live': (data) => list(
    'Live Tracking Report',
    ['Booking', 'Status', 'Vehicle', 'Driver', 'Start Location', 'Start GPS', 'Last Update', 'Last Position'],
    bookingRows(data.trips, data)
      .filter((trip) => ['ASSIGNED', 'STARTED', 'PENDING_VERIFICATION'].includes(trip.status))
      .map((trip) => {
        const updates = data.updates.filter((update) => update.tripId === trip.id);
        const last = updates[0];
        return [
          trip.bookingNo, trip.status, trip.vehicleRegNo || '—', trip.driverName || '—',
          trip.pickupName || '—', gpsCell(trip.startGpsLat, trip.startGpsLng),
          last ? last.createdAt : '—', last ? last.locationName || gpsCell(last.latitude, last.longitude) : '—',
        ];
      })
  ),

  'gps-movement': (data) => list(
    'Vehicle Movement Report',
    ['Timestamp', 'Booking', 'Vehicle', 'Driver', 'Update', 'Location', 'GPS', 'Remarks'],
    data.updates.filter((update) => inRange(update.createdAt, data.filters)).map((update) => [
      update.createdAt, update.bookingNo, update.vehicleRegNo || '—', update.driverName || '—',
      update.updateType, update.locationName || '—', gpsCell(update.latitude, update.longitude),
      update.remarks || '—',
    ])
  ),

  'gps-stop-duration': (data) => {
    const halts = data.updates.filter(
      (update) => inRange(update.createdAt, data.filters) && ['HALT', 'ARRIVAL', 'CLOSURE'].includes(update.updateType)
    );
    return list(
      'Stop Duration Report',
      ['Booking', 'Vehicle', 'Update', 'Location', 'Reported At', 'Remarks'],
      halts.map((update) => [
        update.bookingNo, update.vehicleRegNo || '—', update.updateType,
        update.locationName || '—', update.createdAt, update.remarks || '—',
      ])
    );
  },

  'gps-location-history': (data) => list(
    'Vehicle Location History',
    ['Timestamp', 'Booking', 'Vehicle', 'Update', 'Location', 'Latitude', 'Longitude'],
    data.updates.filter((update) => inRange(update.createdAt, data.filters)).map((update) => [
      update.createdAt, update.bookingNo, update.vehicleRegNo || '—', update.updateType,
      update.locationName || '—', update.latitude == null ? '—' : update.latitude,
      update.longitude == null ? '—' : update.longitude,
    ])
  ),

  'gps-travel-time': (data) => list(
    'Travel Time Analysis',
    ['Booking', 'Date', 'Vehicle', 'Driver', 'Started', 'Closed', 'Travel Hours', 'KM', 'Avg KM / Hour'],
    bookingRows(data.trips, data)
      .filter((trip) => trip.startedAt && trip.closedAt)
      .map((trip) => {
        const hours = hoursBetween(trip.startedAt, trip.closedAt) || 0;
        return [
          trip.bookingNo, trip.day, trip.vehicleRegNo || '—', trip.driverName || '—',
          trip.startedAt, trip.closedAt, hours, trip.distanceKm == null ? '—' : trip.distanceKm,
          hours > 0 && trip.distanceKm != null ? round2(trip.distanceKm / hours) : '—',
        ];
      })
  ),
});

/* ------------------------------------------------------------------ */
/* P. Approval reports                                                 */
/* ------------------------------------------------------------------ */

function approvalRows(data, statuses) {
  return bookingRows(data.trips, data).filter((trip) => statuses.includes(trip.status));
}

Object.assign(BUILDERS, {
  'approval-pending-user': (data) => list(
    'Pending at User Level',
    ['Booking', 'Requested On', 'Requester', 'Department', 'Route', 'Age Days', 'Priority'],
    approvalRows(data, ['PENDING']).map((trip) => [
      trip.bookingNo, trip.day, trip.requesterName || '—', trip.departmentName || '—',
      trip.route, daysBetween(trip.day, today()), trip.priority,
    ])
  ),

  'approval-pending-transport': (data) => list(
    'Pending at Transport Head',
    ['Booking', 'Requested On', 'Requester', 'Department', 'Route', 'Status', 'Age Days'],
    approvalRows(data, ['PENDING', 'HOLD']).map((trip) => [
      trip.bookingNo, trip.day, trip.requesterName || '—', trip.departmentName || '—',
      trip.route, trip.status, daysBetween(trip.day, today()),
    ])
  ),

  'approval-pending-management': (data) => list(
    'Pending at Management',
    ['Booking', 'Requested On', 'Requester', 'Department', 'Route', 'Forwarded On', 'Age Days'],
    approvalRows(data, ['SENIOR_APPROVAL']).map((trip) => [
      trip.bookingNo, trip.day, trip.requesterName || '—', trip.departmentName || '—',
      trip.route, trip.forwardedAt ? day(trip.forwardedAt) : '—', daysBetween(trip.day, today()),
    ])
  ),

  'approval-turnaround': (data) => list(
    'Approval Turnaround Time Report',
    ['Booking', 'Created', 'Transport Approved', 'Management Approved', 'Assigned', 'Transport Hrs', 'Total Hrs', 'Status'],
    bookingRows(data.trips, data)
      .filter((trip) => trip.transportApprovedAt || trip.seniorApprovedAt)
      .map((trip) => [
        trip.bookingNo, trip.createdAt, trip.transportApprovedAt || '—', trip.seniorApprovedAt || '—',
        trip.assignedAt || '—',
        trip.transportApprovedAt ? hoursBetween(trip.createdAt, trip.transportApprovedAt) : '—',
        trip.assignedAt || trip.seniorApprovedAt ? hoursBetween(trip.createdAt, trip.assignedAt || trip.seniorApprovedAt) : '—',
        trip.status,
      ])
  ),

  'approval-ageing': (data) => {
    const open = bookingRows(data.trips, data).filter((trip) => !['COMPLETED', 'REJECTED'].includes(trip.status));
    const bucket = (age) => (age == null ? 'Unknown' : age <= 1 ? '0-1 day' : age <= 3 ? '2-3 days' : age <= 7 ? '4-7 days' : 'Over 7 days');
    const groups = groupRows(open, (trip) => bucket(daysBetween(trip.day, today())));
    return list(
      'Request Ageing Report',
      ['Age Bucket', 'Requests', 'Pending', 'Hold', 'Senior Approval', 'Assigned / In Progress'],
      groups.map(([name, rows]) => [
        name, rows.length, rows.filter((row) => row.status === 'PENDING').length,
        rows.filter((row) => row.status === 'HOLD').length,
        rows.filter((row) => row.status === 'SENIOR_APPROVAL').length,
        rows.filter((row) => ['ASSIGNED', 'STARTED', 'PENDING_VERIFICATION'].includes(row.status)).length,
      ])
    );
  },

  'approval-escalation': (data) => list(
    'Escalation Report',
    ['Booking', 'Requested On', 'Status', 'Requester', 'Department', 'Route', 'Age Days'],
    bookingRows(data.trips, data)
      .filter((trip) => !['COMPLETED', 'REJECTED'].includes(trip.status))
      .filter((trip) => (daysBetween(trip.day, today()) || 0) > 2)
      .map((trip) => [
        trip.bookingNo, trip.day, trip.status, trip.requesterName || '—', trip.departmentName || '—',
        trip.route, daysBetween(trip.day, today()),
      ]).sort((a, b) => b[6] - a[6])
  ),
});

/* ------------------------------------------------------------------ */
/* Q. Asset reports                                                    */
/* ------------------------------------------------------------------ */

function vehicleAge(vehicle) {
  if (!vehicle.registeredDate) return null;
  return round2((Date.now() - new Date(`${vehicle.registeredDate.slice(0, 10)}T00:00:00Z`).getTime()) / (365.25 * DAY));
}

Object.assign(BUILDERS, {
  'asset-register': (data) => list(
    'Fleet Asset Register',
    ['Vehicle', 'Model', 'Category', 'Ownership', 'Asset Code', 'Asset Name', 'Unit', 'Registered', 'Odometer', 'Status'],
    data.vehicles.map((vehicle) => [
      vehicle.regNo, vehicle.model, vehicle.vehicleCategory || '—', vehicle.ownership,
      vehicle.assetCode || '—', vehicle.assetName || '—', vehicle.unitName || 'All units',
      vehicle.registeredDate || '—', vehicle.odometerKm == null ? '—' : vehicle.odometerKm,
      vehicle.active ? vehicle.status : `${vehicle.status} · Inactive`,
    ])
  ),

  'asset-replacement': (data) => list(
    'Vehicle Replacement Due Report',
    ['Vehicle', 'Model', 'Registered', 'Age (yrs)', 'Odometer', 'Reason'],
    data.vehicles.flatMap((vehicle) => {
      const age = vehicleAge(vehicle);
      const reasons = [];
      if (age != null && age >= 8) reasons.push('Age 8+ years');
      if (vehicle.odometerKm != null && vehicle.odometerKm >= 200000) reasons.push('Odometer 2,00,000+ km');
      if (vehicle.status === 'IN_SERVICE') reasons.push('Currently in service');
      if (!reasons.length) return [];
      return [[
        vehicle.regNo, vehicle.model, vehicle.registeredDate || '—', age == null ? '—' : age,
        vehicle.odometerKm == null ? '—' : vehicle.odometerKm, reasons.join('; '),
      ]];
    })
  ),

  'asset-age': (data) => {
    const aged = data.vehicles.map((vehicle) => ({ vehicle, age: vehicleAge(vehicle) }));
    const bucket = (age) => (age == null ? 'Age not recorded' : age <= 2 ? '0-2 years' : age <= 5 ? '3-5 years' : age <= 8 ? '6-8 years' : 'Over 8 years');
    const groups = groupRows(aged, (row) => bucket(row.age));
    return list(
      'Asset Age Analysis',
      ['Age Band', 'Vehicles', 'Active', 'In Service', 'Total Odometer', 'Avg Age (yrs)'],
      groups.map(([name, rows]) => [
        name, rows.length, rows.filter((row) => row.vehicle.active).length,
        rows.filter((row) => row.vehicle.status === 'IN_SERVICE').length,
        sum(rows, (row) => row.vehicle.odometerKm || 0),
        rows.some((row) => row.age != null)
          ? round2(rows.filter((row) => row.age != null).reduce((total, row) => total + row.age, 0) / rows.filter((row) => row.age != null).length)
          : '—',
      ])
    );
  },
});

/* ------------------------------------------------------------------ */
/* R. Dashboard & MIS reports                                          */
/* ------------------------------------------------------------------ */

function rangeTrips(data) {
  return bookingRows(data.trips, data);
}

function rangeFuel(data) {
  return fuelRows(data);
}

function fleetKpis(data) {
  const trips = rangeTrips(data);
  const completed = trips.filter((trip) => trip.status === 'COMPLETED');
  const fuel = rangeFuel(data);
  const expenses = filteredExpenses(data);
  const km = sum(completed, tripKm);
  const litres = sum(fuel, (fill) => fill.quantity);
  const totalCost = sum(expenses, (expense) => expense.amount);
  const openIssues = data.issues.filter((issue) => !['RESOLVED', 'CLOSED'].includes(issue.status));
  return {
    vehicles: data.vehicles.length,
    activeVehicles: data.vehicles.filter((vehicle) => vehicle.active).length,
    inService: data.vehicles.filter((vehicle) => vehicle.status === 'IN_SERVICE').length,
    drivers: data.drivers.length,
    trips: trips.length,
    completed: completed.length,
    open: trips.filter((trip) => !['COMPLETED', 'REJECTED'].includes(trip.status)).length,
    rejected: trips.filter((trip) => trip.status === 'REJECTED').length,
    km: round2(km),
    passengers: completed.reduce((total, trip) => total + trip.passengers, 0),
    fuelLitres: round2(litres),
    fuelCost: sum(fuel, (fill) => fill.amount),
    totalCost: round2(totalCost),
    kmPerLitre: litres > 0 ? round2(km / litres) : 0,
    costPerKm: km > 0 ? round2(totalCost / km) : 0,
    openIssues: openIssues.length,
    accidents: data.accidents.filter((accident) => accidentMatch(accident, data.filters)).length,
  };
}

Object.assign(BUILDERS, {
  'dash-daily': (data) => {
    const target = data.filters.to || today();
    const dayTrips = data.trips.filter((trip) => trip.day === target && tripMatch(trip, data.filters));
    const fuel = data.expenses.filter((expense) => expense.day === target && expenseMatch(expense, data.filters));
    const attendance = data.attendance.filter((row) => row.day === target);
    return list(
      'Daily Fleet Dashboard',
      ['Metric', 'Value'],
      [
        ['Date', target],
        ['Bookings', dayTrips.length],
        ['Completed trips', dayTrips.filter((trip) => trip.status === 'COMPLETED').length],
        ['Open trips', dayTrips.filter((trip) => !['COMPLETED', 'REJECTED'].includes(trip.status)).length],
        ['Passengers', dayTrips.reduce((total, trip) => total + trip.passengers, 0)],
        ['Kilometres', sum(dayTrips.filter((trip) => trip.status === 'COMPLETED'), tripKm)],
        ['Fuel issued (L)', sum(fuel.filter((row) => row.category === 'FUEL'), (row) => row.quantity)],
        ['Fuel cost', sum(fuel.filter((row) => row.category === 'FUEL'), (row) => row.amount)],
        ['Total expenses', sum(fuel, (row) => row.amount)],
        ['Drivers marked present', new Set(attendance.map((row) => row.driverId)).size],
      ]
    );
  },

  'dash-monthly': (data) => {
    const target = data.filters.to ? month(data.filters.to) : month(today());
    const trips = data.trips.filter((trip) => month(trip.startAt) === target && tripMatch(trip, data.filters));
    const expenses = data.expenses.filter((expense) => month(expense.date) === target && expenseMatch(expense, data.filters));
    const completed = trips.filter((trip) => trip.status === 'COMPLETED');
    const km = sum(completed, tripKm);
    const total = sum(expenses, (expense) => expense.amount);
    return list(
      'Monthly MIS Dashboard',
      ['Metric', 'Value'],
      [
        ['Month', target],
        ['Bookings', trips.length],
        ['Completed trips', completed.length],
        ['Cancelled / rejected', trips.filter((trip) => trip.status === 'REJECTED').length],
        ['Kilometres', km],
        ['Passengers', completed.reduce((sumPassengers, trip) => sumPassengers + trip.passengers, 0)],
        ['Fuel cost', sum(expenses.filter((expense) => expense.category === 'FUEL'), (expense) => expense.amount)],
        ['Maintenance cost', sum(expenses.filter((expense) => ['SERVICE', 'REPAIR'].includes(expense.category)), (expense) => expense.amount)],
        ['Total operating cost', total],
        ['Cost per KM', km > 0 ? round2(total / km) : '—'],
      ]
    );
  },

  'dash-vehicle-status': (data) => {
    const groups = groupRows(data.vehicles, (vehicle) => `${vehicle.active ? 'Active' : 'Inactive'} · ${vehicle.status}`);
    return list(
      'Vehicle Status Dashboard',
      ['Status', 'Vehicles', 'Seats', 'Owned', 'Leased / Hired'],
      groups.map(([name, rows]) => [
        name, rows.length, sum(rows, (vehicle) => vehicle.seats),
        rows.filter((vehicle) => vehicle.ownership === 'OWNED').length,
        rows.filter((vehicle) => ['LEASED', 'HIRED'].includes(vehicle.ownership)).length,
      ])
    );
  },

  'dash-fuel': (data) => {
    const rows = vehicleFuelEfficiency(data);
    return list(
      'Fuel Dashboard',
      ['Metric', 'Value'],
      [
        ['Fills', sum(rows, (row) => row.fills)],
        ['Litres', sum(rows, (row) => row.litres)],
        ['Fuel cost', sum(rows, (row) => row.amount)],
        ['Kilometres', sum(rows, (row) => row.km)],
        ['Fleet KM / Litre', sum(rows, (row) => row.litres) > 0 ? round2(sum(rows, (row) => row.km) / sum(rows, (row) => row.litres)) : '—'],
        ['Fuel cost per KM', sum(rows, (row) => row.km) > 0 ? round2(sum(rows, (row) => row.amount) / sum(rows, (row) => row.km)) : '—'],
        ['Vehicles with fuel data', rows.filter((row) => row.fills).length],
      ]
    );
  },

  'dash-maintenance': (data) => {
    const issues = data.issues.filter((issue) => issueMatch(issue, data.filters));
    return list(
      'Maintenance Dashboard',
      ['Metric', 'Value'],
      [
        ['Total issues', issues.length],
        ['Open', issues.filter((issue) => issue.status === 'OPEN').length],
        ['In progress', issues.filter((issue) => issue.status === 'IN_PROGRESS').length],
        ['Resolved', issues.filter((issue) => issue.status === 'RESOLVED').length],
        ['Closed', issues.filter((issue) => issue.status === 'CLOSED').length],
        ['Critical / high', issues.filter((issue) => ['HIGH', 'CRITICAL'].includes(issue.severity)).length],
        ['Average downtime (hrs)', issues.filter((issue) => issue.resolvedAt).length
          ? round2(issues.filter((issue) => issue.resolvedAt).reduce((total, issue) => total + downtimeHours(issue), 0) / issues.filter((issue) => issue.resolvedAt).length)
          : '—'],
        ['Maintenance spend', sum(maintenanceRows(data), (row) => row.amount)],
      ]
    );
  },

  'dash-compliance': (data) => {
    const rows = [];
    for (const doc of COMPLIANCE_DOCS) {
      const vehicles = data.vehicles.filter((vehicle) => vehicle[doc.date]);
      rows.push([
        doc.label, vehicles.length,
        vehicles.filter((vehicle) => expiryStatus(vehicle[doc.date]) === 'Expired').length,
        vehicles.filter((vehicle) => expiryStatus(vehicle[doc.date]) === 'Due soon').length,
        vehicles.filter((vehicle) => expiryStatus(vehicle[doc.date]) === 'Valid').length,
      ]);
    }
    return list('Compliance Dashboard', ['Document', 'Recorded', 'Expired', 'Due soon', 'Valid'], rows);
  },

  'dash-driver': (data) => {
    const stats = driverStats(data);
    const attendance = data.attendance.filter((row) => attendanceMatch(row, data.filters));
    return list(
      'Driver Dashboard',
      ['Metric', 'Value'],
      [
        ['Drivers', stats.length],
        ['Present days', new Set(attendance.map((row) => row.date)).size],
        ['On duty', attendance.filter((row) => row.shiftStatus === 'ON_DUTY').length],
        ['On trip', attendance.filter((row) => row.shiftStatus === 'TRIP').length],
        ['On leave', attendance.filter((row) => row.shiftStatus === 'LEAVE').length],
        ['Total extra hours', sum(attendance, (row) => row.extraHours)],
        ['Drivers with accidents', stats.filter((stat) => stat.accidents.length).length],
        ['Drivers with open issues', stats.filter((stat) => stat.issues.length).length],
      ]
    );
  },

  'dash-efficiency': (data) => {
    const kpi = fleetKpis(data);
    return list(
      'Fleet Efficiency Dashboard',
      ['Metric', 'Value'],
      [
        ['Vehicles', kpi.vehicles],
        ['Active vehicles', kpi.activeVehicles],
        ['Completed trips', kpi.completed],
        ['Kilometres', kpi.km],
        ['Passengers', kpi.passengers],
        ['KM / Litre', kpi.kmPerLitre || '—'],
        ['Cost / KM', kpi.costPerKm || '—'],
        ['Average passengers / trip', kpi.completed ? round2(kpi.passengers / kpi.completed) : '—'],
        ['Average KM / trip', kpi.completed ? round2(kpi.km / kpi.completed) : '—'],
        ['Open issues', kpi.openIssues],
      ]
    );
  },

  'dash-top-utilized': (data) => list(
    'Top 10 Utilized Vehicles',
    ['Rank', 'Vehicle', 'Model', 'Trips', 'KM', 'Passengers'],
    vehicleCostSheet(data)
      .sort((a, b) => b.km - a.km)
      .slice(0, 10)
      .map((row, index) => [
        index + 1, row.vehicle.regNo, row.vehicle.model, row.tripCount, row.km,
        sum(completedTrips(data).filter((trip) => trip.vehicleId === row.vehicle.id), (trip) => trip.passengers),
      ])
  ),

  'dash-top-fuel': (data) => list(
    'Top 10 Fuel Consumers',
    ['Rank', 'Vehicle', 'Model', 'Fills', 'Litres', 'Fuel Cost'],
    vehicleFuelEfficiency(data)
      .filter((row) => row.fills)
      .sort((a, b) => b.litres - a.litres)
      .slice(0, 10)
      .map((row, index) => [index + 1, row.vehicle.regNo, row.vehicle.model, row.fills, row.litres, row.amount])
  ),

  'dash-top-costly': (data) => list(
    'Top 10 Costly Vehicles',
    ['Rank', 'Vehicle', 'Model', 'Total Cost', 'KM', 'Cost / KM'],
    vehicleCostSheet(data)
      .filter((row) => row.total > 0)
      .sort((a, b) => b.total - a.total)
      .slice(0, 10)
      .map((row, index) => [index + 1, row.vehicle.regNo, row.vehicle.model, row.total, row.km, row.costPerKm || '—'])
  ),

  'dash-idle': (data) => {
    const used = new Set(rangeTrips(data).filter((trip) => trip.vehicleId).map((trip) => trip.vehicleId));
    return list(
      'Idle Vehicle Dashboard',
      ['Vehicle', 'Model', 'Category', 'Status', 'Last Trip', 'Odometer'],
      data.vehicles.filter((vehicle) => vehicle.active && !used.has(vehicle.id)).map((vehicle) => {
        const last = data.trips.filter((trip) => trip.vehicleId === vehicle.id).map((trip) => trip.day).filter(Boolean).sort().pop();
        return [
          vehicle.regNo, vehicle.model, vehicle.vehicleCategory || '—', vehicle.status,
          last || 'Never used', vehicle.odometerKm == null ? '—' : vehicle.odometerKm,
        ];
      })
    );
  },

  'dash-executive': (data) => {
    const kpi = fleetKpis(data);
    const compliance = [];
    for (const doc of COMPLIANCE_DOCS) {
      compliance.push(data.vehicles.filter((vehicle) => vehicle[doc.date] && expiryStatus(vehicle[doc.date]) !== 'Valid').length);
    }
    return list(
      'Executive Management Dashboard',
      ['Metric', 'Value'],
      [
        ['Fleet size', kpi.vehicles],
        ['Active vehicles', kpi.activeVehicles],
        ['Vehicles in service', kpi.inService],
        ['Drivers', kpi.drivers],
        ['Trips completed', kpi.completed],
        ['Kilometres run', kpi.km],
        ['Passengers moved', kpi.passengers],
        ['Fuel cost', kpi.fuelCost],
        ['Total operating cost', kpi.totalCost],
        ['Cost per KM', kpi.costPerKm || '—'],
        ['KM per litre', kpi.kmPerLitre || '—'],
        ['Open maintenance issues', kpi.openIssues],
        ['Accidents', kpi.accidents],
        ['Expired / due compliance documents', compliance.reduce((total, value) => total + value, 0)],
      ]
    );
  },
});

/* ------------------------------------------------------------------ */
/* S. Audit reports                                                    */
/* ------------------------------------------------------------------ */

function auditRows(data) {
  return data.audit.filter((entry) => {
    if (data.filters.from && entry.day < data.filters.from) return false;
    if (data.filters.to && entry.day > data.filters.to) return false;
    return true;
  });
}

function auditList(title, rows) {
  return list(
    title,
    ['Timestamp', 'User', 'Action', 'Entity', 'Entity ID', 'Previous', 'New'],
    rows.map((entry) => [
      entry.createdAt, entry.userName || `#${entry.userId || ''}`, entry.action,
      entry.entityType, entry.entityId == null ? '' : entry.entityId,
      entry.oldValue || '', entry.newValue || '',
    ])
  );
}

Object.assign(BUILDERS, {
  'audit-all': (data) => auditList('Fleet Audit History', auditRows(data)),
  'audit-vehicle': (data) => auditList(
    'Vehicle Audit Log',
    auditRows(data).filter((entry) => entry.entityType === 'fleet_vehicle')
  ),
  'audit-fuel': (data) => auditList(
    'Fuel Audit Report',
    auditRows(data).filter((entry) => entry.entityType.startsWith('fuel_') || entry.entityType === 'fleet_expense')
  ),
  'audit-approval': (data) => auditList(
    'Approval Audit Report',
    auditRows(data).filter((entry) => entry.entityType === 'fleet_booking' && entry.action === 'UPDATE')
  ),
  'audit-odometer': (data) => auditList(
    'Odometer Change Log',
    auditRows(data).filter(
      (entry) => entry.entityType === 'fleet_trip_odometer'
        || /odometer|start_km|end_km|startKm|endKm/i.test(`${entry.oldValue} ${entry.newValue}`)
    )
  ),
  'audit-user-activity': (data) => {
    const groups = groupRows(auditRows(data), (entry) => entry.userName || `User #${entry.userId || ''}`);
    return list(
      'User Activity Log',
      ['User', 'Actions', 'Creates', 'Updates', 'Deletes', 'Last Activity'],
      groups.map(([name, rows]) => [
        name, rows.length,
        rows.filter((row) => row.action === 'CREATE').length,
        rows.filter((row) => row.action === 'UPDATE').length,
        rows.filter((row) => row.action === 'DELETE').length,
        rows.map((row) => row.createdAt).filter(Boolean).sort().pop() || '—',
      ]).sort((a, b) => b[1] - a[1])
    );
  },
  'audit-master': (data) => auditList(
    'Master Change Log',
    auditRows(data).filter((entry) => ['fleet_vehicle', 'fleet_areas', 'fuel_card', 'fuel_parent_account'].includes(entry.entityType))
  ),
  'audit-deleted': (data) => auditList(
    'Deleted Records Report',
    auditRows(data).filter((entry) => entry.action === 'DELETE')
  ),
});

/* ------------------------------------------------------------------ */
/* T. Church / institution reports                                     */
/* ------------------------------------------------------------------ */

function categoryReport(title, category, data) {
  return tripRegister(title, data, (trip) => trip.travelCategory === category);
}

Object.assign(BUILDERS, {
  'church-ministry': (data) => categoryReport('Ministry Vehicle Usage Report', 'MINISTRY', data),
  'church-guest': (data) => categoryReport('Guest Vehicle Usage Report', 'GUEST', data),
  'church-pastoral': (data) => tripRegister(
    'Pastoral Vehicle Usage Report', data,
    (trip) => ['PASTORAL', 'PRAYER_PICKUP'].includes(trip.travelCategory)
  ),
  'church-event': (data) => categoryReport('Event-wise Transportation Report', 'EVENT', data),
  'church-outreach': (data) => categoryReport('Community Outreach Vehicle Report', 'COMMUNITY_OUTREACH', data),
  'church-volunteer': (data) => categoryReport('Volunteer Transportation Report', 'VOLUNTEER', data),
  'church-mission': (data) => categoryReport('Mission Trip Vehicle Report', 'MISSION_TRIP', data),
  'church-department-utilization': (data) => {
    const groups = groupRows(bookingRows(data.trips, data), (trip) => trip.departmentName);
    return list(
      'Department-wise Fleet Utilization Report',
      ['Department', 'Requests', 'Completed', 'KM', 'Passengers', 'Prayer Pickups', 'Travel Categories'],
      groups.map(([name, rows]) => [
        name, rows.length, rows.filter((row) => row.status === 'COMPLETED').length,
        sum(rows.filter((row) => row.status === 'COMPLETED'), tripKm),
        rows.reduce((total, row) => total + row.passengers, 0),
        rows.reduce((total, row) => total + row.prayerPickupCount, 0),
        [...new Set(rows.map((row) => row.travelCategory))].join(', '),
      ]).sort((a, b) => b[1] - a[1])
    );
  },
});

/* ------------------------------------------------------------------ */
/* Public API                                                          */
/* ------------------------------------------------------------------ */

function reportDefinition(type) {
  const key = ALIASES[type] || type;
  return REPORT_MAP.get(key) || null;
}

function runReport(type, data) {
  const key = ALIASES[type] || type;
  const definition = reportDefinition(key);
  if (!definition) throw new HttpError(404, 'Unknown fleet report.');
  if (definition.planned) {
    return {
      type: key,
      title: definition.title,
      header: ['Status', 'What is needed'],
      rows: [['Not available yet', definition.note]],
      count: 1,
      planned: true,
      note: definition.note,
    };
  }
  const builder = BUILDERS[key];
  if (!builder) throw new HttpError(404, 'This fleet report is not available yet.');
  const result = builder(data);
  return {
    type: key,
    title: result.title || definition.title,
    header: result.header,
    rows: result.rows,
    count: result.rows.length,
    note: result.note || '',
  };
}

module.exports = {
  catalog,
  reportDefinition,
  runReport,
  readFilters,
  loadData,
  ALIASES,
};

