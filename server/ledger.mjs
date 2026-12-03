import { createHash, randomUUID } from 'node:crypto';
import { isoDate, shiftDate, summarizePayroll } from './domain.mjs';
import { fail, readSetting, saveSetting } from './security.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const defaultArchivePolicy = { automaticArchive: false, automaticPurge: false, weekEndDay: 5, closeTime: '23:59', retentionDays: 0, requireLocalCopy: true, configuredBy: null };
export function archivePolicy(db) { try { return { ...defaultArchivePolicy, ...JSON.parse(readSetting(db, 'archivePolicy', '{}')), requireLocalCopy: true }; } catch { return { ...defaultArchivePolicy }; } }

export function readLedger(db, from, to, { siteId, activeOnly = false } = {}) {
  const params = [from, to, ...(siteId ? [siteId] : [])];
  const logs = db.prepare(`SELECT l.id,l.site_id AS siteId,l.work_date AS date,l.status,l.revision,l.submitted_by AS submittedBy,l.submitted_at AS submittedAt,l.approved_by AS approvedBy,l.approved_at AS approvedAt,l.note,u.name AS submittedByName,s.name AS siteName,s.code AS siteCode,s.location AS siteLocation FROM daily_logs l JOIN sites s ON s.id=l.site_id JOIN users u ON u.id=l.submitted_by WHERE l.work_date BETWEEN ? AND ? ${siteId ? 'AND l.site_id=?' : ''} ORDER BY l.work_date DESC,l.submitted_at DESC`).all(...params);
  const entry = db.prepare(`SELECT e.worker_id AS workerId,w.name AS workerName,w.code AS workerCode,e.hours,e.wage_snapshot AS wageSnapshot,COALESCE(e.base_wage_snapshot,e.wage_snapshot) AS baseWageSnapshot,COALESCE(e.trade_snapshot,w.trade) AS tradeSnapshot,COALESCE(e.base_trade_snapshot,w.trade) AS baseTradeSnapshot,e.trade_override AS tradeOverride,e.daily_wage_override AS dailyWageOverride FROM attendance_entries e JOIN workers w ON w.id=e.worker_id WHERE e.log_id=? ORDER BY e.id`);
  const paidLogs = new Set(db.prepare(`SELECT DISTINCT a.log_id FROM payroll_payment_allocations a JOIN payroll_payments p ON p.id=a.payment_id WHERE p.status='recorded' AND a.work_date BETWEEN ? AND ? ${siteId ? 'AND a.site_id=?' : ''}`).all(...params).map(row => row.log_id));
  const live = logs.map(log => enrich({ ...log, entries: entry.all(log.id), archived: false, paymentLocked: paidLogs.has(log.id) }));
  if (activeOnly) return live;
  const found = new Set(live.map(log => `${log.siteId}:${log.date}`));
  const stored = db.prepare(`SELECT snapshot_json FROM stored_logs WHERE work_date BETWEEN ? AND ? ${siteId ? 'AND site_id=?' : ''}`).all(...params).map(row => { const log = JSON.parse(row.snapshot_json); return { ...log, archived: true, paymentLocked: paidLogs.has(log.id) }; });
  return [...live, ...stored.filter(log => !found.has(`${log.siteId}:${log.date}`))].sort((a, b) => b.date.localeCompare(a.date) || b.submittedAt.localeCompare(a.submittedAt));
}
function enrich(log) { return { ...log, workerCount: log.entries.length, totalHours: log.entries.reduce((sum, entry) => sum + entry.hours, 0), totalWages: log.entries.reduce((sum, entry) => sum + entry.hours * entry.wageSnapshot / 8, 0) }; }

export function logForUser(log, user) {
  const entries = log.entries.map(entry => ({
    workerId: entry.workerId, workerName: entry.workerName, workerCode: entry.workerCode, hours: entry.hours,
    tradeSnapshot: entry.tradeSnapshot,
    ...(entry.tradeOverride !== null && entry.tradeOverride !== undefined ? { tradeOverride: entry.tradeOverride } : {}),
    ...(entry.dailyWageOverride !== null && entry.dailyWageOverride !== undefined ? { dailyWageOverride: entry.dailyWageOverride } : {}),
    ...(user.role === 'admin' ? { wageSnapshot: entry.wageSnapshot, baseWageSnapshot: entry.baseWageSnapshot, baseTradeSnapshot: entry.baseTradeSnapshot } : {})
  }));
  const { totalWages, paymentLocked, ...safe } = log;
  return { ...safe, entries, ...(user.role === 'admin' ? { totalWages, paymentLocked } : {}) };
}

