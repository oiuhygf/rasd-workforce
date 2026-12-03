import { DatabaseSync } from 'node:sqlite';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { isoDate, shiftDate, weekStart } from './domain.mjs';
import { migrateDatabase } from './migrations.mjs';
import { releaseEdition } from './release-edition.mjs';

process.env.TZ ||= 'Asia/Baghdad';
export const demoMode = process.env.DEMO_MODE === 'true' || (releaseEdition === 'demo' && process.env.DEMO_MODE !== 'false');

export function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(password, salt, 64).toString('hex')}`;
}

export function verifyPassword(password, stored) {
  try {
    const [salt, value] = stored.split(':');
    const expected = Buffer.from(value, 'hex');
    const actual = scryptSync(password, salt, 64);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch { return false; }
}

export function openDatabase(path = process.env.DATABASE_PATH || resolve(`data/${releaseEdition === 'demo' ? 'demo' : releaseEdition === 'production-empty' ? 'production' : 'workforce'}.sqlite`)) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  if (path !== ':memory:') chmodSync(path, 0o600);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
      name TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('admin','supervisor')), active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS workers (
      id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, trade TEXT NOT NULL,
      daily_wage INTEGER NOT NULL CHECK(daily_wage > 0), active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS sites (
      id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, location TEXT NOT NULL,
      supervisor_id TEXT REFERENCES users(id), active INTEGER NOT NULL DEFAULT 1, color TEXT NOT NULL DEFAULT '#159777'
    );
    CREATE TABLE IF NOT EXISTS daily_logs (
      id TEXT PRIMARY KEY, site_id TEXT NOT NULL REFERENCES sites(id), work_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
      revision INTEGER NOT NULL DEFAULT 1, submitted_by TEXT NOT NULL REFERENCES users(id),
      submitted_at TEXT NOT NULL DEFAULT (datetime('now')), approved_by TEXT REFERENCES users(id), approved_at TEXT, note TEXT NOT NULL DEFAULT '',
      UNIQUE(site_id, work_date)
    );
    CREATE TABLE IF NOT EXISTS attendance_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT, log_id TEXT NOT NULL REFERENCES daily_logs(id) ON DELETE CASCADE,
      worker_id TEXT NOT NULL REFERENCES workers(id), hours REAL NOT NULL CHECK(hours > 0 AND hours <= 24),
      wage_snapshot INTEGER NOT NULL CHECK(wage_snapshot > 0), UNIQUE(log_id, worker_id)
    );
    CREATE INDEX IF NOT EXISTS idx_log_date ON daily_logs(work_date, site_id);
    CREATE INDEX IF NOT EXISTS idx_entries_worker ON attendance_entries(worker_id, log_id);
    CREATE TABLE IF NOT EXISTS transactions (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), fingerprint TEXT NOT NULL,
      response TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);
    CREATE TABLE IF NOT EXISTS audit_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL REFERENCES users(id),
      action TEXT NOT NULL, target_id TEXT, detail TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    PRAGMA user_version = 1;
  `);
  migrateDatabase(db);
  return db;
}

