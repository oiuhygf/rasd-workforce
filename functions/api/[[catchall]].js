import { sbSelect, sbInsert, sbUpdate, sbDelete, hashPassword, verifyPassword, randomToken, sha256Hex, todayInBaghdad, weekStartFor, shiftDate, json, apiError, getCookie, setSessionCookie, clearSessionCookie } from '../_lib/helpers.js';

// ─── Data Mappers (snake_case → camelCase) ───────────────────
const mapUser = u => ({ id: u.id, name: u.name, username: u.username, role: u.role, credentialVersion: u.credential_version, allowDailyOverrides: Boolean(u.allow_daily_overrides) });
const mapWorker = w => ({ id: w.id, code: w.code, name: w.name, trade: w.trade, dailyWage: w.daily_wage, active: Boolean(w.active) });
const mapSite = s => ({ id: s.id, code: s.code, name: s.name, location: s.location, supervisorId: s.supervisor_id, supervisorName: s._supervisorName || null, active: Boolean(s.active), color: s.color });
const mapEntry = (e, isAdmin, workerMap) => {
  const w = workerMap?.get(e.worker_id);
  return { workerId: e.worker_id, hours: Number(e.hours), ...(isAdmin ? { wageSnapshot: e.wage_snapshot, baseWageSnapshot: e.base_wage_snapshot, baseTradeSnapshot: e.base_trade_snapshot } : {}), workerName: w?.name, workerCode: w?.code, tradeSnapshot: e.trade_snapshot || w?.trade, ...(e.trade_override != null ? { tradeOverride: e.trade_override } : {}), ...(e.daily_wage_override != null ? { dailyWageOverride: e.daily_wage_override } : {}) };
};
function mapLog(row, entries, isAdmin, siteMap, userMap) {
  const site = siteMap.get(row.site_id); const submitter = userMap.get(row.submitted_by);
  const mapped = entries.map(e => mapEntry(e, isAdmin, null));
  return { id: row.id, siteId: row.site_id, date: row.work_date, status: row.status, revision: row.revision, submittedBy: row.submitted_by, submittedByName: submitter?.name || '', submittedAt: row.submitted_at, approvedAt: row.approved_at, note: row.note || '', siteName: site?.name || '', entries: mapped, workerCount: mapped.length, totalHours: mapped.reduce((s, e) => s + e.hours, 0), ...(isAdmin ? { totalWages: mapped.reduce((s, e) => s + e.hours * (e.wageSnapshot || 0) / 8, 0) } : {}) };
}
function mapPaymentItem(i) { return { id: i.id, workerId: i.worker_id, workerName: i.worker_name, workerCode: i.worker_code, trade: i.trade, earned: i.earned_minor / 100, paidBefore: i.prior_paid_minor / 100, amount: i.amount_minor / 100, remainingAfter: i.remaining_after_minor / 100 }; }
function mapPayment(r, items) { return { id: r.id, receiptNumber: r.receipt_number, transactionId: r.transaction_id, siteId: r.site_id, siteName: r.site_name, siteCode: r.site_code, start: r.period_start, end: r.period_end, paymentDate: r.payment_date, method: r.method, reference: r.reference, note: r.note, amount: r.amount_minor / 100, status: r.status, companyName: r.company_name, companyLogo: r.company_logo, issuedBy: r.issued_by, issuedByName: r.issued_by_name, createdAt: r.created_at, voidedAt: r.voided_at, voidedByName: r.voided_by_name, voidReason: r.void_reason, items: items.map(mapPaymentItem) }; }

// ─── Auth ─────────────────────────────────────────────────────
async function getUser(env, request) {
  const token = getCookie(request, 'rasd_session'); if (!token) return null;
  const hash = await sha256Hex(token);
  const rows = await sbSelect(env, 'sessions', { where: `token_hash=eq.${hash}`, single: true });
  if (!rows || !rows.user_id) return null;
  const user = await sbSelect(env, 'users', { where: `id=eq.${rows.user_id}&active=eq.1&deleted_at=is.null&credential_ready=eq.1`, single: true });
  return user || null;
}
function requireAdmin(user) { if (!user || user.role !== 'admin') throw Object.assign(new Error('هذه الصلاحية مخصصة لمسؤول الرواتب.'), { status: 403, code: 'FORBIDDEN' }); }

// ─── Auto-setup admin on first run ───────────────────────────
async function ensureAdmin(env) {
  let admin = await sbSelect(env, 'users', { where: 'role=eq.admin&deleted_at=is.null', single: true });
  if (admin) return admin;
  const password = env.ADMIN_PASSWORD || 'Rasd@2026!ChangeMe';
  const hashed = await hashPassword(password);
  const now = new Date().toISOString();
  try {
    admin = await sbInsert(env, 'users', { id: 'u-admin', username: env.ADMIN_USERNAME || 'admin', password_hash: hashed, name: env.ADMIN_NAME || 'مدير النظام', role: 'admin', active: 1, credential_kind: 'password', credential_ready: 1, credential_version: 1, failed_attempts: 0, locked_until: 0, allow_daily_overrides: 1 });
  } catch (e) { console.error('create admin error:', e.message); admin = await sbSelect(env, 'users', { where: 'role=eq.admin&deleted_at=is.null', single: true }); }
  try {
    const existing = await sbSelect(env, 'app_settings', { where: 'key=eq.instanceId', single: true });
    if (!existing) { await sbInsert(env, 'app_settings', { key: 'instanceId', value: crypto.randomUUID() }); await sbInsert(env, 'app_settings', { key: 'companyName', value: env.COMPANY_NAME || 'رَصد' }).catch(() => {}); await sbInsert(env, 'app_settings', { key: 'companyLogo', value: '' }).catch(() => {}); await sbInsert(env, 'app_settings', { key: 'idleLockMinutes', value: '15' }).catch(() => {}); }
  } catch (e) { console.error('seed settings error:', e.message); }
  return admin;
}

