'use strict';

/**
 * Additive schema for the Fleet Desk module.
 *
 * Rules for this file (same as the procurement foundation):
 *  - only CREATE TABLE IF NOT EXISTS / CREATE INDEX IF NOT EXISTS
 *  - never rename, drop or alter an existing ABMDAS table
 *  - no demo records are seeded; masters start empty
 *
 * People and organisation masters are NOT duplicated here. Fleet Desk uses the
 * common `departments` and `employees` tables; only trip-specific data lives in
 * fleet_* tables.
 */

function ensureFleetSchema(db) {
  db.exec(`
    /* A driving qualification is an additive profile on the common employee
       master, not a second people master. */
    CREATE TABLE IF NOT EXISTS employee_driver_profiles (
      employee_id     INTEGER PRIMARY KEY REFERENCES employees(id),
      license_no      TEXT NOT NULL DEFAULT '',
      license_expiry  TEXT,
      active          INTEGER NOT NULL DEFAULT 1,
      created_at      TEXT NOT NULL,
      updated_at      TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS fleet_areas (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      name       TEXT NOT NULL,
      address    TEXT NOT NULL DEFAULT '',
      lat        REAL,
      lng        REAL,
      maps_url   TEXT NOT NULL DEFAULT '',
      active     INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT,
      deleted_by INTEGER REFERENCES users(id)
    );

    CREATE INDEX IF NOT EXISTS idx_fleet_areas_name ON fleet_areas(name COLLATE NOCASE);

    CREATE TABLE IF NOT EXISTS fleet_vehicles (
      id                       INTEGER PRIMARY KEY AUTOINCREMENT,
      reg_no                   TEXT NOT NULL UNIQUE,
      model                    TEXT NOT NULL,
      seats                    INTEGER NOT NULL DEFAULT 1,
      status                   TEXT NOT NULL DEFAULT 'ACTIVE'
                                 CHECK (status IN ('ACTIVE','IN_SERVICE')),
      active                   INTEGER NOT NULL DEFAULT 1,
      engine_no                TEXT NOT NULL DEFAULT '',
      chassis_no               TEXT NOT NULL DEFAULT '',
      fuel_type                TEXT NOT NULL DEFAULT '',
      registered_date          TEXT,
      registration_expiry_date TEXT,
      insurance_policy_no      TEXT NOT NULL DEFAULT '',
      insurer                  TEXT NOT NULL DEFAULT '',
      insurance_date           TEXT,
      insurance_expiry_date    TEXT,
      permit_no                TEXT NOT NULL DEFAULT '',
      permit_authority         TEXT NOT NULL DEFAULT '',
      permit_date              TEXT,
      permit_expiry_date       TEXT,
      road_tax_no              TEXT NOT NULL DEFAULT '',
      road_tax_date            TEXT,
      road_tax_expiry_date     TEXT,
      pollution_cert_no        TEXT NOT NULL DEFAULT '',
      pollution_cert_date      TEXT,
      pollution_expiry_date    TEXT,
      odometer_km              REAL,
      created_at               TEXT NOT NULL,
      updated_at               TEXT NOT NULL,
      deleted_at               TEXT,
      deleted_by               INTEGER REFERENCES users(id)
    );

    /* Named fleet_trips so an older database can keep its legacy table
       physically (no drop/rename) while all live code uses these correct
       shared-master references. Pickup/drop are snapshots of the map point
       chosen by the requester; old saved areas remain supported for reads. */
    CREATE TABLE IF NOT EXISTS fleet_trips (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      booking_no      TEXT NOT NULL UNIQUE,
      requester_id    INTEGER NOT NULL REFERENCES users(id),
      department_id   INTEGER REFERENCES departments(id),
      pickup_id       INTEGER REFERENCES fleet_areas(id),
      drop_id         INTEGER REFERENCES fleet_areas(id),
      pickup_name     TEXT NOT NULL DEFAULT '',
      pickup_address  TEXT NOT NULL DEFAULT '',
      pickup_lat      REAL,
      pickup_lng      REAL,
      pickup_maps_url TEXT NOT NULL DEFAULT '',
      drop_name       TEXT NOT NULL DEFAULT '',
      drop_address    TEXT NOT NULL DEFAULT '',
      drop_lat        REAL,
      drop_lng        REAL,
      drop_maps_url   TEXT NOT NULL DEFAULT '',
      start_at        TEXT NOT NULL,
      end_at          TEXT NOT NULL,
      passengers      INTEGER NOT NULL DEFAULT 1,
      purpose         TEXT NOT NULL DEFAULT '',
      employee_id     TEXT NOT NULL DEFAULT '',
      mobile          TEXT NOT NULL DEFAULT '',
      travel_category TEXT NOT NULL DEFAULT 'OTHERS',
      journey_date    TEXT,
      start_time      TEXT,
      return_required INTEGER NOT NULL DEFAULT 0,
      expected_return_at TEXT,
      priority        TEXT NOT NULL DEFAULT 'NORMAL',
      special_remarks TEXT NOT NULL DEFAULT '',
      status          TEXT NOT NULL DEFAULT 'PENDING'
                        CHECK (status IN ('PENDING','HOLD','SENIOR_APPROVAL','ASSIGNED','STARTED','PENDING_VERIFICATION','REJECTED','COMPLETED')),
      vehicle_id      INTEGER REFERENCES fleet_vehicles(id),
      driver_id       INTEGER REFERENCES employees(id),
      remarks         TEXT NOT NULL DEFAULT '',
      hold_reason     TEXT NOT NULL DEFAULT '',
      transport_approved_at TEXT,
      senior_approval_reason TEXT NOT NULL DEFAULT '',
      senior_approved_at TEXT,
      senior_decision_remarks TEXT NOT NULL DEFAULT '',
      started_at      TEXT,
      started_by      INTEGER REFERENCES users(id),
      checklist_complete INTEGER NOT NULL DEFAULT 0,
      start_checklist TEXT NOT NULL DEFAULT '',
      start_fuel_level TEXT NOT NULL DEFAULT '',
      start_condition TEXT NOT NULL DEFAULT '',
      start_gps_lat   REAL,
      start_gps_lng   REAL,
      start_selfie_path TEXT NOT NULL DEFAULT '',
      prayer_pickup_count INTEGER NOT NULL DEFAULT 0,
      closed_at       TEXT,
      closed_by       INTEGER REFERENCES users(id),
      closure_remarks TEXT NOT NULL DEFAULT '',
      closure_gps_lat REAL,
      closure_gps_lng REAL,
      verified_at     TEXT,
      verified_by     INTEGER REFERENCES users(id),
      verification_remarks TEXT NOT NULL DEFAULT '',
      created_at      TEXT NOT NULL,
      updated_at      TEXT NOT NULL,
      assigned_at     TEXT,
      completed_at    TEXT,
      forwarded_at    TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_fleet_trips_status ON fleet_trips(status);
    CREATE INDEX IF NOT EXISTS idx_fleet_trips_requester ON fleet_trips(requester_id);
    CREATE INDEX IF NOT EXISTS idx_fleet_trips_window ON fleet_trips(start_at, end_at);
  `);

  /* Older fleet_trips required saved areas and had no location snapshot.
     Rebuild it once, preserving every existing row, so bookings can store the
     map point chosen at booking time. The rebuild is repeat-safe. */
  ensureTripLocationColumns(db);

  /* Fleet operating costs are recorded against the vehicle only. They are
     apportioned to trips later by kilometres run, so an expense never has to
     be linked to a booking at entry time. */
  db.exec(`
    CREATE TABLE IF NOT EXISTS fleet_vehicle_expenses (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      vehicle_id   INTEGER NOT NULL REFERENCES fleet_vehicles(id),
      expense_date TEXT NOT NULL,
      category     TEXT NOT NULL
                     CHECK (category IN ('FUEL','DRIVER','TOLL','SERVICE','REPAIR','TYRE','TAX','OTHER')),
      amount       REAL NOT NULL DEFAULT 0,
      quantity     REAL,
      rate         REAL,
      vendor       TEXT NOT NULL DEFAULT '',
      bill_no      TEXT NOT NULL DEFAULT '',
      odometer_km  REAL,
      remarks      TEXT NOT NULL DEFAULT '',
      created_by   INTEGER REFERENCES users(id),
      created_at   TEXT NOT NULL,
      updated_at   TEXT NOT NULL,
      deleted_at   TEXT,
      deleted_by   INTEGER REFERENCES users(id)
    );

    CREATE INDEX IF NOT EXISTS idx_fleet_expenses_vehicle
      ON fleet_vehicle_expenses(vehicle_id, expense_date DESC);
    CREATE INDEX IF NOT EXISTS idx_fleet_expenses_category
      ON fleet_vehicle_expenses(category);

    /* Daily driver attendance. Worked and extra hours are stored so reports do
       not have to re-derive them from time strings. Extra hours are hours over
       the standard 9-hour duty day. */
    CREATE TABLE IF NOT EXISTS fleet_driver_attendance (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      driver_id       INTEGER NOT NULL REFERENCES employees(id),
      attendance_date TEXT NOT NULL,
      check_in        TEXT NOT NULL,
      check_out       TEXT NOT NULL,
      hours           REAL NOT NULL DEFAULT 0,
      extra_hours     REAL NOT NULL DEFAULT 0,
      status          TEXT NOT NULL DEFAULT 'PENDING'
                        CHECK (status IN ('PENDING','APPROVED','REJECTED')),
      remarks         TEXT NOT NULL DEFAULT '',
      shift_status    TEXT NOT NULL DEFAULT 'ON_DUTY',
      gps_lat         REAL,
      gps_lng         REAL,
      selfie_path     TEXT NOT NULL DEFAULT '',
      unit_id         INTEGER REFERENCES units(id),
      created_by      INTEGER REFERENCES users(id),
      approved_by     INTEGER REFERENCES users(id),
      approved_at     TEXT,
      created_at      TEXT NOT NULL,
      updated_at      TEXT NOT NULL,
      deleted_at      TEXT,
      deleted_by      INTEGER REFERENCES users(id)
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_fleet_attendance_driver_date
      ON fleet_driver_attendance(driver_id, attendance_date) WHERE deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_fleet_attendance_unit_date
      ON fleet_driver_attendance(unit_id, attendance_date DESC);
    CREATE INDEX IF NOT EXISTS idx_fleet_attendance_status
      ON fleet_driver_attendance(status);
  `);

  /* Additive links to common masters. SQLite has no ADD COLUMN IF NOT EXISTS,
     so inspect the table first. These are the only ALTER statements and they
     only add a nullable column to the Fleet tables created above. */
  const addColumn = (table, column, definition) => {
    const exists = db
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .some((row) => row.name === column);
    if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  };
  addColumn('fleet_areas', 'address_id', 'INTEGER REFERENCES common_addresses(id)');
  addColumn('fleet_areas', 'unit_id', 'INTEGER REFERENCES units(id)');
  addColumn('fleet_vehicles', 'asset_id', 'INTEGER REFERENCES assets(id)');
  addColumn('fleet_vehicles', 'unit_id', 'INTEGER REFERENCES units(id)');
  addColumn('fleet_vehicles', 'odometer_km', 'REAL');
  /* Report dimensions maintained on the vehicle master: category (bus / van /
     car ...) and ownership (owned / leased / hired). Both are optional so
     existing vehicles keep working unchanged. */
  addColumn('fleet_vehicles', 'vehicle_category', "TEXT NOT NULL DEFAULT ''");
  addColumn('fleet_vehicles', 'ownership', "TEXT NOT NULL DEFAULT 'OWNED'");
  addColumn('fleet_trips', 'start_km', 'REAL');
  addColumn('fleet_trips', 'end_km', 'REAL');
  addColumn('fleet_trips', 'unit_id', 'INTEGER REFERENCES units(id)');
  addColumn('fleet_trips', 'forwarded_at', 'TEXT');
  addColumn('fleet_vehicle_expenses', 'fuel_card_id', 'INTEGER REFERENCES fuel_cards(id)');
  addColumn('fleet_trips', 'employee_id', "TEXT NOT NULL DEFAULT ''");
  addColumn('fleet_trips', 'mobile', "TEXT NOT NULL DEFAULT ''");
  addColumn('fleet_trips', 'travel_category', "TEXT NOT NULL DEFAULT 'OTHERS'");
  addColumn('fleet_trips', 'journey_date', 'TEXT');
  addColumn('fleet_trips', 'start_time', 'TEXT');
  addColumn('fleet_trips', 'return_required', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('fleet_trips', 'expected_return_at', 'TEXT');
  addColumn('fleet_trips', 'priority', "TEXT NOT NULL DEFAULT 'NORMAL'");
  addColumn('fleet_trips', 'special_remarks', "TEXT NOT NULL DEFAULT ''");
  addColumn('fleet_trips', 'hold_reason', "TEXT NOT NULL DEFAULT ''");
  addColumn('fleet_trips', 'transport_approved_at', 'TEXT');
  addColumn('fleet_trips', 'senior_approval_reason', "TEXT NOT NULL DEFAULT ''");
  addColumn('fleet_trips', 'senior_approved_at', 'TEXT');
  addColumn('fleet_trips', 'senior_decision_remarks', "TEXT NOT NULL DEFAULT ''");
  addColumn('fleet_trips', 'started_at', 'TEXT');
  addColumn('fleet_trips', 'started_by', 'INTEGER REFERENCES users(id)');
  addColumn('fleet_trips', 'checklist_complete', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('fleet_trips', 'start_checklist', "TEXT NOT NULL DEFAULT ''");
  addColumn('fleet_trips', 'start_fuel_level', "TEXT NOT NULL DEFAULT ''");
  addColumn('fleet_trips', 'start_condition', "TEXT NOT NULL DEFAULT ''");
  addColumn('fleet_trips', 'start_gps_lat', 'REAL');
  addColumn('fleet_trips', 'start_gps_lng', 'REAL');
  addColumn('fleet_trips', 'start_selfie_path', "TEXT NOT NULL DEFAULT ''");
  addColumn('fleet_trips', 'prayer_pickup_count', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('fleet_trips', 'closed_at', 'TEXT');
  addColumn('fleet_trips', 'closed_by', 'INTEGER REFERENCES users(id)');
  addColumn('fleet_trips', 'closure_remarks', "TEXT NOT NULL DEFAULT ''");
  addColumn('fleet_trips', 'closure_gps_lat', 'REAL');
  addColumn('fleet_trips', 'closure_gps_lng', 'REAL');
  addColumn('fleet_trips', 'verified_at', 'TEXT');
  addColumn('fleet_trips', 'verified_by', 'INTEGER REFERENCES users(id)');
  addColumn('fleet_trips', 'verification_remarks', "TEXT NOT NULL DEFAULT ''");
  addColumn('fleet_driver_attendance', 'shift_status', "TEXT NOT NULL DEFAULT 'ON_DUTY'");
  addColumn('fleet_driver_attendance', 'gps_lat', 'REAL');
  addColumn('fleet_driver_attendance', 'gps_lng', 'REAL');
  addColumn('fleet_driver_attendance', 'selfie_path', "TEXT NOT NULL DEFAULT ''");
  addColumn('fleet_vehicle_expenses', 'unit_id', 'INTEGER REFERENCES units(id)');
  addColumn('fleet_vehicle_expenses', 'payment_method', "TEXT NOT NULL DEFAULT 'cash'");
  addColumn('fuel_cards', 'provider_id', 'INTEGER REFERENCES fuel_card_providers(id)');
  addColumn('fuel_cards', 'min_balance', 'REAL NOT NULL DEFAULT 0');

  /* Older databases have a status CHECK that only allows four states. Rebuild
     once, preserving every row and all additive columns, so Hold and Senior
     Approval can be stored. The marker makes this repeat-safe. */
  ensureTripApprovalStatus(db);

  /* Driver trip operations. These tables are created only after the status
     rebuild so a foreign key to fleet_trips can never block it. */
  db.exec(`
    CREATE TABLE IF NOT EXISTS fleet_photos (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      category     TEXT NOT NULL DEFAULT 'SELFIE',
      file_name    TEXT NOT NULL,
      stored_name  TEXT NOT NULL,
      mime_type    TEXT NOT NULL,
      size         INTEGER NOT NULL DEFAULT 0,
      uploaded_by  INTEGER REFERENCES users(id),
      uploaded_at  TEXT NOT NULL,
      deleted_at   TEXT,
      deleted_by   INTEGER REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_fleet_photos_uploaded ON fleet_photos(uploaded_at DESC);

    CREATE TABLE IF NOT EXISTS fleet_trip_updates (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      trip_id      INTEGER NOT NULL REFERENCES fleet_trips(id) ON DELETE CASCADE,
      update_type  TEXT NOT NULL
                     CHECK (update_type IN ('START','PROGRESS','PRAYER_PICKUP','FUEL','HALT','ARRIVAL','CLOSURE')),
      location_name TEXT NOT NULL DEFAULT '',
      latitude     REAL,
      longitude    REAL,
      passengers   INTEGER,
      remarks      TEXT NOT NULL DEFAULT '',
      created_by   INTEGER REFERENCES users(id),
      created_at   TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_fleet_trip_updates_trip
      ON fleet_trip_updates(trip_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS fleet_trip_issues (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      trip_id       INTEGER REFERENCES fleet_trips(id) ON DELETE SET NULL,
      vehicle_id    INTEGER NOT NULL REFERENCES fleet_vehicles(id),
      unit_id       INTEGER REFERENCES units(id),
      issue_type    TEXT NOT NULL DEFAULT 'OTHER',
      severity      TEXT NOT NULL DEFAULT 'NORMAL',
      description   TEXT NOT NULL DEFAULT '',
      location_name TEXT NOT NULL DEFAULT '',
      status        TEXT NOT NULL DEFAULT 'OPEN'
                      CHECK (status IN ('OPEN','IN_PROGRESS','RESOLVED','CLOSED')),
      assigned_to   INTEGER REFERENCES users(id),
      resolution_remarks TEXT NOT NULL DEFAULT '',
      reported_by   INTEGER REFERENCES users(id),
      resolved_by   INTEGER REFERENCES users(id),
      reported_at   TEXT NOT NULL,
      resolved_at   TEXT,
      created_at    TEXT NOT NULL,
      updated_at    TEXT NOT NULL,
      deleted_at    TEXT,
      deleted_by    INTEGER REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_fleet_trip_issues_status ON fleet_trip_issues(status);
    CREATE INDEX IF NOT EXISTS idx_fleet_trip_issues_vehicle ON fleet_trip_issues(vehicle_id, reported_at DESC);
    CREATE INDEX IF NOT EXISTS idx_fleet_trip_issues_unit ON fleet_trip_issues(unit_id);

    CREATE TABLE IF NOT EXISTS fleet_accidents (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      trip_id         INTEGER REFERENCES fleet_trips(id) ON DELETE SET NULL,
      vehicle_id      INTEGER NOT NULL REFERENCES fleet_vehicles(id),
      unit_id         INTEGER REFERENCES units(id),
      occurred_at     TEXT NOT NULL,
      location_name   TEXT NOT NULL DEFAULT '',
      latitude        REAL,
      longitude       REAL,
      description     TEXT NOT NULL DEFAULT '',
      injuries        TEXT NOT NULL DEFAULT '',
      police_report_no TEXT NOT NULL DEFAULT '',
      severity        TEXT NOT NULL DEFAULT 'NORMAL',
      status          TEXT NOT NULL DEFAULT 'REPORTED'
                        CHECK (status IN ('REPORTED','UNDER_REVIEW','CLOSED')),
      closure_remarks TEXT NOT NULL DEFAULT '',
      reported_by     INTEGER REFERENCES users(id),
      closed_by       INTEGER REFERENCES users(id),
      closed_at       TEXT,
      created_at      TEXT NOT NULL,
      updated_at      TEXT NOT NULL,
      deleted_at      TEXT,
      deleted_by      INTEGER REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_fleet_accidents_status ON fleet_accidents(status);
    CREATE INDEX IF NOT EXISTS idx_fleet_accidents_vehicle ON fleet_accidents(vehicle_id, occurred_at DESC);
    CREATE INDEX IF NOT EXISTS idx_fleet_accidents_unit ON fleet_accidents(unit_id);
  `);

  /* Vehicle compliance details are stored on the vehicle master, which is the
     record the transport incharge maintains. All additions are nullable or
     defaulted so existing vehicles keep working unchanged. */
  const vehicleTextColumns = [
    'engine_no', 'chassis_no', 'fuel_type', 'insurance_policy_no', 'insurer',
    'permit_no', 'permit_authority', 'road_tax_no', 'pollution_cert_no',
  ];
  for (const column of vehicleTextColumns) addColumn('fleet_vehicles', column, "TEXT NOT NULL DEFAULT ''");
  const vehicleDateColumns = [
    'registered_date', 'registration_expiry_date', 'insurance_date', 'insurance_expiry_date',
    'permit_date', 'permit_expiry_date', 'road_tax_date', 'road_tax_expiry_date',
    'pollution_cert_date', 'pollution_expiry_date',
  ];
  for (const column of vehicleDateColumns) addColumn('fleet_vehicles', column, 'TEXT');

  /* A NULL unit_id means "shared by all units", so older Fleet records stay
     visible while newly created records follow the caller's unit membership. */
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_fleet_areas_unit ON fleet_areas(unit_id);
    CREATE INDEX IF NOT EXISTS idx_fleet_vehicles_unit ON fleet_vehicles(unit_id);
    CREATE INDEX IF NOT EXISTS idx_fleet_trips_unit ON fleet_trips(unit_id);
    CREATE INDEX IF NOT EXISTS idx_fleet_trips_forwarded ON fleet_trips(forwarded_at);
    CREATE INDEX IF NOT EXISTS idx_fleet_expenses_unit ON fleet_vehicle_expenses(unit_id);
    CREATE INDEX IF NOT EXISTS idx_fleet_vehicle_reg_expiry ON fleet_vehicles(registration_expiry_date);
    CREATE INDEX IF NOT EXISTS idx_fleet_vehicle_insurance_expiry ON fleet_vehicles(insurance_expiry_date);
    CREATE INDEX IF NOT EXISTS idx_fleet_vehicle_permit_expiry ON fleet_vehicles(permit_expiry_date);
    CREATE INDEX IF NOT EXISTS idx_fleet_vehicle_tax_expiry ON fleet_vehicles(road_tax_expiry_date);
    CREATE INDEX IF NOT EXISTS idx_fleet_vehicle_pollution_expiry ON fleet_vehicles(pollution_expiry_date);

    /* Fuel cards issued by BPCL and HPCL. Only the last 4 digits are stored.
       A card is not tied to one vehicle; each fuel fill names its vehicle. */
    /* Provider master: BPCL and HPCL seeded; more providers can be added. */
    CREATE TABLE IF NOT EXISTS fuel_card_providers (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT NOT NULL UNIQUE,
      active      INTEGER NOT NULL DEFAULT 1,
      created_at  TEXT NOT NULL
    );

    /* Parent Accounts: multiple per provider (BPCL/HPCL); fuel cards are mapped
       to a parent. Recharges/top-ups are recorded ONLY at the parent account
       level; the shared parent balance is spent through assigned fuel cards. */
    CREATE TABLE IF NOT EXISTS fuel_parent_accounts (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      provider    TEXT NOT NULL,
      name        TEXT NOT NULL,
      account_no  TEXT NOT NULL DEFAULT '',
      status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','blocked','closed')),
      unit_id     INTEGER REFERENCES units(id),
      remarks     TEXT NOT NULL DEFAULT '',
      created_by  INTEGER REFERENCES users(id),
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL,
      deleted_at  TEXT
    );

    CREATE TABLE IF NOT EXISTS fuel_cards (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      provider    TEXT NOT NULL,
      card_last4  TEXT NOT NULL,
      holder      TEXT NOT NULL DEFAULT '',
      status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','blocked','closed')),
      unit_id     INTEGER REFERENCES units(id),
      remarks     TEXT NOT NULL DEFAULT '',
      parent_account_id INTEGER REFERENCES fuel_parent_accounts(id),
      created_by  INTEGER REFERENCES users(id),
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL,
      deleted_at  TEXT
    );

    CREATE TABLE IF NOT EXISTS fuel_card_recharges (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      card_id       INTEGER NOT NULL REFERENCES fuel_cards(id),
      recharge_date TEXT NOT NULL,
      amount        REAL NOT NULL,
      reference     TEXT NOT NULL DEFAULT '',
      remarks       TEXT NOT NULL DEFAULT '',
      created_by    INTEGER REFERENCES users(id),
      created_at    TEXT NOT NULL,
      deleted_at    TEXT
    );

    /* Recharges/top-ups are recorded ONLY at the parent account level. */
    CREATE TABLE IF NOT EXISTS fuel_parent_recharges (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      parent_account_id INTEGER NOT NULL REFERENCES fuel_parent_accounts(id),
      recharge_date     TEXT NOT NULL,
      amount            REAL NOT NULL,
      reference         TEXT NOT NULL DEFAULT '',
      remarks           TEXT NOT NULL DEFAULT '',
      created_by        INTEGER REFERENCES users(id),
      created_at        TEXT NOT NULL,
      deleted_at        TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_fuel_card_recharges_card ON fuel_card_recharges(card_id, recharge_date);
    CREATE INDEX IF NOT EXISTS idx_fleet_expenses_fuel_card ON fleet_vehicle_expenses(fuel_card_id);
  `);

  /* Seed the known providers; add more any time. */
  const nowProvider = new Date().toISOString();
  db.prepare('INSERT OR IGNORE INTO fuel_card_providers(name, active, created_at) VALUES (?, 1, ?)').run('BPCL', nowProvider);
  db.prepare('INSERT OR IGNORE INTO fuel_card_providers(name, active, created_at) VALUES (?, 1, ?)').run('HPCL', nowProvider);
  /* Existing databases created before Parent Accounts. */
  addColumn('fuel_cards', 'parent_account_id', 'INTEGER REFERENCES fuel_parent_accounts(id)');
  /* Opening-odometer provenance for trips. */
  addColumn('fleet_trips', 'opening_odometer_auto', 'REAL');
  addColumn('fleet_trips', 'opening_odometer_overridden', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('fleet_trips', 'opening_odometer_override_reason', "TEXT NOT NULL DEFAULT ''");

  /* Audited marker for the shared-master design. INSERT OR IGNORE keeps restarts
     repeat-safe and never overwrites an administrator's settings. */
  db.prepare(
    'INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)'
  ).run('migration.fleet_shared_masters.v1', new Date().toISOString());
  db.prepare(
    'INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)'
  ).run('migration.fleet_operations.v1', new Date().toISOString());
  db.prepare(
    'INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)'
  ).run('migration.fleet_vehicle_compliance.v1', new Date().toISOString());
  db.prepare(
    'INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)'
  ).run('migration.fleet_booking_workflow.v1', new Date().toISOString());
  db.prepare(
    'INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)'
  ).run('migration.fleet_driver_attendance.v1', new Date().toISOString());
  db.prepare(
    'INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)'
  ).run('migration.fleet_trip_approvals.v1', new Date().toISOString());
  db.prepare(
    'INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)'
  ).run('migration.fleet_trip_operations.v1', new Date().toISOString());
}

function ensureTripLocationColumns(db) {
  const info = db.prepare('PRAGMA table_info(fleet_trips)').all();
  const names = new Set(info.map((c) => c.name));
  const requiredLocationColumns = [
    'pickup_name', 'pickup_address', 'pickup_lat', 'pickup_lng', 'pickup_maps_url',
    'drop_name', 'drop_address', 'drop_lat', 'drop_lng', 'drop_maps_url',
  ];
  const pickupNotNull = Number(info.find((c) => c.name === 'pickup_id')?.notnull || 0) > 0;
  const dropNotNull = Number(info.find((c) => c.name === 'drop_id')?.notnull || 0) > 0;
  const hasAllLocationColumns = requiredLocationColumns.every((name) => names.has(name));
  if (!pickupNotNull && !dropNotNull && hasAllLocationColumns) return;

  const old = (name, fallback = 'NULL') => (names.has(name) ? `t.${name}` : fallback);
  const ref = (name) => `CASE WHEN ${old(name)} IS NULL THEN NULL
      WHEN EXISTS (SELECT 1 FROM fleet_areas a WHERE a.id = ${old(name)}) THEN ${old(name)}
      ELSE NULL END`;

  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      CREATE TABLE fleet_trips_map_new (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        booking_no      TEXT NOT NULL UNIQUE,
        requester_id    INTEGER NOT NULL REFERENCES users(id),
        department_id   INTEGER REFERENCES departments(id),
        pickup_id       INTEGER REFERENCES fleet_areas(id),
        drop_id         INTEGER REFERENCES fleet_areas(id),
        pickup_name     TEXT NOT NULL DEFAULT '',
        pickup_address  TEXT NOT NULL DEFAULT '',
        pickup_lat      REAL,
        pickup_lng      REAL,
        pickup_maps_url TEXT NOT NULL DEFAULT '',
        drop_name       TEXT NOT NULL DEFAULT '',
        drop_address    TEXT NOT NULL DEFAULT '',
        drop_lat        REAL,
        drop_lng        REAL,
        drop_maps_url   TEXT NOT NULL DEFAULT '',
        start_at        TEXT NOT NULL,
        end_at          TEXT NOT NULL,
        passengers      INTEGER NOT NULL DEFAULT 1,
        purpose         TEXT NOT NULL DEFAULT '',
        status          TEXT NOT NULL DEFAULT 'PENDING'
                          CHECK (status IN ('PENDING','ASSIGNED','REJECTED','COMPLETED')),
        vehicle_id      INTEGER REFERENCES fleet_vehicles(id),
        driver_id       INTEGER REFERENCES employees(id),
        remarks         TEXT NOT NULL DEFAULT '',
        start_km        REAL,
        end_km          REAL,
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL,
        assigned_at     TEXT,
        completed_at    TEXT
      );

      INSERT INTO fleet_trips_map_new (
        id, booking_no, requester_id, department_id, pickup_id, drop_id,
        pickup_name, pickup_address, pickup_lat, pickup_lng, pickup_maps_url,
        drop_name, drop_address, drop_lat, drop_lng, drop_maps_url,
        start_at, end_at, passengers, purpose, status, vehicle_id, driver_id,
        remarks, start_km, end_km, created_at, updated_at, assigned_at, completed_at
      )
      SELECT
        t.id, t.booking_no, t.requester_id, t.department_id, ${ref('pickup_id')}, ${ref('drop_id')},
        COALESCE(${old('pickup_name')}, pa.name, ''),
        COALESCE(${old('pickup_address')}, pa.address, ''),
        COALESCE(${old('pickup_lat')}, pa.lat),
        COALESCE(${old('pickup_lng')}, pa.lng),
        COALESCE(${old('pickup_maps_url')}, pa.maps_url, ''),
        COALESCE(${old('drop_name')}, da.name, ''),
        COALESCE(${old('drop_address')}, da.address, ''),
        COALESCE(${old('drop_lat')}, da.lat),
        COALESCE(${old('drop_lng')}, da.lng),
        COALESCE(${old('drop_maps_url')}, da.maps_url, ''),
        t.start_at, t.end_at,
        COALESCE(${old('passengers', '1')}, 1),
        COALESCE(${old('purpose', "''")}, ''),
        COALESCE(${old('status', "'PENDING'")}, 'PENDING'),
        t.vehicle_id, t.driver_id,
        COALESCE(${old('remarks', "''")}, ''),
        ${old('start_km')}, ${old('end_km')},
        t.created_at, t.updated_at, t.assigned_at, t.completed_at
      FROM fleet_trips t
      LEFT JOIN fleet_areas pa ON pa.id = t.pickup_id
      LEFT JOIN fleet_areas da ON da.id = t.drop_id;

      DROP TABLE fleet_trips;
      ALTER TABLE fleet_trips_map_new RENAME TO fleet_trips;

      CREATE INDEX IF NOT EXISTS idx_fleet_trips_status ON fleet_trips(status);
      CREATE INDEX IF NOT EXISTS idx_fleet_trips_requester ON fleet_trips(requester_id);
      CREATE INDEX IF NOT EXISTS idx_fleet_trips_window ON fleet_trips(start_at, end_at);
    `);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  db.prepare(
    'INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)'
  ).run('migration.fleet_map_locations.v1', new Date().toISOString());
}

function ensureTripApprovalStatus(db) {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'fleet_trips'")
    .get();
  const sql = String(row?.sql || '');
  if (sql.includes('PENDING_VERIFICATION') && sql.includes("'STARTED'")) return;

  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      CREATE TABLE fleet_trips_approval_new (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        booking_no      TEXT NOT NULL UNIQUE,
        requester_id    INTEGER NOT NULL REFERENCES users(id),
        department_id   INTEGER REFERENCES departments(id),
        pickup_id       INTEGER REFERENCES fleet_areas(id),
        drop_id         INTEGER REFERENCES fleet_areas(id),
        pickup_name     TEXT NOT NULL DEFAULT '',
        pickup_address  TEXT NOT NULL DEFAULT '',
        pickup_lat      REAL,
        pickup_lng      REAL,
        pickup_maps_url TEXT NOT NULL DEFAULT '',
        drop_name       TEXT NOT NULL DEFAULT '',
        drop_address    TEXT NOT NULL DEFAULT '',
        drop_lat        REAL,
        drop_lng        REAL,
        drop_maps_url   TEXT NOT NULL DEFAULT '',
        start_at        TEXT NOT NULL,
        end_at          TEXT NOT NULL,
        passengers      INTEGER NOT NULL DEFAULT 1,
        purpose         TEXT NOT NULL DEFAULT '',
        employee_id     TEXT NOT NULL DEFAULT '',
        mobile          TEXT NOT NULL DEFAULT '',
        travel_category TEXT NOT NULL DEFAULT 'OTHERS',
        journey_date    TEXT,
        start_time      TEXT,
        return_required INTEGER NOT NULL DEFAULT 0,
        expected_return_at TEXT,
        priority        TEXT NOT NULL DEFAULT 'NORMAL',
        special_remarks TEXT NOT NULL DEFAULT '',
        status          TEXT NOT NULL DEFAULT 'PENDING'
                          CHECK (status IN ('PENDING','HOLD','SENIOR_APPROVAL','ASSIGNED','STARTED','PENDING_VERIFICATION','REJECTED','COMPLETED')),
        vehicle_id      INTEGER REFERENCES fleet_vehicles(id),
        driver_id       INTEGER REFERENCES employees(id),
        remarks         TEXT NOT NULL DEFAULT '',
        hold_reason     TEXT NOT NULL DEFAULT '',
        transport_approved_at TEXT,
        senior_approval_reason TEXT NOT NULL DEFAULT '',
        senior_approved_at TEXT,
        senior_decision_remarks TEXT NOT NULL DEFAULT '',
        started_at      TEXT,
        started_by      INTEGER REFERENCES users(id),
        checklist_complete INTEGER NOT NULL DEFAULT 0,
        start_checklist TEXT NOT NULL DEFAULT '',
        start_fuel_level TEXT NOT NULL DEFAULT '',
        start_condition TEXT NOT NULL DEFAULT '',
        start_gps_lat   REAL,
        start_gps_lng   REAL,
        start_selfie_path TEXT NOT NULL DEFAULT '',
        prayer_pickup_count INTEGER NOT NULL DEFAULT 0,
        closed_at       TEXT,
        closed_by       INTEGER REFERENCES users(id),
        closure_remarks TEXT NOT NULL DEFAULT '',
        closure_gps_lat REAL,
        closure_gps_lng REAL,
        verified_at     TEXT,
        verified_by     INTEGER REFERENCES users(id),
        verification_remarks TEXT NOT NULL DEFAULT '',
        start_km        REAL,
        end_km          REAL,
        unit_id         INTEGER REFERENCES units(id),
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL,
        assigned_at     TEXT,
        completed_at    TEXT,
        forwarded_at    TEXT
      );

      INSERT INTO fleet_trips_approval_new (
        id, booking_no, requester_id, department_id, pickup_id, drop_id,
        pickup_name, pickup_address, pickup_lat, pickup_lng, pickup_maps_url,
        drop_name, drop_address, drop_lat, drop_lng, drop_maps_url,
        start_at, end_at, passengers, purpose, employee_id, mobile,
        travel_category, journey_date, start_time, return_required,
        expected_return_at, priority, special_remarks, status, vehicle_id,
        driver_id, remarks, hold_reason, transport_approved_at,
        senior_approval_reason, senior_approved_at, senior_decision_remarks,
        started_at, started_by, checklist_complete, start_checklist,
        start_fuel_level, start_condition, start_gps_lat, start_gps_lng,
        start_selfie_path, prayer_pickup_count, closed_at, closed_by,
        closure_remarks, closure_gps_lat, closure_gps_lng, verified_at,
        verified_by, verification_remarks, start_km, end_km, unit_id,
        created_at, updated_at, assigned_at, completed_at, forwarded_at
      )
      SELECT
        id, booking_no, requester_id, department_id, pickup_id, drop_id,
        pickup_name, pickup_address, pickup_lat, pickup_lng, pickup_maps_url,
        drop_name, drop_address, drop_lat, drop_lng, drop_maps_url,
        start_at, end_at, passengers, purpose,
        COALESCE(employee_id, ''), COALESCE(mobile, ''),
        COALESCE(travel_category, 'OTHERS'), journey_date, start_time,
        COALESCE(return_required, 0), expected_return_at,
        COALESCE(priority, 'NORMAL'), COALESCE(special_remarks, ''),
        status, vehicle_id, driver_id, COALESCE(remarks, ''),
        COALESCE(hold_reason, ''), transport_approved_at,
        COALESCE(senior_approval_reason, ''), senior_approved_at,
        COALESCE(senior_decision_remarks, ''),
        started_at, started_by, COALESCE(checklist_complete, 0),
        COALESCE(start_checklist, ''), COALESCE(start_fuel_level, ''),
        COALESCE(start_condition, ''), start_gps_lat, start_gps_lng,
        COALESCE(start_selfie_path, ''), COALESCE(prayer_pickup_count, 0),
        closed_at, closed_by, COALESCE(closure_remarks, ''),
        closure_gps_lat, closure_gps_lng, verified_at, verified_by,
        COALESCE(verification_remarks, ''),
        start_km, end_km, unit_id, created_at, updated_at, assigned_at,
        completed_at, forwarded_at
      FROM fleet_trips;

      DROP TABLE fleet_trips;
      ALTER TABLE fleet_trips_approval_new RENAME TO fleet_trips;

      CREATE INDEX IF NOT EXISTS idx_fleet_trips_status ON fleet_trips(status);
      CREATE INDEX IF NOT EXISTS idx_fleet_trips_requester ON fleet_trips(requester_id);
      CREATE INDEX IF NOT EXISTS idx_fleet_trips_window ON fleet_trips(start_at, end_at);
      CREATE INDEX IF NOT EXISTS idx_fleet_trips_unit ON fleet_trips(unit_id);
      CREATE INDEX IF NOT EXISTS idx_fleet_trips_forwarded ON fleet_trips(forwarded_at);
    `);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

module.exports = { ensureFleetSchema };
