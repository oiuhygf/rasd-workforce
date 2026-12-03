import express from 'express';
import helmet from 'helmet';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { openDatabase, seedDatabase, demoMode } from './db.mjs';
import { fillEntrySnapshots } from './migrations.mjs';
import { isoDate, shiftDate, weekStart, dateSchema, attendanceEntrySchema, submissionSchema, findAnomalies } from './domain.mjs';
import { installSecurity, fail, digest, readSetting, publicUser } from './security.mjs';
import { installAdminRoutes, workersFor, sitesFor, supervisorsFor } from './admin-routes.mjs';
import { readLedger, logForUser, buildReport, archivePolicy, runArchiveMaintenance, periodForDate } from './ledger.mjs';
import { installPaymentRoutes, assertUnpaidLog, seedDemoPayments } from './payments.mjs';
import { releaseEdition } from './release-edition.mjs';

export function createApplication(db, options = {}) {
  const demo = options.demo ?? demoMode;
  const development = Boolean(options.development) && process.env.NODE_ENV !== 'production';
  const localHttp = !demo && (options.localHttp ?? (process.env.RASD_LOCAL_HTTP === 'true' && ['127.0.0.1', '::1', 'localhost'].includes(process.env.HOST)));
  fillEntrySnapshots(db);
  const app = express(); app.set('trust proxy', 1); app.disable('x-powered-by');
  app.use(helmet({ frameguard: false, contentSecurityPolicy: development ? false : { directives: {
    defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"], fontSrc: ["'self'"], imgSrc: ["'self'", 'data:', 'blob:'], connectSrc: ["'self'"], workerSrc: ["'self'"], objectSrc: ["'none'"],
    frameAncestors: demo ? null : ["'self'", ...(process.env.FRAME_ANCESTORS || '').split(',').filter(Boolean)], upgradeInsecureRequests: demo || localHttp ? null : []
  } }, crossOriginOpenerPolicy: demo ? false : { policy: 'same-origin' }, strictTransportSecurity: demo || localHttp ? false : undefined }));
  app.use(express.json({ limit: '2mb' }));
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store, private');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('origin')) {
      const allowed = new Set([req.get('host'), 'rasd-workforce.pages.dev', ...(process.env.TRUSTED_ORIGINS || '').split(',').filter(Boolean)]);
      try { if (!allowed.has(new URL(req.get('origin')).host) && !allowed.has(req.get('origin'))) throw new Error(); }
      catch { return next(fail(403, 'مصدر الطلب غير مسموح به', 'ORIGIN_REJECTED')); }
    }
    next();
  });
  function audit(userId, action, targetId, detail) { db.prepare('INSERT INTO audit_events(user_id,action,target_id,detail) VALUES(?,?,?,?)').run(userId, action, targetId, detail); }
  app.get('/healthz', (_req, res) => res.json({ ok: true }));
  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  const security = installSecurity(app, db, { demo, localHttp, audit, setupCode: options.setupCode });
  const { adminOnly, requirePassword } = security;
  app.locals.security = security.initial;
  app.locals.runArchiveMaintenance = now => runArchiveMaintenance(db, audit, now);
  function logsFor(user, from = shiftDate(isoDate(), -34), to = isoDate(), includeStored = false) {
    const allowed = new Set(sitesFor(db, user).map(site => site.id));
    return readLedger(db, from, to, { activeOnly: !includeStored }).filter(log => user.role === 'admin' || allowed.has(log.siteId)).map(log => logForUser(log, user));
  }
  function anomalyRows(from, to) {
    return readLedger(db, from, to).filter(log => log.status !== 'rejected').flatMap(log => log.entries.map(entry => ({ workerId: entry.workerId, name: entry.workerName, code: entry.workerCode, date: log.date, hours: entry.hours, siteName: log.siteName, logId: log.id })));
  }
  app.get('/api/bootstrap', (req, res) => {
    const today = isoDate(); const admin = req.user.role === 'admin'; const policy = archivePolicy(db);
    res.json({ user: publicUser(req.user), expiresAt: req.user.expiresAt, demoMode: demo, instanceId: security.initial.instanceId,
      today, weekStart: periodForDate(today, policy.weekEndDay).start, companyName: readSetting(db, 'companyName', 'إدارة القوى العاملة'), companyLogo: readSetting(db, 'companyLogo'), idleLockMinutes: Number(readSetting(db, 'idleLockMinutes', '15')),
      workers: workersFor(db, req.user), sites: sitesFor(db, req.user), logs: logsFor(req.user),
      ...(admin ? { supervisors: supervisorsFor(db), deletedSites: sitesFor(db, req.user, true), archivePolicy: policy, archivePendingLocal: db.prepare('SELECT COUNT(*) AS count FROM weekly_archives WHERE local_saved_at IS NULL').get().count,
        anomalies: findAnomalies(anomalyRows(shiftDate(today, -34), today)), activity: db.prepare('SELECT a.id,a.action,a.detail,a.created_at AS createdAt,u.name AS actorName FROM audit_events a JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT 50').all() } : {})
    });
  });
  installAdminRoutes(app, db, { adminOnly, requirePassword, audit });
  installPaymentRoutes(app, db, { adminOnly, requirePassword, audit });
  app.get('/api/logs', (req, res) => {
    const from = req.query.from ? dateSchema.parse(req.query.from) : shiftDate(isoDate(), -34);
    const to = req.query.to ? dateSchema.parse(req.query.to) : isoDate();
    if (from > to || (new Date(to) - new Date(from)) / 86400000 > 366) throw fail(422, 'اختر فترة صحيحة لا تتجاوز سنة واحدة');
    res.json(logsFor(req.user, from, to, Boolean(req.query.from)));
  });

  function entryValues(user, entries, previous, date, recordedAt, preserveMissingOverrides = true) {
    const previousMap = new Map(previous.map(entry => [entry.worker_id, entry]));
    return entries.map(entry => {
      const worker = db.prepare('SELECT * FROM workers WHERE id=?').get(entry.workerId);
      const old = previousMap.get(entry.workerId);
      if (!worker || ((!worker.active || worker.deleted_at) && !old)) throw fail(422, 'يحتوي الكشف على عامل محذوف أو غير نشط. راجع القائمة قبل الإرسال.');
      const wageOverride = Object.hasOwn(entry, 'dailyWageOverride') ? entry.dailyWageOverride ?? null : preserveMissingOverrides ? old?.daily_wage_override ?? null : null;
      const tradeOverride = Object.hasOwn(entry, 'tradeOverride') ? entry.tradeOverride ?? null : preserveMissingOverrides ? old?.trade_override ?? null : null;
      const changed = wageOverride !== (old?.daily_wage_override ?? null) || tradeOverride !== (old?.trade_override ?? null);
      if (user.role === 'supervisor' && changed) {
        if (!user.allow_daily_overrides) throw fail(403, 'صلاحية تحديد صفة وأجر اليوم متوقفة لهذا الحساب.');
        const captured = recordedAt ? new Date(recordedAt) : new Date();
        if (date !== isoDate() && (isoDate(captured) !== date || captured < new Date(Date.now() - 7 * 86400000) || captured > new Date(Date.now() + 5 * 60000))) throw fail(422, 'التعديل اليومي مسموح ليوم تسجيل الحضور فقط. الكشوف المحفوظة دون اتصال تحتفظ بتاريخ تسجيلها لمدة ٧ أيام.');
      }
      const baseWage = old?.base_wage_snapshot ?? old?.wage_snapshot ?? worker.daily_wage;
      const baseTrade = old?.base_trade_snapshot ?? old?.trade_snapshot ?? worker.trade;
      return { ...entry, wageOverride, tradeOverride, baseWage, baseTrade, wage: wageOverride ?? baseWage, trade: tradeOverride ?? baseTrade };
    });
  }
  function writeEntries(id, rows) {
    const insert = db.prepare('INSERT INTO attendance_entries(log_id,worker_id,hours,wage_snapshot,base_wage_snapshot,trade_snapshot,base_trade_snapshot,trade_override,daily_wage_override) VALUES(?,?,?,?,?,?,?,?,?)');
    rows.forEach(row => insert.run(id, row.workerId, row.hours, row.wage, row.baseWage, row.trade, row.baseTrade, row.tradeOverride, row.wageOverride));
  }
  app.post('/api/attendance', (req, res) => {
    const input = submissionSchema.parse(req.body);
    if (input.expectedUserId !== req.user.id || (input.expectedInstanceId && input.expectedInstanceId !== security.initial.instanceId)) throw fail(403, 'الكشف محفوظ لحساب أو نسخة تطبيق مختلفة. ادخل بالحساب الأصلي لمراجعته.', 'IDENTITY_MISMATCH');
    const fingerprint = digest(JSON.stringify({ ...input, entries: [...input.entries].sort((a, b) => a.workerId.localeCompare(b.workerId)) }));
    const recorded = db.prepare('SELECT * FROM transactions WHERE id=?').get(input.transactionId);
    if (recorded) {
      if (recorded.user_id !== req.user.id || recorded.fingerprint !== fingerprint) throw fail(409, 'معرّف العملية مستخدم لمحتوى آخر', 'IDEMPOTENCY_CONFLICT');
      return res.json({ ...JSON.parse(recorded.response), deduplicated: true });
    }
    const site = db.prepare('SELECT * FROM sites WHERE id=? AND active=1 AND deleted_at IS NULL').get(input.siteId);
    if (!site) throw fail(404, 'الموقع غير موجود أو غير نشط');
    if (req.user.role !== 'admin' && site.supervisor_id !== req.user.id) throw fail(403, 'لا يمكنك تسجيل الحضور خارج المواقع المعيّنة لك');
    if (input.date > isoDate() || input.date < shiftDate(isoDate(), -366)) throw fail(422, 'تاريخ الحضور غير مسموح. اختر تاريخاً غير مستقبلي خلال السنة الماضية.');
    if (db.prepare('SELECT id FROM stored_logs WHERE site_id=? AND work_date=?').get(input.siteId, input.date) && !db.prepare('SELECT id FROM daily_logs WHERE site_id=? AND work_date=?').get(input.siteId, input.date)) throw fail(409, 'هذا الكشف مؤرشف ومحمي من التعديل. راجع المدير قبل إعادة فتحه.', 'LOG_ARCHIVED');
    db.exec('BEGIN IMMEDIATE');
    try {
      const existing = db.prepare('SELECT * FROM daily_logs WHERE site_id=? AND work_date=?').get(input.siteId, input.date);
      if ((existing?.revision || 0) !== input.expectedRevision) throw fail(409, 'تم تعديل هذا الكشف من جهاز آخر. افتح النسخة الأحدث وأعد المراجعة.', 'REVISION_CONFLICT');
      if (existing?.status === 'approved' && req.user.role !== 'admin') throw fail(409, 'هذا الكشف معتمد. تواصل مع الإدارة لطلب تعديله.', 'LOG_APPROVED');
      if (existing) assertUnpaidLog(db, existing.id);
      const id = existing?.id || randomUUID(); const revision = (existing?.revision || 0) + 1;
      const previous = existing ? db.prepare('SELECT * FROM attendance_entries WHERE log_id=?').all(id) : [];
      const rows = entryValues(req.user, input.entries, previous, input.date, input.recordedAt, false);
      const timestamp = new Date().toISOString();
      if (existing) { db.prepare("UPDATE daily_logs SET status='pending',revision=?,submitted_by=?,submitted_at=?,approved_by=NULL,approved_at=NULL,note=? WHERE id=?").run(revision, req.user.id, timestamp, input.note, id); db.prepare('DELETE FROM attendance_entries WHERE log_id=?').run(id); }
      else db.prepare("INSERT INTO daily_logs(id,site_id,work_date,status,revision,submitted_by,submitted_at,note) VALUES(?,?,?,'pending',?,?,?,?)").run(id, input.siteId, input.date, revision, req.user.id, timestamp, input.note);
      writeEntries(id, rows);
      const result = { id, siteId: input.siteId, date: input.date, revision, status: 'pending', transactionId: input.transactionId, syncedAt: timestamp };
      db.prepare('INSERT INTO transactions(id,user_id,fingerprint,response) VALUES(?,?,?,?)').run(input.transactionId, req.user.id, fingerprint, JSON.stringify(result));
      audit(req.user.id, 'attendance.submit', id, `أرسل ${req.user.name} كشف ${site.name} بتاريخ ${input.date}${rows.some(row => row.wageOverride !== null || row.tradeOverride !== null) ? ' مع استثناءات صفة أو أجر لهذا اليوم فقط' : ''}`);
      db.exec('COMMIT'); res.status(existing ? 200 : 201).json(result);
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  });
  app.patch('/api/logs/:id', adminOnly, (req, res) => {
    const input = z.object({ expectedRevision: z.number().int().positive(), entries: z.array(attendanceEntrySchema).min(1).max(1000), note: z.string().max(1000).default('') }).strict().parse(req.body);
    if (new Set(input.entries.map(entry => entry.workerId)).size !== input.entries.length) throw fail(422, 'لا يمكن تكرار العامل في الكشف');
    db.exec('BEGIN IMMEDIATE');
    try {
      const log = db.prepare('SELECT * FROM daily_logs WHERE id=?').get(req.params.id); if (!log) throw fail(404, 'الكشف غير موجود أو مؤرشف');
      if (log.revision !== input.expectedRevision) throw fail(409, 'تم تعديل الكشف. حدّث البيانات أولاً.', 'REVISION_CONFLICT');
      assertUnpaidLog(db, log.id);
      const previous = db.prepare('SELECT * FROM attendance_entries WHERE log_id=?').all(log.id);
      const rows = entryValues(req.user, input.entries, previous, log.work_date);
      db.prepare('DELETE FROM attendance_entries WHERE log_id=?').run(log.id); writeEntries(log.id, rows);
      db.prepare("UPDATE daily_logs SET revision=revision+1,status='pending',approved_by=NULL,approved_at=NULL,note=? WHERE id=?").run(input.note, log.id);
      audit(req.user.id, 'attendance.edit', log.id, `تم تعديل كشف ${log.work_date} وإعادته للمراجعة`); db.exec('COMMIT'); res.json({ ok: true, revision: log.revision + 1 });
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  });
  app.post('/api/logs/:id/approve', adminOnly, (req, res) => {
    const { expectedRevision } = z.object({ expectedRevision: z.number().int().positive() }).parse(req.body);
    const log = db.prepare('SELECT * FROM daily_logs WHERE id=?').get(req.params.id); if (!log) throw fail(404, 'الكشف غير موجود أو مؤرشف');
    if (log.revision !== expectedRevision) throw fail(409, 'تم تعديل الكشف. حدّث البيانات قبل الاعتماد.', 'REVISION_CONFLICT');
    if (log.status === 'approved') return res.json({ ok: true, revision: log.revision });
    db.exec('BEGIN IMMEDIATE');
    try { db.prepare("UPDATE daily_logs SET status='approved',approved_by=?,approved_at=?,revision=revision+1 WHERE id=?").run(req.user.id, new Date().toISOString(), log.id); audit(req.user.id, 'attendance.approve', log.id, `تم اعتماد كشف ${log.work_date} للموقع ${log.site_id}`); db.exec('COMMIT'); res.json({ ok: true, revision: log.revision + 1 }); }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  });
  app.post('/api/logs/:id/reject', adminOnly, (req, res) => {
    const input = z.object({ expectedRevision: z.number().int().positive(), reason: z.string().trim().min(3).max(1000) }).parse(req.body);
    assertUnpaidLog(db, req.params.id);
    const updated = db.prepare("UPDATE daily_logs SET status='rejected',revision=revision+1,note=?,approved_by=NULL,approved_at=NULL WHERE id=? AND revision=?").run(input.reason, req.params.id, input.expectedRevision);
    if (!updated.changes) throw fail(409, 'تعذّر إرجاع الكشف. حدّث البيانات وحاول مجدداً.'); audit(req.user.id, 'attendance.reject', req.params.id, `تم إرجاع كشف للتعديل: ${input.reason}`); res.json({ ok: true });
  });
  app.get('/api/anomalies', adminOnly, (req, res) => { const from = req.query.from ? dateSchema.parse(req.query.from) : shiftDate(isoDate(), -6); const to = req.query.to ? dateSchema.parse(req.query.to) : isoDate(); res.json(findAnomalies(anomalyRows(from, to))); });
  app.get('/api/reports/site', adminOnly, (req, res) => res.json(buildReport(db, z.string().min(1).parse(req.query.siteId), dateSchema.parse(req.query.start), dateSchema.parse(req.query.end))));
  app.get('/api/reports/workers', adminOnly, (req, res) => res.json(buildReport(db, null, dateSchema.parse(req.query.start), dateSchema.parse(req.query.end), true)));
  app.get('/api/audit', adminOnly, (_req, res) => res.json(db.prepare('SELECT a.id,a.action,a.detail,a.created_at AS createdAt,u.name AS actorName FROM audit_events a JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT 250').all()));
  app.use('/api', (_req, _res, next) => next(fail(404, 'المسار المطلوب غير موجود')));
  app.use((error, _req, res, _next) => {
    if (error instanceof z.ZodError) return res.status(422).json({ error: error.issues[0]?.message || 'بيانات غير صحيحة', code: 'VALIDATION_ERROR', details: error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message })) });
    if (error.code?.startsWith?.('SQLITE_CONSTRAINT') || error.message?.includes('UNIQUE constraint failed')) return res.status(409).json({ error: 'الرقم أو اسم المستخدم موجود مسبقاً، بما في ذلك سلة المحذوفات. استخدم رقماً مختلفاً أو استعد السجل.', code: 'DUPLICATE_RECORD' });
    if (error.type === 'entity.too.large') return res.status(413).json({ error: 'حجم الملف أكبر من الحد المسموح' });
    if (!error.status) console.error('[server]', error);
    res.status(error.status || 500).json({ error: error.status ? error.message : 'حدث خطأ في الخادم. لم يتم فقدان بياناتك؛ يرجى المحاولة مجدداً.', code: error.code || 'SERVER_ERROR' });
  });
  return app;
}