// ═══════════════════════════════════════════════════════════════
//  PUBLIC ROUTES
// ═══════════════════════════════════════════════════════════════
async function handleAuthConfig(env) {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_KEY) {
    return json({ demoMode: false, setupRequired: true, instanceId: '', companyName: env.COMPANY_NAME || 'رَصد', companyLogo: '', adminUsername: 'admin', supervisors: [], _error: 'متغيرات البيئة غير مضبوطة' });
  }
  // Lightweight: just read config, don't create admin here (avoids CPU limit)
  const settings = await sbSelect(env, 'app_settings').catch(() => []);
  const sm = new Map((Array.isArray(settings) ? settings : []).map(s => [s.key, s.value]));
  const supervisors = await sbSelect(env, 'users', { where: 'role=eq.supervisor&active=eq.1&deleted_at=is.null&credential_ready=eq.1', order: 'name.asc' }).catch(() => []);
  return json({ demoMode: false, setupRequired: false, instanceId: sm.get('instanceId') || '', companyName: sm.get('companyName') || env.COMPANY_NAME || 'رَصد', companyLogo: sm.get('companyLogo') || '', adminUsername: env.ADMIN_USERNAME || 'admin', supervisors: (Array.isArray(supervisors) ? supervisors : []).map(s => ({ id: s.id, name: s.name, username: s.username })) });
}

async function handleLogin(env, request) {
  try { await ensureAdmin(env); } catch (e) { console.error('ensureAdmin:', e.message); }
  const body = await request.json();
  const { username, password } = body;
  if (!username || !password) return apiError('بيانات الدخول غير مكتملة', 400);
  const user = await sbSelect(env, 'users', { where: `username=eq.${encodeURIComponent(username)}&active=eq.1&deleted_at=is.null&credential_ready=eq.1`, single: true });
  if (!user) return apiError('اسم المستخدم أو كلمة المرور غير صحيحة', 401, 'INVALID_CREDENTIALS');
  if (user.locked_until && Number(user.locked_until) > Date.now()) return apiError('تم قفل الحساب مؤقتاً. حاول بعد ١٥ دقيقة.', 429, 'ACCOUNT_LOCKED');
  const valid = await verifyPassword(password, user.password_hash);
  if (!valid) {
    const fails = (user.failed_attempts || 0) + 1;
    await sbUpdate(env, 'users', `id=eq.${user.id}`, { failed_attempts: fails >= 5 ? 0 : fails, locked_until: fails >= 5 ? Date.now() + 900000 : 0 });
    return apiError(user.role === 'supervisor' ? 'رمز الدخول غير صحيح' : 'اسم المستخدم أو كلمة المرور غير صحيحة', 401, 'INVALID_CREDENTIALS');
  }
  await sbUpdate(env, 'users', `id=eq.${user.id}`, { failed_attempts: 0, locked_until: 0 });
  const token = randomToken(); const tokenHash = await sha256Hex(token); const expiresAt = Date.now() + 43200000;
  await sbInsert(env, 'sessions', { token_hash: tokenHash, user_id: user.id, expires_at: expiresAt });
  const settings = await sbSelect(env, 'app_settings').catch(() => []); const sm = new Map((Array.isArray(settings) ? settings : []).map(s => [s.key, s.value]));
  const sessionData = { user: mapUser(user), expiresAt, demoMode: false, instanceId: sm.get('instanceId') || '' };
  return json(sessionData, 200, { 'Set-Cookie': setSessionCookie(token) });
}

async function handleSetup(env, request) {
  const admin = await sbSelect(env, 'users', { where: 'role=eq.admin&deleted_at=is.null&credential_ready=eq.1', single: true });
  if (admin) return apiError('تم إعداد المدير مسبقاً.', 409, 'SETUP_COMPLETE');
  const body = await request.json();
  const { name, username, password } = body;
  if (!name || !username || !password || password.length < 12) return apiError('بيانات غير مكتملة أو كلمة مرور ضعيفة.', 422);
  await ensureAdmin(env); // creates with default, then update
  const hashed = await hashPassword(password);
  await sbUpdate(env, 'users', 'role=eq.admin', { name, username, password_hash: hashed, credential_version: 1, credential_ready: 1 });
  const user = await sbSelect(env, 'users', { where: 'role=eq.admin&deleted_at=is.null', single: true });
  const token = randomToken(); const tokenHash = await sha256Hex(token); const expiresAt = Date.now() + 43200000;
  await sbInsert(env, 'sessions', { token_hash: tokenHash, user_id: user.id, expires_at: expiresAt });
  const st = await sbSelect(env, 'app_settings').catch(() => []); const stm = new Map((Array.isArray(st) ? st : []).map(s => [s.key, s.value]));
  return json({ user: mapUser(user), expiresAt, demoMode: false, instanceId: stm.get('instanceId') || '' }, 200, { 'Set-Cookie': setSessionCookie(token) });
}

// ═══════════════════════════════════════════════════════════════
//  PROTECTED ROUTES
// ═══════════════════════════════════════════════════════════════
async function handleLogout(request) {
  const token = getCookie(request, 'rasd_session');
  if (token) { const hash = await sha256Hex(token); await sbDelete(null, 'sessions', `token_hash=eq.${hash}`).catch(() => {}); }
  return json({ ok: true }, 200, { 'Set-Cookie': clearSessionCookie() });
}

