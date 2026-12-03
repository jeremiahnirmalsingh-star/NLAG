'use strict';

/**
 * Fleet Desk API — vehicle booking and trip management.
 *
 * Additive only: all endpoints live under /api/fleet and only touch the new
 * fleet_* tables. Authentication and roles are the existing ABMDAS ones.
 */

const path = require('node:path');
const auth = require('../auth');
const { HttpError, saveUpload } = require('../http');
const { DATA_DIR } = require('../db');
const {
  audit, notify, nowIso, nextSequence, badRequest, round2,
} = require('../util');
const { transaction, rowOr404 } = require('../procurement/shared');
const { fuelCardBalanceAlerts } = require('../fleet/fuel-alerts');

/* People and departments are common ABMDAS masters. Fleet Masters only owns
   trip-specific data: saved map points and vehicles. The old `areas` key is
   kept as a hidden legacy alias because older bookings point at fleet_areas. */
const LOCATION_FIELDS = ['name', 'address', 'address_id', 'lat', 'lng', 'maps_url', 'active', 'unit_id'];

/* Vehicle compliance fields. They live on the vehicle master because the
   transport incharge already maintains that record and it links to the common
   asset register through asset_id. */
const VEHICLE_TEXT_FIELDS = {
  engine_no: 60,
  chassis_no: 60,
  fuel_type: 30,
  insurance_policy_no: 80,
  insurer: 120,
  permit_no: 80,
  permit_authority: 120,
  road_tax_no: 80,
  pollution_cert_no: 80,
};
const VEHICLE_DATE_FIELDS = [
  'registered_date', 'registration_expiry_date', 'insurance_date', 'insurance_expiry_date',
  'permit_date', 'permit_expiry_date', 'road_tax_date', 'road_tax_expiry_date',
  'pollution_cert_date', 'pollution_expiry_date',
];
const VEHICLE_COMPLIANCE_FIELDS = [...Object.keys(VEHICLE_TEXT_FIELDS), ...VEHICLE_DATE_FIELDS];
const VEHICLE_EXPIRY_FIELDS = [
  { column: 'registration_expiry_date', label: 'Registration' },
  { column: 'insurance_expiry_date', label: 'Insurance' },
  { column: 'permit_expiry_date', label: 'Permit' },
  { column: 'road_tax_expiry_date', label: 'Road tax' },
  { column: 'pollution_expiry_date', label: 'Pollution certificate' },
];
const camelKey = (key) => key.replace(/_([a-z])/g, (_, c) => c.toUpperCase());

const TRAVEL_CATEGORIES = [
  { value: 'OFFICIAL_DUTY', label: 'Official Duty' },
  { value: 'SITE_VISIT', label: 'Site Visit' },
  { value: 'AIRPORT_PICKUP_DROP', label: 'Airport Pickup/Drop' },
  { value: 'PRAYER_PICKUP', label: 'Prayer Pickup' },
  { value: 'VIP_MOVEMENT', label: 'VIP Movement' },
  { value: 'MATERIAL_TRANSPORTATION', label: 'Material Transportation' },
  { value: 'OTHERS', label: 'Others' },
];
const PRIORITIES = [
  { value: 'NORMAL', label: 'Normal' },
  { value: 'URGENT', label: 'Urgent' },
  { value: 'EMERGENCY', label: 'Emergency' },
];
const TRIP_CHECKLIST = [
  { value: 'LICENCE', label: 'Driving licence carried' },
  { value: 'DOCUMENTS', label: 'Vehicle documents, insurance and permit valid' },
  { value: 'TYRES_BRAKES', label: 'Tyres, brakes and lights checked' },
  { value: 'FUEL', label: 'Fuel level recorded' },
  { value: 'SEATING', label: 'Passenger list and seating verified' },
  { value: 'SAFETY', label: 'First-aid / emergency kit available' },
];
const TRIP_UPDATE_TYPES = [
  { value: 'PROGRESS', label: 'Progress update' },
  { value: 'PRAYER_PICKUP', label: 'Prayer pickup' },
  { value: 'FUEL', label: 'Fuel stop' },
  { value: 'HALT', label: 'Halt / break' },
  { value: 'ARRIVAL', label: 'Arrived at destination' },
];
const ISSUE_TYPES = [
  { value: 'MECHANICAL', label: 'Mechanical' },
  { value: 'TYRE', label: 'Tyre' },
  { value: 'ELECTRICAL', label: 'Electrical' },
  { value: 'FUEL', label: 'Fuel' },
  { value: 'DOCUMENT', label: 'Document / compliance' },
  { value: 'OTHER', label: 'Other' },
];
const SEVERITIES = [
  { value: 'LOW', label: 'Low' },
  { value: 'NORMAL', label: 'Normal' },
  { value: 'HIGH', label: 'High' },
  { value: 'CRITICAL', label: 'Critical' },
];
const SHIFT_STATUSES = [
  { value: 'ON_DUTY', label: 'On duty' },
  { value: 'OFF_DUTY', label: 'Off duty' },
  { value: 'TRIP', label: 'On trip' },
  { value: 'LEAVE', label: 'Leave' },
];
const PHOTO_MAX_BYTES = 5 * 1024 * 1024;
const PHOTO_MIMES = ['image/jpeg', 'image/png', 'image/webp'];
const PHOTO_UPLOAD_DIR = path.join(DATA_DIR, 'uploads', 'fleet-selfies');

function enumOptions(value, options, fallback = null) {
  const raw = text(value, 60).toUpperCase();
  return options.some((item) => item.value === raw) ? raw : fallback;
}

function enumValue(value, allowed, fallback = null) {
  const raw = text(value, 60).toUpperCase();
  return allowed.some((item) => item.value === raw) ? raw : fallback;
}

function labelFor(value, options) {
  return options.find((item) => item.value === value)?.label || value || '';
}

function boolValue(value) {
  if (typeof value === 'boolean') return value;
  const raw = String(value == null ? '' : value).trim().toLowerCase();
  return ['1', 'true', 'yes', 'on'].includes(raw) ? 1 : 0;
}

const MASTERS = {
  mapPoints: {
    table: 'fleet_areas',
    label: 'Map Point',
    fields: LOCATION_FIELDS,
    required: ['name'],
  },
  areas: {
    table: 'fleet_areas',
    label: 'Area',
    fields: LOCATION_FIELDS,
    required: ['name'],
  },
  vehicles: {
    table: 'fleet_vehicles',
    label: 'Vehicle',
    fields: [
      'reg_no', 'model', 'seats', 'status', 'asset_id', 'active', 'unit_id', 'odometer_km',
      ...VEHICLE_COMPLIANCE_FIELDS,
    ],
    unique: ['reg_no'],
    required: ['reg_no', 'model', 'seats'],
  },
};

const COLUMN_MAP = {
  name: 'name', address: 'address', address_id: 'address_id', lat: 'lat', lng: 'lng',
  maps_url: 'maps_url', reg_no: 'reg_no', model: 'model', seats: 'seats',
  status: 'status', asset_id: 'asset_id', active: 'active', unit_id: 'unit_id',
  odometer_km: 'odometer_km',
  ...Object.fromEntries(VEHICLE_COMPLIANCE_FIELDS.map((field) => [field, field])),
};

/* The API speaks camelCase everywhere else; accept both spellings so a master
   can be posted with either its API name or its database column name. */
const API_TO_COLUMN = {
  regNo: 'reg_no',
  licenseNo: 'license_no',
  licenseExpiry: 'license_expiry',
  mapsUrl: 'maps_url',
  addressId: 'address_id',
  assetId: 'asset_id',
  unitId: 'unit_id',
  odometerKm: 'odometer_km',
  ...Object.fromEntries(VEHICLE_COMPLIANCE_FIELDS.map((field) => [camelKey(field), field])),
};

function normalizeMasterBody(body) {
  const out = {};
  for (const [key, value] of Object.entries(body || {})) {
    out[API_TO_COLUMN[key] || key] = value;
  }
  return out;
}

function text(value, max = 200) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function integer(value, field, { min = 1, max = 1000, required = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw badRequest(`${field} is required.`);
    return null;
  }
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw badRequest(`${field} must be a whole number between ${min} and ${max}.`);
  }
  return n;
}

function decimal(value, field, { min = 0, required = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw badRequest(`${field} is required.`);
    return null;
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < min) {
    throw badRequest(`${field} must be a number of at least ${min}.`);
  }
  return round2(n);
}

