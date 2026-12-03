import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openDatabase, seedDatabase, hashPassword } from '../server/db.mjs';
import { createApplication } from '../server/index.mjs';
import { isoDate, shiftDate } from '../server/domain.mjs';

const PASSWORD = 'DisbursementTests@2026Strong';
let db, server, base, adminCookie, supervisorCookie;
async function call(path, method = 'GET', body, cookie = adminCookie) {
  const response = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] };
}
before(async () => {
  const prior = process.env.ADMIN_PASSWORD; process.env.ADMIN_PASSWORD = PASSWORD;
  db = openDatabase(':memory:'); seedDatabase(db, true);
  if (prior === undefined) delete process.env.ADMIN_PASSWORD; else process.env.ADMIN_PASSWORD = prior;
  db.prepare("UPDATE users SET credential_ready=1,password_hash=? WHERE id='u-sup-1'").run(hashPassword('2468'));
  server = createApplication(db, { demo: true }).listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve)); base = `http://127.0.0.1:${server.address().port}/api`;
  adminCookie = (await call('/auth/login', 'POST', { username: 'admin', password: PASSWORD }, null)).cookie;
  supervisorCookie = (await call('/auth/login', 'POST', { username: 'supervisor01', password: '2468' }, null)).cookie;
});
after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); });
async function log(siteId, date, entries, approved = true) {
  const payload = { transactionId: randomUUID(), expectedUserId: 'u-admin', siteId, date, expectedRevision: 0, entries, note: '' };
  const saved = await call('/attendance', 'POST', payload); assert.equal(saved.status, 201, JSON.stringify(saved.data));
  if (!approved) return { ...saved.data, payload };
  const result = await call(`/logs/${saved.data.id}/approve`, 'POST', { expectedRevision: saved.data.revision }); assert.equal(result.status, 200);
  return { ...saved.data, revision: result.data.revision, payload };
}
async function fixture({ hours = [8, 8], wage = 40000, count = 1 } = {}) {
  const site = await call('/sites', 'POST', { code: `PAY-${randomUUID().slice(0, 8)}`, name: 'موقع اختبار سجل الصرف', location: 'بغداد', supervisorId: 'u-sup-1', active: true }); assert.equal(site.status, 201);
  const workers = [];
  for (let i = 0; i < count; i++) {
    const worker = await call('/workers', 'POST', { code: `PW-${randomUUID().slice(0, 8)}`, name: `عامل اختبار صرف ${i + 1}`, trade: 'نجّار', dailyWage: wage, active: true }); assert.equal(worker.status, 201); workers.push(worker.data);
  }
  const start = shiftDate(isoDate(), -60); const end = shiftDate(start, hours.length - 1); const logs = [];
  for (const [index, value] of hours.entries()) logs.push(await log(site.data.id, shiftDate(start, index), workers.map(worker => ({ workerId: worker.id, hours: value }))));
  return { site: site.data, workers, start, end, logs };
}
function body(f, items, extra = {}) { return { transactionId: randomUUID(), siteId: f.site.id, start: f.start, end: f.end, paymentDate: isoDate(), method: 'cash', reference: '', note: '', items: items || f.workers.map(worker => ({ workerId: worker.id, amount: 40000 })), confirmationPassword: PASSWORD, ...extra }; }
const balance = (f, start = f.start, end = f.end) => call(`/payroll/balances?siteId=${f.site.id}&start=${start}&end=${end}`);
const pay = (f, items, extra) => call('/payroll/payments', 'POST', body(f, items, extra));