async function handleBootstrap(env, user) {
  const isAdmin = user.role === 'admin';
  const today = todayInBaghdad(); const ws = weekStartFor(today); const logsFrom = shiftDate(today, -34);
  const [allWorkers, sitesRaw, logsRaw, allUsers, settingsRaw, supervisorsRaw, auditRaw] = await Promise.all([
    sbSelect(env, 'workers', { order: 'name.asc' }),
    sbSelect(env, 'sites', { where: 'deleted_at=is.null', order: 'name.asc' }),
    sbSelect(env, 'daily_logs', { select: '*,attendance_entries(*)', where: `work_date=gte.${logsFrom}&work_date=lte.${today}`, order: 'work_date.desc,submitted_at.desc' }),
    sbSelect(env, 'users', {}),
    sbSelect(env, 'app_settings'),
    isAdmin ? sbSelect(env, 'users', { where: 'role=eq.supervisor&deleted_at=is.null', order: 'name.asc' }) : [],
    isAdmin ? sbSelect(env, 'audit_events', { order: 'id.desc', limit: '50' }) : [],
  ]);
  const workerMap = new Map(allWorkers.map(w => [w.id, w]));
  const siteMap = new Map(sitesRaw.map(s => [s.id, s]));
  const userMap = new Map(allUsers.map(u => [u.id, u]));
  const sm = new Map(settingsRaw.map(s => [s.key, s.value]));
  const workers = allWorkers.filter(w => !w.deleted_at).map(mapWorker);
  const sites = sitesRaw.map(s => mapSite({ ...s, _supervisorName: userMap.get(s.supervisor_id)?.name }));
  const logs = (Array.isArray(logsRaw) ? logsRaw : [logsRaw]).filter(Boolean).map(log => {
    const entries = log.attendance_entries || [];
    return mapLog(log, entries, isAdmin, siteMap, userMap);
  }).map(log => ({ ...log, entries: log.entries.map(e => { const w = workerMap.get(e.workerId); return { ...e, workerName: w?.name, workerCode: w?.code }; }) }));
  const result = { user: mapUser(user), expiresAt: Date.now() + 43200000, demoMode: false, instanceId: sm.get('instanceId') || '', today, weekStart: ws, companyName: sm.get('companyName') || 'رَصد', companyLogo: sm.get('companyLogo') || '', idleLockMinutes: Number(sm.get('idleLockMinutes') || 15), workers, sites, logs };
  if (isAdmin) {
    result.supervisors = supervisorsRaw.map(u => ({ id: u.id, name: u.name, username: u.username, active: Boolean(u.active), pinReady: Boolean(u.credential_ready), allowDailyOverrides: Boolean(u.allow_daily_overrides), deletedAt: u.deleted_at }));
    result.activity = auditRaw.map(a => ({ id: a.id, action: a.action, detail: a.detail, createdAt: a.created_at, actorName: userMap.get(a.user_id)?.name || '' }));
    result.anomalies = []; result.archivePolicy = { automaticArchive: false, automaticPurge: false, weekEndDay: 5, closeTime: '23:59', retentionDays: 0, requireLocalCopy: true }; result.archivePendingLocal = 0;
  }
  return json(result);
}

async function handleListWorkers(env, user) {
  const rows = await sbSelect(env, 'workers', { where: 'deleted_at=is.null', order: 'name.asc' });
  return json(rows.map(mapWorker));
}
async function handleCreateWorker(env, request, user) {
  requireAdmin(user); const b = await request.json();
  if (!b.code || !b.name || !b.trade || !b.dailyWage) return apiError('بيانات العامل غير مكتملة.', 422);
  const id = `w-${crypto.randomUUID().slice(0, 8)}`;
  await sbInsert(env, 'workers', { id, code: b.code, name: b.name, trade: b.trade, daily_wage: b.dailyWage, active: b.active !== false ? 1 : 0, created_at: new Date().toISOString(), updated_at: new Date().toISOString() });
  return json({ id, code: b.code, name: b.name, trade: b.trade, dailyWage: b.dailyWage, active: Boolean(b.active) }, 201);
}
async function handleUpdateWorker(env, request, id, user) {
  requireAdmin(user); const b = await request.json();
  await sbUpdate(env, 'workers', `id=eq.${id}`, { code: b.code, name: b.name, trade: b.trade, daily_wage: b.dailyWage, active: b.active ? 1 : 0, updated_at: new Date().toISOString() });
  const row = await sbSelect(env, 'workers', { where: `id=eq.${id}`, single: true });
  return json(mapWorker(row));
}
async function handleDeleteWorker(env, id, user) {
  requireAdmin(user); await sbUpdate(env, 'workers', `id=eq.${id}`, { deleted_at: new Date().toISOString() });
  return json({ ok: true });
}

async function handleListSites(env, user) {
  const rows = await sbSelect(env, 'sites', { where: 'deleted_at=is.null', order: 'name.asc' });
  const users = await sbSelect(env, 'users', {});
  const um = new Map(users.map(u => [u.id, u]));
  return json(rows.map(s => mapSite({ ...s, _supervisorName: um.get(s.supervisor_id)?.name })));
}
async function handleCreateSite(env, request, user) {
  requireAdmin(user); const b = await request.json();
  const id = `s-${crypto.randomUUID().slice(0, 8)}`;
  await sbInsert(env, 'sites', { id, code: b.code, name: b.name, location: b.location, supervisor_id: b.supervisorId || null, active: b.active !== false ? 1 : 0, color: b.color || '#159777' });
  return json({ id, code: b.code, name: b.name, location: b.location, supervisorId: b.supervisorId || null, supervisorName: null, active: Boolean(b.active), color: b.color || '#159777' }, 201);
}
async function handleUpdateSite(env, request, id, user) {
  requireAdmin(user); const b = await request.json();
  await sbUpdate(env, 'sites', `id=eq.${id}`, { code: b.code, name: b.name, location: b.location, supervisor_id: b.supervisorId || null, active: b.active ? 1 : 0, color: b.color || '#159777' });
  return json({ ok: true });
}
async function handleDeleteSite(env, id, user) {
  requireAdmin(user); await sbUpdate(env, 'sites', `id=eq.${id}`, { deleted_at: new Date().toISOString() });
  return json({ ok: true });
}

