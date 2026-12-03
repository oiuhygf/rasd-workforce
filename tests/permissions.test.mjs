import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openDatabase, seedDatabase, hashPassword } from '../server/db.mjs';
import { createApplication } from '../server/index.mjs';
import { isoDate, shiftDate } from '../server/domain.mjs';
import { closedWeekEnd, periodForDate } from '../server/ledger.mjs';

const PASSWORD = 'PermissionsTest@2026Strong';
let db, server, base, adminCookie, supervisorCookie;
function seedWithPassword(database, password = PASSWORD) { const prior = process.env.ADMIN_PASSWORD; if (password) process.env.ADMIN_PASSWORD = password; else delete process.env.ADMIN_PASSWORD; seedDatabase(database, true); if (prior === undefined) delete process.env.ADMIN_PASSWORD; else process.env.ADMIN_PASSWORD = prior; }
async function call(path, method = 'GET', body, cookie = adminCookie, url = base) { const response = await fetch(url + path, { method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: response.status, data: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] }; }
before(async () => {
  db = openDatabase(':memory:'); seedWithPassword(db); db.prepare("UPDATE users SET credential_ready=1,password_hash=? WHERE id='u-sup-1'").run(hashPassword('2468'));
  server = createApplication(db, { demo: true }).listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve)); base = `http://127.0.0.1:${server.address().port}/api`;
  adminCookie = (await call('/auth/login', 'POST', { username: 'admin', password: PASSWORD }, null)).cookie;
  supervisorCookie = (await call('/auth/login', 'POST', { username: 'supervisor01', password: '2468' }, null)).cookie;
});
after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); });
async function site() { const result = await call('/sites', 'POST', { code: `S-${randomUUID().slice(0, 7)}`, name: 'موقع تحقق الصلاحيات', location: 'بغداد', supervisorId: 'u-sup-1', active: true }); assert.equal(result.status, 201, JSON.stringify(result.data)); return result.data; }
async function worker() { const result = await call('/workers', 'POST', { code: `W-${randomUUID().slice(0, 7)}`, name: 'عامل تحقق الصلاحيات', trade: 'بنّاء', dailyWage: 50000, active: true }); assert.equal(result.status, 201); return result.data; }
async function log(siteId, date, entries, { cookie = adminCookie, revision = 0, recordedAt } = {}) { return call('/attendance', 'POST', { transactionId: randomUUID(), expectedUserId: cookie === supervisorCookie ? 'u-sup-1' : 'u-admin', siteId, date, expectedRevision: revision, entries, note: '', ...(recordedAt ? { recordedAt } : {}) }, cookie); }
async function approve(saved) { const response = await call(`/logs/${saved.id}/approve`, 'POST', { expectedRevision: saved.revision }); assert.equal(response.status, 200, JSON.stringify(response.data)); return { ...saved, revision: response.data.revision }; }
async function archive(siteId, start, end = start) { const result = await call('/archives', 'POST', { siteId, start, end }); assert.equal(result.status, 201, JSON.stringify(result.data)); return result.data; }
async function confirmLocal(item) { const result = await call(`/archives/${item.id}/confirm-local`, 'POST', { contentHash: item.contentHash, deviceId: 'permission-test-device', method: 'filesystem', files: [{ name: 'verified-archive.zip', sha256: 'a'.repeat(64), bytes: 120 }] }); assert.equal(result.status, 200, JSON.stringify(result.data)); }
const clear = (siteId, date, to = date) => call('/archives/clear-attendance', 'POST', { from: date, to, siteId, confirmationPassword: PASSWORD, confirmationText: 'تصفير' });

test('public demo endpoint cannot open payroll or attendance without credentials', async () => {
  assert.equal((await call('/auth/demo', 'POST', { role: 'admin' }, null)).status, 404);
  assert.equal((await call('/auth/demo', 'POST', { role: 'supervisor' }, null)).status, 404);
  for (const path of ['/bootstrap', '/workers', '/settings', '/archives']) assert.equal((await call(path, 'GET', undefined, null)).status, 401);
  assert.equal((await call('/auth/login', 'POST', { username: 'admin', password: '1234' }, null)).status, 401);
  const config = await call('/auth/config', 'GET', undefined, null); assert.equal(JSON.stringify(config.data).includes('password_hash'), false); assert.equal(JSON.stringify(config.data).includes('setupCode'), false);
});