test('approved earnings are site-exclusive, historical, and unaffected by pending attendance', async () => {
  const f = await fixture({ hours: [8, 4] });
  await log(f.site.id, shiftDate(f.end, 1), [{ workerId: f.workers[0].id, hours: 8 }], false);
  await log('s2', f.start, [{ workerId: f.workers[0].id, hours: 10 }]);
  db.prepare('UPDATE workers SET daily_wage=90000 WHERE id=?').run(f.workers[0].id);
  const result = await balance(f, f.start, shiftDate(f.end, 1)); assert.equal(result.status, 200); assert.equal(result.data.earned, 60000); assert.equal(result.data.paid, 0); assert.equal(result.data.balance, 60000); assert.equal(result.data.pendingCount, 1); assert.equal(result.data.rows[0].workingDays, 1.5); assert.equal(result.data.rows[0].status, 'unpaid');
});

test('payment records and balances are denied to supervisors and anonymous sessions', async () => {
  const f = await fixture(); const input = body(f);
  const paths = [`/payroll/balances?siteId=${f.site.id}&start=${f.start}&end=${f.end}`, `/payroll/payments?start=${f.start}&end=${f.end}`, '/payroll/payments/unknown'];
  for (const cookie of [null, supervisorCookie]) {
    for (const path of paths) assert.equal((await call(path, 'GET', undefined, cookie)).status, cookie ? 403 : 401);
    assert.equal((await call('/payroll/payments', 'POST', input, cookie)).status, cookie ? 403 : 401);
    assert.equal((await call('/payroll/payments/unknown/void', 'POST', {}, cookie)).status, cookie ? 403 : 401);
  }
});

test('one receipt supports full and partial payments with immutable names and branding', async () => {
  const f = await fixture({ count: 2 });
  const payment = await pay(f, [{ workerId: f.workers[0].id, amount: 80000 }, { workerId: f.workers[1].id, amount: 20000 }], { method: 'bank', reference: 'اختبار حوالة', note: 'سند اصطناعي' });
  assert.equal(payment.status, 201, JSON.stringify(payment.data)); assert.match(payment.data.receiptNumber, /^PAY-\d{4}-\d{6}$/); assert.equal(payment.data.amount, 100000); assert.equal(payment.data.items.length, 2);
  const rows = (await balance(f)).data.rows; assert.equal(rows.find(row => row.workerId === f.workers[0].id).status, 'paid'); assert.equal(rows.find(row => row.workerId === f.workers[1].id).status, 'partial'); assert.equal(rows.find(row => row.workerId === f.workers[1].id).balance, 60000);
  db.prepare('UPDATE workers SET name=? WHERE id=?').run('اسم العامل بعد إصدار السند', f.workers[0].id); db.prepare('UPDATE sites SET name=? WHERE id=?').run('اسم الموقع بعد إصدار السند', f.site.id);
  const frozen = await call(`/payroll/payments/${payment.data.id}`); assert.deepEqual(frozen.data, payment.data);
  assert.equal((await call(`/reports/site?siteId=${f.site.id}&start=${f.start}&end=${f.end}`)).data.totalWages, 160000, 'gross weekly form is not reduced by payment registration');
});

test('a stable transaction UUID deduplicates retries and rejects changed content', async () => {
  const f = await fixture({ count: 2 }); const input = body(f); const before = db.prepare('SELECT COUNT(*) AS n FROM payroll_payments').get().n;
  const first = await call('/payroll/payments', 'POST', input); assert.equal(first.status, 201);
  const second = await call('/payroll/payments', 'POST', { ...input, items: [...input.items].reverse() }); assert.equal(second.status, 200); assert.equal(second.data.id, first.data.id); assert.equal(second.data.deduplicated, true);
  const changed = await call('/payroll/payments', 'POST', { ...input, note: 'محتوى مختلف' }); assert.equal(changed.status, 409); assert.equal(changed.data.code, 'PAYMENT_IDEMPOTENCY_CONFLICT');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payroll_payments').get().n, before + 1); assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='payroll.disburse' AND target_id=?").get(first.data.id).n, 1);
});