async function main() {
  const development = process.argv.includes('--dev'); if (development && process.env.NODE_ENV === 'production') throw new Error('Development middleware must not be enabled in production.');
  if (releaseEdition === 'production-empty' && demoMode && process.env.NODE_ENV !== 'test') throw new Error('هذه حزمة الإنتاج الفارغة. لا يمكن تشغيل بيانات تجريبية فيها. أزل DEMO_MODE=true أو استخدم حزمة التجربة.');
  if (releaseEdition === 'demo' && !demoMode && process.env.NODE_ENV !== 'test') throw new Error('هذه حزمة التجربة. استخدم حزمة production-empty المنفصلة للبيانات الفعلية.');
  if (process.env.RASD_LOCAL_HTTP === 'true' && !['127.0.0.1', '::1', 'localhost'].includes(process.env.HOST)) throw new Error('وضع HTTP المحلي مسموح على عنوان loopback فقط. استخدم HTTPS للنشر.');
  const db = openDatabase(); const seeded = seedDatabase(db); const app = createApplication(db, { development });
  if (seeded?.created && demoMode && releaseEdition === 'demo') seedDemoPayments(db);
  if (development) { const { createServer } = await import('vite'); const vite = await createServer({ server: { middlewareMode: true, allowedHosts: true }, appType: 'spa' }); app.use(vite.middlewares); }
  else {
    const distDir = resolve('dist');
    if (!existsSync(distDir)) {
      mkdirSync(distDir, { recursive: true });
      writeFileSync(resolve(distDir, 'index.html'), '<!doctype html><html><body>Rasd API is running</body></html>');
    }
    app.use(express.static(distDir, { maxAge: '1h', setHeaders(res, path) { if (path.endsWith('sw.js') || path.endsWith('index.html') || path.endsWith('.webmanifest')) res.set('Cache-Control', 'no-cache'); } }));
    app.get('/{*path}', (_req, res) => res.sendFile('index.html', { root: distDir }));
  }
  const maintenance = setInterval(() => { try { app.locals.runArchiveMaintenance(); } catch (error) { console.error('[archive maintenance]', error.message); } }, 60_000); maintenance.unref();
  const server = app.listen(Number(process.env.PORT || 3000), process.env.HOST || '0.0.0.0', () => {
    console.log(`Rasd workforce ready on ${process.env.HOST || '0.0.0.0'}:${process.env.PORT || 3000} (${demoMode ? 'demo data; password required' : 'production'})`);
    if (app.locals.security.setupRequired) console.log(`\nإعداد المدير لأول مرة — انسخ الرمز التالي إلى صفحة التهيئة:\nSETUP_CODE=${app.locals.security.setupCode}\nالرمز لمرة واحدة. بعده اختر كلمة مرور خاصة بك.\n`);
  });
  let closing = false; const shutdown = () => { if (closing) return; closing = true; clearInterval(maintenance); server.close(() => { db.close(); process.exit(0); }); };
  process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown);
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().catch(error => { console.error(error); process.exit(1); });
