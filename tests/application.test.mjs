import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openDatabase, seedDatabase, hashPassword, verifyPassword } from '../server/db.mjs';
import { createApplication } from '../server/index.mjs';
import { summarizePayroll, findAnomalies, dateSchema, submissionSchema, isoDate, shiftDate } from '../server/domain.mjs';

const TEST_ADMIN_PASSWORD = 'SecurePayrollTests@2026!';
let db, server, base, adminCookie, supervisorCookie;
before(async () => {
  const old = process.env.ADMIN_PASSWORD; process.env.ADMIN_PASSWORD = TEST_ADMIN_PASSWORD;
  db = openDatabase(':memory:'); seedDatabase(db, true);
  if (old === undefined) delete process.env.ADMIN_PASSWORD; else process.env.ADMIN_PASSWORD = old;
  db.prepare("UPDATE users SET password_hash=?,credential_kind='pin',credential_ready=1 WHERE id='u-sup-1'").run(hashPassword('2468'));
  server = createApplication(db, { demo: true }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}/api`;
  const admin = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: TEST_ADMIN_PASSWORD }) });
  adminCookie = admin.headers.get('set-cookie').split(';')[0];
  const supervisor = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'supervisor01', password: '2468' }) });
  supervisorCookie = supervisor.headers.get('set-cookie').split(';')[0];
});
after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); });
async function request(path, method = 'GET', body, role = 'admin', extraHeaders = {}) {
  const response = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json', ...(role ? { Cookie: role === 'admin' ? adminCookie : supervisorCookie } : {}), ...extraHeaders }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json(), headers: response.headers };
}
const submission = (siteId, date, entries, role = 'admin', expectedRevision = 0) => ({ transactionId: randomUUID(), expectedUserId: role === 'admin' ? 'u-admin' : 'u-sup-1', siteId, date, entries, expectedRevision, note: '' });
async function submitAndApprove(payload) {
  const saved = await request('/attendance', 'POST', payload, payload.expectedUserId === 'u-admin' ? 'admin' : 'supervisor');
  assert.ok([200, 201].includes(saved.status), JSON.stringify(saved.data));
  const approved = await request(`/logs/${saved.data.id}/approve`, 'POST', { expectedRevision: saved.data.revision });
  assert.equal(approved.status, 200); return { ...saved.data, revision: approved.data.revision };
}

test('payroll calculates exactly 5.25 days and 210,000 for 42 hours at 40,000/day', () => {
  const report = summarizePayroll([{ workerId: 'a', name: 'أحمد', trade: 'بنّاء', dailyWage: 40000, hours: 20 }, { workerId: 'a', name: 'أحمد', trade: 'بنّاء', dailyWage: 40000, hours: 22 }]);
  assert.equal(report.rows[0].workingDays, 5.25); assert.equal(report.totalWages, 210000); assert.equal(report.workerCount, 1);
});
test('payroll preserves partial shifts and pays overtime at the specified hourly rate', () => {
  const report = summarizePayroll([4, 6, 12].map(hours => ({ workerId: 'a', name: 'عامل', trade: 'نجار', dailyWage: 55000, hours })));
  assert.equal(report.totalHours, 22); assert.equal(report.workingDays, 2.75); assert.equal(report.totalWages, 151250);
});
test('historical wage snapshots and weighted daily rate remain accurate', () => {
  const report = summarizePayroll([{ workerId: 'a', name: 'عامل', trade: 'فنّي', dailyWage: 40000, wageSnapshot: 40000, hours: 8 }, { workerId: 'a', name: 'عامل', trade: 'فنّي', dailyWage: 80000, wageSnapshot: 80000, hours: 8 }]);
  assert.equal(report.totalWages, 120000); assert.equal(report.rows[0].dailyWage, 60000); assert.equal(report.rows[0].rateVaries, true);
});
test('anomaly thresholds apply exclusively to workers at multiple sites on the same date', () => {
  const pair = total => [{ workerId: 'a', name: 'عامل', date: '2026-12-01', hours: 8, siteName: 'الأول', logId: 'l1' }, { workerId: 'a', name: 'عامل', date: '2026-12-01', hours: total - 8, siteName: 'الثاني', logId: 'l2' }];
  assert.equal(findAnomalies(pair(12)).length, 0); assert.equal(findAnomalies(pair(13))[0].severity, 'warning'); assert.equal(findAnomalies(pair(16))[0].severity, 'warning'); assert.equal(findAnomalies(pair(17))[0].severity, 'critical');
  assert.equal(findAnomalies(pair(18).map(row => ({ ...row, siteName: 'موقع واحد' }))).length, 0);
  assert.equal(findAnomalies(pair(18).map((row, i) => ({ ...row, date: `2026-12-0${i + 1}` }))).length, 0);
});
test('date validation rejects impossible calendar dates', () => { assert.equal(dateSchema.safeParse('2026-02-30').success, false); assert.equal(dateSchema.safeParse('2028-02-29').success, true); assert.equal(dateSchema.safeParse('2026-13-01').success, false); });
test('submission validation rejects duplicate workers and non-quarter-hour values', () => {
  const payload = submission('s1', isoDate(), [{ workerId: 'w1', hours: 8 }, { workerId: 'w1', hours: 6 }]);
  assert.equal(submissionSchema.safeParse(payload).success, false); payload.entries = [{ workerId: 'w1', hours: 8.1 }]; assert.equal(submissionSchema.safeParse(payload).success, false); payload.entries[0].hours = 8.25; assert.equal(submissionSchema.safeParse(payload).success, true);
});
test('passwords use independently salted hashes and timing-safe verification', () => { const a = hashPassword('correct horse battery'); const b = hashPassword('correct horse battery'); assert.notEqual(a, b); assert.equal(verifyPassword('correct horse battery', a), true); assert.equal(verifyPassword('incorrect', a), false); });
test('unauthenticated API requests are denied and responses are not cached', async () => { const result = await request('/bootstrap', 'GET', undefined, null); assert.equal(result.status, 401); assert.match(result.headers.get('cache-control'), /no-store/); });
test('HTTPS demo sessions support a partitioned embedded preview cookie', async () => {
  const result = await request('/auth/login', 'POST', { username: 'admin', password: TEST_ADMIN_PASSWORD }, null, { 'X-Forwarded-Proto': 'https' });
  assert.equal(result.status, 200); const cookie = result.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/); assert.match(cookie, /Secure/); assert.match(cookie, /Partitioned/); assert.match(cookie, /SameSite=None/);
});
test('admin bootstrap includes 248 workers, sites, and wage data', async () => { const { status, data } = await request('/bootstrap'); assert.equal(status, 200); assert.equal(data.workers.length, 248); assert.equal(data.sites.length, 8); assert.ok(data.workers.every(worker => Number.isInteger(worker.dailyWage))); });
test('supervisor bootstrap never includes wages, financial totals, or other sites', async () => {
  const { data, status } = await request('/bootstrap', 'GET', undefined, 'supervisor'); assert.equal(status, 200); assert.equal(data.sites.length, 1); assert.equal(data.sites[0].id, 's1'); assert.ok(data.logs.every(log => log.siteId === 's1'));
  const json = JSON.stringify(data); for (const key of ['dailyWage', 'wageSnapshot', 'totalWages', 'supervisors', 'anomalies']) assert.equal(json.includes(`\"${key}\"`), false, `${key} must be absent`);
});
test('supervisors cannot access reports or mutate worker master data', async () => {
  assert.equal((await request(`/reports/site?siteId=s1&start=${isoDate()}&end=${isoDate()}`, 'GET', undefined, 'supervisor')).status, 403);
  assert.equal((await request('/workers', 'POST', { code: 'NO', name: 'غير مسموح', trade: 'عامل', dailyWage: 1 }, 'supervisor')).status, 403);
  assert.equal((await request('/attendance', 'POST', submission('s2', shiftDate(isoDate(), -40), [{ workerId: 'w1', hours: 8 }], 'supervisor'), 'supervisor')).status, 403);
});
test('persistent transaction UUIDs make retries idempotent and reject changed content', async () => {
  const payload = submission('s1', shiftDate(isoDate(), -40), [{ workerId: 'w1', hours: 8 }], 'supervisor');
  const first = await request('/attendance', 'POST', payload, 'supervisor'); assert.equal(first.status, 201);
  const second = await request('/attendance', 'POST', payload, 'supervisor'); assert.equal(second.status, 200); assert.equal(second.data.deduplicated, true); assert.equal(first.data.id, second.data.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM attendance_entries WHERE log_id=?').get(first.data.id).count, 1);
  const altered = await request('/attendance', 'POST', { ...payload, entries: [{ workerId: 'w1', hours: 10 }] }, 'supervisor'); assert.equal(altered.status, 409); assert.equal(altered.data.code, 'IDEMPOTENCY_CONFLICT');
});
test('optimistic revisions stop simultaneous clients from overwriting a daily log', async () => {
  const date = shiftDate(isoDate(), -41); const payload = submission('s1', date, [{ workerId: 'w2', hours: 8 }], 'supervisor');
  const results = await Promise.all([request('/attendance', 'POST', payload, 'supervisor'), request('/attendance', 'POST', { ...payload, transactionId: randomUUID(), entries: [{ workerId: 'w2', hours: 10 }] }, 'supervisor')]);
  assert.deepEqual(results.map(result => result.status).sort(), [201, 409]); assert.equal(db.prepare('SELECT COUNT(*) AS count FROM daily_logs WHERE site_id=? AND work_date=?').get('s1', date).count, 1);
});
test('approved logs cannot be overwritten by a supervisor', async () => {
  const payload = submission('s1', shiftDate(isoDate(), -42), [{ workerId: 'w3', hours: 8 }], 'supervisor'); const saved = await submitAndApprove(payload);
  const changed = await request('/attendance', 'POST', { ...payload, transactionId: randomUUID(), expectedRevision: saved.revision, entries: [{ workerId: 'w3', hours: 12 }] }, 'supervisor'); assert.equal(changed.status, 409); assert.equal(changed.data.code, 'LOG_APPROVED');
});
test('site payroll excludes all other sites and all unapproved logs; cross-site audit combines them', async () => {
  const worker = await request('/workers', 'POST', { code: 'TEST-SCOPE', name: 'عامل اختبار النطاق', trade: 'بنّاء', dailyWage: 40000, active: true }); assert.equal(worker.status, 201);
  const start = shiftDate(isoDate(), -45); const end = shiftDate(start, 1); const workerId = worker.data.id;
  const first = await submitAndApprove(submission('s1', start, [{ workerId, hours: 20 }]));
  await submitAndApprove(submission('s1', end, [{ workerId, hours: 22 }])); await submitAndApprove(submission('s2', start, [{ workerId, hours: 10 }]));
  await request('/attendance', 'POST', submission('s3', start, [{ workerId, hours: 6 }]));
  let site = await request(`/reports/site?siteId=s1&start=${start}&end=${end}`); assert.equal(site.data.totalHours, 42); assert.equal(site.data.rows[0].workingDays, 5.25); assert.equal(site.data.totalWages, 210000);
  const combined = await request(`/reports/workers?start=${start}&end=${end}`); assert.equal(combined.data.totalHours, 52); assert.equal(combined.data.totalWages, 260000); assert.equal(combined.data.rows[0].sites.length, 2);
  await request(`/workers/${workerId}`, 'PUT', { code: 'TEST-SCOPE', name: 'عامل اختبار النطاق', trade: 'بنّاء', dailyWage: 80000, active: true });
  site = await request(`/reports/site?siteId=s1&start=${start}&end=${end}`); assert.equal(site.data.totalWages, 210000, 'historical reports must not change after wage edits');
  const resubmitted = await request('/attendance', 'POST', submission('s1', start, [{ workerId, hours: 20 }], 'admin', first.revision)); assert.equal(resubmitted.status, 200);
  await request(`/logs/${first.id}/approve`, 'POST', { expectedRevision: resubmitted.data.revision });
  site = await request(`/reports/site?siteId=s1&start=${start}&end=${end}`); assert.equal(site.data.totalWages, 210000, 'resubmission must retain existing wage snapshots');
  await request(`/workers/${workerId}`, 'DELETE'); site = await request(`/reports/site?siteId=s1&start=${start}&end=${end}`); assert.equal(site.data.totalWages, 210000, 'archival must retain past payroll');
});
test('worker import is validated atomically and upserts by worker code', async () => {
  const count = db.prepare('SELECT COUNT(*) AS count FROM workers').get().count;
  const invalid = await request('/workers/import', 'POST', { rows: [{ code: 'IMPORT-01', name: 'عامل للاستيراد', trade: 'بنّاء', dailyWage: 50000, active: true }, { code: 'IMPORT-02', name: 'عامل غير صالح', trade: 'نجّار', dailyWage: -1, active: true }] }); assert.equal(invalid.status, 422); assert.equal(db.prepare('SELECT COUNT(*) AS count FROM workers').get().count, count);
  const row = { code: 'IMPORT-01', name: 'عامل استيراد صالح', trade: 'بنّاء', dailyWage: 50000, active: true };
  const imported = await request('/workers/import', 'POST', { rows: [row] }); assert.equal(imported.data.created, 1);
  const updated = await request('/workers/import', 'POST', { rows: [{ ...row, dailyWage: 55000 }] }); assert.equal(updated.data.updated, 1); assert.equal(updated.data.created, 0);
  const duplicate = await request('/workers/import', 'POST', { rows: [row, row] }); assert.equal(duplicate.status, 422);
});
test('invalid hours, future attendance dates, and wrong-session submissions are rejected', async () => {
  const basePayload = submission('s1', shiftDate(isoDate(), -50), [{ workerId: 'w1', hours: 8 }]);
  for (const hours of [0, -1, 24.5, 1.1]) assert.equal((await request('/attendance', 'POST', { ...basePayload, entries: [{ workerId: 'w1', hours }] })).status, 422);
  assert.equal((await request('/attendance', 'POST', { ...basePayload, date: shiftDate(isoDate(), 1) })).status, 422);
  assert.equal((await request('/attendance', 'POST', { ...basePayload, expectedUserId: 'u-sup-1' })).status, 403);
});
test('write requests from untrusted web origins are rejected', async () => { const result = await request('/workers', 'POST', {}, 'admin', { Origin: 'https://untrusted.example' }); assert.equal(result.status, 403); assert.equal(result.data.code, 'ORIGIN_REJECTED'); });
test('report ranges are validated, including maximum range length', async () => { assert.equal((await request('/reports/site?siteId=s1&start=2026-12-31&end=2026-01-01')).status, 422); assert.equal((await request('/reports/site?siteId=s1&start=2020-01-01&end=2026-01-01')).status, 422); });
test('site creation, supervisor assignment, and archival preserve referential data', async () => {
  const created = await request('/sites', 'POST', { code: 'TEST-SITE', name: 'موقع اختبار الإدارة', location: 'بغداد', supervisorId: 'u-sup-1', active: true }); assert.equal(created.status, 201);
  const updated = await request(`/sites/${created.data.id}`, 'PUT', { code: 'TEST-SITE', name: 'موقع اختبار محدّث', location: 'بغداد، المنصور', supervisorId: 'u-sup-1', active: true }); assert.equal(updated.status, 200);
  assert.equal((await request(`/sites/${created.data.id}`, 'DELETE')).status, 200);
  assert.equal((await request('/attendance', 'POST', submission(created.data.id, isoDate(), [{ workerId: 'w1', hours: 8 }]))).status, 404);
});
test('production startup refuses to reuse a demonstration database', () => {
  assert.throws(() => seedDatabase(db, false), /Database mode does not match/);
});
test('successful operations create an attributable audit history', async () => { const { data } = await request('/audit'); assert.ok(data.length > 4); assert.ok(data.some(event => event.action === 'attendance.approve' && event.actorName)); assert.ok(data.some(event => event.action === 'workers.import')); });