test('first-run manager setup requires the one-time code and a strong password', async () => {
  const fresh = openDatabase(':memory:'); seedWithPassword(fresh, '');
  const local = createApplication(fresh, { demo: true, setupCode: 'OnlyForLocalSetupTest2026' }).listen(0, '127.0.0.1'); await new Promise(resolve => local.once('listening', resolve)); const url = `http://127.0.0.1:${local.address().port}/api`;
  try {
    assert.equal((await call('/auth/config', 'GET', undefined, null, url)).data.setupRequired, true);
    const input = { setupCode: 'wrong-setup-code-2026', name: 'مدير الاختبار', username: 'admin', password: PASSWORD };
    assert.equal((await call('/auth/setup', 'POST', input, null, url)).status, 403);
    assert.equal((await call('/auth/setup', 'POST', { ...input, setupCode: 'OnlyForLocalSetupTest2026', password: '1234' }, null, url)).status, 422);
    const created = await call('/auth/setup', 'POST', { ...input, setupCode: 'OnlyForLocalSetupTest2026' }, null, url); assert.equal(created.status, 200); assert.equal(created.data.user.role, 'admin');
    assert.equal((await call('/auth/setup', 'POST', { ...input, setupCode: 'OnlyForLocalSetupTest2026' }, null, url)).status, 409);
    assert.equal((await call('/bootstrap', 'GET', undefined, created.cookie, url)).status, 200);
  } finally { await new Promise(resolve => local.close(resolve)); fresh.close(); }
});

test('supervisor PIN preserves leading zeroes and resetting it revokes old sessions', async () => {
  const account = await call('/supervisors', 'POST', { name: 'مشرف رمز خاص', username: `sup${randomUUID().slice(0, 8)}`, pin: '0007', active: true, allowDailyOverrides: true, confirmationPassword: PASSWORD }); assert.equal(account.status, 201);
  const signed = await call('/auth/login', 'POST', { username: account.data.username, password: '0007' }, null); assert.equal(signed.status, 200);
  assert.equal(JSON.stringify(account.data).includes('0007'), false);
  const updated = await call(`/supervisors/${account.data.id}`, 'PUT', { name: account.data.name, username: account.data.username, pin: '0011', active: true, allowDailyOverrides: true, confirmationPassword: PASSWORD }); assert.equal(updated.status, 200);
  assert.equal((await call('/bootstrap', 'GET', undefined, signed.cookie)).status, 401);
  assert.equal((await call('/auth/login', 'POST', { username: account.data.username, password: '0007' }, null)).status, 401);
  assert.equal((await call('/auth/login', 'POST', { username: account.data.username, password: '0011' }, null)).status, 200);
  assert.equal((await call(`/supervisors/${account.data.id}`, 'PUT', { name: account.data.name, username: account.data.username, pin: '12345', confirmationPassword: PASSWORD })).status, 422);
});

test('five wrong PIN attempts lock the account until an administrator resets it', async () => {
  const account = await call('/supervisors', 'POST', { name: 'مشرف قفل الدخول', username: `sup${randomUUID().slice(0, 8)}`, pin: '2222', confirmationPassword: PASSWORD }); assert.equal(account.status, 201);
  for (let i = 0; i < 5; i++) assert.equal((await call('/auth/login', 'POST', { username: account.data.username, password: '3333' }, null)).status, 401);
  assert.equal((await call('/auth/login', 'POST', { username: account.data.username, password: '2222' }, null)).status, 429);
  await call(`/supervisors/${account.data.id}`, 'PUT', { name: account.data.name, username: account.data.username, pin: '2222', active: true, confirmationPassword: PASSWORD });
  assert.equal((await call('/auth/login', 'POST', { username: account.data.username, password: '2222' }, null)).status, 200);
});

