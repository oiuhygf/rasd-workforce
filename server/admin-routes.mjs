import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { hashPassword } from './db.mjs';
import { dateSchema, workerSchema } from './domain.mjs';
import { fail, readSetting, saveSetting, pinSchema } from './security.mjs';
import { archiveMetadata, archivePolicy, createWeeklyArchive, purgeArchivedLogs, runArchiveMaintenance } from './ledger.mjs';

export function workersFor(db, user, deleted = false) {
  return db.prepare(`SELECT id,code,name,trade,active,deleted_at AS deletedAt${user.role === 'admin' ? ',daily_wage AS dailyWage' : ''} FROM workers WHERE deleted_at IS ${deleted ? 'NOT ' : ''}NULL ORDER BY name`).all().map(worker => ({ ...worker, active: Boolean(worker.active) }));
}
export function sitesFor(db, user, deleted = false) {
  return db.prepare(`SELECT s.id,s.code,s.name,s.location,s.supervisor_id AS supervisorId,s.active,s.color,s.deleted_at AS deletedAt,u.name AS supervisorName FROM sites s LEFT JOIN users u ON u.id=s.supervisor_id WHERE s.deleted_at IS ${deleted ? 'NOT ' : ''}NULL ${user.role === 'admin' ? '' : 'AND s.supervisor_id=?'} ORDER BY s.rowid`).all(...(user.role === 'admin' ? [] : [user.id])).map(site => ({ ...site, active: Boolean(site.active) }));
}
export function supervisorsFor(db, deleted = false) {
  return db.prepare(`SELECT id,name,username,active,credential_ready AS pinReady,credential_version AS credentialVersion,allow_daily_overrides AS allowDailyOverrides,deleted_at AS deletedAt FROM users WHERE role='supervisor' AND deleted_at IS ${deleted ? 'NOT ' : ''}NULL ORDER BY name`).all().map(user => ({ ...user, active: Boolean(user.active), pinReady: Boolean(user.pinReady), allowDailyOverrides: Boolean(user.allowDailyOverrides), siteIds: db.prepare('SELECT id FROM sites WHERE supervisor_id=? AND deleted_at IS NULL').all(user.id).map(site => site.id) }));
}

function validateLogo(value) {
  if (value === '') return '';
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) throw fail(422, 'الشعار يجب أن يكون صورة PNG أو JPEG أو WebP، وليس SVG.');
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length > 512 * 1024 || bytes.length < 12) throw fail(422, 'حجم الشعار يجب ألا يتجاوز ٥١٢ كيلوبايت.');
  const valid = match[1] === 'png' ? bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) : match[1] === 'jpeg' ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
  if (!valid) throw fail(422, 'محتوى الصورة لا يطابق نوع الملف.');
  if (match[1] === 'png' && bytes.length >= 24 && (bytes.readUInt32BE(16) > 4096 || bytes.readUInt32BE(20) > 4096)) throw fail(422, 'أبعاد الشعار كبيرة جداً. استخدم صورة لا تتجاوز 4096 × 4096.');
  return value;
}