async function handleAttendance(env, request, user) {
  const b = await request.json();
  const { transactionId, expectedUserId, siteId, date, expectedRevision, entries, note } = b;
  if (!transactionId || !siteId || !date || !Array.isArray(entries) || !entries.length) return apiError('بيانات الحضور غير مكتملة.', 422);
  // Idempotency
  const existingTx = await sbSelect(env, 'transactions', { where: `id=eq.${transactionId}`, single: true });
  if (existingTx) return json({ ...JSON.parse(existingTx.response), deduplicated: true });
  const site = await sbSelect(env, 'sites', { where: `id=eq.${siteId}&active=eq.1&deleted_at=is.null`, single: true });
  if (!site) return apiError('الموقع غير موجود أو غير نشط.', 404);
  const existingLog = await sbSelect(env, 'daily_logs', { where: `site_id=eq.${siteId}&work_date=eq.${date}`, single: true });
  const revision = (existingLog?.revision || 0) + 1;
  if (existingLog && existingLog.revision !== expectedRevision) return apiError('تم تعديل هذا الكشف من جهاز آخر.', 409, 'REVISION_CONFLICT');
  if (existingLog?.status === 'approved' && user.role !== 'admin') return apiError('هذا الكشف معتمد.', 409, 'LOG_APPROVED');
  const now = new Date().toISOString(); const logId = existingLog?.id || `log-${crypto.randomUUID()}`;
  // Upsert log
  if (existingLog) {
    await sbUpdate(env, 'daily_logs', `id=eq.${logId}`, { status: 'pending', revision, submitted_by: user.id, submitted_at: now, approved_by: null, approved_at: null, note: note || '' });
    await sbDelete(env, 'attendance_entries', `log_id=eq.${logId}`);
  } else {
    await sbInsert(env, 'daily_logs', { id: logId, site_id: siteId, work_date: date, status: 'pending', revision, submitted_by: user.id, submitted_at: now, approved_by: null, approved_at: null, note: note || '' });
  }
  // Insert entries
  const allWorkers = await sbSelect(env, 'workers', {});
  const wm = new Map(allWorkers.map(w => [w.id, w]));
  for (const e of entries) {
    const w = wm.get(e.workerId);
    await sbInsert(env, 'attendance_entries', { log_id: logId, worker_id: e.workerId, hours: e.hours, wage_snapshot: e.dailyWageOverride || w?.daily_wage || 50000, base_wage_snapshot: w?.daily_wage || 50000, trade_snapshot: e.tradeOverride || w?.trade || '', base_trade_snapshot: w?.trade || '', trade_override: e.tradeOverride || null, daily_wage_override: e.dailyWageOverride || null });
  }
  // Store transaction
  const result = { id: logId, siteId, date, revision, status: 'pending', transactionId, syncedAt: now };
  await sbInsert(env, 'transactions', { id: transactionId, user_id: user.id, fingerprint: await sha256Hex(JSON.stringify(b)), response: JSON.stringify(result), created_at: now });
  return json(result, existingLog ? 200 : 201);
}

async function handleListLogs(env, query, user) {
  const from = query.get('from') || shiftDate(todayInBaghdad(), -34); const to = query.get('to') || todayInBaghdad();
  const rows = await sbSelect(env, 'daily_logs', { select: '*,attendance_entries(*)', where: `work_date=gte.${from}&work_date=lte.${to}`, order: 'work_date.desc,submitted_at.desc' });
  const [allWorkers, sitesRaw, allUsers] = await Promise.all([sbSelect(env, 'workers', {}), sbSelect(env, 'sites', {}), sbSelect(env, 'users', {})]);
  const wm = new Map(allWorkers.map(w => [w.id, w])); const sm = new Map(sitesRaw.map(s => [s.id, s])); const um = new Map(allUsers.map(u => [u.id, u]));
  return json((Array.isArray(rows) ? rows : [rows]).filter(Boolean).map(log => mapLog(log, log.attendance_entries || [], user.role === 'admin', sm, um)).map(log => ({ ...log, entries: log.entries.map(e => ({ ...e, workerName: wm.get(e.workerId)?.name, workerCode: wm.get(e.workerId)?.code })) })));
}

async function handleApprove(env, request, id, user) {
  requireAdmin(user); const b = await request.json();
  const log = await sbSelect(env, 'daily_logs', { where: `id=eq.${id}`, single: true });
  if (!log) return apiError('الكشف غير موجود.', 404);
  if (log.revision !== b.expectedRevision) return apiError('تم تعديل الكشف.', 409, 'REVISION_CONFLICT');
  if (log.status === 'approved') return json({ ok: true, revision: log.revision });
  await sbUpdate(env, 'daily_logs', `id=eq.${id}`, { status: 'approved', approved_by: user.id, approved_at: new Date().toISOString(), revision: log.revision + 1 });
  return json({ ok: true, revision: log.revision + 1 });
}

async function handleReject(env, request, id, user) {
  requireAdmin(user); const b = await request.json();
  const log = await sbSelect(env, 'daily_logs', { where: `id=eq.${id}`, single: true });
  if (!log) return apiError('الكشف غير موجود.', 404);
  await sbUpdate(env, 'daily_logs', `id=eq.${id}`, { status: 'rejected', revision: log.revision + 1, note: b.reason || '', approved_by: null, approved_at: null });
  return json({ ok: true });
}

async function handleEditLog(env, request, id, user) {
  requireAdmin(user); const b = await request.json();
  const log = await sbSelect(env, 'daily_logs', { where: `id=eq.${id}`, single: true });
  if (!log) return apiError('الكشف غير موجود.', 404);
  if (log.revision !== b.expectedRevision) return apiError('تم تعديل الكشف.', 409, 'REVISION_CONFLICT');
  await sbDelete(env, 'attendance_entries', `log_id=eq.${id}`);
  const allWorkers = await sbSelect(env, 'workers', {}); const wm = new Map(allWorkers.map(w => [w.id, w]));
  for (const e of b.entries) { const w = wm.get(e.workerId); await sbInsert(env, 'attendance_entries', { log_id: id, worker_id: e.workerId, hours: e.hours, wage_snapshot: w?.daily_wage || 50000, base_wage_snapshot: w?.daily_wage || 50000, trade_snapshot: w?.trade || '', base_trade_snapshot: w?.trade || '', trade_override: null, daily_wage_override: null }); }
  await sbUpdate(env, 'daily_logs', `id=eq.${id}`, { status: 'pending', revision: log.revision + 1, approved_by: null, approved_at: null, note: b.note || '' });
  return json({ ok: true, revision: log.revision + 1 });
}