export function buildReport(db, siteId, start, end, crossSite = false) {
  if (start > end || (new Date(end) - new Date(start)) / 86400000 > 366) throw fail(422, 'اختر فترة صحيحة لا تتجاوز سنة واحدة');
  const site = crossSite ? null : db.prepare('SELECT id,name,location,code FROM sites WHERE id=?').get(siteId);
  if (!crossSite && !site) throw fail(404, 'الموقع غير موجود');
  const logs = readLedger(db, start, end, { siteId: crossSite ? undefined : siteId });
  const rows = logs.filter(log => log.status === 'approved').flatMap(log => log.entries.map(entry => ({ workerId: entry.workerId, name: entry.workerName, trade: entry.tradeSnapshot, dailyWage: entry.wageSnapshot, wageSnapshot: entry.wageSnapshot, hours: entry.hours, siteName: log.siteName })));
  return { ...summarizePayroll(rows), site, start, end, pendingCount: logs.filter(log => log.status === 'pending').length, generatedAt: new Date().toISOString(), companyName: readSetting(db, 'companyName', 'إدارة القوى العاملة'), companyLogo: readSetting(db, 'companyLogo') };
}

export function logFingerprint(log) {
  return hash({ id: log.id, siteId: log.siteId, date: log.date, status: log.status, revision: log.revision, note: log.note,
    entries: log.entries.map(entry => ({ workerId: entry.workerId, workerName: entry.workerName, workerCode: entry.workerCode, hours: entry.hours, wageSnapshot: entry.wageSnapshot, tradeSnapshot: entry.tradeSnapshot, baseWageSnapshot: entry.baseWageSnapshot, baseTradeSnapshot: entry.baseTradeSnapshot, dailyWageOverride: entry.dailyWageOverride ?? null, tradeOverride: entry.tradeOverride ?? null })).sort((a, b) => a.workerId.localeCompare(b.workerId)) });
}
export function archiveMetadata(row) { return { id: row.id, siteId: row.site_id, siteName: row.site_name, siteCode: row.site_code, start: row.start_date, end: row.end_date, contentHash: row.content_hash, workerCount: row.worker_count, totalWages: row.total_wages, complete: Boolean(row.complete), createdAt: row.created_at, localSavedAt: row.local_saved_at, localDeviceId: row.local_device_id, localMethod: row.local_method, sourceLogCount: JSON.parse(row.source_logs_json).length }; }