export function installAdminRoutes(app, db, { adminOnly, requirePassword, audit }) {
  const supervisorExists = id => { if (id && !db.prepare("SELECT id FROM users WHERE id=? AND role='supervisor' AND active=1 AND deleted_at IS NULL").get(id)) throw fail(422, 'اختر مشرفاً نشطاً صالحاً للموقع.'); };
  app.get('/api/workers', (req, res) => res.json(workersFor(db, req.user)));
  app.post('/api/workers', adminOnly, (req, res) => {
    const row = workerSchema.parse(req.body); const id = randomUUID();
    db.prepare('INSERT INTO workers(id,code,name,trade,daily_wage,active) VALUES(?,?,?,?,?,?)').run(id, row.code, row.name, row.trade, row.dailyWage, Number(row.active));
    audit(req.user.id, 'workers.create', id, `تمت إضافة العامل ${row.name}`); res.status(201).json({ id, ...row });
  });
  app.put('/api/workers/:id', adminOnly, (req, res) => {
    const row = workerSchema.parse(req.body);
    const updated = db.prepare("UPDATE workers SET code=?,name=?,trade=?,daily_wage=?,active=?,updated_at=datetime('now') WHERE id=? AND deleted_at IS NULL").run(row.code, row.name, row.trade, row.dailyWage, Number(row.active), req.params.id);
    if (!updated.changes) throw fail(404, 'العامل غير موجود أو موجود في سلة المحذوفات.');
    audit(req.user.id, 'workers.update', req.params.id, `تم تحديث بيانات العامل ${row.name}`); res.json({ id: req.params.id, ...row });
  });
  app.delete('/api/workers/:id', adminOnly, (req, res) => {
    const worker = db.prepare('SELECT name FROM workers WHERE id=? AND deleted_at IS NULL').get(req.params.id); if (!worker) throw fail(404, 'العامل غير موجود');
    db.prepare('UPDATE workers SET active=0 WHERE id=?').run(req.params.id); audit(req.user.id, 'workers.archive', req.params.id, `تم إيقاف العامل ${worker.name}`); res.json({ ok: true });
  });
  app.post('/api/workers/:id/delete', adminOnly, (req, res) => {
    requirePassword(req, req.body.confirmationPassword);
    const worker = db.prepare('SELECT name FROM workers WHERE id=? AND deleted_at IS NULL').get(req.params.id); if (!worker) throw fail(404, 'العامل غير موجود');
    db.prepare('UPDATE workers SET active=0,deleted_at=? WHERE id=?').run(new Date().toISOString(), req.params.id);
    audit(req.user.id, 'workers.delete', req.params.id, `تم حذف العامل ${worker.name} من الدليل ونقله لسلة المحذوفات مع حفظ التاريخ المالي`); res.json({ ok: true, historyPreserved: true });
  });
  app.post('/api/workers/import', adminOnly, (req, res) => {
    const { rows } = z.object({ rows: z.array(workerSchema).min(1).max(1000) }).parse(req.body);
    if (new Set(rows.map(row => row.code)).size !== rows.length) throw fail(422, 'أرقام العمال مكررة داخل الملف.');
    for (const row of rows) if (db.prepare('SELECT id FROM workers WHERE code=? AND deleted_at IS NOT NULL').get(row.code)) throw fail(409, `رقم العامل ${row.code} موجود في سلة المحذوفات. استعد السجل أولاً.`);
    let created = 0, updated = 0;
    db.exec('BEGIN IMMEDIATE');
    try {
      const insert = db.prepare("INSERT INTO workers(id,code,name,trade,daily_wage,active) VALUES(?,?,?,?,?,?) ON CONFLICT(code) DO UPDATE SET name=excluded.name,trade=excluded.trade,daily_wage=excluded.daily_wage,active=excluded.active,updated_at=datetime('now')");
      for (const row of rows) { if (db.prepare('SELECT id FROM workers WHERE code=?').get(row.code)) updated++; else created++; insert.run(randomUUID(), row.code, row.name, row.trade, row.dailyWage, Number(row.active)); }
      audit(req.user.id, 'workers.import', null, `تم استيراد ${created} عامل وتحديث ${updated} سجل`); db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    res.json({ created, updated });
  });
  const siteSchema = z.object({ code: z.string().trim().min(1).max(30), name: z.string().trim().min(3).max(150), location: z.string().trim().min(2).max(200), supervisorId: z.string().nullable(), active: z.boolean().default(true) }).strict();
  app.get('/api/sites', (req, res) => res.json(sitesFor(db, req.user)));
  app.post('/api/sites', adminOnly, (req, res) => {
    const row = siteSchema.parse(req.body); supervisorExists(row.supervisorId); const id = randomUUID();
    db.prepare('INSERT INTO sites(id,code,name,location,supervisor_id,active) VALUES(?,?,?,?,?,?)').run(id, row.code, row.name, row.location, row.supervisorId, Number(row.active));
    audit(req.user.id, 'sites.create', id, `تم إنشاء موقع ${row.name}`); res.status(201).json({ id, ...row });
  });
  app.put('/api/sites/:id', adminOnly, (req, res) => {
    const row = siteSchema.parse(req.body); supervisorExists(row.supervisorId);
    const updated = db.prepare('UPDATE sites SET code=?,name=?,location=?,supervisor_id=?,active=? WHERE id=? AND deleted_at IS NULL').run(row.code, row.name, row.location, row.supervisorId, Number(row.active), req.params.id);
    if (!updated.changes) throw fail(404, 'الموقع غير موجود أو محذوف.');
    audit(req.user.id, 'sites.update', req.params.id, `تم تحديث اسم أو إعدادات موقع ${row.name}`); res.json({ id: req.params.id, ...row });
  });
  app.delete('/api/sites/:id', adminOnly, (req, res) => {
    const row = db.prepare('SELECT name FROM sites WHERE id=? AND deleted_at IS NULL').get(req.params.id); if (!row) throw fail(404, 'الموقع غير موجود');
    db.prepare('UPDATE sites SET active=0 WHERE id=?').run(req.params.id); audit(req.user.id, 'sites.archive', req.params.id, `تم إيقاف موقع ${row.name}`); res.json({ ok: true });
  });
  app.post('/api/sites/:id/delete', adminOnly, (req, res) => {
    requirePassword(req, req.body.confirmationPassword); const row = db.prepare('SELECT name FROM sites WHERE id=? AND deleted_at IS NULL').get(req.params.id); if (!row) throw fail(404, 'الموقع غير موجود');
    db.prepare('UPDATE sites SET active=0,deleted_at=? WHERE id=?').run(new Date().toISOString(), req.params.id);
    audit(req.user.id, 'sites.delete', req.params.id, `تم حذف موقع ${row.name} من المواقع النشطة مع حفظ الحضور والأرشيف`); res.json({ ok: true, historyPreserved: true });
  });
  const supervisorSchema = z.object({ name: z.string().trim().min(3).max(150), username: z.string().trim().regex(/^[A-Za-z0-9_.-]{3,50}$/), pin: pinSchema.optional(), active: z.boolean().default(true), allowDailyOverrides: z.boolean().default(true), siteIds: z.array(z.string()).max(100).optional(), confirmationPassword: z.string().min(1).max(256) }).strict();
  function assignSites(id, ids) {
    if (!ids) return;
    if (new Set(ids).size !== ids.length || ids.some(siteId => !db.prepare('SELECT id FROM sites WHERE id=? AND deleted_at IS NULL').get(siteId))) throw fail(422, 'قائمة المواقع غير صالحة.');
    db.prepare('UPDATE sites SET supervisor_id=NULL WHERE supervisor_id=?').run(id);
    for (const siteId of ids) db.prepare('UPDATE sites SET supervisor_id=? WHERE id=?').run(id, siteId);
  }
  app.get('/api/supervisors', adminOnly, (_req, res) => res.json(supervisorsFor(db)));
  app.post('/api/supervisors', adminOnly, (req, res) => {
    const row = supervisorSchema.parse(req.body); requirePassword(req, row.confirmationPassword); if (!row.pin) throw fail(422, 'عيّن رمزاً من ٤ أرقام للمشرف.');
    const id = randomUUID(); db.exec('BEGIN IMMEDIATE');
    try { db.prepare("INSERT INTO users(id,username,password_hash,name,role,active,credential_kind,credential_ready,allow_daily_overrides) VALUES(?,?,?,?,'supervisor',?,'pin',1,?)").run(id, row.username, hashPassword(row.pin), row.name, Number(row.active), Number(row.allowDailyOverrides)); assignSites(id, row.siteIds); audit(req.user.id, 'supervisors.create', id, `تم إنشاء حساب المشرف ${row.name} برمز دخول خاص`); db.exec('COMMIT'); }
    catch (error) { db.exec('ROLLBACK'); throw error; }
    res.status(201).json(supervisorsFor(db).find(user => user.id === id));
  });
  app.put('/api/supervisors/:id', adminOnly, (req, res) => {
    const row = supervisorSchema.parse(req.body); requirePassword(req, row.confirmationPassword);
    if (!db.prepare("SELECT id FROM users WHERE id=? AND role='supervisor' AND deleted_at IS NULL").get(req.params.id)) throw fail(404, 'المشرف غير موجود');
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('UPDATE users SET name=?,username=?,active=?,allow_daily_overrides=? WHERE id=?').run(row.name, row.username, Number(row.active), Number(row.allowDailyOverrides), req.params.id);
      if (row.pin) db.prepare("UPDATE users SET password_hash=?,credential_kind='pin',credential_ready=1,credential_version=credential_version+1,failed_attempts=0,locked_until=0 WHERE id=?").run(hashPassword(row.pin), req.params.id);
      if (row.pin || !row.active) db.prepare('DELETE FROM sessions WHERE user_id=?').run(req.params.id);
      assignSites(req.params.id, row.siteIds); audit(req.user.id, 'supervisors.update', req.params.id, `تم تحديث صلاحيات أو رمز المشرف ${row.name}`); db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    res.json(supervisorsFor(db).find(user => user.id === req.params.id));
  });
  app.post('/api/supervisors/:id/delete', adminOnly, (req, res) => {
    requirePassword(req, req.body.confirmationPassword); const row = db.prepare("SELECT name FROM users WHERE id=? AND role='supervisor' AND deleted_at IS NULL").get(req.params.id); if (!row) throw fail(404, 'المشرف غير موجود');
    db.exec('BEGIN IMMEDIATE');
    try { db.prepare('UPDATE users SET active=0,credential_ready=0,deleted_at=? WHERE id=?').run(new Date().toISOString(), req.params.id); db.prepare('DELETE FROM sessions WHERE user_id=?').run(req.params.id); db.prepare('UPDATE sites SET supervisor_id=NULL WHERE supervisor_id=?').run(req.params.id); audit(req.user.id, 'supervisors.delete', req.params.id, `تم حذف حساب المشرف ${row.name} وإلغاء جلساته`); db.exec('COMMIT'); }
    catch (error) { db.exec('ROLLBACK'); throw error; } res.json({ ok: true });
  });
  app.get('/api/trash', adminOnly, (req, res) => res.json({ workers: workersFor(db, req.user, true), sites: sitesFor(db, req.user, true), supervisors: supervisorsFor(db, true) }));
  app.post('/api/trash/:kind/:id/restore', adminOnly, (req, res) => {
    requirePassword(req, req.body.confirmationPassword);
    const kind = z.enum(['workers', 'sites', 'supervisors']).parse(req.params.kind);
    const table = kind === 'supervisors' ? 'users' : kind;
    const result = db.prepare(`UPDATE ${table} SET deleted_at=NULL,active=1 WHERE id=? AND deleted_at IS NOT NULL ${kind === 'supervisors' ? "AND role='supervisor'" : ''}`).run(req.params.id);
    if (!result.changes) throw fail(404, 'العنصر غير موجود في سلة المحذوفات'); audit(req.user.id, 'trash.restore', req.params.id, 'تمت استعادة عنصر من سلة المحذوفات'); res.json({ ok: true });
  });
  app.get('/api/settings', adminOnly, (_req, res) => res.json({ companyName: readSetting(db, 'companyName'), companyLogo: readSetting(db, 'companyLogo'), idleLockMinutes: Number(readSetting(db, 'idleLockMinutes', '15')), archivePolicy: archivePolicy(db), lastArchiveRun: readSetting(db, 'archiveLastRun') }));
  app.put('/api/settings/company', adminOnly, (req, res) => {
    const row = z.object({ companyName: z.string().trim().min(3).max(150), companyLogo: z.string().max(750_000).default(''), confirmationPassword: z.string().min(1).max(256) }).strict().parse(req.body); requirePassword(req, row.confirmationPassword);
    const logo = validateLogo(row.companyLogo); saveSetting(db, 'companyName', row.companyName); saveSetting(db, 'companyLogo', logo); audit(req.user.id, 'settings.company', null, 'تم تحديث اسم الشركة أو شعارها'); res.json({ ok: true });
  });
  app.put('/api/settings/security', adminOnly, (req, res) => {
    const row = z.object({ name: z.string().trim().min(3).max(150), username: z.string().trim().regex(/^[A-Za-z0-9_.-]{3,50}$/), idleLockMinutes: z.number().int().min(3).max(120), confirmationPassword: z.string().min(1).max(256) }).strict().parse(req.body); requirePassword(req, row.confirmationPassword);
    db.prepare('UPDATE users SET name=?,username=? WHERE id=?').run(row.name, row.username, req.user.id); saveSetting(db, 'idleLockMinutes', row.idleLockMinutes); audit(req.user.id, 'settings.security', req.user.id, 'تم تحديث بيانات المدير وسياسة قفل الشاشة'); res.json({ ok: true });
  });
  app.put('/api/settings/archive-policy', adminOnly, (req, res) => {
    const row = z.object({ automaticArchive: z.boolean(), automaticPurge: z.boolean(), weekEndDay: z.number().int().min(0).max(6), closeTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), retentionDays: z.number().int().min(0).max(365), confirmationPassword: z.string().min(1).max(256) }).strict().parse(req.body); requirePassword(req, row.confirmationPassword);
    if (row.automaticPurge && !row.automaticArchive) throw fail(422, 'فعّل الأرشفة التلقائية أولاً قبل تفعيل التصفير.');
    const { confirmationPassword, ...policy } = row; saveSetting(db, 'archivePolicy', JSON.stringify({ ...policy, requireLocalCopy: true, configuredBy: req.user.id })); audit(req.user.id, 'settings.archive-policy', null, `تم تحديث سياسة الأرشفة؛ التصفير التلقائي ${row.automaticPurge ? 'مفعّل بعد نسخ الأرشيف إلى جهاز المدير' : 'متوقف'}`); res.json({ ok: true });
  });
  app.get('/api/archives', adminOnly, (req, res) => res.json(db.prepare(`SELECT * FROM weekly_archives ${req.query.pendingLocal === 'true' ? 'WHERE local_saved_at IS NULL' : ''} ORDER BY end_date DESC,created_at DESC`).all().map(archiveMetadata)));
  app.post('/api/archives', adminOnly, (req, res) => {
    const input = z.object({ siteId: z.string().min(1), start: dateSchema, end: dateSchema }).strict().parse(req.body); res.status(201).json(createWeeklyArchive(db, input.siteId, input.start, input.end, req.user.id, audit));
  });
  app.get('/api/archives/:id', adminOnly, (req, res) => {
    const row = db.prepare('SELECT * FROM weekly_archives WHERE id=?').get(req.params.id); if (!row) throw fail(404, 'التقرير المؤرشف غير موجود'); res.json({ ...archiveMetadata(row), report: JSON.parse(row.report_json), sourceLogs: JSON.parse(row.source_logs_json), formatVersion: 1 });
  });
  app.post('/api/archives/:id/confirm-local', adminOnly, (req, res) => {
    const input = z.object({ contentHash: z.string().length(64), deviceId: z.string().min(8).max(100), method: z.enum(['filesystem', 'download']), files: z.array(z.object({ name: z.string().min(1).max(250), sha256: z.string().regex(/^[a-f0-9]{64}$/), bytes: z.number().int().positive() }).strict()).min(1).max(10), confirmationPassword: z.string().optional(), userConfirmed: z.boolean().optional() }).strict().parse(req.body);
    const row = db.prepare('SELECT * FROM weekly_archives WHERE id=?').get(req.params.id); if (!row) throw fail(404, 'الأرشيف غير موجود'); if (row.content_hash !== input.contentHash) throw fail(409, 'نسخة الأرشيف مختلفة. أعد تنزيل النسخة الصحيحة.');
    if (input.method === 'download') { requirePassword(req, input.confirmationPassword); if (!input.userConfirmed) throw fail(422, 'أكّد حفظ الملف على جهازك أولاً.'); }
    db.prepare('UPDATE weekly_archives SET local_saved_at=?,local_device_id=?,local_method=?,local_files_json=? WHERE id=?').run(new Date().toISOString(), input.deviceId, input.method, JSON.stringify(input.files), row.id);
    audit(req.user.id, 'archives.local-confirm', row.id, `تم تأكيد نسخة الأرشيف على جهاز المدير (${input.method === 'filesystem' ? 'كتابة وقراءة تحقق من المجلد' : 'تأكيد يدوي بعد التنزيل'})`); res.json({ ok: true });
  });
  app.post('/api/archives/clear-attendance', adminOnly, (req, res) => {
    const input = z.object({ from: dateSchema, to: dateSchema, siteId: z.string().optional(), confirmationPassword: z.string().min(1), confirmationText: z.literal('تصفير') }).strict().parse(req.body); requirePassword(req, input.confirmationPassword); if (input.from > input.to) throw fail(422, 'الفترة غير صحيحة'); res.json(purgeArchivedLogs(db, { ...input, actorId: req.user.id }, audit));
  });
  app.post('/api/archives/run-maintenance', adminOnly, (req, res) => { requirePassword(req, req.body.confirmationPassword); res.json(runArchiveMaintenance(db, audit)); });
}