async function handleReportSite(env, query, user) {
  requireAdmin(user);
  const siteId = query.get('siteId'); const start = query.get('start'); const end = query.get('end');
  if (!siteId || !start || !end) return apiError('معاملات التقرير غير مكتملة.', 422);
  const [site, logsRaw, allWorkers] = await Promise.all([
    sbSelect(env, 'sites', { where: `id=eq.${siteId}`, single: true }),
    sbSelect(env, 'daily_logs', { select: '*,attendance_entries(*)', where: `site_id=eq.${siteId}&work_date=gte.${start}&work_date=lte.${end}&status=eq.approved` }),
    sbSelect(env, 'workers', {}),
  ]);
  if (!site) return apiError('الموقع غير موجود.', 404);
  const wm = new Map(allWorkers.map(w => [w.id, w]));
  const workerTotals = new Map();
  for (const log of (Array.isArray(logsRaw) ? logsRaw : [logsRaw]).filter(Boolean)) {
    for (const e of (log.attendance_entries || [])) {
      const w = wm.get(e.worker_id);
      const key = e.worker_id;
      const existing = workerTotals.get(key) || { workerId: key, name: w?.name || '', trade: w?.trade || '', dailyWage: w?.daily_wage || 0, totalHours: 0, totalWages: 0, rates: new Set(), trades: new Set() };
      existing.totalHours += Number(e.hours); existing.totalWages += Number(e.hours) * (e.wage_snapshot || w?.daily_wage || 0) / 8;
      existing.rates.add(e.wage_snapshot || w?.daily_wage || 0); existing.trades.add(e.trade_snapshot || w?.trade || '');
      workerTotals.set(key, existing);
    }
  }
  const rows = [...workerTotals.values()].map(r => ({ workerId: r.workerId, name: r.name, trade: [...r.trades].join(' / '), dailyWage: r.rates.size > 1 ? Math.round(r.totalWages / r.totalHours * 8 * 100) / 100 : r.dailyWage, totalHours: r.totalHours, workingDays: r.totalHours / 8, totalWages: Math.round(r.totalWages * 100) / 100, sites: [site.name], rateVaries: r.rates.size > 1 })).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  const settings = await sbSelect(env, 'app_settings'); const sm = new Map(settings.map(s => [s.key, s.value]));
  return json({ rows, totalHours: rows.reduce((s, r) => s + r.totalHours, 0), workingDays: rows.reduce((s, r) => s + r.totalHours, 0) / 8, totalWages: Math.round(rows.reduce((s, r) => s + r.totalWages, 0) * 100) / 100, workerCount: rows.length, site: { id: site.id, name: site.name, location: site.location, code: site.code }, start, end, pendingCount: 0, generatedAt: new Date().toISOString(), companyName: sm.get('companyName') || 'رَصد', companyLogo: sm.get('companyLogo') || '' });
}

async function handleReportWorkers(env, query, user) {
  requireAdmin(user);
  const start = query.get('start'); const end = query.get('end');
  if (!start || !end) return apiError('معاملات التقرير غير مكتملة.', 422);
  const [logsRaw, allWorkers, sitesRaw] = await Promise.all([
    sbSelect(env, 'daily_logs', { select: '*,attendance_entries(*)', where: `work_date=gte.${start}&work_date=lte.${end}&status=eq.approved` }),
    sbSelect(env, 'workers', {}), sbSelect(env, 'sites', {}),
  ]);
  const wm = new Map(allWorkers.map(w => [w.id, w])); const sm = new Map(sitesRaw.map(s => [s.id, s]));
  const workerTotals = new Map();
  for (const log of (Array.isArray(logsRaw) ? logsRaw : [logsRaw]).filter(Boolean)) {
    for (const e of (log.attendance_entries || [])) {
      const w = wm.get(e.worker_id); const key = e.worker_id;
      const existing = workerTotals.get(key) || { workerId: key, name: w?.name || '', trade: w?.trade || '', totalHours: 0, totalWages: 0, sites: new Set(), rates: new Set(), trades: new Set() };
      existing.totalHours += Number(e.hours); existing.totalWages += Number(e.hours) * (e.wage_snapshot || w?.daily_wage || 0) / 8;
      existing.sites.add(sm.get(log.site_id)?.name || ''); existing.rates.add(e.wage_snapshot || 0); existing.trades.add(e.trade_snapshot || w?.trade || '');
      workerTotals.set(key, existing);
    }
  }
  const rows = [...workerTotals.values()].map(r => ({ workerId: r.workerId, name: r.name, trade: [...r.trades].join(' / '), totalHours: r.totalHours, workingDays: r.totalHours / 8, totalWages: Math.round(r.totalWages * 100) / 100, sites: [...r.sites], rateVaries: r.rates.size > 1 })).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  return json({ rows, totalHours: rows.reduce((s, r) => s + r.totalHours, 0), workingDays: rows.reduce((s, r) => s + r.totalHours, 0) / 8, totalWages: Math.round(rows.reduce((s, r) => s + r.totalWages, 0) * 100) / 100, workerCount: rows.length, site: null, start, end, pendingCount: 0, generatedAt: new Date().toISOString(), companyName: '', companyLogo: '' });
}

async function handleGetSettings(env, user) {
  requireAdmin(user);
  const settings = await sbSelect(env, 'app_settings'); const sm = new Map(settings.map(s => [s.key, s.value]));
  return json({ companyName: sm.get('companyName') || 'رَصد', companyLogo: sm.get('companyLogo') || '', idleLockMinutes: Number(sm.get('idleLockMinutes') || 15), archivePolicy: { automaticArchive: false, automaticPurge: false, weekEndDay: 5, closeTime: '23:59', retentionDays: 0, requireLocalCopy: true } });
}

async function handleUpdateCompany(env, request, user) {
  requireAdmin(user); const b = await request.json();
  const settings = await sbSelect(env, 'app_settings');
  for (const [key, value] of [['companyName', b.companyName || 'رَصد'], ['companyLogo', b.companyLogo || '']]) {
    const existing = settings.find(s => s.key === key);
    if (existing) await sbUpdate(env, 'app_settings', `key=eq.${key}`, { value });
    else await sbInsert(env, 'app_settings', { key, value });
  }
  return json({ ok: true });
}