test('overpayment rolls back the whole receipt, including otherwise valid workers', async () => {
  const f = await fixture({ count: 2 }); const before = db.prepare('SELECT COUNT(*) AS n FROM payroll_payment_items').get().n;
  const result = await pay(f, [{ workerId: f.workers[0].id, amount: 40000 }, { workerId: f.workers[1].id, amount: 80000.01 }]); assert.equal(result.status, 409); assert.equal(result.data.code, 'PAYMENT_BALANCE_CHANGED');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM payroll_payment_items').get().n, before); assert.equal((await balance(f)).data.paid, 0);
});

test('simultaneous full-balance submissions cannot pay the same earnings twice', async () => {
  const f = await fixture({ hours: [8] }); const results = await Promise.all([pay(f), pay(f)]); assert.deepEqual(results.map(result => result.status).sort(), [201, 409]); assert.equal((await balance(f)).data.paid, 40000); assert.equal((await balance(f)).data.balance, 0);
});

test('simultaneous retries of the same UUID create only one accounting record', async () => {
  const f = await fixture({ hours: [8] }); const input = body(f); const results = await Promise.all([call('/payroll/payments', 'POST', input), call('/payroll/payments', 'POST', input)]); assert.deepEqual(results.map(result => result.status).sort(), [200, 201]); assert.equal(results[0].data.id, results[1].data.id); assert.equal((await balance(f)).data.paid, 40000);
});

test('overlapping work periods count previous source allocations, not period labels', async () => {
  const f = await fixture(); const first = await pay(f, undefined, { start: f.end }); assert.equal(first.status, 201);
  const combined = await balance(f); assert.equal(combined.data.earned, 80000); assert.equal(combined.data.paid, 40000); assert.equal(combined.data.balance, 40000);
  assert.equal((await pay(f, [{ workerId: f.workers[0].id, amount: 80000 }])).status, 409); assert.equal((await pay(f)).status, 201);
  for (const date of [f.start, f.end]) { const day = (await balance(f, date, date)).data; assert.equal(day.balance, 0); assert.equal(day.paid, 40000); assert.equal((await pay(f, undefined, { start: date, end: date })).status, 409); }
  assert.equal((await balance(f)).data.paid, 80000);
});

test('integer minor units preserve fractional-shift totals and support cent-level partial payments', async () => {
  const f = await fixture({ hours: [0.25, 0.25, 0.25, 0.25], wage: 1 }); const report = await call(`/reports/site?siteId=${f.site.id}&start=${f.start}&end=${f.end}`);
  assert.equal((await balance(f)).data.earned, report.data.totalWages); assert.equal(report.data.totalWages, 0.13);
  assert.equal((await pay(f, [{ workerId: f.workers[0].id, amount: 0.04 }])).status, 201); assert.equal((await balance(f)).data.balance, 0.09); assert.equal((await pay(f, [{ workerId: f.workers[0].id, amount: 0.09 }])).status, 201); assert.equal((await balance(f)).data.paid, 0.13); assert.equal((await balance(f)).data.balance, 0);
});

test('payment validation rejects duplicate workers, invalid cents, dates, and missing password', async () => {
  const f = await fixture(); const input = body(f); const changes = [
    { transactionId: 'not-a-uuid' }, { items: [] }, { items: [input.items[0], input.items[0]] }, { items: [{ workerId: f.workers[0].id, amount: 0 }] }, { items: [{ workerId: f.workers[0].id, amount: 1.111 }] }, { paymentDate: shiftDate(isoDate(), 1) }, { start: f.end, end: f.start }, { start: shiftDate(f.end, -400) }, { paymentDate: '2026-02-30' }, { method: 'automatic-transfer' }, { unexpected: true }
  ];
  for (const change of changes) assert.equal((await call('/payroll/payments', 'POST', { ...input, ...change })).status, 422, JSON.stringify(change));
  assert.equal((await call('/payroll/payments', 'POST', { ...input, confirmationPassword: '' })).status, 422); assert.equal((await call('/payroll/payments', 'POST', { ...input, confirmationPassword: 'incorrect-password' })).status, 403); assert.equal((await balance(f)).data.paid, 0);
});