export function createWeeklyArchive(db, siteId, start, end, userId, audit) {
  const report = buildReport(db, siteId, start, end);
  const sourceLogs = readLedger(db, start, end, { siteId }).filter(log => log.status === 'approved');
  if (!sourceLogs.length) throw fail(422, 'لا توجد كشوف معتمدة لأرشفتها في هذه الفترة.');
  const fingerprints = sourceLogs.map(log => ({ id: log.id, revision: log.revision, hash: logFingerprint(log) })).sort((a, b) => a.id.localeCompare(b.id));
  const contentHash = hash({ site: report.site, start, end, company: report.companyName, logo: report.companyLogo, fingerprints });
  const existing = db.prepare('SELECT * FROM weekly_archives WHERE site_id=? AND start_date=? AND end_date=? AND content_hash=?').get(siteId, start, end, contentHash);
  if (existing) return { ...archiveMetadata(existing), duplicate: true };
  const id = randomUUID(); const timestamp = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('INSERT INTO weekly_archives(id,site_id,site_name,site_code,start_date,end_date,content_hash,report_json,source_logs_json,worker_count,total_wages,complete,created_at,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id, siteId, report.site.name, report.site.code, start, end, contentHash, JSON.stringify(report), JSON.stringify(sourceLogs), report.workerCount, report.totalWages, Number(report.pendingCount === 0), timestamp, userId);
    const link = db.prepare('INSERT INTO archive_log_links(archive_id,log_id,revision,content_hash) VALUES(?,?,?,?)');
    fingerprints.forEach(item => link.run(id, item.id, item.revision, item.hash));
    audit(userId, 'archives.create', id, `تمت أرشفة تقرير ${report.site.name} للفترة ${start} إلى ${end}`);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return archiveMetadata(db.prepare('SELECT * FROM weekly_archives WHERE id=?').get(id));
}

export function periodForDate(date, endDay) {
  const day = new Date(`${date}T12:00:00`).getDay();
  const end = shiftDate(date, (endDay - day + 7) % 7);
  return { start: shiftDate(end, -6), end };
}
export function closedWeekEnd(policy, now = new Date()) {
  const today = isoDate(now); const day = now.getDay();
  let end = shiftDate(today, -((day - policy.weekEndDay + 7) % 7));
  const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  if (end === today && time < policy.closeTime) end = shiftDate(end, -7);
  return end;
}

export function purgeArchivedLogs(db, { from, to, siteId, actorId, automatic = false, policy = archivePolicy(db) }, audit) {
  const logs = readLedger(db, from, to, { siteId, activeOnly: true });
  const eligible = [];
  const blocked = [];
  for (const log of logs) {
    if (log.status !== 'approved') { blocked.push({ id: log.id, reason: 'الكشف غير معتمد' }); continue; }
    const proofs = db.prepare('SELECT a.*,l.content_hash AS log_hash FROM archive_log_links l JOIN weekly_archives a ON a.id=l.archive_id WHERE l.log_id=? AND l.revision=? AND a.complete=1 AND a.local_saved_at IS NOT NULL ORDER BY a.created_at DESC').all(log.id, log.revision);
    const period = periodForDate(log.date, policy.weekEndDay);
    const proof = proofs.find(row => row.log_hash === logFingerprint(log) && (!automatic || (row.start_date <= period.start && row.end_date >= period.end && row.end_date <= to)));
    if (!proof) { blocked.push({ id: log.id, reason: 'لا توجد نسخة أرشيف مكتملة ومؤكدة على جهاز المدير تطابق آخر تعديل' }); continue; }
    eligible.push({ log, archiveId: proof.id });
  }
  if (!automatic && blocked.length) throw fail(409, `تعذّر التصفير: ${blocked.length} كشف غير معتمد أو غير مؤرشف محلياً بنسخته الأحدث. لم تُحذف أي سجلات.`, 'ARCHIVE_REQUIRED');
  if (!eligible.length) return { cleared: 0, blocked: blocked.length };
  db.exec('BEGIN IMMEDIATE');
  try {
    const insert = db.prepare('INSERT INTO stored_logs(id,site_id,work_date,snapshot_json,archive_id,stored_at) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET snapshot_json=excluded.snapshot_json,archive_id=excluded.archive_id,stored_at=excluded.stored_at');
    for (const { log, archiveId } of eligible) {
      insert.run(log.id, log.siteId, log.date, JSON.stringify({ ...log, archived: true }), archiveId, new Date().toISOString());
      db.prepare('DELETE FROM daily_logs WHERE id=? AND revision=?').run(log.id, log.revision);
    }
    audit(actorId, automatic ? 'attendance.auto-clear' : 'attendance.clear', null, `تم نقل ${eligible.length} كشفاً من السجل النشط إلى الأرشيف المحفوظ، بعد تأكيد نسخ التقارير إلى جهاز المدير`);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return { cleared: eligible.length, blocked: blocked.length };
}

export function runArchiveMaintenance(db, audit, now = new Date()) {
  const policy = archivePolicy(db);
  if (!policy.configuredBy || (!policy.automaticArchive && !policy.automaticPurge)) return { created: 0, cleared: 0 };
  const latestEnd = closedWeekEnd(policy, now);
  let created = 0;
  if (policy.automaticArchive) {
    const live = readLedger(db, shiftDate(latestEnd, -365), latestEnd, { activeOnly: true });
    const periods = new Map();
    for (const log of live) {
      const period = periodForDate(log.date, policy.weekEndDay);
      if (period.end > latestEnd || log.status !== 'approved') continue;
      periods.set(`${log.siteId}:${period.start}`, { siteId: log.siteId, ...period });
    }
    for (const period of periods.values()) {
      const result = createWeeklyArchive(db, period.siteId, period.start, period.end, policy.configuredBy, audit);
      if (!result.duplicate) created++;
    }
  }
  const cutoff = shiftDate(latestEnd, -policy.retentionDays);
  const result = policy.automaticPurge ? purgeArchivedLogs(db, { from: shiftDate(cutoff, -3660), to: cutoff, actorId: policy.configuredBy, automatic: true, policy }, audit) : { cleared: 0 };
  saveSetting(db, 'archiveLastRun', now.toISOString());
  return { created, cleared: result.cleared };
}