test('daily wage and trade overrides never change the worker master or the following day', async () => {
  const location = await site(); const employee = await worker(); const yesterday = shiftDate(isoDate(), -1);
  const changed = await log(location.id, yesterday, [{ workerId: employee.id, hours: 4, dailyWageOverride: 60000, tradeOverride: 'نجّار' }], { cookie: supervisorCookie, recordedAt: `${yesterday}T09:00:00.000Z` }); assert.equal(changed.status, 201, JSON.stringify(changed.data)); await approve(changed.data);
  const following = await log(location.id, isoDate(), [{ workerId: employee.id, hours: 4 }], { cookie: supervisorCookie }); assert.equal(following.status, 201); await approve(following.data);
  const master = db.prepare('SELECT daily_wage,trade FROM workers WHERE id=?').get(employee.id); assert.equal(master.daily_wage, 50000); assert.equal(master.trade, 'بنّاء');
  const old = await call(`/reports/site?siteId=${location.id}&start=${yesterday}&end=${yesterday}`); assert.equal(old.data.totalWages, 30000); assert.equal(old.data.rows[0].trade, 'نجّار');
  const next = await call(`/reports/site?siteId=${location.id}&start=${isoDate()}&end=${isoDate()}`); assert.equal(next.data.totalWages, 25000); assert.equal(next.data.rows[0].trade, 'بنّاء');
  const publicData = await call('/bootstrap', 'GET', undefined, supervisorCookie); assert.equal(publicData.data.workers.find(worker => worker.id === employee.id).dailyWage, undefined);
  const shown = publicData.data.logs.find(item => item.id === changed.data.id).entries[0]; assert.equal(shown.dailyWageOverride, 60000); assert.equal(shown.wageSnapshot, undefined); assert.equal(shown.baseWageSnapshot, undefined);
});

test('supervisor override permission and capture-date scope are enforced on the server', async () => {
  const location = await site(); const employee = await worker(); const oldDate = shiftDate(isoDate(), -30);
  const invalid = await log(location.id, oldDate, [{ workerId: employee.id, hours: 8, dailyWageOverride: 65000 }], { cookie: supervisorCookie, recordedAt: new Date().toISOString() }); assert.equal(invalid.status, 422);
  db.prepare("UPDATE users SET allow_daily_overrides=0 WHERE id='u-sup-1'").run();
  const denied = await log(location.id, isoDate(), [{ workerId: employee.id, hours: 8, dailyWageOverride: 65000 }], { cookie: supervisorCookie }); assert.equal(denied.status, 403);
  const hours = await log(location.id, isoDate(), [{ workerId: employee.id, hours: 6 }], { cookie: supervisorCookie }); assert.equal(hours.status, 201);
  db.prepare("UPDATE users SET allow_daily_overrides=1 WHERE id='u-sup-1'").run();
});