test('paid attendance cannot be edited, rejected, or resubmitted with a new UUID', async () => {
  const f = await fixture({ hours: [8] }); const saved = f.logs[0]; assert.equal((await pay(f)).status, 201);
  const edited = await call(`/logs/${saved.id}`, 'PATCH', { expectedRevision: saved.revision, entries: [{ workerId: f.workers[0].id, hours: 6 }], note: '' }); assert.equal(edited.status, 409); assert.equal(edited.data.code, 'PAID_LOG_LOCKED');
  const rejected = await call(`/logs/${saved.id}/reject`, 'POST', { expectedRevision: saved.revision, reason: 'إرجاع كشف مدفوع' }); assert.equal(rejected.status, 409); assert.equal(rejected.data.code, 'PAID_LOG_LOCKED');
  const resubmitted = await call('/attendance', 'POST', { ...saved.payload, transactionId: randomUUID(), expectedRevision: saved.revision }); assert.equal(resubmitted.status, 409); assert.equal(resubmitted.data.code, 'PAID_LOG_LOCKED');
  assert.equal((await call('/attendance', 'POST', saved.payload)).status, 200, 'original attendance retries remain idempotent');
  const log = (await call(`/logs?from=${f.start}&to=${f.end}`)).data.find(row => row.id === saved.id); assert.equal(log.status, 'approved'); assert.equal(log.paymentLocked, true);
  const supervisorLog = (await call(`/logs?from=${f.start}&to=${f.end}`, 'GET', undefined, supervisorCookie)).data.find(row => row.id === saved.id); assert.equal(supervisorLog.paymentLocked, undefined); assert.equal(supervisorLog.totalWages, undefined);
});

test('documented voiding retains the receipt, reopens balances, and unlocks attendance', async () => {
  const f = await fixture({ hours: [8] }); const paid = await pay(f); assert.equal(paid.status, 201);
  const input = { confirmationPassword: PASSWORD, reason: 'قيد اختبار أُدخل بالخطأ دون صرف فعلي', moneyReturnedOrRecordMistaken: true };
  assert.equal((await call(`/payroll/payments/${paid.data.id}/void`, 'POST', { ...input, moneyReturnedOrRecordMistaken: false })).status, 422); assert.equal((await call(`/payroll/payments/${paid.data.id}/void`, 'POST', { ...input, reason: 'لا' })).status, 422); assert.equal((await call(`/payroll/payments/${paid.data.id}/void`, 'POST', { ...input, confirmationPassword: 'incorrect-password' })).status, 403);
  const voided = await call(`/payroll/payments/${paid.data.id}/void`, 'POST', input); assert.equal(voided.status, 200); assert.equal(voided.data.status, 'voided'); assert.equal(voided.data.voidReason, input.reason); assert.ok(voided.data.voidedAt); assert.equal(voided.data.amount, 40000); assert.equal(voided.data.items.length, 1);
  assert.equal((await balance(f)).data.paid, 0); assert.equal((await balance(f)).data.balance, 40000);
  assert.equal((await call(`/payroll/payments/${paid.data.id}/void`, 'POST', input)).status, 200); assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='payroll.void' AND target_id=?").get(paid.data.id).n, 1);
  const edited = await call(`/logs/${f.logs[0].id}`, 'PATCH', { expectedRevision: f.logs[0].revision, entries: [{ workerId: f.workers[0].id, hours: 6 }], note: '' }); assert.equal(edited.status, 200); assert.equal((await balance(f)).data.earned, 0, 'edited unapproved attendance is not payable');
  assert.equal((await call(`/payroll/payments/${paid.data.id}`, 'DELETE')).status, 404);
});

