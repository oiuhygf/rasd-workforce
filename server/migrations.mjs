export function migrateDatabase(db) {
  const column = (table, name, definition) => {
    if (db.prepare(`PRAGMA table_info(${table})`).all().some(item => item.name === name)) return false;
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
    return true;
  };
  db.exec('BEGIN IMMEDIATE');
  try {
    const newCredential = column('users', 'credential_kind', "TEXT NOT NULL DEFAULT 'password'");
    column('users', 'credential_ready', 'INTEGER NOT NULL DEFAULT 1');
    column('users', 'credential_version', 'INTEGER NOT NULL DEFAULT 1');
    column('users', 'failed_attempts', 'INTEGER NOT NULL DEFAULT 0');
    column('users', 'locked_until', 'INTEGER NOT NULL DEFAULT 0');
    column('users', 'deleted_at', 'TEXT');
    column('users', 'allow_daily_overrides', 'INTEGER NOT NULL DEFAULT 1');
    column('workers', 'deleted_at', 'TEXT');
    column('sites', 'deleted_at', 'TEXT');
    column('attendance_entries', 'trade_snapshot', 'TEXT');
    column('attendance_entries', 'base_trade_snapshot', 'TEXT');
    column('attendance_entries', 'base_wage_snapshot', 'INTEGER');
    column('attendance_entries', 'trade_override', 'TEXT');
    column('attendance_entries', 'daily_wage_override', 'INTEGER');
    if (newCredential) db.exec("UPDATE users SET credential_kind='pin',credential_ready=0 WHERE role='supervisor'");
    db.exec(`
      CREATE TABLE IF NOT EXISTS weekly_archives (
        id TEXT PRIMARY KEY, site_id TEXT NOT NULL REFERENCES sites(id), site_name TEXT NOT NULL,
        site_code TEXT NOT NULL, start_date TEXT NOT NULL, end_date TEXT NOT NULL,
        content_hash TEXT NOT NULL, report_json TEXT NOT NULL, source_logs_json TEXT NOT NULL,
        worker_count INTEGER NOT NULL, total_wages REAL NOT NULL, complete INTEGER NOT NULL,
        created_at TEXT NOT NULL, created_by TEXT REFERENCES users(id),
        local_saved_at TEXT, local_device_id TEXT, local_method TEXT, local_files_json TEXT,
        UNIQUE(site_id,start_date,end_date,content_hash)
      );
      CREATE INDEX IF NOT EXISTS idx_archive_period ON weekly_archives(start_date,end_date,site_id);
      CREATE TABLE IF NOT EXISTS archive_log_links (
        archive_id TEXT NOT NULL REFERENCES weekly_archives(id), log_id TEXT NOT NULL,
        revision INTEGER NOT NULL, content_hash TEXT NOT NULL,
        PRIMARY KEY(archive_id,log_id)
      );
      CREATE INDEX IF NOT EXISTS idx_archive_log ON archive_log_links(log_id);
      CREATE TABLE IF NOT EXISTS stored_logs (
        id TEXT PRIMARY KEY, site_id TEXT NOT NULL REFERENCES sites(id), work_date TEXT NOT NULL,
        snapshot_json TEXT NOT NULL, archive_id TEXT NOT NULL REFERENCES weekly_archives(id), stored_at TEXT NOT NULL,
        UNIQUE(site_id,work_date)
      );
      CREATE INDEX IF NOT EXISTS idx_stored_date ON stored_logs(work_date,site_id);
      CREATE TABLE IF NOT EXISTS payroll_payments (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
        transaction_id TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL, receipt_number TEXT UNIQUE,
        site_id TEXT NOT NULL REFERENCES sites(id), site_name TEXT NOT NULL, site_code TEXT NOT NULL,
        period_start TEXT NOT NULL, period_end TEXT NOT NULL, payment_date TEXT NOT NULL,
        method TEXT NOT NULL CHECK(method IN ('cash','bank','wallet')), reference TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
        amount_minor INTEGER NOT NULL CHECK(amount_minor>0), status TEXT NOT NULL DEFAULT 'recorded' CHECK(status IN ('recorded','voided')),
        company_name TEXT NOT NULL, company_logo TEXT NOT NULL DEFAULT '',
        issued_by TEXT NOT NULL REFERENCES users(id), issued_by_name TEXT NOT NULL, created_at TEXT NOT NULL,
        voided_by TEXT REFERENCES users(id), voided_by_name TEXT, voided_at TEXT, void_reason TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_payment_site_date ON payroll_payments(site_id,payment_date);
      CREATE TABLE IF NOT EXISTS payroll_payment_items (
        id TEXT PRIMARY KEY, payment_id TEXT NOT NULL REFERENCES payroll_payments(id), worker_id TEXT NOT NULL REFERENCES workers(id),
        worker_name TEXT NOT NULL, worker_code TEXT NOT NULL, trade TEXT NOT NULL,
        earned_minor INTEGER NOT NULL, prior_paid_minor INTEGER NOT NULL,
        amount_minor INTEGER NOT NULL CHECK(amount_minor>0), remaining_after_minor INTEGER NOT NULL,
        UNIQUE(payment_id,worker_id)
      );
      CREATE TABLE IF NOT EXISTS payroll_payment_allocations (
        id INTEGER PRIMARY KEY AUTOINCREMENT, payment_id TEXT NOT NULL REFERENCES payroll_payments(id),
        item_id TEXT NOT NULL REFERENCES payroll_payment_items(id), log_id TEXT NOT NULL,
        worker_id TEXT NOT NULL REFERENCES workers(id), site_id TEXT NOT NULL REFERENCES sites(id), work_date TEXT NOT NULL,
        source_revision INTEGER NOT NULL, earned_minor INTEGER NOT NULL,
        amount_minor INTEGER NOT NULL CHECK(amount_minor>0)
      );
      CREATE INDEX IF NOT EXISTS idx_pay_alloc_source ON payroll_payment_allocations(log_id,worker_id);
      CREATE INDEX IF NOT EXISTS idx_pay_alloc_period ON payroll_payment_allocations(site_id,work_date,worker_id);
      PRAGMA user_version = 3;
    `);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

export function fillEntrySnapshots(db) {
  db.exec(`UPDATE attendance_entries SET
    base_wage_snapshot=COALESCE(base_wage_snapshot,wage_snapshot),
    trade_snapshot=COALESCE(trade_snapshot,(SELECT trade FROM workers WHERE id=worker_id)),
    base_trade_snapshot=COALESCE(base_trade_snapshot,(SELECT trade FROM workers WHERE id=worker_id))
    WHERE base_wage_snapshot IS NULL OR trade_snapshot IS NULL OR base_trade_snapshot IS NULL`);
}