async function handleListSupervisors(env, user) {
  requireAdmin(user);
  const rows = await sbSelect(env, 'users', { where: 'role=eq.supervisor&deleted_at=is.null', order: 'name.asc' });
  return json(rows.map(u => ({ id: u.id, name: u.name, username: u.username, active: Boolean(u.active), pinReady: Boolean(u.credential_ready), allowDailyOverrides: Boolean(u.allow_daily_overrides), deletedAt: u.deleted_at })));
}

async function handleCreateSupervisor(env, request, user) {
  requireAdmin(user); const b = await request.json();
  const hashed = await hashPassword(b.pin || '0000');
  const id = `u-sup-${crypto.randomUUID().slice(0, 8)}`;
  await sbInsert(env, 'users', { id, username: b.username, password_hash: hashed, name: b.name, role: 'supervisor', active: b.active !== false ? 1 : 0, credential_kind: 'pin', credential_ready: 1, credential_version: 1, failed_attempts: 0, locked_until: 0, allow_daily_overrides: b.allowDailyOverrides ? 1 : 0 });
  return json({ id, name: b.name, username: b.username, active: Boolean(b.active), pinReady: true, allowDailyOverrides: Boolean(b.allowDailyOverrides) }, 201);
}

async function handleUpdateSupervisor(env, request, id, user) {
  requireAdmin(user); const b = await request.json();
  const data = { name: b.name, username: b.username, active: b.active ? 1 : 0, allow_daily_overrides: b.allowDailyOverrides ? 1 : 0, updated_at: new Date().toISOString() };
  if (b.pin) data.password_hash = await hashPassword(b.pin);
  await sbUpdate(env, 'users', `id=eq.${id}`, data);
  return json({ ok: true });
}

async function handleDeleteSupervisor(env, id, user) {
  requireAdmin(user); await sbUpdate(env, 'users', `id=eq.${id}`, { deleted_at: new Date().toISOString(), active: 0 });
  return json({ ok: true });
}

async function handlePayrollBalances(env, query, user) {
  requireAdmin(user);
  const siteId = query.get('siteId'); const start = query.get('start'); const end = query.get('end');
  if (!siteId || !start || !end) return apiError('معاملات غير مكتملة.', 422);
  const [site, logsRaw, allWorkers, paymentsRaw, paymentItemsRaw] = await Promise.all([
    sbSelect(env, 'sites', { where: `id=eq.${siteId}`, single: true }),
    sbSelect(env, 'daily_logs', { select: '*,attendance_entries(*)', where: `site_id=eq.${siteId}&work_date=gte.${start}&work_date=lte.${end}&status=eq.approved` }),
    sbSelect(env, 'workers', {}),
    sbSelect(env, 'payroll_payments', { where: `site_id=eq.${siteId}&status=eq.recorded` }),
    sbSelect(env, 'payroll_payment_items', {}),
  ]);
  if (!site) return apiError('الموقع غير موجود.', 404);
  const wm = new Map(allWorkers.map(w => [w.id, w]));
  // Calculate earned per worker
  const workerEarned = new Map();
  for (const log of (Array.isArray(logsRaw) ? logsRaw : [logsRaw]).filter(Boolean)) {
    for (const e of (log.attendance_entries || [])) {
      const w = wm.get(e.worker_id);
      const existing = workerEarned.get(e.worker_id) || { workerId: e.worker_id, name: w?.name || '', code: w?.code || '', trade: w?.trade || '', totalHours: 0, earned: 0 };
      existing.totalHours += Number(e.hours); existing.earned += Number(e.hours) * (e.wage_snapshot || w?.daily_wage || 0) / 8;
      workerEarned.set(e.worker_id, existing);
    }
  }
  // Calculate paid per worker
  const paidMap = new Map();
  const paymentIds = (Array.isArray(paymentsRaw) ? paymentsRaw : [paymentsRaw]).filter(Boolean).map(p => p.id);
  for (const item of (Array.isArray(paymentItemsRaw) ? paymentItemsRaw : [paymentItemsRaw]).filter(Boolean)) {
    if (paymentIds.includes(item.payment_id)) {
      paidMap.set(item.worker_id, (paidMap.get(item.worker_id) || 0) + item.amount_minor / 100);
    }
  }
  const rows = [...workerEarned.values()].map(w => {
    const paid = paidMap.get(w.workerId) || 0;
    const earned = Math.round(w.earned * 100) / 100;
    const balance = Math.max(0, Math.round((earned - paid) * 100) / 100);
    const excess = Math.max(0, Math.round((paid - earned) * 100) / 100);
    return { workerId: w.workerId, name: w.name, code: w.code, trade: w.trade, totalHours: w.totalHours, workingDays: w.totalHours / 8, earned, paid: Math.round(paid * 100) / 100, balance, excess, status: excess > 0 ? 'excess' : balance === 0 ? 'paid' : paid > 0 ? 'partial' : 'unpaid' };
  }).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  return json({ site: { id: site.id, name: site.name, code: site.code, location: site.location }, start, end, rows, workerCount: rows.length, pendingCount: 0, earned: rows.reduce((s, r) => s + r.earned, 0), paid: rows.reduce((s, r) => s + r.paid, 0), balance: rows.reduce((s, r) => s + r.balance, 0), excess: rows.reduce((s, r) => s + r.excess, 0), generatedAt: new Date().toISOString() });
}

async function handlePaymentJournal(env, query, user) {
  requireAdmin(user);
  const start = query.get('start'); const end = query.get('end'); const page = Number(query.get('page') || 1); const limit = Math.min(Number(query.get('limit') || 20), 500);
  const rows = await sbSelect(env, 'payroll_payments', { order: 'created_at.desc', limit: String(limit), offset: String((page - 1) * limit) });
  const allItems = await sbSelect(env, 'payroll_payment_items', {});
  const paymentIds = new Set(rows.map(r => r.id));
  const items = allItems.filter(i => paymentIds.has(i.payment_id));
  const payments = rows.map(r => mapPayment(r, items.filter(i => i.payment_id === r.id)));
  const totalRow = await sbSelect(env, 'payroll_payments', {});
  const total = totalRow.length;
  return json({ rows: payments, total, totalPaid: totalRow.filter(p => p.status === 'recorded').reduce((s, p) => s + p.amount_minor / 100, 0), totalVoided: totalRow.filter(p => p.status === 'voided').reduce((s, p) => s + p.amount_minor / 100, 0), page, limit });
}