function dateField(value, field) {
  if (value === undefined || value === null || value === '') return null;
  const raw = String(value).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    throw badRequest(`${field} must be a date in YYYY-MM-DD format.`);
  }
  const parsed = new Date(`${raw}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== raw) {
    throw badRequest(`${field} is not a valid date.`);
  }
  return raw;
}

function normalizeVehicleCompliance(values) {
  for (const [field, max] of Object.entries(VEHICLE_TEXT_FIELDS)) {
    if (field in values) values[field] = text(values[field], max);
  }
  for (const field of VEHICLE_DATE_FIELDS) {
    if (field in values) values[field] = dateField(values[field], field.replace(/_/g, ' '));
  }
  return values;
}

const STANDARD_DAY_HOURS = 9;

function timeField(value, field) {
  const raw = String(value == null ? '' : value).trim();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(raw)) {
    throw badRequest(`${field} must be a time in HH:MM format.`);
  }
  return raw;
}

function workedHours(checkIn, checkOut) {
  const minutes = (value) => {
    const [hours, mins] = value.split(':').map(Number);
    return hours * 60 + mins;
  };
  const total = minutes(checkOut) - minutes(checkIn);
  if (total <= 0) throw badRequest('Check-out time must be after check-in time.');
  const hours = round2(total / 60);
  return { hours, extraHours: round2(Math.max(0, hours - STANDARD_DAY_HOURS)) };
}

function attendanceOut(db, row) {
  if (!row) return null;
  const driver = db
    .prepare('SELECT name, employee_code FROM employees WHERE id = ?')
    .get(row.driver_id);
  return {
    id: row.id,
    driverId: row.driver_id,
    driverName: driver ? driver.name : '',
    driverCode: driver ? driver.employee_code || '' : '',
    date: row.attendance_date,
    checkIn: row.check_in,
    checkOut: row.check_out,
    hours: round2(Number(row.hours) || 0),
    extraHours: round2(Number(row.extra_hours) || 0),
    status: row.status,
    remarks: row.remarks || '',
    shiftStatus: row.shift_status || 'ON_DUTY',
    gpsLat: row.gps_lat == null ? null : Number(row.gps_lat),
    gpsLng: row.gps_lng == null ? null : Number(row.gps_lng),
    selfieUrl: row.selfie_path || '',
    unitId: row.unit_id || null,
    approvedAt: row.approved_at || null,
    createdAt: row.created_at,
  };
}

function attendanceSummary(rows, today) {
  const approved = rows.filter((row) => row.status === 'APPROVED');
  const sum = (list, key) => round2(list.reduce((total, row) => total + (Number(row[key]) || 0), 0));
  return {
    records: rows.length,
    approvedRecords: approved.length,
    pendingRecords: rows.filter((row) => row.status === 'PENDING').length,
    rejectedRecords: rows.filter((row) => row.status === 'REJECTED').length,
    hours: sum(approved, 'hours'),
    extraHours: sum(approved, 'extra_hours'),
    todayHours: sum(approved.filter((row) => row.attendance_date === today), 'hours'),
    todayExtraHours: sum(approved.filter((row) => row.attendance_date === today), 'extra_hours'),
  };
}

function attendanceRowsFor(db, unitIds, driverId) {
  const clauses = ['deleted_at IS NULL', visibleUnitClause('unit_id', unitIds)];
  const params = [];
  if (driverId !== null && driverId !== undefined) {
    clauses.push('driver_id = ?');
    params.push(driverId);
  }
  return db
    .prepare(
      `SELECT * FROM fleet_driver_attendance
        WHERE ${clauses.join(' AND ')}
        ORDER BY attendance_date DESC, id DESC`
    )
    .all(...params);
}

/* Operating cost categories. Stored as short codes; the labels are shared
   with the frontend through /api/fleet/expenses. */
const EXPENSE_CATEGORIES = [
  { value: 'FUEL', label: 'Fuel' },
  { value: 'DRIVER', label: 'Driver charges' },
  { value: 'TOLL', label: 'Toll & parking' },
  { value: 'SERVICE', label: 'Service' },
  { value: 'REPAIR', label: 'Repairs' },
  { value: 'TYRE', label: 'Tyres' },
  { value: 'TAX', label: 'Tax & insurance' },
  { value: 'OTHER', label: 'Other' },
];

function expenseOut(db, row) {
  if (!row) return null;
  const vehicle = row.vehicle_id
    ? db.prepare('SELECT reg_no FROM fleet_vehicles WHERE id = ?').get(row.vehicle_id)
    : null;
  return {
    id: row.id,
    vehicleId: row.vehicle_id,
    vehicleRegNo: vehicle ? vehicle.reg_no : '',
    date: row.expense_date,
    category: row.category,
    amount: round2(Number(row.amount) || 0),
    quantity: row.quantity == null ? null : Number(row.quantity),
    rate: row.rate == null ? null : Number(row.rate),
    vendor: row.vendor || '',
    billNo: row.bill_no || '',
    odometerKm: row.odometer_km == null ? null : Number(row.odometer_km),
    remarks: row.remarks || '',
    paymentMethod: row.payment_method || 'cash',
    fuelCardId: row.fuel_card_id || null,
    createdAt: row.created_at,
  };
}

const PAYMENT_METHODS = ['fuel_card', 'cash', 'credit_card', 'other'];

function fuelCardPayment(db, body, paymentMethod) {
  const raw = body.fuelCardId;
  if (paymentMethod !== 'fuel_card') return null;
  const cardId = Number(raw);
  if (!Number.isInteger(cardId) || cardId <= 0) throw badRequest('Choose the fuel card used for this payment.');
  const card = db.prepare('SELECT id, status, parent_account_id FROM fuel_cards WHERE id = ? AND deleted_at IS NULL').get(cardId);
  if (!card) throw badRequest('Choose a valid fuel card.');
  if (card.status !== 'active') throw badRequest('Only active cards can be used.');
  /* All fuel payments are processed exclusively through an assigned fuel card. */
  if (!card.parent_account_id) throw badRequest('This fuel card is not assigned to a parent account. Map it before recording fuel payments.');
  return cardId;
}

function expenseValues(db, body, unitIds = null) {
  const b = body || {};
  const vehicleId = integer(b.vehicleId, 'Vehicle', { required: true, min: 1, max: 100000000 });
  const vehicle = db
    .prepare('SELECT id, unit_id FROM fleet_vehicles WHERE id = ? AND deleted_at IS NULL')
    .get(vehicleId);
  if (!vehicle || (unitIds !== null && !unitVisible(unitIds, vehicle.unit_id))) {
    throw badRequest('Choose a valid vehicle.');
  }
  const date = text(b.date, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw badRequest('Expense date is required (YYYY-MM-DD).');
  const category = text(b.category, 20).toUpperCase();
  if (!EXPENSE_CATEGORIES.some((item) => item.value === category)) {
    throw badRequest('Choose a valid expense category.');
  }
  const amount = decimal(b.amount, 'Amount', { required: true, min: 0.01 });
  const paymentMethod = PAYMENT_METHODS.includes(text(b.paymentMethod, 20).toLowerCase()) ? text(b.paymentMethod, 20).toLowerCase() : 'cash';
  /* All fuel payments are processed exclusively through an assigned fuel card. */
  if (category === 'FUEL' && paymentMethod !== 'fuel_card') throw badRequest('Fuel payments must be processed exclusively through an assigned fuel card.');
  return {
    vehicle_id: vehicleId,
    unit_id: vehicle.unit_id ?? null,
    expense_date: date,
    category,
    amount,
    quantity: decimal(b.quantity, 'Quantity'),
    rate: decimal(b.rate, 'Rate'),
    vendor: text(b.vendor, 200),
    bill_no: text(b.billNo, 100),
    odometer_km: decimal(b.odometerKm, 'Odometer'),
    remarks: text(b.remarks, 500),
    payment_method: paymentMethod,
    fuel_card_id: fuelCardPayment(db, b, paymentMethod),
  };
}

function masterOut(row, model) {
  if (!row) return null;
  const base = {
    id: row.id,
    active: !!row.active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (model === 'areas' || model === 'mapPoints') {
    return {
      ...base,
      name: row.name,
      address: row.address || '',
      lat: row.lat == null ? null : Number(row.lat),
      lng: row.lng == null ? null : Number(row.lng),
      mapsUrl: row.maps_url || '',
      addressId: row.address_id || null,
      unitId: row.unit_id || null,
    };
  }
  if (model === 'vehicles') {
    const compliance = {};
    for (const field of VEHICLE_COMPLIANCE_FIELDS) {
      compliance[camelKey(field)] = VEHICLE_DATE_FIELDS.includes(field)
        ? (row[field] || null)
        : (row[field] || '');
    }
    return {
      ...base,
      regNo: row.reg_no,
      model: row.model,
      seats: Number(row.seats) || 0,
      status: row.status,
      assetId: row.asset_id || null,
      unitId: row.unit_id || null,
      odometerKm: row.odometer_km == null ? null : Number(row.odometer_km),
      ...compliance,
    };
  }
  return base;
}

/* Unit scoping. A NULL unit_id is shared by every unit so older Fleet records
   stay visible; a set unit_id is visible only to members of that unit. */
function callerUnitIds(ctx) {
  return [...new Set((ctx.unitIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
}

function visibleUnitClause(column, unitIds) {
  const ids = [...new Set((unitIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!ids.length) return '0';
  return `(${column} IS NULL OR ${column} IN (${ids.join(',')}))`;
}

function unitVisible(unitIds, unitId) {
  if (unitId === null || unitId === undefined || unitId === '') return true;
  return (unitIds || []).map(Number).includes(Number(unitId));
}

function selectedUnitId(ctx, value) {
  if (value === undefined) return callerUnitIds(ctx)[0] ?? null;
  if (value === null || value === '') return null;
  const id = integer(value, 'Unit', { min: 1, max: 100000000 });
  if (!callerUnitIds(ctx).includes(id)) throw new HttpError(403, 'You are not a member of the selected unit.');
  return id;
}

function assertUnitVisible(ctx, unitId) {
  if (!unitVisible(ctx.unitIds, unitId)) throw new HttpError(403, 'This record belongs to another unit.');
}

function callerUnits(db, ctx) {
  const ids = callerUnitIds(ctx);
  if (!ids.length) return [];
  return db
    .prepare(`SELECT id, name FROM units WHERE active = 1 AND id IN (${ids.join(',')}) ORDER BY name COLLATE NOCASE`)
    .all();
}

/* Drivers are common employees with an additive driving qualification. A
   driver is offered only in the units where that employee is assigned. */
function employeeUnitClause(unitIds) {
  const ids = [...new Set((unitIds || []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  if (!ids.length) return '0';
  const list = ids.join(',');
  return `(EXISTS (SELECT 1 FROM employee_units eu WHERE eu.employee_id = e.id AND eu.unit_id IN (${list}))
           OR (NOT EXISTS (SELECT 1 FROM employee_units eu WHERE eu.employee_id = e.id) AND e.unit_id IN (${list})))`;
}

function driverRows(db, unitIds = []) {
  return db
    .prepare(
      `SELECT e.id, e.employee_code, e.name, e.mobile, p.license_no, p.license_expiry
         FROM employees e
         JOIN employee_driver_profiles p ON p.employee_id = e.id
        WHERE e.deleted_at IS NULL AND e.status = 'Active' AND p.active = 1
          AND TRIM(COALESCE(p.license_no, '')) <> ''
          AND ${employeeUnitClause(unitIds)}
        ORDER BY e.name COLLATE NOCASE`
    )
    .all()
    .map((row) => ({
      id: row.id,
      employeeCode: row.employee_code,
      name: row.name,
      phone: row.mobile || '',
      licenseNo: row.license_no || '',
      licenseExpiry: row.license_expiry || '',
    }));
}

function activeDriver(db, id, unitIds = []) {
  return db
    .prepare(
      `SELECT e.id, e.name FROM employees e
         JOIN employee_driver_profiles p ON p.employee_id = e.id
        WHERE e.id = ? AND e.deleted_at IS NULL AND e.status = 'Active' AND p.active = 1
          AND TRIM(COALESCE(p.license_no, '')) <> ''
          AND ${employeeUnitClause(unitIds)}`
    )
    .get(Number(id));
}

/* A user's employee code is the safest way to recognise an allotted driver.
   It does not depend on the driving profile still being active, so historic
   trips remain visible even if a licence record is later disabled. */
function linkedEmployeeId(db, user) {
  if (!user || !user.employee_id) return null;
  const row = db
    .prepare('SELECT id FROM employees WHERE employee_code = ? COLLATE NOCASE AND deleted_at IS NULL')
    .get(String(user.employee_id).trim());
  return row ? row.id : null;
}

function viewerProfile(db, user) {
  const employee = user?.employee_id
    ? db.prepare('SELECT id, employee_code, mobile, department_id FROM employees WHERE employee_code = ? COLLATE NOCASE AND deleted_at IS NULL')
      .get(String(user.employee_id).trim())
    : null;
  return {
    id: user?.id || null,
    name: user?.name || '',
    /* employeeId stays the linked employee record id for existing Fleet UI
       checks; employeeCode is the human-readable employee ID shown on forms. */
    employeeId: employee?.id || null,
    employeeCode: user?.employee_id || employee?.employee_code || '',
    mobile: user?.mobile || employee?.mobile || '',
    department: user?.department || '',
    departmentId: employee?.department_id || null,
  };
}

function driverUserIds(db, employeeId) {
  if (!employeeId) return [];
  return db
    .prepare(
      `SELECT id FROM users
        WHERE status = 'Active' AND employee_id COLLATE NOCASE =
          (SELECT employee_code FROM employees WHERE id = ?)`
    )
    .all(Number(employeeId))
    .map((row) => row.id);
}

/* The Transport Department head/incharge is recognised by department context,
   not by a blanket grant to every department_head. Other department heads can
   still raise and view bookings, but only Transport can allot resources. */
function isTransportContext(db, user) {
  if (!user) return false;
  const values = [user.department, user.designation];
  if (user.employee_id) {
    const employee = db
      .prepare('SELECT designation, department_id FROM employees WHERE employee_code = ? COLLATE NOCASE AND deleted_at IS NULL')
      .get(String(user.employee_id).trim());
    if (employee) {
      values.push(employee.designation);
      const department = employee.department_id
        ? db.prepare('SELECT name FROM departments WHERE id = ?').get(employee.department_id)
        : null;
      if (department) values.push(department.name);
    }
  }
  return values.filter(Boolean).join(' ').toLowerCase().includes('transport');
}

function isTransportFleetManager(db, user) {
  if (!user || user.status !== 'Active') return false;
  return ['department_head', 'transport_head'].includes(user.role_code) && isTransportContext(db, user);
}

function canManageFleet(db, user) {
  return auth.can(user, 'fleet.booking.manage') || isTransportFleetManager(db, user);
}

function canViewAllFleet(db, user) {
  return canManageFleet(db, user) || auth.can(user, 'fleet.senior.approve');
}

function requireFleetManager(ctx) {
  if (!canManageFleet(ctx.db, ctx.user)) {
    throw new HttpError(403, 'You do not have permission to manage fleet bookings.');
  }
}

function requireSeniorApprover(ctx) {
  auth.guard(ctx.user, 'fleet.senior.approve');
}

function transportRecipientIds(db) {
  const ids = new Set();
  for (const row of db.prepare("SELECT id FROM users WHERE status = 'Active'").all()) {
    const user = auth.loadUser(db, row.id);
    if (!user) continue;
    if (user.role_code === 'transport_head') ids.add(user.id);
    if (canManageFleet(db, user) && isTransportContext(db, user)) ids.add(user.id);
  }
  /* Include an incharge/head whose user account does not carry fleet permissions
     yet, so a forward is never silently dropped. */
  for (const row of db.prepare(
    `SELECT DISTINCT u.id
       FROM users u
       LEFT JOIN employees e ON e.employee_code = u.employee_id COLLATE NOCASE AND e.deleted_at IS NULL
       LEFT JOIN departments d ON d.id = e.department_id
      WHERE u.status = 'Active'
        AND (LOWER(COALESCE(u.designation, '')) LIKE '%incharge%'
          OR LOWER(COALESCE(u.designation, '')) LIKE '%head%'
          OR LOWER(COALESCE(e.designation, '')) LIKE '%incharge%'
          OR LOWER(COALESCE(e.designation, '')) LIKE '%head%')
        AND (LOWER(COALESCE(u.department, '')) LIKE '%transport%'
          OR LOWER(COALESCE(d.name, '')) LIKE '%transport%'
          OR LOWER(COALESCE(e.designation, '')) LIKE '%transport%')`
  ).all()) ids.add(Number(row.id));
  if (!ids.size) {
    for (const row of db.prepare(
      `SELECT DISTINCT u.id
         FROM users u JOIN role_permissions rp ON rp.role_id = u.role_id
        WHERE u.status = 'Active' AND rp.permission_key = 'fleet.booking.manage'`
    ).all()) ids.add(Number(row.id));
  }
  return [...ids].filter(Boolean);
}

function seniorRecipientIds(db) {
  const ids = new Set();
  for (const row of db.prepare("SELECT id FROM users WHERE status = 'Active'").all()) {
    const user = auth.loadUser(db, row.id);
    if (user && (user.role_code === 'senior_management' || auth.can(user, 'fleet.senior.approve'))) {
      ids.add(user.id);
    }
  }
  if (!ids.size) {
    for (const row of db.prepare(
      `SELECT DISTINCT u.id
         FROM users u JOIN role_permissions rp ON rp.role_id = u.role_id
        WHERE u.status = 'Active' AND rp.permission_key = 'fleet.senior.approve'`
    ).all()) ids.add(Number(row.id));
  }
  return [...ids].filter(Boolean);
}

function normalizeLinks(values) {
  for (const key of ['address_id', 'asset_id', 'unit_id']) {
    if (values[key] === undefined) continue;
    values[key] = values[key] === '' || values[key] == null
      ? null
      : integer(values[key], key.replace('_', ' '), { min: 1, max: 100000000 });
  }
}

function masterRows(db, model, unitIds = null) {
  const config = MASTERS[model];
  const scoped = config.fields.includes('unit_id') && unitIds !== null;
  const where = `deleted_at IS NULL${scoped ? ` AND ${visibleUnitClause('unit_id', unitIds)}` : ''}`;
  return db
    .prepare(`SELECT * FROM ${config.table} WHERE ${where} ORDER BY id ASC`)
    .all()
    .map((row) => masterOut(row, model));
}

function masterById(db, model, id, unitIds = null) {
  const config = MASTERS[model];
  const scoped = config.fields.includes('unit_id') && unitIds !== null;
  const where = `id = ? AND deleted_at IS NULL${scoped ? ` AND ${visibleUnitClause('unit_id', unitIds)}` : ''}`;
  return rowOr404(
    db.prepare(`SELECT * FROM ${config.table} WHERE ${where}`).get(Number(id)),
    `${config.label} not found.`
  );
}

/* A booking normally stores the address typed by the requester or chosen from
   a saved map point. Coordinates are optional for typed addresses; the address
   itself is used to open the route in Google Maps. */
function coordinate(value, label) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || Math.abs(n) > 180) {
    throw badRequest(`${label} map coordinates are invalid.`);
  }
  return n;
}

function gpsPair(body, latKey, lngKey, label) {
  const lat = coordinate(body?.[latKey], `${label} latitude`);
  const lng = coordinate(body?.[lngKey], `${label} longitude`);
  if ((lat == null) !== (lng == null)) {
    throw badRequest(`${label} must include both latitude and longitude, or neither.`);
  }
  if (lat != null && Math.abs(lat) > 90) throw badRequest(`${label} latitude is invalid.`);
  return { lat, lng };
}

function parseJsonList(value) {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function checklistFromBody(body) {
  const raw = Array.isArray(body?.checklist)
    ? body.checklist
    : parseJsonList(text(body?.checklist, 1000));
  const allowed = TRIP_CHECKLIST.map((item) => item.value);
  const selected = allowed.filter((value) => raw.map(String).map((item) => item.toUpperCase()).includes(value));
  if (selected.length !== allowed.length) {
    throw badRequest('Complete every item in the trip-start checklist before starting the trip.');
  }
  return selected;
}

function dateTimeField(value, field) {
  const raw = text(value, 40);
  if (!raw) throw badRequest(`${field} is required.`);
  const parsed = new Date(raw);
  if (!Number.isFinite(parsed.getTime())) throw badRequest(`${field} must be a valid date and time.`);
  return parsed.toISOString();
}

function photoMagicMatches(buffer, mime) {
  if (mime === 'image/jpeg') return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (mime === 'image/png') return buffer.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (mime === 'image/webp') {
    return buffer.slice(0, 4).toString('ascii') === 'RIFF' && buffer.slice(8, 12).toString('ascii') === 'WEBP';
  }
  return false;
}

function imageFileFromBody(body) {
  const name = text(body?.fileName || body?.name, 180);
  const mime = text(body?.mimeType || body?.mime, 60).toLowerCase();
  const data = String(body?.data || '');
  if (!name) throw badRequest('Choose a photo to upload.');
  if (!PHOTO_MIMES.includes(mime)) throw badRequest('Photos must be JPEG, PNG or WebP images.');
  if (!data || data.length > Math.ceil(PHOTO_MAX_BYTES * 4 / 3) + 16) {
    throw badRequest('The photo is missing or larger than 5 MB.');
  }
  const buffer = Buffer.from(data, 'base64');
  if (!buffer.length || buffer.length > PHOTO_MAX_BYTES) throw badRequest('The photo is larger than 5 MB.');
  if (!photoMagicMatches(buffer, mime)) throw badRequest('The uploaded file is not a valid image.');
  return { name, mime, data };
}

function photoUrl(db, body, key) {
  const value = text(body?.[key], 300);
  if (!value) return '';
  const match = /^\/api\/files\/fleet-selfie\/(\d+)$/.exec(value);
  if (!match) throw badRequest('Upload the selfie before saving.');
  const row = db
    .prepare('SELECT id FROM fleet_photos WHERE id = ? AND deleted_at IS NULL')
    .get(Number(match[1]));
  if (!row) throw badRequest('The uploaded selfie was not found.');
  return value;
}

/* The allotted driver is recognised through the common employee code. This
   keeps a driver's access alive even if the qualification record is later
   disabled, which matters for historic trips and closure verification. */
function isAssignedDriver(db, user, trip) {
  const employeeId = linkedEmployeeId(db, user);
  return !!employeeId && !!trip && Number(trip.driver_id) === Number(employeeId);
}

function requireTripActor(ctx, trip) {
  assertUnitVisible(ctx, trip.unit_id);
  if (!canManageFleet(ctx.db, ctx.user) && !isAssignedDriver(ctx.db, ctx.user, trip)) {
    throw new HttpError(403, 'Only the allotted driver or Transport can perform this trip action.');
  }
}

function maintenanceRecipientIds(db) {
  const ids = new Set(transportRecipientIds(db));
  for (const row of db.prepare("SELECT id FROM users WHERE status = 'Active'").all()) {
    const user = auth.loadUser(db, row.id);
    if (user && (user.role_code === 'maintenance_team' || auth.can(user, 'fleet.maintenance.manage'))) {
      ids.add(user.id);
    }
  }
  return [...ids].filter(Boolean);
}

function tripParticipantIds(db, trip) {
  return [...new Set([
    trip.requester_id,
    ...driverUserIds(db, trip.driver_id),
    ...transportRecipientIds(db),
  ])].filter(Boolean);
}

function tripUpdateOut(db, row) {
  const user = row.created_by ? db.prepare('SELECT name FROM users WHERE id = ?').get(row.created_by) : null;
  return {
    id: row.id,
    tripId: row.trip_id,
    type: row.update_type,
    locationName: row.location_name || '',
    latitude: row.latitude == null ? null : Number(row.latitude),
    longitude: row.longitude == null ? null : Number(row.longitude),
    passengers: row.passengers == null ? null : Number(row.passengers),
    remarks: row.remarks || '',
    createdBy: row.created_by || null,
    createdByName: user?.name || '',
    createdAt: row.created_at,
  };
}

function issueOut(db, row) {
  const vehicle = db.prepare('SELECT reg_no FROM fleet_vehicles WHERE id = ?').get(row.vehicle_id);
  const trip = row.trip_id ? db.prepare('SELECT booking_no FROM fleet_trips WHERE id = ?').get(row.trip_id) : null;
  const reporter = row.reported_by ? db.prepare('SELECT name FROM users WHERE id = ?').get(row.reported_by) : null;
  const assignee = row.assigned_to ? db.prepare('SELECT name FROM users WHERE id = ?').get(row.assigned_to) : null;
  return {
    id: row.id,
    tripId: row.trip_id || null,
    bookingNo: trip?.booking_no || '',
    vehicleId: row.vehicle_id,
    vehicleRegNo: vehicle?.reg_no || '',
    unitId: row.unit_id || null,
    issueType: row.issue_type || 'OTHER',
    severity: row.severity || 'NORMAL',
    description: row.description || '',
    locationName: row.location_name || '',
    status: row.status,
    assignedTo: row.assigned_to || null,
    assignedToName: assignee?.name || '',
    resolutionRemarks: row.resolution_remarks || '',
    reportedBy: row.reported_by || null,
    reportedByName: reporter?.name || '',
    reportedAt: row.reported_at,
    resolvedAt: row.resolved_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function accidentOut(db, row) {
  const vehicle = db.prepare('SELECT reg_no FROM fleet_vehicles WHERE id = ?').get(row.vehicle_id);
  const trip = row.trip_id ? db.prepare('SELECT booking_no FROM fleet_trips WHERE id = ?').get(row.trip_id) : null;
  const reporter = row.reported_by ? db.prepare('SELECT name FROM users WHERE id = ?').get(row.reported_by) : null;
  return {
    id: row.id,
    tripId: row.trip_id || null,
    bookingNo: trip?.booking_no || '',
    vehicleId: row.vehicle_id,
    vehicleRegNo: vehicle?.reg_no || '',
    unitId: row.unit_id || null,
    occurredAt: row.occurred_at,
    locationName: row.location_name || '',
    latitude: row.latitude == null ? null : Number(row.latitude),
    longitude: row.longitude == null ? null : Number(row.longitude),
    description: row.description || '',
    injuries: row.injuries || '',
    policeReportNo: row.police_report_no || '',
    severity: row.severity || 'NORMAL',
    status: row.status,
    closureRemarks: row.closure_remarks || '',
    reportedBy: row.reported_by || null,
    reportedByName: reporter?.name || '',
    closedAt: row.closed_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function csvCell(value) {
  if (value == null) return '';
  const raw = String(value);
  return /[",\n\r]/.test(raw) ? `"${raw.replace(/"/g, '""')}"` : raw;
}

function csvResponse(filename, header, rows) {
  const lines = [header.map(csvCell).join(',')];
  for (const row of rows) lines.push(row.map(csvCell).join(','));
  return {
    __raw: {
      contentType: 'text/csv; charset=utf-8',
      headers: { 'Content-Disposition': `attachment; filename="${filename}"` },
      body: `\uFEFF${lines.join('\r\n')}`,
    },
  };
}