export function seedDatabase(db, demo = demoMode) {
  if (db.prepare('SELECT COUNT(*) AS count FROM users').get().count > 0) {
    const savedMode = db.prepare('SELECT value FROM app_settings WHERE key=?').get('seedMode')?.value;
    const isDemoDatabase = savedMode === 'demo' || Boolean(db.prepare("SELECT id FROM users WHERE id='u-sup-1'").get());
    if ((!demo && isDemoDatabase) || (demo && savedMode === 'production')) throw new Error('Database mode does not match DEMO_MODE. Use a separate empty database for production; never reuse demonstration data.');
    return { created: false, demo };
  }
  const password = process.env.ADMIN_PASSWORD;
  if (!demo && password && (password.length < 12 || password === 'Rasd@2026Demo!')) throw new Error('Use a unique ADMIN_PASSWORD of at least 12 characters, or leave it empty for one-time owner setup.');
  db.exec('BEGIN IMMEDIATE');
  try {
    const addUser = db.prepare('INSERT INTO users (id,username,password_hash,name,role,credential_kind,credential_ready) VALUES (?,?,?,?,?,?,?)');
    const ready = Boolean(password && password.length >= 12 && password !== 'Rasd@2026Demo!');
    addUser.run('u-admin', process.env.ADMIN_USERNAME || 'admin', hashPassword(ready ? password : randomBytes(32).toString('base64url')), process.env.ADMIN_NAME || (demo ? 'عمر الكرخي' : 'مدير النظام'), 'admin', 'password', Number(ready));
    db.prepare('INSERT INTO app_settings VALUES (?,?)').run('companyName', (process.env.COMPANY_NAME || (demo ? 'شركة البُنيان للمقاولات' : 'رَصد')).trim().slice(0, 150));
    db.prepare('INSERT INTO app_settings VALUES (?,?)').run('seedMode', demo ? 'demo' : 'production');
    if (!demo) { db.exec('COMMIT'); return { created: true, demo: false }; }
    const supervisors = ['سيف محمود', 'أحمد الجبوري', 'حسن العزاوي', 'علي السامرائي', 'مروان عباس', 'مصطفى كريم', 'أكرم ناصر', 'ياسر سلمان'];
    const supervisorHash = hashPassword(randomBytes(32).toString('base64url'));
    supervisors.forEach((name, i) => addUser.run(`u-sup-${i + 1}`, `supervisor${String(i + 1).padStart(2, '0')}`, supervisorHash, name, 'supervisor', 'pin', 0));
    const siteData = [
      ['مجمع اليرموك السكني', 'بغداد، اليرموك', '#119977'],
      ['برج النخيل التجاري', 'بغداد، المنصور', '#4e84b2'],
      ['مشروع بوابة بغداد', 'بغداد، طريق المطار', '#a78bba'],
      ['مستشفى الرافدين', 'بغداد، الكرادة', '#d3a665'],
      ['مدرسة المستقبل', 'بغداد، زيونة', '#5b9d9c'],
      ['مجمع الواحة', 'بغداد، العامرية', '#7f8eb0'],
      ['جسر الدورة', 'بغداد، الدورة', '#c38c85'],
      ['مقر الإدارة الجديد', 'بغداد، الجادرية', '#8fa876']
    ];
    const addSite = db.prepare('INSERT INTO sites (id,code,name,location,supervisor_id,color) VALUES (?,?,?,?,?,?)');
    siteData.forEach(([name, location, color], i) => addSite.run(`s${i + 1}`, `PRJ-${String(i + 1).padStart(3, '0')}`, name, location, `u-sup-${i + 1}`, color));
    const firstNames = ['أحمد', 'محمد', 'علي', 'حسين', 'حسن', 'مصطفى', 'عمر', 'خالد', 'كريم', 'حيدر', 'عباس', 'سعد', 'محمود', 'سلمان', 'ياسر', 'رائد', 'مروان', 'نبيل', 'سيف', 'فارس', 'قاسم', 'وليد', 'أكرم', 'طارق', 'باسم', 'مازن', 'عمار', 'أيمن', 'ضياء', 'لؤي', 'زياد'];
    const middleNames = ['عبد الله', 'جاسم', 'إبراهيم', 'صالح', 'يوسف', 'هاشم', 'كاظم', 'فاضل', 'ناصر', 'شاكر', 'مؤيد', 'رشيد', 'مهدي'];
    const families = ['الجبوري', 'العبيدي', 'العزاوي', 'التميمي', 'السامرائي', 'الراوي', 'الدليمي', 'البياتي'];
    const trades = [['بنّاء', 50000], ['نجّار', 55000], ['حدّاد', 55000], ['كهربائي', 65000], ['سبّاك', 60000], ['عامل خدمات', 35000], ['عامل مساعد', 35000], ['مشغّل معدات', 75000], ['صبّاغ', 45000], ['فنّي تكييف', 70000]];
    const addWorker = db.prepare('INSERT INTO workers (id,code,name,trade,daily_wage,active) VALUES (?,?,?,?,?,?)');
    const workers = [];
    for (let i = 0; i < 248; i++) {
      const [trade, wage] = trades[i % trades.length];
      const worker = { id: `w${i + 1}`, code: `W-${String(i + 1).padStart(3, '0')}`, name: `${firstNames[i % firstNames.length]} ${middleNames[(i * 7) % middleNames.length]} ${families[Math.floor(i / firstNames.length)]}`, trade, wage: wage + (i % 3) * 5000, active: i < 236 };
      workers.push(worker);
      addWorker.run(worker.id, worker.code, worker.name, worker.trade, worker.wage, Number(worker.active));
    }
    const today = isoDate();
    const addLog = db.prepare('INSERT INTO daily_logs (id,site_id,work_date,status,submitted_by,submitted_at,approved_by,approved_at) VALUES (?,?,?,?,?,?,?,?)');
    const addEntry = db.prepare('INSERT INTO attendance_entries (log_id,worker_id,hours,wage_snapshot) VALUES (?,?,?,?)');
    for (let offset = -27; offset <= 0; offset++) {
      const date = shiftDate(today, offset);
      if (new Date(`${date}T12:00:00`).getDay() === 5) continue;
      const daySeed = Math.floor(new Date(`${date}T12:00:00`).valueOf() / 86400000);
      for (let s = 0; s < 8; s++) {
        const status = (offset === 0 && s % 2 === 0) || (offset === -1 && s === 1) ? 'pending' : 'approved';
        addLog.run(`log-${date}-${s + 1}`, `s${s + 1}`, date, status, `u-sup-${s + 1}`, `${date}T07:${String(10 + s * 4).padStart(2, '0')}:00.000Z`, status === 'approved' ? 'u-admin' : null, status === 'approved' ? `${date}T08:30:00.000Z` : null);
      }
      workers.filter(w => w.active).forEach((worker, index) => {
        const dayIndex = (new Date(`${date}T12:00:00`).getDay() + 1) % 7;
        const weeksAgo = Math.round((new Date(weekStart(today)) - new Date(weekStart(date))) / (7 * 86400000));
        const cutoff = [72, 80, 77, 85, 83, 89, 0][dayIndex] - (weeksAgo % 2) * 7 + (daySeed % 3 - 1) * 2;
        if ((index * 37 + daySeed * 17) % 100 >= cutoff) return;
        const site = ((index + daySeed) % 8) + 1;
        const hours = [8, 8, 8, 8, 8, 8, 6, 10, 4, 8][(index + daySeed) % 10];
        addEntry.run(`log-${date}-${site}`, worker.id, hours, worker.wage);
      });
    }
    if (new Date(`${today}T12:00:00`).getDay() !== 5) {
      const remove = db.prepare('DELETE FROM attendance_entries WHERE worker_id = ? AND log_id IN (SELECT id FROM daily_logs WHERE work_date = ?)');
      remove.run('w1', today);
      addEntry.run(`log-${today}-1`, 'w1', 10, workers[0].wage);
      addEntry.run(`log-${today}-3`, 'w1', 8, workers[0].wage);
      remove.run('w14', today);
      addEntry.run(`log-${today}-2`, 'w14', 8, workers[13].wage);
      addEntry.run(`log-${today}-5`, 'w14', 6, workers[13].wage);
    }
    const audit = db.prepare('INSERT INTO audit_events (user_id,action,target_id,detail,created_at) VALUES (?,?,?,?,?)');
    audit.run('u-sup-1', 'attendance.submit', `log-${today}-1`, 'أرسل سيف محمود كشف حضور مجمع اليرموك السكني', `${today}T07:42:00.000Z`);
    audit.run('u-admin', 'attendance.approve', `log-${today}-2`, 'تم اعتماد كشف حضور برج النخيل التجاري', `${today}T07:38:00.000Z`);
    audit.run('u-sup-3', 'attendance.submit', `log-${today}-3`, 'أرسل حسن العزاوي كشف حضور مشروع بوابة بغداد', `${today}T07:31:00.000Z`);
    audit.run('u-admin', 'workers.create', 'w248', 'تمت إضافة ٨ عمال إلى قاعدة البيانات', `${today}T06:55:00.000Z`);
    db.exec('COMMIT');
    return { created: true, demo: true };
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