test('archiving and clearing paid attendance preserve allocations and remaining entitlements', async () => {
  const f = await fixture(); const paid = await pay(f); assert.equal(paid.status, 201);
  const archive = await call('/archives', 'POST', { siteId: f.site.id, start: f.start, end: f.end }); assert.equal(archive.status, 201);
  const confirmed = await call(`/archives/${archive.data.id}/confirm-local`, 'POST', { contentHash: archive.data.contentHash, deviceId: 'payment-test-device', method: 'filesystem', files: [{ name: 'verified-payment-test.zip', sha256: 'a'.repeat(64), bytes: 120 }] }); assert.equal(confirmed.status, 200);
  const cleared = await call('/archives/clear-attendance', 'POST', { from: f.start, to: f.end, siteId: f.site.id, confirmationPassword: PASSWORD, confirmationText: 'تصفير' }); assert.equal(cleared.status, 200, JSON.stringify(cleared.data)); assert.equal(cleared.data.cleared, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM daily_logs WHERE site_id=?').get(f.site.id).n, 0); assert.equal((await balance(f)).data.paid, 40000); assert.equal((await balance(f)).data.balance, 40000);
  assert.equal((await call(`/payroll/payments/${paid.data.id}`)).data.amount, 40000); assert.equal((await pay(f)).status, 201); assert.equal((await balance(f)).data.balance, 0);
});

test('journal searches frozen workers and receipt references, retains voids, and paginates accurately', async () => {
  const f = await fixture(); const first = await pay(f, [{ workerId: f.workers[0].id, amount: 1000 }], { reference: 'اختبار-بحث-صرف' }); const second = await pay(f, [{ workerId: f.workers[0].id, amount: 2000 }]);
  await call(`/payroll/payments/${first.data.id}/void`, 'POST', { confirmationPassword: PASSWORD, reason: 'اختبار إلغاء قيد الصرف', moneyReturnedOrRecordMistaken: true });
  const query = `/payroll/payments?siteId=${f.site.id}&start=${f.start}&end=${f.end}`; const result = await call(query + '&limit=1'); assert.equal(result.status, 200); assert.equal(result.data.total, 2); assert.equal(result.data.rows.length, 1); assert.equal(result.data.totalPaid, 2000); assert.equal(result.data.totalVoided, 1000); assert.equal(result.data.rows[0].id, second.data.id);
  assert.equal((await call(query + '&limit=1&page=2')).data.rows[0].id, first.data.id); assert.equal((await call(query + '&query=' + encodeURIComponent('اختبار-بحث-صرف'))).data.total, 1); assert.equal((await call(query + '&query=' + encodeURIComponent(f.workers[0].code))).data.total, 2);
  assert.equal((await call(query + '&limit=501')).status, 422); assert.equal((await call(query + '&page=0')).status, 422);
});

test('fresh production creates only an unconfigured owner, never business or demonstration records', () => {
  const keys = ['ADMIN_PASSWORD', 'ADMIN_NAME', 'COMPANY_NAME']; const prior = Object.fromEntries(keys.map(key => [key, process.env[key]])); for (const key of keys) delete process.env[key];
  const fresh = openDatabase(':memory:');
  try {
    assert.deepEqual(seedDatabase(fresh, false), { created: true, demo: false }); assert.deepEqual(seedDatabase(fresh, false), { created: false, demo: false });
    for (const table of ['workers', 'sites', 'daily_logs', 'attendance_entries', 'stored_logs', 'weekly_archives', 'payroll_payments', 'payroll_payment_items', 'payroll_payment_allocations', 'audit_events']) assert.equal(fresh.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0, table);
    const owner = fresh.prepare('SELECT role,credential_ready,name FROM users').all(); assert.equal(owner.length, 1); assert.equal(owner[0].role, 'admin'); assert.equal(owner[0].credential_ready, 0); assert.equal(fresh.prepare("SELECT value FROM app_settings WHERE key='companyName'").get().value, 'رَصد');
  } finally { fresh.close(); for (const key of keys) { if (prior[key] === undefined) delete process.env[key]; else process.env[key] = prior[key]; } }
});