function locationFromBody(body, kind) {
  const label = kind === 'pickup' ? 'Pickup location' : 'Drop location';
  const name = text(body[`${kind}Name`], 200);
  const address = text(body[`${kind}Address`], 500);
  const lat = coordinate(body[`${kind}Lat`], label);
  const lng = coordinate(body[`${kind}Lng`], label);
  if ((lat == null) !== (lng == null)) {
    throw badRequest(`${label} must have both latitude and longitude, or neither.`);
  }
  if (!name && !address) throw badRequest(`${label} is required.`);
  const place = address || name;
  return {
    name: name || address,
    address: place,
    lat,
    lng,
    mapsUrl: text(body[`${kind}MapsUrl`], 1000)
      || (lat != null
        ? `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`
        : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`),
  };
}

function locationFromArea(db, areaId, kind, unitIds = null) {
  const scope = unitIds === null ? '' : ` AND ${visibleUnitClause('unit_id', unitIds)}`;
  const area = db
    .prepare(`SELECT id, name, address, lat, lng, maps_url FROM fleet_areas
               WHERE id = ? AND deleted_at IS NULL AND active = 1${scope}`)
    .get(Number(areaId));
  if (!area) throw badRequest(`Choose a valid ${kind} map point.`);
  return {
    id: area.id,
    name: area.name,
    address: area.address || '',
    lat: area.lat == null ? null : Number(area.lat),
    lng: area.lng == null ? null : Number(area.lng),
    mapsUrl: area.maps_url || '',
  };
}

function bookingOut(db, row) {
  if (!row) return null;
  const user = db.prepare('SELECT name FROM users WHERE id = ?').get(row.requester_id);
  const dept = row.department_id
    ? db.prepare('SELECT name FROM departments WHERE id = ?').get(row.department_id)
    : null;
  const savedPickup = row.pickup_id
    ? db.prepare('SELECT name, address, lat, lng, maps_url FROM fleet_areas WHERE id = ?').get(row.pickup_id)
    : null;
  const savedDrop = row.drop_id
    ? db.prepare('SELECT name, address, lat, lng, maps_url FROM fleet_areas WHERE id = ?').get(row.drop_id)
    : null;
  const pickup = {
    name: row.pickup_name || savedPickup?.name || '',
    address: row.pickup_address || savedPickup?.address || '',
    lat: row.pickup_lat ?? savedPickup?.lat ?? null,
    lng: row.pickup_lng ?? savedPickup?.lng ?? null,
    mapsUrl: row.pickup_maps_url || savedPickup?.maps_url || '',
  };
  const drop = {
    name: row.drop_name || savedDrop?.name || '',
    address: row.drop_address || savedDrop?.address || '',
    lat: row.drop_lat ?? savedDrop?.lat ?? null,
    lng: row.drop_lng ?? savedDrop?.lng ?? null,
    mapsUrl: row.drop_maps_url || savedDrop?.maps_url || '',
  };
  const vehicle = row.vehicle_id
    ? db.prepare('SELECT reg_no, model FROM fleet_vehicles WHERE id = ?').get(row.vehicle_id)
    : null;
  const driver = row.driver_id
    ? db.prepare('SELECT name, employee_code FROM employees WHERE id = ?').get(row.driver_id)
    : null;
  return {
    id: row.id,
    bookingNo: row.booking_no,
    requesterId: row.requester_id,
    requesterName: (user && user.name) || '',
    departmentId: row.department_id,
    departmentName: (dept && dept.name) || '',
    pickupId: row.pickup_id,
    pickupName: pickup.name,
    pickupAddress: pickup.address,
    pickupMapsUrl: pickup.mapsUrl,
    dropId: row.drop_id,
    dropName: drop.name,
    dropAddress: drop.address,
    dropMapsUrl: drop.mapsUrl,
    pickup,
    drop,
    startAt: row.start_at,
    endAt: row.end_at,
    passengers: Number(row.passengers) || 0,
    purpose: row.purpose || '',
    employeeId: row.employee_id || '',
    mobile: row.mobile || '',
    travelCategory: row.travel_category || 'OTHERS',
    travelCategoryLabel: labelFor(row.travel_category, TRAVEL_CATEGORIES),
    journeyDate: row.journey_date || null,
    startTime: row.start_time || null,
    returnRequired: !!row.return_required,
    expectedReturnAt: row.expected_return_at || null,
    priority: row.priority || 'NORMAL',
    priorityLabel: labelFor(row.priority, PRIORITIES),
    specialRemarks: row.special_remarks || '',
    holdReason: row.hold_reason || '',
    transportApprovedAt: row.transport_approved_at || null,
    seniorApprovalReason: row.senior_approval_reason || '',
    seniorApprovedAt: row.senior_approved_at || null,
    seniorDecisionRemarks: row.senior_decision_remarks || '',
    seniorReturned: row.status === 'HOLD' && !!row.senior_decision_remarks && !row.senior_approved_at,
    status: row.status,
    vehicleId: row.vehicle_id,
    vehicleModel: vehicle ? vehicle.model : '',
    vehicleRegNo: vehicle ? vehicle.reg_no : '',
    driverId: row.driver_id,
    driverName: driver ? driver.name : '',
    driverCode: driver ? driver.employee_code || '' : '',
    startKm: row.start_km == null ? null : Number(row.start_km),
    endKm: row.end_km == null ? null : Number(row.end_km),
    distanceKm: row.start_km == null || row.end_km == null || Number(row.end_km) <= Number(row.start_km)
      ? null
      : round2(Number(row.end_km) - Number(row.start_km)),
    startedAt: row.started_at || null,
    startedBy: row.started_by || null,
    checklistComplete: !!row.checklist_complete,
    startChecklist: parseJsonList(row.start_checklist).map((value) => (
      TRIP_CHECKLIST.find((item) => item.value === value)?.label || value
    )),
    startFuelLevel: row.start_fuel_level || '',
    startCondition: row.start_condition || '',
    startGpsLat: row.start_gps_lat == null ? null : Number(row.start_gps_lat),
    startGpsLng: row.start_gps_lng == null ? null : Number(row.start_gps_lng),
    startSelfieUrl: row.start_selfie_path || '',
    prayerPickupCount: Number(row.prayer_pickup_count) || 0,
    closedAt: row.closed_at || null,
    closedBy: row.closed_by || null,
    closureRemarks: row.closure_remarks || '',
    closureGpsLat: row.closure_gps_lat == null ? null : Number(row.closure_gps_lat),
    closureGpsLng: row.closure_gps_lng == null ? null : Number(row.closure_gps_lng),
    verifiedAt: row.verified_at || null,
    verifiedBy: row.verified_by || null,
    verificationRemarks: row.verification_remarks || '',
    remarks: row.remarks || '',
    createdAt: row.created_at,
    forwardedAt: row.forwarded_at || null,
    assignedAt: row.assigned_at,
    completedAt: row.completed_at,
  };
}

function busyResources(db, startAt, endAt, excludeId) {
  const rows = db
    .prepare(
      `SELECT vehicle_id, driver_id FROM fleet_trips
        WHERE status IN ('ASSIGNED','STARTED','PENDING_VERIFICATION') AND id <> ?
          AND start_at < ? AND end_at > ?`
    )
    .all(excludeId || 0, endAt, startAt);
  return {
    vehicles: new Set(rows.map((r) => r.vehicle_id).filter(Boolean)),
    drivers: new Set(rows.map((r) => r.driver_id).filter(Boolean)),
  };
}

function freeResources(db, booking, unitIds = []) {
  const busy = busyResources(db, booking.start_at, booking.end_at, booking.id);
  const vehicles = db
    .prepare(
      `SELECT id, reg_no, model, seats FROM fleet_vehicles
        WHERE deleted_at IS NULL AND active = 1 AND status = 'ACTIVE' AND seats >= ?
          AND ${visibleUnitClause('unit_id', unitIds)}
        ORDER BY seats ASC, model COLLATE NOCASE`
    )
    .all(booking.passengers)
    .filter((v) => !busy.vehicles.has(v.id))
    .map((v) => ({
      id: v.id,
      regNo: v.reg_no,
      model: v.model,
      seats: Number(v.seats) || 0,
    }));
  const drivers = driverRows(db, unitIds)
    .filter((d) => !busy.drivers.has(d.id))
    .map((d) => ({ id: d.id, name: d.name, phone: d.phone || '' }));
  return { vehicles, drivers };
}

/**
 * Apportion vehicle expenses to trips using kilometres run.
 *
 * For each vehicle: cost per km = total expenses / total km of trips that have
 * both odometer readings. Each trip receives a share of every expense in
 * proportion to its distance. Nothing is linked at expense-entry time.
 * Expenses and trips without usable km readings are reported separately as
 * "not yet apportioned" so they can be corrected instead of silently ignored.
 */
function tripCostReport(db, unitIds = []) {
  const tripScope = visibleUnitClause('t.unit_id', unitIds);
  const expenseScope = visibleUnitClause('unit_id', unitIds);
  const vehicleScope = visibleUnitClause('unit_id', unitIds);
  const joins = `LEFT JOIN fleet_vehicles v ON v.id = t.vehicle_id
         LEFT JOIN departments d ON d.id = t.department_id
         LEFT JOIN employees e ON e.id = t.driver_id`;

  const trips = db
    .prepare(
      `SELECT t.*, v.reg_no, v.model, d.name AS department_name, e.name AS driver_name
         FROM fleet_trips t
         ${joins}
        WHERE t.status = 'COMPLETED'
          AND t.start_km IS NOT NULL AND t.end_km IS NOT NULL
          AND t.end_km > t.start_km
          AND ${tripScope}
        ORDER BY t.completed_at DESC, t.id DESC`
    )
    .all();

  const pendingTrips = db
    .prepare(
      `SELECT t.*, v.reg_no, v.model, d.name AS department_name, e.name AS driver_name
         FROM fleet_trips t
         ${joins}
        WHERE t.status IN ('ASSIGNED', 'STARTED', 'PENDING_VERIFICATION', 'COMPLETED')
          AND (t.start_km IS NULL OR t.end_km IS NULL OR COALESCE(t.end_km, 0) <= COALESCE(t.start_km, 0))
          AND ${tripScope}
        ORDER BY t.completed_at DESC, t.start_at DESC, t.id DESC`
    )
    .all()
    .map((row) => ({
      id: row.id,
      bookingNo: row.booking_no,
      status: row.status,
      vehicleRegNo: row.reg_no || '',
      departmentName: row.department_name || '',
      driverName: row.driver_name || '',
      purpose: row.purpose || '',
      startKm: row.start_km == null ? null : round2(Number(row.start_km)),
      endKm: row.end_km == null ? null : round2(Number(row.end_km)),
    }));

  const expenses = db
    .prepare(`SELECT * FROM fleet_vehicle_expenses WHERE deleted_at IS NULL AND ${expenseScope} ORDER BY expense_date DESC, id DESC`)
    .all();

  const rows = trips.map((row) => ({
    id: row.id,
    bookingNo: row.booking_no,
    vehicleId: row.vehicle_id,
    vehicleRegNo: row.reg_no || '',
    vehicleModel: row.model || '',
    departmentName: row.department_name || '',
    driverName: row.driver_name || '',
    purpose: row.purpose || '',
    startAt: row.start_at,
    completedAt: row.completed_at,
    startKm: round2(Number(row.start_km)),
    endKm: round2(Number(row.end_km)),
    distanceKm: round2(Number(row.end_km) - Number(row.start_km)),
    costs: Object.fromEntries(EXPENSE_CATEGORIES.map((c) => [c.value, 0])),
    totalCost: 0,
    costPerKm: 0,
  }));

  const byVehicle = new Map();
  for (const row of rows) {
    if (!byVehicle.has(row.vehicleId)) byVehicle.set(row.vehicleId, []);
    byVehicle.get(row.vehicleId).push(row);
  }

  const unallocated = [];
  for (const expense of expenses) {
    const targets = byVehicle.get(expense.vehicle_id) || [];
    const km = targets.reduce((sum, row) => sum + row.distanceKm, 0);
    if (!targets.length || km <= 0) {
      unallocated.push(expenseOut(db, expense));
      continue;
    }
    const amount = Number(expense.amount) || 0;
    for (const row of targets) {
      const share = amount * (row.distanceKm / km);
      row.costs[expense.category] = (row.costs[expense.category] || 0) + share;
      row.totalCost += share;
    }
  }

  const totals = {
    trips: rows.length,
    pendingTrips: pendingTrips.length,
    unallocatedExpenses: unallocated.length,
    distanceKm: 0,
    totalCost: 0,
  };
  for (const category of EXPENSE_CATEGORIES) totals[category.value] = 0;

  for (const row of rows) {
    for (const category of EXPENSE_CATEGORIES) {
      row.costs[category.value] = round2(row.costs[category.value] || 0);
      totals[category.value] += row.costs[category.value];
    }
    row.totalCost = round2(row.totalCost);
    row.costPerKm = row.distanceKm > 0 ? round2(row.totalCost / row.distanceKm) : 0;
    totals.distanceKm += row.distanceKm;
    totals.totalCost += row.totalCost;
  }
  totals.distanceKm = round2(totals.distanceKm);
  totals.totalCost = round2(totals.totalCost);
  for (const category of EXPENSE_CATEGORIES) totals[category.value] = round2(totals[category.value]);
  totals.costPerKm = totals.distanceKm > 0 ? round2(totals.totalCost / totals.distanceKm) : 0;
  totals.unallocatedAmount = round2(unallocated.reduce((sum, expense) => sum + (Number(expense.amount) || 0), 0));

  /* Per-vehicle summary, including vehicles that only have expenses. */
  const vehicleRows = db
    .prepare(`SELECT id, reg_no, model FROM fleet_vehicles WHERE deleted_at IS NULL AND ${vehicleScope} ORDER BY reg_no COLLATE NOCASE`)
    .all();
  const vehicles = vehicleRows.map((vehicle) => {
    const targets = byVehicle.get(vehicle.id) || [];
    const km = round2(targets.reduce((sum, row) => sum + row.distanceKm, 0));
    const spent = expenses
      .filter((expense) => expense.vehicle_id === vehicle.id)
      .reduce((sum, expense) => sum + (Number(expense.amount) || 0), 0);
    return {
      id: vehicle.id,
      regNo: vehicle.reg_no,
      model: vehicle.model,
      trips: targets.length,
      distanceKm: km,
      expenseTotal: round2(spent),
      costPerKm: km > 0 ? round2(spent / km) : 0,
    };
  });

  return { rows, totals, unallocated, pendingTrips, vehicles, categories: EXPENSE_CATEGORIES };
}

function daysUntil(isoDate) {
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const target = new Date(`${isoDate}T00:00:00Z`);
  return Math.round((target.getTime() - today.getTime()) / 86400000);
}

function upcomingVehicleExpiries(db, unitIds, limit = 8) {
  const scope = visibleUnitClause('unit_id', unitIds);
  const select = VEHICLE_EXPIRY_FIELDS
    .map((item) => `${item.column} AS ${camelKey(item.column)}`)
    .join(', ');
  const rows = db
    .prepare(`SELECT id, reg_no, ${select} FROM fleet_vehicles WHERE deleted_at IS NULL AND ${scope}`)
    .all();
  const items = [];
  for (const row of rows) {
    for (const item of VEHICLE_EXPIRY_FIELDS) {
      const date = row[camelKey(item.column)];
      if (!date) continue;
      const days = daysUntil(date);
      if (days > 90) continue;
      items.push({
        id: row.id,
        regNo: row.reg_no,
        label: item.label,
        date,
        days,
        status: days < 0 ? 'Expired' : days <= 30 ? 'Due soon' : 'Upcoming',
      });
    }
  }
  return items.sort((a, b) => a.days - b.days || a.regNo.localeCompare(b.regNo)).slice(0, limit);
}

module.exports = function registerFleetRoutes(router) {
  router.get('/api/fleet/meta', async (ctx) => {
    auth.guard(ctx.user, 'fleet.view');
    return {
      permissions: {
        view: true,
        create: auth.can(ctx.user, 'fleet.booking.create'),
        manageBookings: canManageFleet(ctx.db, ctx.user),
        manageMasters: auth.can(ctx.user, 'fleet.master.manage'),
        seniorApprove: auth.can(ctx.user, 'fleet.senior.approve'),
        maintenance: auth.can(ctx.user, 'fleet.maintenance.manage'),
      },
      viewer: {
        ...viewerProfile(ctx.db, ctx.user),
        employeeRecordId: linkedEmployeeId(ctx.db, ctx.user),
      },
      travelCategories: TRAVEL_CATEGORIES,
      priorities: PRIORITIES,
      tripChecklist: TRIP_CHECKLIST,
      tripUpdateTypes: TRIP_UPDATE_TYPES,
      issueTypes: ISSUE_TYPES,
      severities: SEVERITIES,
      shiftStatuses: SHIFT_STATUSES,
      standardHours: STANDARD_DAY_HOURS,
      /* Common masters: Fleet never keeps its own copy of people or departments. */
      departments: ctx.db
        .prepare('SELECT id, name, active FROM departments ORDER BY name COLLATE NOCASE')
        .all()
        .map((d) => ({ ...d, active: !!d.active })),
      units: callerUnits(ctx.db, ctx),
      defaultUnitId: callerUnitIds(ctx)[0] ?? null,
      mapPoints: masterRows(ctx.db, 'mapPoints', ctx.unitIds),
      areas: masterRows(ctx.db, 'areas', ctx.unitIds),
      vehicles: masterRows(ctx.db, 'vehicles', ctx.unitIds),
      drivers: driverRows(ctx.db, ctx.unitIds),
      addresses: ctx.db
        .prepare('SELECT id, label, city, lat, lng, maps_url FROM common_addresses WHERE deleted_at IS NULL AND active = 1 ORDER BY label COLLATE NOCASE')
        .all()
        .map((a) => ({
          id: a.id, label: a.label, city: a.city || '',
          lat: a.lat == null ? null : Number(a.lat),
          lng: a.lng == null ? null : Number(a.lng),
          mapsUrl: a.maps_url || '',
        })),
      assets: auth.can(ctx.user, 'asset.view')
        ? ctx.db
          .prepare('SELECT id, asset_code, asset_name FROM assets WHERE deleted_at IS NULL ORDER BY asset_name COLLATE NOCASE')
          .all()
          .map((a) => ({ id: a.id, code: a.asset_code, name: a.asset_name }))
        : [],
    };
  });

  /* ---------------------------- Dashboard ---------------------------- */
  router.get('/api/fleet/dashboard', async (ctx) => {
    auth.guard(ctx.user, 'fleet.view');
    const admin = canManageFleet(ctx.db, ctx.user);
    const viewAll = canViewAllFleet(ctx.db, ctx.user);
    const scope = visibleUnitClause('unit_id', ctx.unitIds);
    const driverId = viewAll ? null : linkedEmployeeId(ctx.db, ctx.user);
    const viewerClause = viewAll ? '' : ' AND (requester_id = ? OR (? IS NOT NULL AND driver_id = ?))';
    const viewerParams = viewAll ? [] : [ctx.user.id, driverId, driverId];

    const statusRows = ctx.db
      .prepare(`SELECT status, COUNT(*) AS count FROM fleet_trips WHERE ${scope}${viewerClause} GROUP BY status`)
      .all(...viewerParams);
    const counts = {
      PENDING: 0, FORWARDED: 0, HOLD: 0, SENIOR_APPROVAL: 0,
      ASSIGNED: 0, STARTED: 0, PENDING_VERIFICATION: 0,
      COMPLETED: 0, REJECTED: 0,
    };
    for (const row of statusRows) counts[row.status] = Number(row.count) || 0;
    counts.FORWARDED = Number(ctx.db
      .prepare(`SELECT COUNT(*) AS count FROM fleet_trips WHERE ${scope}${viewerClause} AND status = 'PENDING' AND forwarded_at IS NOT NULL`)
      .get(...viewerParams).count) || 0;

    const upcoming = ctx.db
      .prepare(
        `SELECT * FROM fleet_trips
          WHERE ${scope}${viewerClause}
            AND status IN ('PENDING','SENIOR_APPROVAL','ASSIGNED','STARTED','PENDING_VERIFICATION')
            AND start_at >= ?
          ORDER BY start_at ASC, id ASC LIMIT 8`
      )
      .all(...viewerParams, nowIso())
      .map((row) => {
        const booking = bookingOut(ctx.db, row);
        return {
          id: booking.id,
          bookingNo: booking.bookingNo,
          requesterName: booking.requesterName,
          pickupName: booking.pickupName || booking.pickupAddress,
          dropName: booking.dropName || booking.dropAddress,
          startAt: booking.startAt,
          status: booking.status,
          forwardedAt: booking.forwardedAt,
          vehicleRegNo: booking.vehicleRegNo,
          driverName: booking.driverName,
          isMine: !!driverId && booking.driverId === driverId,
        };
      });

    const vehicleStats = ctx.db
      .prepare(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN active = 1 THEN 1 ELSE 0 END) AS active,
                SUM(CASE WHEN status = 'ACTIVE' THEN 1 ELSE 0 END) AS ready,
                SUM(CASE WHEN status = 'IN_SERVICE' THEN 1 ELSE 0 END) AS inService
           FROM fleet_vehicles WHERE deleted_at IS NULL AND ${scope}`
      )
      .get();

    let cost = null;
    let expiries = [];
    if (admin) {
      const report = tripCostReport(ctx.db, ctx.unitIds);
      cost = {
        totalExpenses: round2(report.totals.totalCost + report.totals.unallocatedAmount),
        apportionedCost: report.totals.totalCost,
        distanceKm: report.totals.distanceKm,
        costPerKm: report.totals.costPerKm,
        unallocatedTrips: report.totals.pendingTrips,
        unallocatedExpenses: report.totals.unallocatedExpenses,
      };
      expiries = upcomingVehicleExpiries(ctx.db, ctx.unitIds);
    }

    const today = nowIso().slice(0, 10);
    const attendanceDbRows = attendanceRowsFor(
      ctx.db,
      ctx.unitIds,
      admin ? null : (driverId ?? 0)
    );
    const attendance = {
      summary: attendanceSummary(attendanceDbRows, today),
      recent: attendanceDbRows.slice(0, 6).map((row) => attendanceOut(ctx.db, row)),
      standardHours: STANDARD_DAY_HOURS,
    };

    let operations = null;
    if (admin) {
      const countWhere = (table, where) => Number(ctx.db
        .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE deleted_at IS NULL AND ${scope} AND ${where}`)
        .get().n) || 0;
      operations = {
        openIssues: countWhere('fleet_trip_issues', "status IN ('OPEN','IN_PROGRESS')"),
        resolvedIssues: countWhere('fleet_trip_issues', "status IN ('RESOLVED','CLOSED')"),
        accidentsUnderReview: countWhere('fleet_accidents', "status IN ('REPORTED','UNDER_REVIEW')"),
        closedAccidents: countWhere('fleet_accidents', "status = 'CLOSED'"),
        prayerPickups: Number(ctx.db
          .prepare(`SELECT SUM(prayer_pickup_count) AS n FROM fleet_trips WHERE ${scope}`)
          .get().n) || 0,
      };
    }

    return {
      canManage: admin,
      canSeniorApprove: auth.can(ctx.user, 'fleet.senior.approve'),
      counts: {
        ...counts,
        seniorReview: counts.SENIOR_APPROVAL,
        total: statusRows.reduce((sum, row) => sum + (Number(row.count) || 0), 0),
      },
      fleet: {
        vehicles: Number(vehicleStats.total) || 0,
        activeVehicles: Number(vehicleStats.active) || 0,
        readyVehicles: Number(vehicleStats.ready) || 0,
        inServiceVehicles: Number(vehicleStats.inService) || 0,
        drivers: driverRows(ctx.db, ctx.unitIds).length,
      },
      upcoming,
      expiries,
      cost,
      attendance,
      operations,
    };
  });

  /* ----------------------------- Bookings ---------------------------- */
  router.get('/api/fleet/bookings', async (ctx) => {
    auth.guard(ctx.user, 'fleet.view');
    const admin = canManageFleet(ctx.db, ctx.user);
    const viewAll = canViewAllFleet(ctx.db, ctx.user);
    const scope = visibleUnitClause('unit_id', ctx.unitIds);
    const driverId = viewAll ? null : linkedEmployeeId(ctx.db, ctx.user);
    const rows = viewAll
      ? ctx.db.prepare(`SELECT * FROM fleet_trips WHERE ${scope} ORDER BY start_at DESC, id DESC`).all()
      : ctx.db.prepare(
        `SELECT * FROM fleet_trips
          WHERE ${scope} AND (requester_id = ? OR (? IS NOT NULL AND driver_id = ?))
          ORDER BY start_at DESC, id DESC`
      ).all(ctx.user.id, driverId, driverId);
    return { bookings: rows.map((row) => bookingOut(ctx.db, row)) };
  });

  router.get('/api/fleet/bookings/:id', async (ctx) => {
    auth.guard(ctx.user, 'fleet.view');
    const id = Number(ctx.params.id);
    const row = rowOr404(
      ctx.db.prepare('SELECT * FROM fleet_trips WHERE id = ?').get(id),
      'Booking not found.'
    );
    assertUnitVisible(ctx, row.unit_id);
    if (!canViewAllFleet(ctx.db, ctx.user)) {
      const driverId = linkedEmployeeId(ctx.db, ctx.user);
      if (row.requester_id !== ctx.user.id && !(driverId && row.driver_id === driverId)) {
        throw new HttpError(403, 'You do not have permission to view this booking.');
      }
    }
    const booking = bookingOut(ctx.db, row);
    const updates = ctx.db
      .prepare('SELECT * FROM fleet_trip_updates WHERE trip_id = ? ORDER BY created_at DESC, id DESC')
      .all(id)
      .map((update) => tripUpdateOut(ctx.db, update));
    const issues = ctx.db
      .prepare('SELECT * FROM fleet_trip_issues WHERE trip_id = ? AND deleted_at IS NULL ORDER BY reported_at DESC, id DESC')
      .all(id)
      .map((issue) => issueOut(ctx.db, issue));
    const accidents = ctx.db
      .prepare('SELECT * FROM fleet_accidents WHERE trip_id = ? AND deleted_at IS NULL ORDER BY occurred_at DESC, id DESC')
      .all(id)
      .map((accident) => accidentOut(ctx.db, accident));
    return { booking, updates, issues, accidents };
  });

  router.post('/api/fleet/bookings', async (ctx) => {
    auth.guard(ctx.user, 'fleet.booking.create');
    const b = ctx.body || {};
    const journeyDate = dateField(b.journeyDate, 'Journey date');
    const startTime = timeField(b.startTime, 'Start time');
    const startAt = journeyDate && startTime ? `${journeyDate}T${startTime}` : text(b.startAt, 40);
    const endAt = text(b.endAt || b.expectedReturnAt, 40);
    if (!startAt || !endAt) throw badRequest('Journey date, start time and expected return time are required.');
    const start = new Date(startAt);
    const end = new Date(endAt);
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) {
      throw badRequest('Enter a valid start and end date/time.');
    }
    if (start.getTime() >= end.getTime()) throw badRequest('End date/time must be after the start.');

    /* Pickup/drop may be typed, picked on the keyless map, or chosen from a
       saved Fleet map point (pickupId/dropId). */
    const pickupId = b.pickupId === undefined || b.pickupId === null || b.pickupId === ''
      ? null : integer(b.pickupId, 'Pickup location', { min: 1, max: 100000000 });
    const dropId = b.dropId === undefined || b.dropId === null || b.dropId === ''
      ? null : integer(b.dropId, 'Drop location', { min: 1, max: 100000000 });
    const unitId = selectedUnitId(ctx, b.unitId);
    const pickup = pickupId ? locationFromArea(ctx.db, pickupId, 'pickup', ctx.unitIds) : locationFromBody(b, 'pickup');
    const drop = dropId ? locationFromArea(ctx.db, dropId, 'drop', ctx.unitIds) : locationFromBody(b, 'drop');
    if (pickupId && dropId && pickupId === dropId) {
      throw badRequest('Pickup and drop locations must be different.');
    }
    if (!pickupId && !dropId) {
      const samePoint = pickup.lat != null && drop.lat != null
        && Math.abs(pickup.lat - drop.lat) < 0.00001
        && Math.abs(pickup.lng - drop.lng) < 0.00001;
      const sameAddress = pickup.address.trim().toLowerCase() === drop.address.trim().toLowerCase();
      if (samePoint || sameAddress) {
        throw badRequest('Pickup and drop locations must be different.');
      }
    }

    const profile = viewerProfile(ctx.db, ctx.user);
    const passengers = integer(b.passengers, 'Number of persons', { min: 1, max: 60, required: true });
    const departmentId = integer(
      b.departmentId ?? profile.departmentId, 'Department', { min: 1, max: 1000000 }
    );
    if (departmentId && !ctx.db.prepare('SELECT id FROM departments WHERE id = ?').get(departmentId)) {
      throw badRequest('Choose a valid department from the common master.');
    }
    const purpose = text(b.purpose, 500);
    if (!purpose) throw badRequest('Purpose is required.');

    const travelCategory = enumValue(b.travelCategory, TRAVEL_CATEGORIES, 'OTHERS');
    const priority = enumValue(b.priority, PRIORITIES, 'NORMAL');
    const returnRequired = boolValue(b.returnRequired);
    const seniorApprovalRequired = boolValue(b.seniorApprovalRequired);
    const seniorApprovalReason = text(b.seniorApprovalReason, 500);
    /* VIP movement and emergency trips always need senior approval. Other
       long-distance, outstation, cost-limit or custom cases are declared by the
       requester through the senior-approval reason. */
    const requiresSeniorApproval = !!(
      seniorApprovalRequired || seniorApprovalReason
      || travelCategory === 'VIP_MOVEMENT' || priority === 'EMERGENCY'
    );
    const status = requiresSeniorApproval ? 'SENIOR_APPROVAL' : 'PENDING';
    const now = nowIso();
    const forwardedAt = requiresSeniorApproval ? null : now;
    const bookingNo = nextSequence('fleet_booking', { prefix: 'FD', year: false, pad: 4 });
    const result = ctx.db
      .prepare(
        `INSERT INTO fleet_trips(
           booking_no, requester_id, department_id, unit_id, pickup_id, drop_id,
           pickup_name, pickup_address, pickup_lat, pickup_lng, pickup_maps_url,
           drop_name, drop_address, drop_lat, drop_lng, drop_maps_url,
           start_at, end_at, passengers, purpose, employee_id, mobile,
           travel_category, journey_date, start_time, return_required,
           expected_return_at, priority, special_remarks, status,
           senior_approval_reason, created_at, updated_at, forwarded_at
         ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(
        bookingNo, ctx.user.id, departmentId, unitId, pickupId, dropId,
        pickup.name, pickup.address, pickup.lat, pickup.lng, pickup.mapsUrl,
        drop.name, drop.address, drop.lat, drop.lng, drop.mapsUrl,
        start.toISOString(), end.toISOString(), passengers, purpose,
        profile.employeeCode, profile.mobile, travelCategory, journeyDate, startTime,
        returnRequired, end.toISOString(), priority, text(b.specialRemarks, 1000),
        status, seniorApprovalReason, now, now, forwardedAt
      );
    const id = Number(result.lastInsertRowid);
    const link = `#/fleet/bookings/${id}`;
    const recipients = requiresSeniorApproval ? seniorRecipientIds(ctx.db) : transportRecipientIds(ctx.db);
    notify(
      recipients,
      requiresSeniorApproval ? `${bookingNo} requires senior management approval` : `${bookingNo} forwarded for vehicle & driver allotment`,
      `Booking ${bookingNo} from ${pickup.name || pickup.address} to ${drop.name || drop.address} needs review. Requester: ${profile.name}${profile.employeeCode ? ` (${profile.employeeCode})` : ''}. Purpose: ${purpose || '—'}${seniorApprovalReason ? ` Senior approval reason: ${seniorApprovalReason}.` : ''}`,
      link
    );
    audit(ctx, 'CREATE', 'fleet_booking', id, null, {
      bookingNo, purpose, passengers, unitId, travelCategory, priority,
      returnRequired, requiresSeniorApproval, pickup: pickup.name, drop: drop.name,
      recipients,
    });
    return {
      id, bookingNo, status, forwardedAt, recipients: recipients.length,
      requiresSeniorApproval,
    };
  });

  router.get('/api/fleet/bookings/:id/availability', async (ctx) => {
    requireFleetManager(ctx);
    const booking = rowOr404(
      ctx.db.prepare('SELECT * FROM fleet_trips WHERE id = ?').get(Number(ctx.params.id)),
      'Booking not found.'
    );
    assertUnitVisible(ctx, booking.unit_id);
    return { availability: freeResources(ctx.db, booking, ctx.unitIds) };
  });

  router.patch('/api/fleet/bookings/:id', async (ctx) => {
    requireFleetManager(ctx);
    const id = Number(ctx.params.id);
    const action = text((ctx.body || {}).action, 30).toLowerCase();
    if (!['approve', 'hold', 'forward-senior', 'assign', 'reject', 'odometer'].includes(action)) {
      throw badRequest('Unknown booking action.');
    }

    transaction(ctx.db, () => {
      const booking = rowOr404(
        ctx.db.prepare('SELECT * FROM fleet_trips WHERE id = ?').get(id),
        'Booking not found.'
      );
      assertUnitVisible(ctx, booking.unit_id);
      const now = nowIso();
      const link = `#/fleet/bookings/${id}`;
      const requester = ctx.db.prepare('SELECT name, mobile, employee_id FROM users WHERE id = ?').get(booking.requester_id);

      if (action === 'approve') {
        if (booking.status !== 'PENDING') throw badRequest('Only pending requests can be approved.');
        ctx.db
          .prepare('UPDATE fleet_trips SET transport_approved_at = ?, updated_at = ? WHERE id = ?')
          .run(now, now, id);
        audit(ctx, 'UPDATE', 'fleet_booking', id,
          { transportApprovedAt: booking.transport_approved_at }, { transportApprovedAt: now });
        notify(
          [booking.requester_id],
          `${booking.booking_no} approved by Transport`,
          `Transport has approved your request from ${booking.pickup_name || booking.pickup_address} to ${booking.drop_name || booking.drop_address}. Vehicle and driver allotment will follow.`,
          link
        );
        return;
      }

      if (action === 'hold') {
        if (booking.status !== 'PENDING') throw badRequest('Only pending requests can be held.');
        const reason = text((ctx.body || {}).remarks, 500);
        if (!reason) throw badRequest('Enter the clarification required from the requester.');
        ctx.db
          .prepare("UPDATE fleet_trips SET status = 'HOLD', hold_reason = ?, updated_at = ? WHERE id = ?")
          .run(reason, now, id);
        audit(ctx, 'UPDATE', 'fleet_booking', id, { status: booking.status }, { status: 'HOLD', holdReason: reason });
        notify(
          [booking.requester_id],
          `${booking.booking_no} held for clarification`,
          `Transport has held your booking for clarification: ${reason}`,
          link
        );
        return;
      }

      if (action === 'forward-senior') {
        if (booking.status !== 'PENDING') throw badRequest('Only pending requests can go to senior management.');
        const reason = text((ctx.body || {}).remarks, 500);
        if (!reason) throw badRequest('Enter the reason for senior management approval.');
        ctx.db
          .prepare("UPDATE fleet_trips SET status = 'SENIOR_APPROVAL', senior_approval_reason = ?, updated_at = ? WHERE id = ?")
          .run(reason, now, id);
        audit(ctx, 'UPDATE', 'fleet_booking', id,
          { status: booking.status }, { status: 'SENIOR_APPROVAL', seniorApprovalReason: reason });
        notify(
          seniorRecipientIds(ctx.db),
          `${booking.booking_no} requires senior approval`,
          `Transport has forwarded booking ${booking.booking_no} for senior management approval. Reason: ${reason}`,
          link
        );
        return;
      }

      if (action === 'assign') {
        if (booking.status !== 'PENDING') throw badRequest('Only pending requests can be assigned.');
        const vehicleId = integer((ctx.body || {}).vehicleId, 'Vehicle', { required: true });
        const driverId = integer((ctx.body || {}).driverId, 'Driver', { required: true });
        const vehicle = ctx.db
          .prepare('SELECT * FROM fleet_vehicles WHERE id = ? AND deleted_at IS NULL AND active = 1 AND status = ?')
          .get(vehicleId, 'ACTIVE');
        if (!vehicle || !unitVisible(ctx.unitIds, vehicle.unit_id)) throw badRequest('Choose an active vehicle.');
        if ((Number(vehicle.seats) || 0) < booking.passengers) {
          throw badRequest('The selected vehicle does not have enough seats.');
        }
        const driver = activeDriver(ctx.db, driverId, ctx.unitIds);
        if (!driver) throw badRequest('Choose an active driver from the common employee master.');
        const busy = busyResources(ctx.db, booking.start_at, booking.end_at, booking.id);
        if (busy.vehicles.has(vehicleId)) throw badRequest('That vehicle is already booked for this time.');
        if (busy.drivers.has(driverId)) throw badRequest('That driver is already booked for this time.');
        const startKm = decimal((ctx.body || {}).startKm, 'Starting km');
        ctx.db
          .prepare(
            `UPDATE fleet_trips
                SET status = 'ASSIGNED', vehicle_id = ?, driver_id = ?, start_km = ?,
                    transport_approved_at = COALESCE(transport_approved_at, ?),
                    assigned_at = ?, updated_at = ?
              WHERE id = ?`
          )
          .run(vehicleId, driverId, startKm, now, now, now, id);
        audit(ctx, 'UPDATE', 'fleet_booking', id, { status: booking.status }, { status: 'ASSIGNED', vehicleId, driverId, startKm });
        const routeText = `${booking.pickup_name || booking.pickup_address} → ${booking.drop_name || booking.drop_address}`;
        const driverIds = driverUserIds(ctx.db, driverId);
        const requesterText = requester
          ? `${requester.name}${requester.employee_id ? ` (${requester.employee_id})` : ''}${requester.mobile ? `, ${requester.mobile}` : ''}`
          : '—';
        const instructions = booking.special_remarks ? ` Special instructions: ${booking.special_remarks}` : '';
        notify(
          driverIds,
          `${booking.booking_no} assigned to you`,
          `You are the allotted driver for ${routeText}. Reporting time ${booking.start_at}. Vehicle ${vehicle.reg_no} (${vehicle.model}). Passengers ${booking.passengers}. Requester ${requesterText}.${instructions} Open Fleet Desk for full trip details.`,
          link
        );
        notify(
          [booking.requester_id].filter((userId) => !driverIds.includes(userId)),
          `${booking.booking_no} vehicle and driver allotted`,
          `Vehicle ${vehicle.reg_no} and driver ${driver.name} (${driver.employee_code || ''}) have been allotted for your trip ${routeText}. Reporting time ${booking.start_at}. Contact: ${requester.mobile || '—'}.`,
          link
        );
        return;
      }
      if (action === 'reject') {
        if (booking.status !== 'PENDING') throw badRequest('Only pending requests can be rejected.');
        const reason = text((ctx.body || {}).remarks, 500) || 'Rejected by transport incharge';
        ctx.db
          .prepare("UPDATE fleet_trips SET status = 'REJECTED', remarks = ?, updated_at = ? WHERE id = ?")
          .run(reason, now, id);
        audit(ctx, 'UPDATE', 'fleet_booking', id, { status: booking.status }, { status: 'REJECTED', reason });
        notify(
          [booking.requester_id],
          `${booking.booking_no} rejected by Transport`,
          `Transport rejected your booking request. Reason: ${reason}`,
          link
        );
        return;
      }
      if (action === 'odometer') {
        const startKm = decimal((ctx.body || {}).startKm, 'Starting km');
        const endKm = decimal((ctx.body || {}).endKm, 'Closing km');
        if (startKm === null && endKm === null) {
          throw badRequest('Enter a starting or closing km reading.');
        }
        const nextStart = startKm ?? (booking.start_km == null ? null : Number(booking.start_km));
        const nextEnd = endKm ?? (booking.end_km == null ? null : Number(booking.end_km));
        if (nextStart != null && nextEnd != null && nextEnd < nextStart) {
          throw badRequest('Closing km cannot be less than starting km.');
        }
        ctx.db
          .prepare('UPDATE fleet_trips SET start_km = ?, end_km = ?, updated_at = ? WHERE id = ?')
          .run(nextStart, nextEnd, now, id);
        audit(ctx, 'UPDATE', 'fleet_booking', id,
          { startKm: booking.start_km, endKm: booking.end_km },
          { startKm: nextStart, endKm: nextEnd });
        return;
      }
      throw badRequest('Unknown booking action.');
    });
    return { ok: true };
  });

  router.patch('/api/fleet/bookings/:id/senior', async (ctx) => {
    requireSeniorApprover(ctx);
    const id = Number(ctx.params.id);
    const action = text((ctx.body || {}).action, 30).toLowerCase();
    if (!['approve', 'reject', 'return'].includes(action)) throw badRequest('Unknown senior approval action.');

    transaction(ctx.db, () => {
      const booking = rowOr404(
        ctx.db.prepare('SELECT * FROM fleet_trips WHERE id = ?').get(id),
        'Booking not found.'
      );
      assertUnitVisible(ctx, booking.unit_id);
      if (booking.status !== 'SENIOR_APPROVAL') {
        throw badRequest('Only bookings awaiting senior approval can be reviewed.');
      }
      const now = nowIso();
      const remarks = text((ctx.body || {}).remarks, 500);
      const link = `#/fleet/bookings/${id}`;

      if (action === 'approve') {
        ctx.db
          .prepare(
            `UPDATE fleet_trips
                SET status = 'PENDING', senior_approved_at = ?, senior_decision_remarks = ?,
                    forwarded_at = COALESCE(forwarded_at, ?), updated_at = ?
              WHERE id = ?`
          )
          .run(now, remarks, now, now, id);
        audit(ctx, 'UPDATE', 'fleet_booking', id,
          { status: booking.status }, { status: 'PENDING', seniorApprovedAt: now, seniorDecisionRemarks: remarks });
        notify(
          [...transportRecipientIds(ctx.db), booking.requester_id],
          `${booking.booking_no} approved by senior management`,
          `Senior management approved ${booking.booking_no}. It is now with Transport for vehicle and driver allotment.${remarks ? ` Note: ${remarks}` : ''}`,
          link
        );
        return;
      }

      if (action === 'reject') {
        if (!remarks) throw badRequest('Enter a reason for rejecting this booking.');
        ctx.db
          .prepare("UPDATE fleet_trips SET status = 'REJECTED', remarks = ?, senior_decision_remarks = ?, updated_at = ? WHERE id = ?")
          .run(remarks, remarks, now, id);
        audit(ctx, 'UPDATE', 'fleet_booking', id,
          { status: booking.status }, { status: 'REJECTED', seniorDecisionRemarks: remarks });
        notify(
          [booking.requester_id],
          `${booking.booking_no} rejected by senior management`,
          `Senior management rejected your request. Reason: ${remarks}`,
          link
        );
        return;
      }

      if (!remarks) throw badRequest('Enter the clarification required from the requester.');
      ctx.db
        .prepare("UPDATE fleet_trips SET status = 'HOLD', hold_reason = ?, senior_decision_remarks = ?, updated_at = ? WHERE id = ?")
        .run(remarks, remarks, now, id);
      audit(ctx, 'UPDATE', 'fleet_booking', id,
        { status: booking.status }, { status: 'HOLD', holdReason: remarks });
      notify(
        [booking.requester_id],
        `${booking.booking_no} returned for clarification`,
        `Senior management has returned your request for clarification: ${remarks}`,
        link
      );
    });
    return { ok: true };
  });

  router.post('/api/fleet/bookings/:id/resubmit', async (ctx) => {
    auth.guard(ctx.user, 'fleet.view');
    const id = Number(ctx.params.id);
    const booking = rowOr404(
      ctx.db.prepare('SELECT * FROM fleet_trips WHERE id = ?').get(id),
      'Booking not found.'
    );
    assertUnitVisible(ctx, booking.unit_id);
    if (!canManageFleet(ctx.db, ctx.user) && booking.requester_id !== ctx.user.id) {
      throw new HttpError(403, 'Only the requester or Transport can resubmit this booking.');
    }
    if (booking.status !== 'HOLD') throw badRequest('Only held bookings can be resubmitted.');
    const returnedBySenior = !!booking.senior_decision_remarks && !booking.senior_approved_at;
    const nextStatus = returnedBySenior ? 'SENIOR_APPROVAL' : 'PENDING';
    const now = nowIso();
    ctx.db
      .prepare('UPDATE fleet_trips SET status = ?, hold_reason = ?, forwarded_at = ?, updated_at = ? WHERE id = ?')
      .run(nextStatus, '', returnedBySenior ? null : now, now, id);
    audit(ctx, 'UPDATE', 'fleet_booking', id,
      { status: booking.status },
      { status: nextStatus, resubmitted: true, returnedTo: returnedBySenior ? 'senior_management' : 'transport' });
    notify(
      returnedBySenior ? seniorRecipientIds(ctx.db) : transportRecipientIds(ctx.db),
      `${booking.booking_no} resubmitted for ${returnedBySenior ? 'senior review' : 'allotment'}`,
      `Booking ${booking.booking_no} was resubmitted with the requested clarification.`,
      `#/fleet/bookings/${id}`
    );
    return { ok: true, status: nextStatus };
  });

  /* ------------------------ Driver operations ------------------------ */
  router.post('/api/fleet/photos', async (ctx) => {
    auth.guard(ctx.user, 'fleet.view');
    const file = imageFileFromBody(ctx.body || {});
    const { stored, size } = saveUpload(file, PHOTO_UPLOAD_DIR);
    const now = nowIso();
    const result = ctx.db
      .prepare(
        `INSERT INTO fleet_photos(category, file_name, stored_name, mime_type, size, uploaded_by, uploaded_at)
         VALUES (?,?,?,?,?,?,?)`
      )
      .run(
        text((ctx.body || {}).category, 30).toUpperCase() || 'SELFIE',
        file.name, stored, file.mime, size, ctx.user.id, now
      );
    const id = Number(result.lastInsertRowid);
    audit(ctx, 'CREATE', 'fleet_photo', id, null, { fileName: file.name, mimeType: file.mime, size });
    return {
      id,
      url: `/api/files/fleet-selfie/${id}`,
      fileName: file.name,
      mimeType: file.mime,
      size,
    };
  });

  /* Closing odometer of a vehicle's most recent COMPLETED trip. */
  function lastCompletedEndKm(db, vehicleId, excludeTripId = 0) {
    if (!vehicleId) return null;
    const row = db
      .prepare(
        `SELECT end_km FROM fleet_trips
          WHERE vehicle_id = ? AND status = 'COMPLETED' AND end_km IS NOT NULL AND id <> ?
          ORDER BY COALESCE(completed_at, closed_at, updated_at, created_at) DESC, id DESC LIMIT 1`
      )
      .get(Number(vehicleId), Number(excludeTripId) || 0);
    return row && row.end_km != null ? Number(row.end_km) : null;
  }

  /* Suggested opening odometer for a vehicle + provenance. */
  router.get('/api/fleet/odometer-suggestion', async (ctx) => {
    auth.guard(ctx.user, 'fleet.view');
    const vehicleId = Number(ctx.query.vehicleId);
    if (!Number.isInteger(vehicleId) || vehicleId <= 0) throw badRequest('Select a vehicle.');
    const vehicle = ctx.db.prepare('SELECT id, reg_no, odometer_km FROM fleet_vehicles WHERE id = ? AND deleted_at IS NULL').get(vehicleId);
    if (!vehicle || !unitVisible(ctx.unitIds, vehicle.unit_id)) throw badRequest('Choose a valid vehicle.');
    const lastCompleted = lastCompletedEndKm(ctx.db, vehicleId);
    const vehicleOdometer = vehicle.odometer_km == null ? null : Number(vehicle.odometer_km);
    return {
      vehicleId,
      lastCompletedEndKm: lastCompleted,
      vehicleOdometerKm: vehicleOdometer,
      /* Auto-populated opening odometer: closing km of most recent completed trip. */
      autoOpeningKm: lastCompleted != null ? lastCompleted : vehicleOdometer,
    };
  });

  /* Transport Manager: directly create + record a vehicle trip WITHOUT a prior
     vehicle booking request. Vehicle + driver are assigned immediately
     (immediate vehicle allocation); opening odometer is auto-populated from the
     vehicle's most recent completed trip's closing km, but can be modified with
     a recorded reason. Logs are written and the standard approval workflow
     (closure verification) applies. */
  router.post('/api/fleet/trips', async (ctx) => {
    requireFleetManager(ctx);
    const b = ctx.body || {};
    const vehicleId = integer(b.vehicleId, 'Vehicle', { required: true, min: 1, max: 100000000 });
    const driverId = integer(b.driverId, 'Driver', { required: true, min: 1, max: 100000000 });
    const vehicle = ctx.db.prepare("SELECT * FROM fleet_vehicles WHERE id = ? AND deleted_at IS NULL AND status = 'ACTIVE'").get(vehicleId);
    if (!vehicle || !unitVisible(ctx.unitIds, vehicle.unit_id)) throw badRequest('Choose an active vehicle.');
    const driver = activeDriver(ctx.db, driverId, ctx.unitIds);
    if (!driver) throw badRequest('Choose an active driver from the common employee master.');
    if ((Number(vehicle.seats) || 0) < integer(b.passengers ?? 1, 'Number of persons', { min: 1, max: 60 })) {
      throw badRequest('The selected vehicle does not have enough seats.');
    }

    const journeyDate = dateField(b.journeyDate ?? b.date, 'Journey date');
    const startTime = timeField(b.startTime ?? b.time, 'Start time');
    const purpose = text(b.purpose, 500);
    if (!purpose) throw badRequest('Purpose is required.');
    const destination = text(b.destination ?? b.dropName ?? b.dropAddress, 500);
    const pickupName = text(b.pickupName ?? b.pickupAddress ?? b.pickup, 200);
    const unitId = selectedUnitId(ctx, b.unitId ?? vehicle.unit_id);

    const startAt = `${journeyDate}T${startTime || '00:00'}`;
    const endTimeRaw = text(b.endTime, 5);
    const endTime = endTimeRaw ? timeField(endTimeRaw, 'End time') : '';
    const endDate = dateField(b.endDate ?? journeyDate, 'End date');
    const endAt = `${endDate}T${endTime || startTime || '00:00'}`;
    const start = new Date(startAt);
    const end = new Date(endAt);
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) throw badRequest('Enter a valid start and end date/time.');
    if (end.getTime() < start.getTime()) throw badRequest('End date/time cannot be before the start.');

    /* Opening odometer: auto-populated from closing km of most recent completed
       trip; may be modified with a recorded reason + audit trail. */
    const auto = lastCompletedEndKm(ctx.db, vehicleId);
    const providedStartKm = b.startKm ?? b.openingKm ?? b.openingOdometer;
    const startKm = providedStartKm === undefined || providedStartKm === null || providedStartKm === ''
      ? auto
      : decimal(providedStartKm, 'Opening odometer', { min: 0 });
    const overridden = auto != null && startKm != null && Number(startKm) !== Number(auto);
    const overrideReason = text(b.startKmOverrideReason ?? b.openingOdometerReason ?? b.overrideReason, 500);
    if (overridden && !overrideReason) throw badRequest('Reason is required when modifying the automatically fetched opening odometer reading.');
    const endKm = b.endKm === undefined || b.endKm === null || b.endKm === '' ? null : decimal(b.endKm, 'Closing odometer', { min: 0 });
    if (endKm != null && startKm != null && endKm < startKm) throw badRequest('Closing km cannot be less than opening km.');

    const bookingNo = nextSequence('fleet_booking', { prefix: 'FD', year: false, pad: 4 });
    const now = nowIso();
    const result = ctx.db
      .prepare(
        `INSERT INTO fleet_trips(
           booking_no, requester_id, department_id, unit_id,
           pickup_name, pickup_address, drop_name, drop_address,
           start_at, end_at, passengers, purpose, employee_id, mobile,
           travel_category, journey_date, start_time, priority, special_remarks, remarks,
           status, vehicle_id, driver_id, start_km, end_km,
           opening_odometer_auto, opening_odometer_overridden, opening_odometer_override_reason,
           transport_approved_at, assigned_at, created_at, updated_at
         ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'ASSIGNED',?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(
        bookingNo, ctx.user.id, integer(b.departmentId, 'Department', { min: 1 }) || null, unitId,
        pickupName, text(b.pickupAddress, 500), destination, destination,
        start.toISOString(), end.toISOString(), integer(b.passengers ?? 1, 'Number of persons', { min: 1, max: 60 }),
        purpose, text(b.employeeId, 100), text(b.mobile, 50),
        text(b.travelCategory, 50) || 'OTHERS', journeyDate, startTime, text(b.priority, 20) || 'NORMAL',
        text(b.specialRemarks ?? b.remarks, 1000), text(b.remarks, 1000),
        vehicleId, driverId, startKm, endKm,
        auto, overridden ? 1 : 0, overrideReason,
        now, now, now, now
      );
    const id = Number(result.lastInsertRowid);
    const link = `#/fleet/bookings/${id}`;

    ctx.db
      .prepare(`INSERT INTO fleet_trip_updates(trip_id, update_type, location_name, remarks, created_by, created_at)
                VALUES (?, 'PROGRESS', ?, ?, ?, ?)`)
      .run(id, pickupName, `Direct trip created by Transport Manager. Vehicle ${vehicle.reg_no}. Driver ${driver.name || driver.employee_code || driverId}.`, ctx.user.id, now);

    audit(ctx, 'CREATE', 'fleet_booking', id, null, {
      bookingNo, source: 'direct_transport_manager', vehicleId, driverId, purpose, destination,
      journeyDate, startTime, startKm, endKm,
      openingOdometerAuto: auto, openingOdometerOverridden: overridden, openingOdometerOverrideReason: overrideReason,
    });
    /* Create and close the trip on the same form (Transport Manager, not the
       driver): record closing odometer + remarks; trip goes straight to
       COMPLETED with closure + verification logged by the same actor. */
    const closeTrip = b.closeTrip === true || b.closeTrip === '1' || b.recordClosed === true || b.completeTrip === true || b.completeTrip === '1';
    const closureRemarks = text(b.closureRemarks ?? b.closingRemarks, 1000);
    if (closeTrip) {
      if (endKm == null) throw badRequest('A closing odometer reading is required to close the trip.');
      ctx.db
        .prepare(
          `UPDATE fleet_trips
              SET status = 'COMPLETED', started_at = ?, started_by = ?, checklist_complete = 1,
                  closed_at = ?, closed_by = ?, closure_remarks = ?, end_km = ?,
                  verified_at = ?, verified_by = ?, verification_remarks = ?, completed_at = ?, updated_at = ?
            WHERE id = ?`
        )
        .run(now, ctx.user.id, now, ctx.user.id, closureRemarks, endKm, now, ctx.user.id, closureRemarks, now, now, id);
      ctx.db
        .prepare("UPDATE fleet_vehicles SET odometer_km = ?, updated_at = ? WHERE id = ? AND (odometer_km IS NULL OR odometer_km < ?)")
        .run(endKm, now, vehicleId, endKm);
      ctx.db
        .prepare(`INSERT INTO fleet_trip_updates(trip_id, update_type, location_name, remarks, created_by, created_at)
                  VALUES (?, 'CLOSURE', ?, ?, ?, ?)`)
        .run(id, destination, `Trip closed at ${endKm} km.${closureRemarks ? ` ${closureRemarks}` : ''}`, ctx.user.id, now);
    }

    /* Odometer override is separately audited for reference + verification. */
    if (overridden) {
      audit(ctx, 'UPDATE', 'fleet_trip_odometer', id, { autoOpeningKm: auto }, { openingKm: startKm, reason: overrideReason, overriddenBy: ctx.user.id });
    }
    if (closeTrip) {
      audit(ctx, 'UPDATE', 'fleet_booking', id, { status: 'ASSIGNED' }, { status: 'COMPLETED', endKm, closureRemarks, closedBy: ctx.user.id, verifiedBy: ctx.user.id });
    }

    const driverIds = driverUserIds(ctx.db, driverId);
    notify(driverIds, `${bookingNo} assigned to you`, `Direct trip assigned. Vehicle ${vehicle.reg_no}. Destination ${destination || '—'}. Reporting ${startAt}.`, link);
    return { id, bookingNo, status: closeTrip ? 'COMPLETED' : 'ASSIGNED', startKm, autoOpeningKm: auto, openingOdometerOverridden: overridden, endKm, closed: closeTrip };
  });

  router.post('/api/fleet/trips/:id/start', async (ctx) => {
    auth.guard(ctx.user, 'fleet.view');
    const id = Number(ctx.params.id);
    const b = ctx.body || {};
    let status = 'STARTED';

    transaction(ctx.db, () => {
      const trip = rowOr404(ctx.db.prepare('SELECT * FROM fleet_trips WHERE id = ?').get(id), 'Booking not found.');
      requireTripActor(ctx, trip);
      if (trip.status !== 'ASSIGNED') throw badRequest('Only an assigned trip can be started.');

      const checklist = checklistFromBody(b);
      /* Opening odometer: auto-populated from closing km of the vehicle's most
         recent completed trip; can be modified but then a reason is required. */
      const auto = trip.opening_odometer_auto != null
        ? Number(trip.opening_odometer_auto)
        : (lastCompletedEndKm(ctx.db, trip.vehicle_id, id) ?? (trip.start_km == null ? null : Number(trip.start_km)));
      const provided = b.startKm === undefined || b.startKm === null || b.startKm === '' ? trip.start_km : b.startKm;
      const startKm = decimal(provided ?? auto, 'Starting km', { required: true });
      const startKmOverridden = auto != null && Number(startKm) !== Number(auto);
      const startKmOverrideReason = text(b.startKmOverrideReason ?? b.openingOdometerReason ?? b.overrideReason, 500);
      if (startKmOverridden && !startKmOverrideReason && !(trip.opening_odometer_overridden && trip.opening_odometer_override_reason)) {
        throw badRequest('Reason is required when modifying the automatically fetched opening odometer reading.');
      }
      const fuelLevel = text(b.fuelLevel, 80);
      const condition = text(b.condition, 500);
      if (!fuelLevel) throw badRequest('Record the starting fuel level.');
      if (!condition) throw badRequest('Record the vehicle condition at trip start.');
      const gps = gpsPair(b, 'gpsLat', 'gpsLng', 'Trip start');
      const selfieUrl = photoUrl(ctx.db, b, 'selfieUrl');
      const now = nowIso();
      ctx.db
        .prepare(
          `UPDATE fleet_trips
              SET status = 'STARTED', started_at = ?, started_by = ?, checklist_complete = 1,
                  start_checklist = ?, start_fuel_level = ?, start_condition = ?,
                  start_gps_lat = ?, start_gps_lng = ?, start_selfie_path = ?,
                  start_km = ?, opening_odometer_auto = COALESCE(opening_odometer_auto, ?),
                  opening_odometer_overridden = ?, opening_odometer_override_reason = ?, updated_at = ?
            WHERE id = ?`
        )
        .run(
          now, ctx.user.id, JSON.stringify(checklist), fuelLevel, condition,
          gps.lat, gps.lng, selfieUrl, startKm, auto, startKmOverridden ? 1 : 0, startKmOverrideReason, now, id
        );
      ctx.db
        .prepare(
          `INSERT INTO fleet_trip_updates(
             trip_id, update_type, location_name, latitude, longitude,
             passengers, remarks, created_by, created_at
           ) VALUES (?, 'START', ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id, text(b.locationName || trip.pickup_name || trip.pickup_address, 200),
          gps.lat, gps.lng, trip.passengers,
          `Trip started. Checklist: ${checklist.length} items verified. Fuel: ${fuelLevel}. Condition: ${condition}`,
          ctx.user.id, now
        );
      audit(ctx, 'UPDATE', 'fleet_booking', id, { status: trip.status }, {
        status, startedAt: now, checklist, fuelLevel, condition, startKm,
        autoOpeningKm: auto, openingOdometerOverridden: startKmOverridden, openingOdometerOverrideReason: startKmOverrideReason,
      });
      /* Separately audit odometer override for reference + verification. */
      if (startKmOverridden) {
        audit(ctx, 'UPDATE', 'fleet_trip_odometer', id, { autoOpeningKm: auto }, { openingKm: startKm, reason: startKmOverrideReason, overriddenBy: ctx.user.id });
      }
      notify(
        tripParticipantIds(ctx.db, trip),
        `${trip.booking_no} started`,
        `The trip from ${trip.pickup_name || trip.pickup_address} to ${trip.drop_name || trip.drop_address} has started. Fuel: ${fuelLevel}. Vehicle condition: ${condition}.`,
        `#/fleet/bookings/${id}`
      );
    });
    return { ok: true, status };
  });

  router.post('/api/fleet/trips/:id/updates', async (ctx) => {
    auth.guard(ctx.user, 'fleet.view');
    const id = Number(ctx.params.id);
    const b = ctx.body || {};
    const type = enumOptions(b.updateType || b.type, TRIP_UPDATE_TYPES);

    transaction(ctx.db, () => {
      const trip = rowOr404(ctx.db.prepare('SELECT * FROM fleet_trips WHERE id = ?').get(id), 'Booking not found.');
      requireTripActor(ctx, trip);
      if (trip.status !== 'STARTED') throw badRequest('Updates can only be added while a trip is in progress.');
      if (!type) throw badRequest('Choose a valid trip update type.');
      const gps = gpsPair(b, 'latitude', 'longitude', 'Update location');
      const passengerCount = integer(b.passengers, 'Passengers', { min: 0, max: 1000 });
      const remarks = text(b.remarks, 1000);
      let pickupCount = 0;
      let note = remarks;
      if (type === 'PRAYER_PICKUP') {
        pickupCount = integer(b.count ?? passengerCount ?? 1, 'Prayer pickup count', { min: 1, max: 1000, required: true });
        note = `Prayer pickup count: ${pickupCount}.${remarks ? ` ${remarks}` : ''}`;
      }
      const now = nowIso();
      ctx.db
        .prepare(
          `INSERT INTO fleet_trip_updates(
             trip_id, update_type, location_name, latitude, longitude,
             passengers, remarks, created_by, created_at
           ) VALUES (?,?,?,?,?,?,?,?,?)`
        )
        .run(
          id, type, text(b.locationName, 200), gps.lat, gps.lng,
          passengerCount, note.slice(0, 1000), ctx.user.id, now
        );
      if (pickupCount) {
        ctx.db
          .prepare('UPDATE fleet_trips SET prayer_pickup_count = prayer_pickup_count + ?, updated_at = ? WHERE id = ?')
          .run(pickupCount, now, id);
      }
      audit(ctx, 'UPDATE', 'fleet_booking', id, null, {
        updateType: type, locationName: text(b.locationName, 200), pickupCount,
      });
      if (['PRAYER_PICKUP', 'ARRIVAL', 'HALT'].includes(type)) {
        const label = TRIP_UPDATE_TYPES.find((item) => item.value === type)?.label || type;
        notify(
          tripParticipantIds(ctx.db, trip),
          `${trip.booking_no} — ${label}`,
          `${label} reported at ${text(b.locationName, 200) || 'an un-named location'}.${note ? ` ${note}` : ''}`,
          `#/fleet/bookings/${id}`
        );
      }
    });
    return { ok: true };
  });

  router.post('/api/fleet/trips/:id/close', async (ctx) => {
    auth.guard(ctx.user, 'fleet.view');
    const id = Number(ctx.params.id);
    const b = ctx.body || {};
    let status = 'PENDING_VERIFICATION';

    transaction(ctx.db, () => {
      const trip = rowOr404(ctx.db.prepare('SELECT * FROM fleet_trips WHERE id = ?').get(id), 'Booking not found.');
      requireTripActor(ctx, trip);
      if (trip.status !== 'STARTED') throw badRequest('Only an in-progress trip can be closed.');
      if (trip.start_km == null) throw badRequest('A starting km reading is required before closure.');
      const endKm = decimal(b.endKm, 'Closing km', { required: true });
      if (endKm < Number(trip.start_km)) throw badRequest('Closing km cannot be less than starting km.');
      const gps = gpsPair(b, 'gpsLat', 'gpsLng', 'Trip closure');
      const closureRemarks = text(b.remarks, 1000);
      const now = nowIso();
      ctx.db
        .prepare(
          `UPDATE fleet_trips
              SET status = 'PENDING_VERIFICATION', end_km = ?, closed_at = ?, closed_by = ?,
                  closure_remarks = ?, closure_gps_lat = ?, closure_gps_lng = ?, updated_at = ?
            WHERE id = ?`
        )
        .run(endKm, now, ctx.user.id, closureRemarks, gps.lat, gps.lng, now, id);
      if (trip.vehicle_id) {
        ctx.db
          .prepare(
            `UPDATE fleet_vehicles SET odometer_km = ?, updated_at = ?
              WHERE id = ? AND (odometer_km IS NULL OR odometer_km < ?)`
          )
          .run(endKm, now, trip.vehicle_id, endKm);
      }
      ctx.db
        .prepare(
          `INSERT INTO fleet_trip_updates(
             trip_id, update_type, location_name, latitude, longitude,
             passengers, remarks, created_by, created_at
           ) VALUES (?, 'CLOSURE', ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id, text(b.locationName || trip.drop_name || trip.drop_address, 200),
          gps.lat, gps.lng, trip.passengers,
          `Trip closed at ${endKm} km.${closureRemarks ? ` ${closureRemarks}` : ''}`,
          ctx.user.id, now
        );
      audit(ctx, 'UPDATE', 'fleet_booking', id, { status: trip.status }, {
        status, endKm, closedAt: now, closureRemarks,
      });
      notify(
        tripParticipantIds(ctx.db, trip),
        `${trip.booking_no} awaiting closure verification`,
        `The driver closed the trip at ${endKm} km. Transport must verify the closure before it is marked complete.${closureRemarks ? ` Remarks: ${closureRemarks}` : ''}`,
        `#/fleet/bookings/${id}`
      );
    });
    return { ok: true, status };
  });

  router.patch('/api/fleet/trips/:id/verify', async (ctx) => {
    requireFleetManager(ctx);
    const id = Number(ctx.params.id);
    const b = ctx.body || {};
    const action = text(b.action, 20).toLowerCase();
    if (!['verify', 'return'].includes(action)) throw badRequest('Unknown verification action.');
    let status = 'COMPLETED';

    transaction(ctx.db, () => {
      const trip = rowOr404(ctx.db.prepare('SELECT * FROM fleet_trips WHERE id = ?').get(id), 'Booking not found.');
      assertUnitVisible(ctx, trip.unit_id);
      if (trip.status !== 'PENDING_VERIFICATION') {
        throw badRequest('Only trips awaiting verification can be reviewed.');
      }
      const remarks = text(b.remarks, 1000);
      if (action === 'return' && !remarks) throw badRequest('Enter the reason for returning this closure.');
      const now = nowIso();
      if (action === 'verify') {
        ctx.db
          .prepare(
            `UPDATE fleet_trips
                SET status = 'COMPLETED', verified_at = ?, verified_by = ?,
                    verification_remarks = ?, completed_at = ?, updated_at = ?
              WHERE id = ?`
          )
          .run(now, ctx.user.id, remarks, now, now, id);
        status = 'COMPLETED';
      } else {
        ctx.db
          .prepare(
            `UPDATE fleet_trips
                SET status = 'STARTED', verified_at = NULL, verified_by = NULL,
                    verification_remarks = ?, closed_at = NULL, closed_by = NULL,
                    updated_at = ?
              WHERE id = ?`
          )
          .run(remarks, now, id);
        status = 'STARTED';
      }
      audit(ctx, 'UPDATE', 'fleet_booking', id, { status: trip.status }, {
        verificationAction: action, status, remarks,
      });
      notify(
        tripParticipantIds(ctx.db, trip),
        `${trip.booking_no} ${action === 'verify' ? 'verified and completed' : 'closure returned'}`,
        action === 'verify'
          ? `Transport verified the closure of ${trip.booking_no}.${remarks ? ` Note: ${remarks}` : ''}`
          : `Transport returned the closure of ${trip.booking_no} for correction: ${remarks}`,
        `#/fleet/bookings/${id}`
      );
    });
    return { ok: true, status };
  });

  /* ------------------------- Vehicle issues -------------------------- */
  router.get('/api/fleet/issues', async (ctx) => {
    auth.guard(ctx.user, 'fleet.view');
    const q = ctx.query || {};
    const clauses = ['deleted_at IS NULL', visibleUnitClause('unit_id', ctx.unitIds)];
    const params = [];
    if (q.status && ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'].includes(String(q.status).toUpperCase())) {
      clauses.push('status = ?');
      params.push(String(q.status).toUpperCase());
    }
    if (q.vehicleId) {
      clauses.push('vehicle_id = ?');
      params.push(integer(q.vehicleId, 'Vehicle', { min: 1, max: 100000000 }));
    }
    const rows = ctx.db
      .prepare(`SELECT * FROM fleet_trip_issues WHERE ${clauses.join(' AND ')} ORDER BY reported_at DESC, id DESC`)
      .all(...params);
    const assignees = ctx.db
      .prepare(
        `SELECT u.id, u.name, r.code AS role_code
           FROM users u JOIN roles r ON r.id = u.role_id
          WHERE u.status = 'Active'
          ORDER BY u.name COLLATE NOCASE`
      )
      .all()
      .map((user) => ({ id: user.id, name: user.name, role: user.role_code }));
    return {
      canManage: canManageFleet(ctx.db, ctx.user) || auth.can(ctx.user, 'fleet.maintenance.manage'),
      issues: rows.map((row) => issueOut(ctx.db, row)),
      vehicles: masterRows(ctx.db, 'vehicles', ctx.unitIds),
      assignees,
      issueTypes: ISSUE_TYPES,
      severities: SEVERITIES,
    };
  });

  router.post('/api/fleet/issues', async (ctx) => {
    auth.guard(ctx.user, 'fleet.view');
    const b = ctx.body || {};
    const vehicleId = integer(b.vehicleId, 'Vehicle', { required: true, min: 1, max: 100000000 });
    const vehicle = ctx.db
      .prepare('SELECT id, reg_no, unit_id FROM fleet_vehicles WHERE id = ? AND deleted_at IS NULL')
      .get(vehicleId);
    if (!vehicle || !unitVisible(ctx.unitIds, vehicle.unit_id)) throw badRequest('Choose a valid vehicle.');
    let trip = null;
    if (b.tripId !== undefined && b.tripId !== null && b.tripId !== '') {
      trip = rowOr404(
        ctx.db.prepare('SELECT * FROM fleet_trips WHERE id = ?').get(integer(b.tripId, 'Trip', { min: 1, max: 100000000 })),
        'Trip not found.'
      );
      assertUnitVisible(ctx, trip.unit_id);
    }
    const unitId = trip ? trip.unit_id : selectedUnitId(ctx, b.unitId ?? vehicle.unit_id);
    assertUnitVisible(ctx, unitId);
    const description = text(b.description, 2000);
    if (!description) throw badRequest('Describe the vehicle issue.');
    const occurredAt = b.reportedAt ? dateTimeField(b.reportedAt, 'Issue time') : nowIso();
    const now = nowIso();
    const result = ctx.db
      .prepare(
        `INSERT INTO fleet_trip_issues(
           trip_id, vehicle_id, unit_id, issue_type, severity, description,
           location_name, status, reported_by, reported_at, created_at, updated_at
         ) VALUES (?,?,?,?,?,?,?,'OPEN',?,?,?,?)`
      )
      .run(
        trip?.id || null, vehicleId, unitId,
        enumOptions(b.issueType, ISSUE_TYPES, 'OTHER'),
        enumOptions(b.severity, SEVERITIES, 'NORMAL'),
        description, text(b.locationName, 200), ctx.user.id, occurredAt, now, now
      );
    const id = Number(result.lastInsertRowid);
    const record = issueOut(ctx.db, ctx.db.prepare('SELECT * FROM fleet_trip_issues WHERE id = ?').get(id));
    audit(ctx, 'CREATE', 'fleet_issue', id, null, record);
    notify(
      maintenanceRecipientIds(ctx.db),
      `${vehicle.reg_no} reported with an issue`,
      `${record.issueType} issue (${record.severity}) reported by ${record.reportedByName || 'a fleet user'}: ${description}${trip ? ` Trip ${trip.booking_no}.` : ''}`,
      '#/fleet/issues'
    );
    return { id, issue: record };
  });

  router.patch('/api/fleet/issues/:id', async (ctx) => {
    if (!canManageFleet(ctx.db, ctx.user) && !auth.can(ctx.user, 'fleet.maintenance.manage')) {
      throw new HttpError(403, 'You do not have permission to manage vehicle issues.');
    }
    const id = Number(ctx.params.id);
    const b = ctx.body || {};
    const action = text(b.action, 20).toLowerCase();
    const idMap = {
      assign: 'IN_PROGRESS', progress: 'IN_PROGRESS',
      resolve: 'RESOLVED', close: 'CLOSED', reopen: 'OPEN',
    };
    if (!(action in idMap)) throw badRequest('Unknown issue action.');

    let record;
    transaction(ctx.db, () => {
      const existing = rowOr404(
        ctx.db.prepare('SELECT * FROM fleet_trip_issues WHERE id = ? AND deleted_at IS NULL').get(id),
        'Issue not found.'
      );
      assertUnitVisible(ctx, existing.unit_id);
      const now = nowIso();
      const remarks = text(b.remarks ?? existing.resolution_remarks, 1000);
      const status = idMap[action];
      if (['resolve', 'close'].includes(action) && !remarks) throw badRequest('Enter resolution remarks.');
      let assignedTo = existing.assigned_to;
      if (action === 'assign') {
        assignedTo = integer(b.assignedTo, 'Assign to', { required: true, min: 1, max: 100000000 });
        if (!ctx.db.prepare('SELECT id FROM users WHERE id = ? AND status = ?').get(assignedTo, 'Active')) {
          throw badRequest('Choose an active user to assign this issue to.');
        }
      }
      const resolvedAt = ['RESOLVED', 'CLOSED'].includes(status) ? (existing.resolved_at || now) : null;
      ctx.db
        .prepare(
          `UPDATE fleet_trip_issues
              SET status = ?, assigned_to = ?, resolution_remarks = ?,
                  resolved_by = ?, resolved_at = ?, updated_at = ?
            WHERE id = ?`
        )
        .run(
          status, assignedTo, remarks,
          resolvedAt ? ctx.user.id : null, resolvedAt, now, id
        );
      record = issueOut(ctx.db, ctx.db.prepare('SELECT * FROM fleet_trip_issues WHERE id = ?').get(id));
      audit(ctx, 'UPDATE', 'fleet_issue', id, issueOut(ctx.db, existing), record);
      notify(
        [...new Set([
          existing.reported_by, assignedTo, ...maintenanceRecipientIds(ctx.db),
        ])].filter(Boolean),
        `${record.vehicleRegNo} issue ${status.toLowerCase()}`,
        `${record.issueType} issue is now ${status.toLowerCase()}.${remarks ? ` ${remarks}` : ''}`,
        '#/fleet/issues'
      );
    });
    return { ok: true, issue: record };
  });

  /* --------------------------- Accidents ----------------------------- */
  router.get('/api/fleet/accidents', async (ctx) => {
    auth.guard(ctx.user, 'fleet.view');
    const q = ctx.query || {};
    const clauses = ['deleted_at IS NULL', visibleUnitClause('unit_id', ctx.unitIds)];
    const params = [];
    if (q.status && ['REPORTED', 'UNDER_REVIEW', 'CLOSED'].includes(String(q.status).toUpperCase())) {
      clauses.push('status = ?');
      params.push(String(q.status).toUpperCase());
    }
    const rows = ctx.db
      .prepare(`SELECT * FROM fleet_accidents WHERE ${clauses.join(' AND ')} ORDER BY occurred_at DESC, id DESC`)
      .all(...params);
    return {
      canManage: canManageFleet(ctx.db, ctx.user) || auth.can(ctx.user, 'fleet.senior.approve'),
      accidents: rows.map((row) => accidentOut(ctx.db, row)),
      vehicles: masterRows(ctx.db, 'vehicles', ctx.unitIds),
      severities: SEVERITIES,
    };
  });

  router.post('/api/fleet/accidents', async (ctx) => {
    auth.guard(ctx.user, 'fleet.view');
    const b = ctx.body || {};
    const vehicleId = integer(b.vehicleId, 'Vehicle', { required: true, min: 1, max: 100000000 });
    const vehicle = ctx.db
      .prepare('SELECT id, reg_no, unit_id FROM fleet_vehicles WHERE id = ? AND deleted_at IS NULL')
      .get(vehicleId);
    if (!vehicle || !unitVisible(ctx.unitIds, vehicle.unit_id)) throw badRequest('Choose a valid vehicle.');
    let trip = null;
    if (b.tripId !== undefined && b.tripId !== null && b.tripId !== '') {
      trip = rowOr404(
        ctx.db.prepare('SELECT * FROM fleet_trips WHERE id = ?').get(integer(b.tripId, 'Trip', { min: 1, max: 100000000 })),
        'Trip not found.'
      );
      assertUnitVisible(ctx, trip.unit_id);
    }
    const unitId = trip ? trip.unit_id : selectedUnitId(ctx, b.unitId ?? vehicle.unit_id);
    assertUnitVisible(ctx, unitId);
    const occurredAt = dateTimeField(b.occurredAt, 'Occurred at');
    const description = text(b.description, 2000);
    if (!description) throw badRequest('Describe the accident.');
    const gps = gpsPair(b, 'latitude', 'longitude', 'Accident location');
    const now = nowIso();
    const result = ctx.db
      .prepare(
        `INSERT INTO fleet_accidents(
           trip_id, vehicle_id, unit_id, occurred_at, location_name,
           latitude, longitude, description, injuries, police_report_no,
           severity, status, reported_by, created_at, updated_at
         ) VALUES (?,?,?,?,?,?,?,?,?,?,?,'REPORTED',?,?,?)`
      )
      .run(
        trip?.id || null, vehicleId, unitId, occurredAt, text(b.locationName, 300),
        gps.lat, gps.lng, description, text(b.injuries, 1000), text(b.policeReportNo, 100),
        enumOptions(b.severity, SEVERITIES, 'NORMAL'), ctx.user.id, now, now
      );
    const id = Number(result.lastInsertRowid);
    const record = accidentOut(ctx.db, ctx.db.prepare('SELECT * FROM fleet_accidents WHERE id = ?').get(id));
    audit(ctx, 'CREATE', 'fleet_accident', id, null, record);
    notify(
      [...new Set([...transportRecipientIds(ctx.db), ...seniorRecipientIds(ctx.db)])],
      `Accident reported for ${vehicle.reg_no}`,
      `${record.severity} severity accident at ${record.locationName || 'an un-named location'}: ${description}${trip ? ` Trip ${trip.booking_no}.` : ''}`,
      '#/fleet/accidents'
    );
    return { id, accident: record };
  });

  router.patch('/api/fleet/accidents/:id', async (ctx) => {
    if (!canManageFleet(ctx.db, ctx.user) && !auth.can(ctx.user, 'fleet.senior.approve')) {
      throw new HttpError(403, 'You do not have permission to manage accidents.');
    }
    const id = Number(ctx.params.id);
    const b = ctx.body || {};
    const action = text(b.action, 20).toLowerCase();
    const statusMap = { review: 'UNDER_REVIEW', close: 'CLOSED', reopen: 'REPORTED' };
    if (!(action in statusMap)) throw badRequest('Unknown accident action.');

    let record;
    transaction(ctx.db, () => {
      const existing = rowOr404(
        ctx.db.prepare('SELECT * FROM fleet_accidents WHERE id = ? AND deleted_at IS NULL').get(id),
        'Accident not found.'
      );
      assertUnitVisible(ctx, existing.unit_id);
      const status = statusMap[action];
      const remarks = text(b.remarks ?? existing.closure_remarks, 1000);
      if (action === 'close' && !remarks) throw badRequest('Enter accident closure remarks.');
      const now = nowIso();
      ctx.db
        .prepare(
          `UPDATE fleet_accidents
              SET status = ?, closure_remarks = ?, closed_by = ?, closed_at = ?, updated_at = ?
            WHERE id = ?`
        )
        .run(
          status, remarks,
          status === 'CLOSED' ? ctx.user.id : null,
          status === 'CLOSED' ? now : null,
          now, id
        );
      record = accidentOut(ctx.db, ctx.db.prepare('SELECT * FROM fleet_accidents WHERE id = ?').get(id));
      audit(ctx, 'UPDATE', 'fleet_accident', id, accidentOut(ctx.db, existing), record);
      notify(
        [...new Set([existing.reported_by, ...transportRecipientIds(ctx.db), ...seniorRecipientIds(ctx.db)])],
        `Accident for ${record.vehicleRegNo} ${status.toLowerCase()}`,
        `${record.severity} severity accident is now ${status.toLowerCase()}.${remarks ? ` ${remarks}` : ''}`,
        '#/fleet/accidents'
      );
    });
    return { ok: true, accident: record };
  });

  /* --------------------------- Reports -------------------------------- */
  router.get('/api/fleet/reports/:type', async (ctx) => {
    auth.guard(ctx.user, 'fleet.view');
    const type = text(ctx.params.type, 40).toLowerCase();
    const format = text(ctx.query?.format, 10).toLowerCase();
    const scope = visibleUnitClause('unit_id', ctx.unitIds);
    const viewAll = canViewAllFleet(ctx.db, ctx.user);
    const driverId = viewAll ? null : linkedEmployeeId(ctx.db, ctx.user);
    let title = '';
    let header = [];
    let rows = [];

    if (type === 'bookings') {
      title = 'Fleet booking register';
      header = ['Booking No', 'Status', 'Requester', 'Department', 'Pickup', 'Drop', 'Start', 'Expected Return', 'Vehicle', 'Driver', 'Priority', 'Travel Category', 'Prayer Pickups', 'Created'];
      const viewerClause = viewAll ? '' : ' AND (requester_id = ? OR (? IS NOT NULL AND driver_id = ?))';
      const params = viewAll ? [] : [ctx.user.id, driverId, driverId];
      const dbRows = ctx.db
        .prepare(`SELECT * FROM fleet_trips WHERE ${scope}${viewerClause} ORDER BY start_at DESC, id DESC`)
        .all(...params);
      rows = dbRows.map((row) => {
        const b = bookingOut(ctx.db, row);
        return [
          b.bookingNo, b.status, b.requesterName, b.departmentName,
          b.pickupName || b.pickupAddress, b.dropName || b.dropAddress,
          b.startAt, b.expectedReturnAt, b.vehicleRegNo, b.driverName,
          b.priorityLabel, b.travelCategoryLabel, b.prayerPickupCount, b.createdAt,
        ];
      });
    } else if (type === 'attendance') {
      title = 'Driver attendance register';
      header = ['Date', 'Driver', 'Code', 'Check In', 'Check Out', 'Hours', 'Extra Hours', 'Shift', 'Status', 'Remarks'];
      const admin = canManageFleet(ctx.db, ctx.user);
      const dbRows = attendanceRowsFor(ctx.db, ctx.unitIds, admin ? null : (driverId ?? 0));
      rows = dbRows.map((row) => {
        const a = attendanceOut(ctx.db, row);
        return [a.date, a.driverName, a.driverCode, a.checkIn, a.checkOut, a.hours, a.extraHours, a.shiftStatus, a.status, a.remarks];
      });
    } else if (type === 'issues') {
      title = 'Vehicle issue register';
      header = ['Reported At', 'Vehicle', 'Trip', 'Type', 'Severity', 'Description', 'Location', 'Status', 'Assigned To', 'Resolution'];
      const dbRows = ctx.db
        .prepare(`SELECT * FROM fleet_trip_issues WHERE deleted_at IS NULL AND ${scope} ORDER BY reported_at DESC, id DESC`)
        .all();
      rows = dbRows.map((row) => {
        const i = issueOut(ctx.db, row);
        return [i.reportedAt, i.vehicleRegNo, i.bookingNo, i.issueType, i.severity, i.description, i.locationName, i.status, i.assignedToName, i.resolutionRemarks];
      });
    } else if (type === 'accidents') {
      title = 'Accident register';
      header = ['Occurred At', 'Vehicle', 'Trip', 'Location', 'Severity', 'Description', 'Injuries', 'Police Report', 'Status', 'Closure Remarks'];
      const dbRows = ctx.db
        .prepare(`SELECT * FROM fleet_accidents WHERE deleted_at IS NULL AND ${scope} ORDER BY occurred_at DESC, id DESC`)
        .all();
      rows = dbRows.map((row) => {
        const a = accidentOut(ctx.db, row);
        return [a.occurredAt, a.vehicleRegNo, a.bookingNo, a.locationName, a.severity, a.description, a.injuries, a.policeReportNo, a.status, a.closureRemarks];
      });
    } else if (type === 'audit') {
      title = 'Fleet audit history';
      header = ['Timestamp', 'User ID', 'Action', 'Entity', 'Entity ID', 'Previous', 'New'];
      const dbRows = ctx.db
        .prepare(
          `SELECT * FROM audit_logs WHERE entity_type LIKE 'fleet_%'
            ORDER BY created_at DESC, id DESC LIMIT 1000`
        )
        .all();
      rows = dbRows.map((row) => [
        row.created_at, row.user_id ?? '', row.action, row.entity_type, row.entity_id,
        row.old_value || '', row.new_value || '',
      ]);
    } else {
      throw new HttpError(404, 'Unknown fleet report.');
    }

    if (format === 'csv') return csvResponse(`fleet-${type}.csv`, header, rows);
    return { type, title, header, rows, count: rows.length };
  });

  /* ---------------------------- Operations --------------------------- */
  router.get('/api/fleet/expenses', async (ctx) => {
    auth.guard(ctx.user, 'fleet.view');
    const rows = ctx.db
      .prepare(`SELECT * FROM fleet_vehicle_expenses
                 WHERE deleted_at IS NULL AND ${visibleUnitClause('unit_id', ctx.unitIds)}
                 ORDER BY expense_date DESC, id DESC`)
      .all();
    return {
      expenses: rows.map((row) => expenseOut(ctx.db, row)),
      categories: EXPENSE_CATEGORIES,
      vehicles: masterRows(ctx.db, 'vehicles', ctx.unitIds),
    };
  });

  router.post('/api/fleet/expenses', async (ctx) => {
    requireFleetManager(ctx);
    const values = expenseValues(ctx.db, ctx.body, ctx.unitIds);
    const now = nowIso();
    const columns = [...Object.keys(values), 'created_by', 'created_at', 'updated_at'];
    const result = ctx.db
      .prepare(
        `INSERT INTO fleet_vehicle_expenses(${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`
      )
      .run(...Object.values(values), ctx.user.id, now, now);
    const id = Number(result.lastInsertRowid);
    const out = expenseOut(ctx.db, ctx.db.prepare('SELECT * FROM fleet_vehicle_expenses WHERE id = ?').get(id));
    audit(ctx, 'CREATE', 'fleet_expense', id, null, out);
    try { fuelCardBalanceAlerts(ctx.db); } catch { /* alerts must never block saving */ }
    return { id, expense: out };
  });

  router.put('/api/fleet/expenses/:id', async (ctx) => {
    requireFleetManager(ctx);
    const id = Number(ctx.params.id);
    const existing = rowOr404(
      ctx.db.prepare('SELECT * FROM fleet_vehicle_expenses WHERE id = ? AND deleted_at IS NULL').get(id),
      'Expense not found.'
    );
    assertUnitVisible(ctx, existing.unit_id);
    const values = expenseValues(ctx.db, ctx.body, ctx.unitIds);
    const keys = Object.keys(values);
    ctx.db
      .prepare(
        `UPDATE fleet_vehicle_expenses SET ${keys.map((key) => `${key} = ?`).join(', ')}, updated_at = ? WHERE id = ?`
      )
      .run(...Object.values(values), nowIso(), id);
    const updated = ctx.db.prepare('SELECT * FROM fleet_vehicle_expenses WHERE id = ?').get(id);
    audit(ctx, 'UPDATE', 'fleet_expense', id, expenseOut(ctx.db, existing), expenseOut(ctx.db, updated));
    try { fuelCardBalanceAlerts(ctx.db); } catch { /* alerts must never block saving */ }
    return { ok: true, expense: expenseOut(ctx.db, updated) };
  });

  router.delete('/api/fleet/expenses/:id', async (ctx) => {
    requireFleetManager(ctx);
    const id = Number(ctx.params.id);
    const existing = rowOr404(
      ctx.db.prepare('SELECT * FROM fleet_vehicle_expenses WHERE id = ? AND deleted_at IS NULL').get(id),
      'Expense not found.'
    );
    assertUnitVisible(ctx, existing.unit_id);
    const now = nowIso();
    ctx.db
      .prepare('UPDATE fleet_vehicle_expenses SET deleted_at = ?, deleted_by = ? WHERE id = ?')
      .run(now, ctx.user.id, id);
    audit(ctx, 'DELETE', 'fleet_expense', id, expenseOut(ctx.db, existing), { deletedAt: now });
    try { fuelCardBalanceAlerts(ctx.db); } catch { /* alerts must never block saving */ }
    return { ok: true };
  });

  /* ------------------------ Driver attendance ------------------------ */
  router.get('/api/fleet/attendance', async (ctx) => {
    auth.guard(ctx.user, 'fleet.view');
    const admin = canManageFleet(ctx.db, ctx.user);
    const q = ctx.query || {};
    let rows = attendanceRowsFor(
      ctx.db,
      ctx.unitIds,
      admin ? null : (linkedEmployeeId(ctx.db, ctx.user) ?? 0)
    );
    if (q.from) {
      const from = dateField(q.from, 'From date');
      rows = rows.filter((row) => row.attendance_date >= from);
    }
    if (q.to) {
      const to = dateField(q.to, 'To date');
      rows = rows.filter((row) => row.attendance_date <= to);
    }
    if (q.driverId && admin) {
      const driverId = integer(q.driverId, 'Driver', { min: 1, max: 100000000 });
      rows = rows.filter((row) => row.driver_id === driverId);
    }
    if (q.status && ['PENDING', 'APPROVED', 'REJECTED'].includes(String(q.status).toUpperCase())) {
      const status = String(q.status).toUpperCase();
      rows = rows.filter((row) => row.status === status);
    }
    return {
      canManage: admin,
      attendance: rows.map((row) => attendanceOut(ctx.db, row)),
      drivers: driverRows(ctx.db, ctx.unitIds),
      summary: attendanceSummary(rows, nowIso().slice(0, 10)),
      standardHours: STANDARD_DAY_HOURS,
    };
  });

  router.post('/api/fleet/attendance', async (ctx) => {
    auth.guard(ctx.user, 'fleet.view');
    const admin = canManageFleet(ctx.db, ctx.user);
    const b = ctx.body || {};
    const driverId = admin
      ? integer(b.driverId, 'Driver', { required: true, min: 1, max: 100000000 })
      : linkedEmployeeId(ctx.db, ctx.user);
    if (!driverId) throw new HttpError(403, 'Your user is not linked to a driver record.');
    if (!activeDriver(ctx.db, driverId, ctx.unitIds)) {
      throw badRequest('Choose an active driver from the common employee master.');
    }
    const date = dateField(b.date, 'Attendance date');
    if (!date) throw badRequest('Attendance date is required.');
    const checkIn = timeField(b.checkIn, 'Check-in');
    const checkOut = timeField(b.checkOut, 'Check-out');
    const { hours, extraHours } = workedHours(checkIn, checkOut);
    const shiftStatus = enumOptions(b.shiftStatus, SHIFT_STATUSES, 'ON_DUTY');
    const gps = gpsPair(b, 'gpsLat', 'gpsLng', 'Attendance location');
    const selfieUrl = photoUrl(ctx.db, b, 'selfieUrl');
    const duplicate = ctx.db
      .prepare('SELECT id FROM fleet_driver_attendance WHERE driver_id = ? AND attendance_date = ? AND deleted_at IS NULL')
      .get(driverId, date);
    if (duplicate) throw badRequest('Attendance for this driver and date already exists.');

    const now = nowIso();
    const status = admin ? 'APPROVED' : 'PENDING';
    const unitId = selectedUnitId(ctx, admin ? b.unitId : undefined);
    const result = ctx.db
      .prepare(
        `INSERT INTO fleet_driver_attendance(
           driver_id, attendance_date, check_in, check_out, hours, extra_hours,
           status, remarks, shift_status, gps_lat, gps_lng, selfie_path,
           unit_id, created_by, approved_by, approved_at, created_at, updated_at
         ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(
        driverId, date, checkIn, checkOut, hours, extraHours, status,
        text(b.remarks, 500), shiftStatus, gps.lat, gps.lng, selfieUrl,
        unitId, ctx.user.id,
        admin ? ctx.user.id : null, admin ? now : null, now, now
      );
    const id = Number(result.lastInsertRowid);
    const record = attendanceOut(ctx.db, ctx.db.prepare('SELECT * FROM fleet_driver_attendance WHERE id = ?').get(id));
    audit(ctx, 'CREATE', 'fleet_attendance', id, null, record);
    return { id, attendance: record };
  });

  router.patch('/api/fleet/attendance/:id', async (ctx) => {
    auth.guard(ctx.user, 'fleet.view');
    const admin = canManageFleet(ctx.db, ctx.user);
    const id = Number(ctx.params.id);
    const existing = rowOr404(
      ctx.db.prepare('SELECT * FROM fleet_driver_attendance WHERE id = ? AND deleted_at IS NULL').get(id),
      'Attendance record not found.'
    );
    assertUnitVisible(ctx, existing.unit_id);
    const viewerDriverId = linkedEmployeeId(ctx.db, ctx.user);
    if (!admin && existing.driver_id !== viewerDriverId) {
      throw new HttpError(403, 'You can only change your own attendance.');
    }
    const b = ctx.body || {};
    const action = text(b.action || 'edit', 20).toLowerCase();
    const now = nowIso();

    if (['approve', 'reject'].includes(action)) {
      if (!admin) throw new HttpError(403, 'Only Transport can approve attendance.');
      const status = action === 'approve' ? 'APPROVED' : 'REJECTED';
      ctx.db
        .prepare('UPDATE fleet_driver_attendance SET status = ?, approved_by = ?, approved_at = ?, remarks = ?, updated_at = ? WHERE id = ?')
        .run(status, ctx.user.id, now, text(b.remarks ?? existing.remarks, 500), now, id);
    } else if (action === 'edit') {
      if (!admin && existing.status !== 'PENDING') {
        throw new HttpError(403, 'Approved attendance can only be changed by Transport.');
      }
      const checkIn = timeField(b.checkIn ?? existing.check_in, 'Check-in');
      const checkOut = timeField(b.checkOut ?? existing.check_out, 'Check-out');
      const { hours, extraHours } = workedHours(checkIn, checkOut);
      const shiftStatus = enumOptions(
        b.shiftStatus ?? existing.shift_status, SHIFT_STATUSES, existing.shift_status || 'ON_DUTY'
      );
      const gps = gpsPair(
        {
          gpsLat: b.gpsLat === undefined ? existing.gps_lat : b.gpsLat,
          gpsLng: b.gpsLng === undefined ? existing.gps_lng : b.gpsLng,
        },
        'gpsLat', 'gpsLng', 'Attendance location'
      );
      const selfieUrl = b.selfieUrl === undefined
        ? existing.selfie_path || ''
        : photoUrl(ctx.db, b, 'selfieUrl');
      ctx.db
        .prepare(
          `UPDATE fleet_driver_attendance
              SET check_in = ?, check_out = ?, hours = ?, extra_hours = ?, remarks = ?,
                  shift_status = ?, gps_lat = ?, gps_lng = ?, selfie_path = ?, updated_at = ?
            WHERE id = ?`
        )
        .run(
          checkIn, checkOut, hours, extraHours, text(b.remarks ?? existing.remarks, 500),
          shiftStatus, gps.lat, gps.lng, selfieUrl, now, id
        );
    } else {
      throw badRequest('Unknown attendance action.');
    }
    const updated = ctx.db.prepare('SELECT * FROM fleet_driver_attendance WHERE id = ?').get(id);
    audit(ctx, 'UPDATE', 'fleet_attendance', id,
      attendanceOut(ctx.db, existing), attendanceOut(ctx.db, updated));
    return { ok: true, attendance: attendanceOut(ctx.db, updated) };
  });

  router.delete('/api/fleet/attendance/:id', async (ctx) => {
    requireFleetManager(ctx);
    const id = Number(ctx.params.id);
    const existing = rowOr404(
      ctx.db.prepare('SELECT * FROM fleet_driver_attendance WHERE id = ? AND deleted_at IS NULL').get(id),
      'Attendance record not found.'
    );
    assertUnitVisible(ctx, existing.unit_id);
    const now = nowIso();
    ctx.db
      .prepare('UPDATE fleet_driver_attendance SET deleted_at = ?, deleted_by = ? WHERE id = ?')
      .run(now, ctx.user.id, id);
    audit(ctx, 'DELETE', 'fleet_attendance', id, attendanceOut(ctx.db, existing), { deletedAt: now });
    return { ok: true };
  });

  router.get('/api/fleet/trip-costs', async (ctx) => {
    auth.guard(ctx.user, 'fleet.view');
    return tripCostReport(ctx.db, ctx.unitIds);
  });

  /* ------------------------------ Masters ---------------------------- */
  /* ----------------------------- Fuel cards ------------------------- */
  const FUEL_PROVIDERS = ['BPCL', 'HPCL'];
  const isDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));

  function activeProviders(db) {
    try {
      return db.prepare('SELECT name FROM fuel_card_providers WHERE active = 1 ORDER BY name').all().map((r) => r.name);
    } catch {
      return FUEL_PROVIDERS.slice();
    }
  }

  function fuelCardRow(ctx, id) {
    const row = ctx.db.prepare('SELECT * FROM fuel_cards WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!row || (row.unit_id && !unitVisible(ctx.unitIds, row.unit_id))) {
      throw new HttpError(404, 'Fuel card not found.');
    }
    return row;
  }

  function fuelCardOut(db, row) {
    const recharged = db
      .prepare('SELECT COALESCE(SUM(amount), 0) AS n FROM fuel_card_recharges WHERE card_id = ? AND deleted_at IS NULL')
      .get(row.id).n;
    const spent = db
      .prepare("SELECT COALESCE(SUM(amount), 0) AS n FROM fleet_vehicle_expenses WHERE fuel_card_id = ? AND payment_method = 'fuel_card' AND deleted_at IS NULL")
      .get(row.id).n;
    const parentBalance = row.parent_account_id ? parentAccountBalance(db, row.parent_account_id) : null;
    return {
      id: row.id,
      provider: row.provider,
      cardLast4: row.card_last4,
      holder: row.holder || '',
      status: row.status,
      remarks: row.remarks || '',
      minBalance: round2(Number(row.min_balance) || 0),
      parentAccountId: row.parent_account_id || null,
      /* Card-level spend always tracked; available balance is shared at the parent. */
      cardSpent: round2(Number(spent) || 0),
      totalRecharged: round2(Number(recharged) || 0),
      totalSpent: round2(Number(spent) || 0),
      balance: round2((Number(recharged) || 0) - (Number(spent) || 0)),
      parentBalance,
      /* Available shared balance on the parent account (null when unmapped). */
      availableBalance: parentBalance == null ? round2((Number(recharged) || 0) - (Number(spent) || 0)) : parentBalance,
    };
  }

  /* Parent accounts (BPCL/HPCL). Multiple per provider; fuel cards are mapped. */
  function parentAccountRow(ctx, id) {
    const row = ctx.db.prepare('SELECT * FROM fuel_parent_accounts WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!row || (row.unit_id && !unitVisible(ctx.unitIds, row.unit_id))) {
      throw new HttpError(404, 'Parent account not found.');
    }
    return row;
  }

  /* Shared parent balance = parent recharges + legacy card recharges on mapped
     cards − fuel paid on mapped cards. */
  function parentAccountBalance(db, parentId) {
    const rechargedParent = db
      .prepare('SELECT COALESCE(SUM(amount),0) AS n FROM fuel_parent_recharges WHERE parent_account_id = ? AND deleted_at IS NULL')
      .get(parentId).n;
    const rechargedCard = db
      .prepare(`SELECT COALESCE(SUM(r.amount),0) AS n FROM fuel_card_recharges r
                JOIN fuel_cards c ON c.id = r.card_id
                WHERE c.parent_account_id = ? AND c.deleted_at IS NULL AND r.deleted_at IS NULL`)
      .get(parentId).n;
    const spent = db
      .prepare(`SELECT COALESCE(SUM(e.amount),0) AS n FROM fleet_vehicle_expenses e
                JOIN fuel_cards c ON c.id = e.fuel_card_id
                WHERE c.parent_account_id = ? AND e.payment_method = 'fuel_card' AND e.deleted_at IS NULL`)
      .get(parentId).n;
    return round2((Number(rechargedParent) || 0) + (Number(rechargedCard) || 0) - (Number(spent) || 0));
  }

  function parentAccountOut(db, row) {
    const cards = db
      .prepare('SELECT * FROM fuel_cards WHERE parent_account_id = ? AND deleted_at IS NULL ORDER BY provider, card_last4')
      .all(row.id);
    return {
      id: row.id,
      provider: row.provider,
      name: row.name || '',
      accountNo: row.account_no || '',
      status: row.status,
      remarks: row.remarks || '',
      unitId: row.unit_id || null,
      cardCount: cards.length,
      totalSpent: round2(cards.reduce((sum, c) => sum + Number(db.prepare("SELECT COALESCE(SUM(amount),0) AS n FROM fleet_vehicle_expenses WHERE fuel_card_id=? AND payment_method='fuel_card' AND deleted_at IS NULL").get(c.id).n || 0), 0)),
      /* Recharges happen ONLY here at the parent account. */
      totalRecharged: round2(Number(db.prepare('SELECT COALESCE(SUM(amount),0) AS n FROM fuel_parent_recharges WHERE parent_account_id=? AND deleted_at IS NULL').get(row.id).n || 0)),
      /* Shared available balance spendable through any mapped card. */
      balance: parentAccountBalance(db, row.id),
      cards: cards.map((c) => fuelCardOut(db, c)),
    };
  }

  router.get('/api/fleet/fuel-parent-accounts', async (ctx) => {
    auth.guard(ctx.user, 'fleet.view');
    const rows = ctx.db
      .prepare(`SELECT * FROM fuel_parent_accounts WHERE deleted_at IS NULL AND (unit_id IS NULL OR ${visibleUnitClause('unit_id', ctx.unitIds)})
                ORDER BY provider, name`)
      .all();
    return { accounts: rows.map((row) => parentAccountOut(ctx.db, row)), providers: activeProviders(ctx.db), canManage: canManageFleet(ctx.db, ctx.user) };
  });

  router.post('/api/fleet/fuel-parent-accounts', async (ctx) => {
    requireFleetManager(ctx);
    const b = ctx.body || {};
    const provider = text(b.provider, 100).toUpperCase();
    if (!activeProviders(ctx.db).map((p) => p.toUpperCase()).includes(provider)) throw badRequest('Choose a known provider.');
    const name = text(b.name, 200);
    if (!name) throw badRequest('Parent account name is required.');
    const now = nowIso();
    const result = ctx.db
      .prepare(`INSERT INTO fuel_parent_accounts(provider, name, account_no, status, unit_id, remarks, created_by, created_at, updated_at)
                VALUES (?,?,?,'active',?,?,?,?,?)`)
      .run(provider, name, text(b.accountNo, 100), ctx.unitIds[0] ?? null, text(b.remarks, 500), ctx.user.id, now, now);
    const id = Number(result.lastInsertRowid);
    audit(ctx, 'CREATE', 'fuel_parent_account', id, null, { provider, name });
    return { id, account: parentAccountOut(ctx.db, parentAccountRow(ctx, id)) };
  });

  router.put('/api/fleet/fuel-parent-accounts/:id', async (ctx) => {
    requireFleetManager(ctx);
    const existing = parentAccountRow(ctx, Number(ctx.params.id));
    const b = ctx.body || {};
    const status = b.status === undefined ? existing.status : text(b.status, 20).toLowerCase();
    if (!['active', 'blocked', 'closed'].includes(status)) throw badRequest('Choose a valid account status.');
    const provider = b.provider === undefined ? existing.provider : text(b.provider, 100).toUpperCase();
    if (!activeProviders(ctx.db).map((p) => p.toUpperCase()).includes(provider)) throw badRequest('Choose a known provider.');
    ctx.db
      .prepare('UPDATE fuel_parent_accounts SET provider=?, name=?, account_no=?, status=?, remarks=?, updated_at=? WHERE id=?')
      .run(
        provider,
        b.name === undefined ? existing.name : text(b.name, 200),
        b.accountNo === undefined ? existing.account_no : text(b.accountNo, 100),
        status,
        b.remarks === undefined ? existing.remarks : text(b.remarks, 500),
        nowIso(), existing.id
      );
    audit(ctx, 'UPDATE', 'fuel_parent_account', existing.id, { status: existing.status }, { status });
    return { ok: true, account: parentAccountOut(ctx.db, parentAccountRow(ctx, existing.id)) };
  });

  router.get('/api/fleet/fuel-parent-accounts/:id', async (ctx) => {
    auth.guard(ctx.user, 'fleet.view');
    const row = parentAccountRow(ctx, Number(ctx.params.id));
    const recharges = ctx.db
      .prepare('SELECT * FROM fuel_parent_recharges WHERE parent_account_id = ? AND deleted_at IS NULL ORDER BY recharge_date DESC, id DESC')
      .all(row.id)
      .map((r) => ({ id: r.id, date: r.recharge_date, amount: round2(Number(r.amount)), reference: r.reference || '', remarks: r.remarks || '' }));
    return { account: parentAccountOut(ctx.db, row), recharges };
  });

  /* Recharges / top-ups are recorded ONLY at the parent account level. */
  router.post('/api/fleet/fuel-parent-accounts/:id/recharges', async (ctx) => {
    requireFleetManager(ctx);
    const account = parentAccountRow(ctx, Number(ctx.params.id));
    if (account.status !== 'active') throw badRequest('Only active parent accounts can be recharged.');
    const b = ctx.body || {};
    const date = text(b.date, 10);
    if (!isDate(date)) throw badRequest('Recharge date is required (YYYY-MM-DD).');
    const amount = decimal(b.amount, 'Amount', { required: true, min: 0.01 });
    const now = nowIso();
    const result = ctx.db
      .prepare(`INSERT INTO fuel_parent_recharges(parent_account_id, recharge_date, amount, reference, remarks, created_by, created_at)
                VALUES (?,?,?,?,?,?,?)`)
      .run(account.id, date, amount, text(b.reference, 100), text(b.remarks, 500), ctx.user.id, now);
    const id = Number(result.lastInsertRowid);
    audit(ctx, 'CREATE', 'fuel_parent_recharge', id, null, { parentAccountId: account.id, date, amount });
    try { fuelCardBalanceAlerts(ctx.db); } catch { /* alerts must never block saving */ }
    return { id, account: parentAccountOut(ctx.db, account) };
  });

  function fuelFillOut(db, row) {
    const vehicle = row.vehicle_id ? db.prepare('SELECT reg_no FROM fleet_vehicles WHERE id = ?').get(row.vehicle_id) : null;
    return {
      ...expenseOut(db, row),
      vehicleRegNo: vehicle ? vehicle.reg_no : '',
      fuelCardId: row.fuel_card_id,
    };
  }

  router.get('/api/fleet/fuel-cards', async (ctx) => {
    auth.guard(ctx.user, 'fleet.view');
    const rows = ctx.db
      .prepare(
        `SELECT * FROM fuel_cards WHERE deleted_at IS NULL AND (unit_id IS NULL OR ${visibleUnitClause('unit_id', ctx.unitIds)})
          ORDER BY provider, card_last4`
      )
      .all();
    return {
      cards: rows.map((row) => fuelCardOut(ctx.db, row)),
      providers: activeProviders(ctx.db),
      vehicles: masterRows(ctx.db, 'vehicles', ctx.unitIds),
      canManage: canManageFleet(ctx.db, ctx.user),
      /* Parent accounts for mapping fuel cards + shared balance. */
      parentAccounts: ctx.db
        .prepare(`SELECT * FROM fuel_parent_accounts WHERE deleted_at IS NULL AND (unit_id IS NULL OR ${visibleUnitClause('unit_id', ctx.unitIds)})
                  ORDER BY provider, name`)
        .all()
        .map((row) => parentAccountOut(ctx.db, row)),
    };
  });

  router.post('/api/fleet/fuel-cards', async (ctx) => {
    requireFleetManager(ctx);
    const b = ctx.body || {};
    const provider = text(b.provider, 100).toUpperCase();
    if (!activeProviders(ctx.db).map((p) => p.toUpperCase()).includes(provider)) throw badRequest('Choose a known provider.');
    const last4 = text(b.cardLast4, 4);
    if (!/^\d{4}$/.test(last4)) throw badRequest('Enter the last 4 digits of the card.');
    const now = nowIso();
    let providerId = null;
    try {
      providerId = ctx.db.prepare('SELECT id FROM fuel_card_providers WHERE UPPER(name) = ?').get(provider)?.id ?? null;
    } catch { providerId = null; }
    const minBalance = Number(b.minBalance) > 0 ? round2(Number(b.minBalance)) : 0;
    /* Map this card to a parent account (validate it exists + provider matches). */
    let parentAccountId = null;
    if (b.parentAccountId !== undefined && b.parentAccountId !== null && b.parentAccountId !== '') {
      const pa = ctx.db.prepare('SELECT * FROM fuel_parent_accounts WHERE id = ? AND deleted_at IS NULL').get(Number(b.parentAccountId));
      if (!pa) throw badRequest('Parent account was not found.');
      if (String(pa.provider).toUpperCase() !== provider) throw badRequest('Parent account provider does not match the card provider.');
      parentAccountId = pa.id;
    }
    const result = ctx.db
      .prepare(
        `INSERT INTO fuel_cards(provider, provider_id, min_balance, card_last4, holder, status, unit_id, remarks, parent_account_id, created_by, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(provider, providerId, minBalance, last4, text(b.holder, 200), 'active', ctx.unitIds[0] ?? null, text(b.remarks, 500), parentAccountId, ctx.user.id, now, now);
    const id = Number(result.lastInsertRowid);
    audit(ctx, 'CREATE', 'fuel_card', id, null, { provider, cardLast4: last4 });
    return { id, card: fuelCardOut(ctx.db, fuelCardRow(ctx, id)) };
  });

  router.put('/api/fleet/fuel-cards/:id', async (ctx) => {
    requireFleetManager(ctx);
    const existing = fuelCardRow(ctx, Number(ctx.params.id));
    const b = ctx.body || {};
    const status = b.status === undefined ? existing.status : text(b.status, 20).toLowerCase();
    if (!['active', 'blocked', 'closed'].includes(status)) throw badRequest('Choose a valid card status.');
    const minBalance = b.minBalance === undefined
      ? round2(Number(existing.min_balance) || 0)
      : (Number(b.minBalance) > 0 ? round2(Number(b.minBalance)) : 0);
    /* Map this card to a parent account (validate it exists + provider matches). */
    let parentAccountId = existing.parent_account_id || null;
    if (b.parentAccountId !== undefined) {
      if (b.parentAccountId === null || b.parentAccountId === '') {
        parentAccountId = null;
      } else {
        const pa = ctx.db.prepare('SELECT * FROM fuel_parent_accounts WHERE id = ? AND deleted_at IS NULL').get(Number(b.parentAccountId));
        if (!pa) throw badRequest('Parent account was not found.');
        if (String(pa.provider).toUpperCase() !== String(existing.provider).toUpperCase()) throw badRequest('Parent account provider does not match the card provider.');
        parentAccountId = pa.id;
      }
    }
    ctx.db
      .prepare('UPDATE fuel_cards SET status = ?, holder = ?, remarks = ?, min_balance = ?, parent_account_id = ?, updated_at = ? WHERE id = ?')
      .run(
        status,
        b.holder === undefined ? existing.holder : text(b.holder, 200),
        b.remarks === undefined ? existing.remarks : text(b.remarks, 500),
        minBalance,
        parentAccountId,
        nowIso(),
        existing.id
      );
    const card = fuelCardOut(ctx.db, fuelCardRow(ctx, existing.id));
    audit(ctx, 'UPDATE', 'fuel_card', existing.id, { status: existing.status }, { status: card.status });
    return { ok: true, card };
  });

  /* Remove an already-entered fuel card (soft delete; history retained for audit). */
  router.delete('/api/fleet/fuel-cards/:id', async (ctx) => {
    requireFleetManager(ctx);
    const existing = fuelCardRow(ctx, Number(ctx.params.id));
    const now = nowIso();
    ctx.db.prepare('UPDATE fuel_cards SET deleted_at=?, updated_at=? WHERE id=?').run(now, now, existing.id);
    audit(ctx, 'DELETE', 'fuel_card', existing.id, { provider: existing.provider, cardLast4: existing.card_last4 }, null);
    return { ok: true };
  });

  router.get('/api/fleet/fuel-cards/:id', async (ctx) => {
    auth.guard(ctx.user, 'fleet.view');
    const row = fuelCardRow(ctx, Number(ctx.params.id));
    const recharges = ctx.db
      .prepare('SELECT * FROM fuel_card_recharges WHERE card_id = ? AND deleted_at IS NULL ORDER BY recharge_date DESC, id DESC')
      .all(row.id)
      .map((r) => ({
        id: r.id, date: r.recharge_date, amount: round2(Number(r.amount)), reference: r.reference || '', remarks: r.remarks || '',
      }));
    const fills = ctx.db
      .prepare(
        `SELECT * FROM fleet_vehicle_expenses WHERE fuel_card_id = ? AND deleted_at IS NULL
          ORDER BY expense_date DESC, id DESC`
      )
      .all(row.id)
      .map((f) => fuelFillOut(ctx.db, f));
    return { card: fuelCardOut(ctx.db, row), recharges, fills };
  });

  router.post('/api/fleet/fuel-cards/:id/recharges', async (ctx) => {
    /* Fuel balance recharges/top-ups are recorded ONLY at the parent account
       level. Map this card to a parent account and recharge there. */
    throw badRequest('Recharges are recorded at the parent account level, not on individual fuel cards. Use POST /api/fleet/fuel-parent-accounts/:id/recharges.');
  });

  router.post('/api/fleet/fuel-cards/:id/fills', async (ctx) => {
    requireFleetManager(ctx);
    const card = fuelCardRow(ctx, Number(ctx.params.id));
    if (card.status !== 'active') throw badRequest('Only active cards can be used for fuel.');
    /* All fuel payments are processed exclusively through an assigned fuel
       card that is mapped to a parent account. */
    if (!card.parent_account_id) throw badRequest('This fuel card is not assigned to a parent account. Map it before recording fuel payments.');
    const b = ctx.body || {};
    const quantity = decimal(b.quantity, 'Litres', { required: true, min: 0.01 });
    const rate = decimal(b.rate, 'Rate', { required: true, min: 0.01 });
    const amount = b.amount === undefined || b.amount === '' ? round2(quantity * rate) : b.amount;
    const values = expenseValues(
      ctx.db,
      {
        vehicleId: b.vehicleId,
        date: b.date,
        category: 'FUEL',
        amount,
        quantity,
        rate,
        vendor: b.vendor || `${card.provider} fuel card`,
        billNo: b.billNo,
        odometerKm: b.odometerKm,
        remarks: b.remarks,
      },
      ctx.unitIds
    );
    values.fuel_card_id = card.id;
    values.payment_method = 'fuel_card';
    const now = nowIso();
    const columns = [...Object.keys(values), 'created_by', 'created_at', 'updated_at'];
    const result = ctx.db
      .prepare(`INSERT INTO fleet_vehicle_expenses(${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
      .run(...Object.values(values), ctx.user.id, now, now);
    const id = Number(result.lastInsertRowid);
    const fill = fuelFillOut(ctx.db, ctx.db.prepare('SELECT * FROM fleet_vehicle_expenses WHERE id = ?').get(id));
    audit(ctx, 'CREATE', 'fleet_expense', id, null, fill);
    try { fuelCardBalanceAlerts(ctx.db); } catch { /* alerts must never block saving */ }
    return { id, fill, card: fuelCardOut(ctx.db, card) };
  });

  router.get('/api/fleet/fuel-report', async (ctx) => {
    auth.guard(ctx.user, 'fleet.view');
    const q = ctx.query || {};
    const provider = q.provider ? String(q.provider).toUpperCase() : '';
    if (provider && !FUEL_PROVIDERS.includes(provider)) throw badRequest('Choose BPCL or HPCL.');
    const from = q.from && isDate(q.from) ? q.from : '';
    const to = q.to && isDate(q.to) ? q.to : '';
    const fillWhere = ['e.category = \'FUEL\'', 'e.deleted_at IS NULL', 'e.fuel_card_id IS NOT NULL',
      visibleUnitClause('e.unit_id', ctx.unitIds)];
    const params = [];
    if (provider) { fillWhere.push('c.provider = ?'); params.push(provider); }
    if (from) { fillWhere.push('e.expense_date >= ?'); params.push(from); }
    if (to) { fillWhere.push('e.expense_date <= ?'); params.push(to); }
    const fills = ctx.db
      .prepare(
        `SELECT e.*, c.provider, c.card_last4, v.reg_no
           FROM fleet_vehicle_expenses e
           JOIN fuel_cards c ON c.id = e.fuel_card_id
           LEFT JOIN fleet_vehicles v ON v.id = e.vehicle_id
          WHERE ${fillWhere.join(' AND ')}
          ORDER BY e.expense_date, e.id`
      )
      .all(...params);

    const byVehicle = new Map();
    for (const f of fills) {
      const key = f.vehicle_id;
      if (!byVehicle.has(key)) {
        byVehicle.set(key, {
          vehicleId: f.vehicle_id, regNo: f.reg_no || '', fills: 0, litres: 0, amount: 0,
          providers: new Set(), firstKm: null, lastKm: null, litresWithKm: 0,
        });
      }
      const v = byVehicle.get(key);
      v.fills += 1;
      v.litres += Number(f.quantity) || 0;
      v.amount += Number(f.amount) || 0;
      v.providers.add(f.provider);
      if (f.odometer_km != null) {
        const km = Number(f.odometer_km);
        v.firstKm = v.firstKm == null ? km : Math.min(v.firstKm, km);
        v.lastKm = v.lastKm == null ? km : Math.max(v.lastKm, km);
      }
    }
    const vehicles = [...byVehicle.values()].map((v) => {
      const km = v.firstKm != null && v.lastKm != null ? v.lastKm - v.firstKm : null;
      return {
        vehicleId: v.vehicleId,
        regNo: v.regNo,
        fills: v.fills,
        litres: round2(v.litres),
        amount: round2(v.amount),
        providers: [...v.providers].sort().join(', '),
        firstKm: v.firstKm,
        lastKm: v.lastKm,
        kmRun: km,
        kmPerLitre: km && v.litres > 0 ? round2(km / v.litres) : null,
      };
    }).sort((a, b) => a.regNo.localeCompare(b.regNo));

    const cardRows = ctx.db
      .prepare(
        `SELECT * FROM fuel_cards WHERE deleted_at IS NULL AND (unit_id IS NULL OR ${visibleUnitClause('unit_id', ctx.unitIds)})
          ${provider ? 'AND provider = ?' : ''} ORDER BY provider, card_last4`
      )
      .all(...(provider ? [provider] : []));
    const cards = cardRows.map((row) => {
      const recharged = ctx.db
        .prepare(`SELECT COALESCE(SUM(amount),0) AS n FROM fuel_card_recharges
                   WHERE card_id = ? AND deleted_at IS NULL ${from ? 'AND recharge_date >= ?' : ''} ${to ? 'AND recharge_date <= ?' : ''}`)
        .get(row.id, ...(from ? [from] : []), ...(to ? [to] : [])).n;
      const spentInRange = fills
        .filter((f) => f.fuel_card_id === row.id && f.payment_method === 'fuel_card')
        .reduce((sum, f) => sum + (Number(f.amount) || 0), 0);
      return { ...fuelCardOut(ctx.db, row), rechargedInRange: round2(Number(recharged) || 0), spentInRange: round2(spentInRange) };
    });

    return {
      from, to, provider,
      vehicles,
      cards,
      totals: {
        fills: fills.length,
        litres: round2(fills.reduce((s, f) => s + (Number(f.quantity) || 0), 0)),
        amount: round2(fills.reduce((s, f) => s + (Number(f.amount) || 0), 0)),
      },
    };
  });

  router.get('/api/fleet/masters/:model', async (ctx) => {
    auth.guard(ctx.user, 'fleet.view');
    const model = ctx.params.model;
    if (!MASTERS[model]) throw new HttpError(404, 'Unknown fleet master.');
    return { model, records: masterRows(ctx.db, model, ctx.unitIds) };
  });

  router.post('/api/fleet/masters/:model', async (ctx) => {
    auth.guard(ctx.user, 'fleet.master.manage');
    const model = ctx.params.model;
    const config = MASTERS[model];
    if (!config) throw new HttpError(404, 'Unknown fleet master.');
    const b = normalizeMasterBody(ctx.body);
    const values = {};
    for (const field of config.required) {
      const value = b[field];
      if (value === undefined || value === null || String(value).trim() === '') {
        throw badRequest(`${config.label} ${field.replace(/_/g, ' ')} is required.`);
      }
      values[field] = value;
    }
    for (const field of config.fields) {
      if (!(field in values) && b[field] !== undefined) values[field] = b[field];
    }
    if (model === 'vehicles') {
      values.seats = integer(values.seats, 'Seats', { min: 1, max: 100, required: true });
      values.status = ['ACTIVE', 'IN_SERVICE'].includes(text(values.status || 'ACTIVE')) ? text(values.status || 'ACTIVE') : 'ACTIVE';
      normalizeVehicleCompliance(values);
    }
    if (model === 'areas' || model === 'mapPoints') {
      for (const key of ['lat', 'lng']) {
        const raw = values[key];
        if (raw === '' || raw === undefined || raw === null) {
          values[key] = null;
        } else {
          const n = Number(raw);
          if (!Number.isFinite(n)) throw badRequest('Latitude and longitude must be numbers.');
          values[key] = round2(n);
        }
      }
    }
    normalizeLinks(values);
    if (config.fields.includes('unit_id')) {
      values.unit_id = selectedUnitId(ctx, values.unit_id === undefined ? undefined : values.unit_id);
    }
    values.active = values.active === undefined || values.active === null || values.active === '' ? 1 : (Number(values.active) ? 1 : 0);
    for (const key of Object.keys(values)) {
      if (!COLUMN_MAP[key] || !config.fields.includes(key)) delete values[key];
    }

    const now = nowIso();
    for (const uniqueField of config.unique || []) {
      const existing = ctx.db
        .prepare(`SELECT id FROM ${config.table} WHERE ${uniqueField} = ? COLLATE NOCASE AND deleted_at IS NULL`)
        .get(String(values[uniqueField]).trim());
      if (existing) throw badRequest(`${config.label} with this ${uniqueField.replace(/_/g, ' ')} already exists.`);
    }
    const columns = [...Object.keys(values), 'created_at', 'updated_at'];
    const placeholders = columns.map(() => '?').join(', ');
    const result = ctx.db
      .prepare(`INSERT INTO ${config.table}(${columns.join(', ')}) VALUES (${placeholders})`)
      .run(...Object.values(values), now, now);
    const id = Number(result.lastInsertRowid);
    audit(ctx, 'CREATE', `fleet_${model}`, id, null, masterOut(masterById(ctx.db, model, id), model));
    return { id, record: masterOut(masterById(ctx.db, model, id), model) };
  });

  router.put('/api/fleet/masters/:model/:id', async (ctx) => {
    auth.guard(ctx.user, 'fleet.master.manage');
    const model = ctx.params.model;
    const config = MASTERS[model];
    if (!config) throw new HttpError(404, 'Unknown fleet master.');
    const existing = masterById(ctx.db, model, ctx.params.id, ctx.unitIds);
    const b = normalizeMasterBody(ctx.body);
    const values = {};
    for (const field of config.fields) {
      if (b[field] !== undefined) values[field] = b[field];
    }
    if (model === 'vehicles') {
      if (values.seats !== undefined) {
        values.seats = integer(values.seats, 'Seats', { min: 1, max: 100, required: true });
      }
      normalizeVehicleCompliance(values);
    }
    if (model === 'areas' || model === 'mapPoints') {
      for (const key of ['lat', 'lng']) {
        if (values[key] !== undefined) {
          if (values[key] === '' || values[key] === null) values[key] = null;
          else {
            const n = Number(values[key]);
            if (!Number.isFinite(n)) throw badRequest('Latitude and longitude must be numbers.');
            values[key] = round2(n);
          }
        }
      }
    }
    normalizeLinks(values);
    if (config.fields.includes('unit_id') && values.unit_id !== undefined) {
      values.unit_id = selectedUnitId(ctx, values.unit_id);
    }
    if (values.active !== undefined) values.active = Number(values.active) ? 1 : 0;
    for (const key of Object.keys(values)) {
      if (!COLUMN_MAP[key] || !config.fields.includes(key)) delete values[key];
    }
    for (const uniqueField of config.unique || []) {
      if (values[uniqueField] === undefined) continue;
      const existingUnique = ctx.db
        .prepare(`SELECT id FROM ${config.table} WHERE ${uniqueField} = ? COLLATE NOCASE AND deleted_at IS NULL AND id <> ?`)
        .get(String(values[uniqueField]).trim(), existing.id);
      if (existingUnique) throw badRequest(`${config.label} with this ${uniqueField.replace(/_/g, ' ')} already exists.`);
    }
    if (Object.keys(values).length) {
      const assignments = Object.keys(values).map((key) => `${key} = ?`).join(', ');
      ctx.db
        .prepare(`UPDATE ${config.table} SET ${assignments}, updated_at = ? WHERE id = ?`)
        .run(...Object.values(values), nowIso(), existing.id);
    }
    audit(ctx, 'UPDATE', `fleet_${model}`, existing.id, masterOut(existing, model), masterOut(masterById(ctx.db, model, existing.id), model));
    return { ok: true, record: masterOut(masterById(ctx.db, model, existing.id), model) };
  });

  router.delete('/api/fleet/masters/:model/:id', async (ctx) => {
    auth.guard(ctx.user, 'fleet.master.manage');
    const model = ctx.params.model;
    const config = MASTERS[model];
    if (!config) throw new HttpError(404, 'Unknown fleet master.');
    const existing = masterById(ctx.db, model, ctx.params.id, ctx.unitIds);
    const now = nowIso();
    ctx.db
      .prepare(`UPDATE ${config.table} SET deleted_at = ?, deleted_by = ?, active = 0 WHERE id = ?`)
      .run(now, ctx.user.id, existing.id);
    audit(ctx, 'DELETE', `fleet_${model}`, existing.id, masterOut(existing, model), { deletedAt: now });
    return { ok: true };
  });
};