async function handleCreatePayment(env, request, user) {
  requireAdmin(user); const b = await request.json();
  const { transactionId, siteId, start, end, paymentDate, method, reference, note, items } = b;
  if (!transactionId || !siteId || !items?.length) return apiError('بيانات الصرف غير مكتملة.', 422);
  // Idempotency
  const existingTx = await sbSelect(env, 'payroll_payments', { where: `transaction_id=eq.${transactionId}`, single: true });
  if (existingTx) { const allItems = await sbSelect(env, 'payroll_payment_items', { where: `payment_id=eq.${existingTx.id}` }); return json({ ...mapPayment(existingTx, allItems), deduplicated: true }); }
  const [site, allWorkers] = await Promise.all([sbSelect(env, 'sites', { where: `id=eq.${siteId}`, single: true }), sbSelect(env, 'workers', {})]);
  if (!site) return apiError('الموقع غير موجود.', 404);
  const wm = new Map(allWorkers.map(w => [w.id, w]));
  const settings = await sbSelect(env, 'app_settings'); const sm = new Map(settings.map(s => [s.key, s.value]));
  const totalMinor = items.reduce((s, i) => s + Math.round(i.amount * 100), 0);
  const paymentId = `pay-${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  const receiptNumber = `PAY-${paymentDate.slice(0, 4)}-${String(Date.now() % 1000000).padStart(6, '0')}`;
  await sbInsert(env, 'payroll_payments', { id: paymentId, transaction_id: transactionId, fingerprint: await sha256Hex(JSON.stringify(b)), receipt_number: receiptNumber, site_id: siteId, site_name: site.name, site_code: site.code, period_start: start, period_end: end, payment_date: paymentDate, method: method || 'cash', reference: reference || '', note: note || '', amount_minor: totalMinor, status: 'recorded', company_name: sm.get('companyName') || 'رَصد', company_logo: sm.get('companyLogo') || '', issued_by: user.id, issued_by_name: user.name, created_at: now });
  for (const item of items) {
    const w = wm.get(item.workerId);
    await sbInsert(env, 'payroll_payment_items', { id: `pi-${crypto.randomUUID().slice(0, 8)}`, payment_id: paymentId, worker_id: item.workerId, worker_name: w?.name || '', worker_code: w?.code || '', trade: w?.trade || '', earned_minor: 0, prior_paid_minor: 0, amount_minor: Math.round(item.amount * 100), remaining_after_minor: 0 });
  }
  const allItems = await sbSelect(env, 'payroll_payment_items', { where: `payment_id=eq.${paymentId}` });
  return json(mapPayment(await sbSelect(env, 'payroll_payments', { where: `id=eq.${paymentId}`, single: true }), allItems), 201);
}

async function handleGetPayment(env, id, user) {
  requireAdmin(user);
  const payment = await sbSelect(env, 'payroll_payments', { where: `id=eq.${id}`, single: true });
  if (!payment) return apiError('السند غير موجود.', 404);
  const items = await sbSelect(env, 'payroll_payment_items', { where: `payment_id=eq.${id}` });
  return json(mapPayment(payment, items));
}

async function handleVoidPayment(env, request, id, user) {
  requireAdmin(user); const b = await request.json();
  if (!b.reason || b.reason.length < 5) return apiError('اكتب سبباً واضحاً للإلغاء.', 422);
  await sbUpdate(env, 'payroll_payments', `id=eq.${id}`, { status: 'voided', voided_by: user.id, voided_by_name: user.name, voided_at: new Date().toISOString(), void_reason: b.reason });
  return json({ ok: true });
}

async function handleAudit(env, user) {
  requireAdmin(user);
  const rows = await sbSelect(env, 'audit_events', { order: 'id.desc', limit: '250' });
  const users = await sbSelect(env, 'users', {}); const um = new Map(users.map(u => [u.id, u]));
  return json(rows.map(a => ({ id: a.id, action: a.action, detail: a.detail, createdAt: a.created_at, actorName: um.get(a.user_id)?.name || '' })));
}

async function handleAnomalies() { return json([]); }

async function handleGetTrash(env, user) {
  requireAdmin(user);
  const [workers, sites, supervisors] = await Promise.all([
    sbSelect(env, 'workers', { where: 'deleted_at=not.is.null' }).catch(() => []),
    sbSelect(env, 'sites', { where: 'deleted_at=not.is.null' }).catch(() => []),
    sbSelect(env, 'users', { where: 'deleted_at=not.is.null' }).catch(() => []),
  ]);
  return json({
    workers: (Array.isArray(workers) ? workers : []).map(w => ({ ...mapWorker(w), deletedAt: w.deleted_at })),
    sites: (Array.isArray(sites) ? sites : []).map(s => ({ ...mapSite(s), deletedAt: s.deleted_at })),
    supervisors: (Array.isArray(supervisors) ? supervisors : []).map(u => ({ id: u.id, name: u.name, username: u.username, deletedAt: u.deleted_at })),
  });
}

async function handleRestoreTrash(env, kind, id, user) {
  requireAdmin(user);
  const table = kind === 'workers' ? 'workers' : kind === 'sites' ? 'sites' : 'users';
  await sbUpdate(env, table, `id=eq.${id}`, { deleted_at: null, active: 1 });
  return json({ ok: true });
}

// ═══════════════════════════════════════════════════════════════
//  MAIN ROUTER
// ═══════════════════════════════════════════════════════════════
export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  let path = url.pathname.replace(/^\/api/, '') || '/';
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
  const method = request.method; const query = url.searchParams;
  try {
    // ── Public ──
    if (path === '/health') return json({ ok: true });
    if (path === '/env-check') return json({ hasSupabaseUrl: !!env.SUPABASE_URL, hasSupabaseKey: !!env.SUPABASE_SERVICE_KEY, hasAdminPassword: !!env.ADMIN_PASSWORD, supabaseUrlPrefix: (env.SUPABASE_URL || '').slice(0, 30) });
    if (path === '/test-hash') {
      try { const h = await hashPassword('test123'); const u = await sbInsert(env, 'users', { id: 'test-user-' + Date.now(), username: 'testuser' + Date.now(), password_hash: h, name: 'Test User', role: 'supervisor', active: 1, credential_kind: 'pin', credential_ready: 1, credential_version: 1, failed_attempts: 0, locked_until: 0, allow_daily_overrides: 1 }); return json({ ok: true, hash: h.slice(0, 20), user: { id: u.id, username: u.username } }); } catch (e) { return json({ ok: false, error: e.message, stack: e.stack?.slice(0, 300) }); }
    }
    if (path === '/test-setup') {
      try { await ensureAdmin(env); const u = await sbSelect(env, 'users', { where: 'role=eq.admin', single: true }); return json({ ok: true, admin: u ? { id: u.id, username: u.username, name: u.name } : null }); } catch (e) { return json({ ok: false, error: e.message, stack: e.stack?.slice(0, 500) }); }
    }
    if (path === '/auth/config') return handleAuthConfig(env);
    if (path === '/auth/login' && method === 'POST') return handleLogin(env, request);
    if (path === '/auth/setup' && method === 'POST') return handleSetup(env, request);

    // ── Protected ──
    const user = await getUser(env, request);
    if (!user) return apiError('يرجى تسجيل الدخول', 401, 'UNAUTHENTICATED');

    if (path === '/auth/me') { const st = await sbSelect(env, 'app_settings').catch(() => []); const stm = new Map((Array.isArray(st) ? st : []).map(s => [s.key, s.value])); return json({ user: mapUser(user), expiresAt: Date.now() + 43200000, demoMode: false, instanceId: stm.get('instanceId') || '' }); }
    if (path === '/auth/logout' && method === 'POST') return handleLogout(request);
    if (path === '/bootstrap') return handleBootstrap(env, user);

    // Workers
    if (path === '/workers') { if (method === 'GET') return handleListWorkers(env, user); if (method === 'POST') return handleCreateWorker(env, request, user); }
    const wm = path.match(/^\/workers\/([^/]+)$/);
    if (wm) { if (method === 'PUT') return handleUpdateWorker(env, request, wm[1], user); if (method === 'DELETE') return handleDeleteWorker(env, wm[1], user); }

    // Sites
    if (path === '/sites') { if (method === 'GET') return handleListSites(env, user); if (method === 'POST') return handleCreateSite(env, request, user); }
    const sm = path.match(/^\/sites\/([^/]+)$/);
    if (sm) { if (method === 'PUT') return handleUpdateSite(env, request, sm[1], user); if (method === 'DELETE') return handleDeleteSite(env, sm[1], user); }

    // Attendance & Logs
    if (path === '/attendance' && method === 'POST') return handleAttendance(env, request, user);
    if (path === '/logs' && method === 'GET') return handleListLogs(env, query, user);
    const lm = path.match(/^\/logs\/([^/]+)$/);
    if (lm && method === 'PATCH') return handleEditLog(env, request, lm[1], user);
    const am = path.match(/^\/logs\/([^/]+)\/approve$/);
    if (am && method === 'POST') return handleApprove(env, request, am[1], user);
    const rm = path.match(/^\/logs\/([^/]+)\/reject$/);
    if (rm && method === 'POST') return handleReject(env, request, rm[1], user);

    // Reports
    if (path === '/reports/site') return handleReportSite(env, query, user);
    if (path === '/reports/workers') return handleReportWorkers(env, query, user);

    // Settings
    if (path === '/settings' && method === 'GET') return handleGetSettings(env, user);
    if (path === '/settings/company' && method === 'PUT') return handleUpdateCompany(env, request, user);

    // Supervisors
    if (path === '/supervisors') { if (method === 'GET') return handleListSupervisors(env, user); if (method === 'POST') return handleCreateSupervisor(env, request, user); }
    const supm = path.match(/^\/supervisors\/([^/]+)$/);
    if (supm) { if (method === 'PUT') return handleUpdateSupervisor(env, request, supm[1], user); if (method === 'DELETE') return handleDeleteSupervisor(env, supm[1], user); }
    const supdel = path.match(/^\/supervisors\/([^/]+)\/delete$/);
    if (supdel && method === 'POST') return handleDeleteSupervisor(env, supdel[1], user);

    // Trash
    if (path === '/trash' && method === 'GET') return handleGetTrash(env, user);
    const trashRestore = path.match(/^\/trash\/(workers|sites|supervisors)\/([^/]+)\/restore$/);
    if (trashRestore && method === 'POST') return handleRestoreTrash(env, trashRestore[1], trashRestore[2], user);

    // Payroll
    if (path === '/payroll/balances') return handlePayrollBalances(env, query, user);
    if (path === '/payroll/payments') { if (method === 'GET') return handlePaymentJournal(env, query, user); if (method === 'POST') return handleCreatePayment(env, request, user); }
    const pm = path.match(/^\/payroll\/payments\/([^/]+)$/);
    if (pm && method === 'GET') return handleGetPayment(env, pm[1], user);
    const vm = path.match(/^\/payroll\/payments\/([^/]+)\/void$/);
    if (vm && method === 'POST') return handleVoidPayment(env, request, vm[1], user);

    // Audit & Anomalies
    if (path === '/audit') return handleAudit(env, user);
    if (path === '/anomalies') return handleAnomalies();

    return apiError('المسار المطلوب غير موجود', 404);
  } catch (e) {
    console.error('API Error:', e.message, e.stack);
    return apiError(`خطأ في الخادم: ${e.message || 'غير معروف'}`, e.status || 500, e.code || 'SERVER_ERROR');
  }
}