test('company and logo settings are admin-only and reject executable SVG data', async () => {
  const input = { companyName: 'شركة الاختبار الجديدة', companyLogo: '', confirmationPassword: PASSWORD };
  assert.equal((await call('/settings/company', 'PUT', input, supervisorCookie)).status, 403);
  assert.equal((await call('/settings/company', 'PUT', { ...input, confirmationPassword: 'incorrect-password' })).status, 403);
  assert.equal((await call('/settings/company', 'PUT', { ...input, companyLogo: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' })).status, 422);
  assert.equal((await call('/settings/company', 'PUT', input)).status, 200);
  assert.equal((await call('/auth/config', 'GET', undefined, null)).data.companyName, input.companyName);
});

test('deleting a worker removes them from entry/search while keeping history and allowing restoration', async () => {
  const location = await site(); const employee = await worker(); const date = shiftDate(isoDate(), -36);
  const saved = await log(location.id, date, [{ workerId: employee.id, hours: 8 }]); await approve(saved.data);
  assert.equal((await call(`/workers/${employee.id}/delete`, 'POST', { confirmationPassword: 'wrong-password' })).status, 403);
  assert.equal((await call(`/workers/${employee.id}/delete`, 'POST', { confirmationPassword: PASSWORD })).status, 200);
  assert.equal((await call('/workers')).data.some(row => row.id === employee.id), false);
  assert.equal((await call(`/reports/site?siteId=${location.id}&start=${date}&end=${date}`)).data.totalWages, 50000);
  assert.equal((await call('/trash')).data.workers.some(row => row.id === employee.id), true);
  assert.equal((await call(`/trash/workers/${employee.id}/restore`, 'POST', { confirmationPassword: PASSWORD })).status, 200);
  assert.equal((await call('/workers')).data.some(row => row.id === employee.id), true);
});

test('deleting a site blocks new attendance without deleting its financial reports', async () => {
  const location = await site(); const employee = await worker(); const date = shiftDate(isoDate(), -37); const saved = await log(location.id, date, [{ workerId: employee.id, hours: 8 }]); await approve(saved.data);
  assert.equal((await call(`/sites/${location.id}/delete`, 'POST', { confirmationPassword: PASSWORD }, supervisorCookie)).status, 403);
  assert.equal((await call(`/sites/${location.id}/delete`, 'POST', { confirmationPassword: PASSWORD })).status, 200);
  assert.equal((await call('/sites')).data.some(row => row.id === location.id), false);
  assert.equal((await log(location.id, isoDate(), [{ workerId: employee.id, hours: 8 }])).status, 404);
  assert.equal((await call(`/reports/site?siteId=${location.id}&start=${date}&end=${date}`)).data.totalWages, 50000);
  assert.equal((await call(`/trash/sites/${location.id}/restore`, 'POST', { confirmationPassword: PASSWORD })).status, 200);
});

test('archive copies are immutable, versioned, and mandatory before attendance clearing', async () => {
  const location = await site(); const employee = await worker(); const date = shiftDate(isoDate(), -40); let saved = await log(location.id, date, [{ workerId: employee.id, hours: 8 }]); saved.data = await approve(saved.data);
  const original = await archive(location.id, date); assert.equal((await archive(location.id, date)).id, original.id);
  assert.equal((await call(`/archives/${original.id}`, 'GET', undefined, supervisorCookie)).status, 403);
  assert.equal((await clear(location.id, date)).status, 409);
  await confirmLocal(original);
  const changed = await call(`/logs/${saved.data.id}`, 'PATCH', { expectedRevision: saved.data.revision, entries: [{ workerId: employee.id, hours: 12 }], note: 'تعديل بعد الأرشفة' }); assert.equal(changed.status, 200);
  assert.equal((await clear(location.id, date)).status, 409);
  await approve({ id: saved.data.id, revision: changed.data.revision }); assert.equal((await clear(location.id, date)).status, 409);
  const latest = await archive(location.id, date); assert.notEqual(latest.id, original.id); await confirmLocal(latest);
  const result = await clear(location.id, date); assert.equal(result.status, 200, JSON.stringify(result.data)); assert.equal(result.data.cleared, 1);
  assert.equal(db.prepare('SELECT id FROM daily_logs WHERE id=?').get(saved.data.id), undefined);
  assert.ok(db.prepare('SELECT id FROM stored_logs WHERE id=?').get(saved.data.id));
  assert.equal((await call(`/reports/site?siteId=${location.id}&start=${date}&end=${date}`)).data.totalWages, 75000);
  assert.equal((await call(`/archives/${original.id}`)).data.report.totalWages, 50000);
  const lookup = await call(`/logs?from=${date}&to=${date}`); assert.equal(lookup.data.find(row => row.id === saved.data.id).archived, true);
  assert.equal((await log(location.id, date, [{ workerId: employee.id, hours: 8 }])).status, 409);
});

test('automatic clearing runs only after a completed week and a confirmed local archive copy', async () => {
  const location = await site(); const employee = await worker(); const end = closedWeekEnd({ weekEndDay: 5, closeTime: '23:59' }); const start = shiftDate(end, -6);
  const saved = await log(location.id, start, [{ workerId: employee.id, hours: 8 }]); await approve(saved.data);
  const disabled = await call('/archives/run-maintenance', 'POST', { confirmationPassword: PASSWORD }); assert.equal(disabled.data.cleared, 0);
  const policy = { automaticArchive: true, automaticPurge: true, weekEndDay: 5, closeTime: '23:59', retentionDays: 0, confirmationPassword: PASSWORD };
  assert.equal((await call('/settings/archive-policy', 'PUT', policy, supervisorCookie)).status, 403); assert.equal((await call('/settings/archive-policy', 'PUT', policy)).status, 200);
  await call('/archives/run-maintenance', 'POST', { confirmationPassword: PASSWORD }); assert.ok(db.prepare('SELECT id FROM daily_logs WHERE id=?').get(saved.data.id));
  const item = (await call('/archives')).data.find(row => row.siteId === location.id && row.start === start && row.end === end); assert.ok(item); await confirmLocal(item);
  await call('/archives/run-maintenance', 'POST', { confirmationPassword: PASSWORD }); assert.equal(db.prepare('SELECT id FROM daily_logs WHERE id=?').get(saved.data.id), undefined);
  assert.equal((await call(`/reports/site?siteId=${location.id}&start=${start}&end=${end}`)).data.totalWages, 50000);
});

test('server rejects submissions from a different application instance', async () => {
  const location = await site(); const result = await call('/attendance', 'POST', { transactionId: randomUUID(), expectedUserId: 'u-admin', expectedInstanceId: 'another-installation', siteId: location.id, date: isoDate(), expectedRevision: 0, entries: [{ workerId: 'w1', hours: 8 }], note: '' });
  assert.equal(result.status, 403); assert.equal(result.data.code, 'IDENTITY_MISMATCH');
});
