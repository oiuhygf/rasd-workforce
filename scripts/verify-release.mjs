import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createServer } from 'node:net';
import { resolve, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';

const argument = process.argv[2];
assert.ok(argument, 'استخدم مجلد فك ضغط جديداً فقط: node scripts/verify-release.mjs /path/to/extracted-release');
assert.notEqual(process.platform, 'win32', 'الفحص الآلي يستخدم إشارات POSIX؛ مشغلات Windows مرفقة للتجربة الأصلية.');
const root = realpathSync(resolve(argument));
const manifest = JSON.parse(readFileSync(join(root, 'BUNDLE-MANIFEST.json'), 'utf8'));
assert.equal(manifest.package, 'rasd-workforce'); assert.ok(['production-empty', 'demo'].includes(manifest.edition));
const demo = manifest.edition === 'demo'; const expected = manifest.expectedFreshData;
assert.equal(manifest.runtimeDatabasesIncluded, false); assert.equal(manifest.privateEnvironmentFilesIncluded, false);
for (const name of ['demo.sqlite', 'production.sqlite', 'workforce.sqlite']) assert.equal(existsSync(join(root, 'data', name)), false, 'استخدم فك ضغط جديداً؛ الفحص لا يحذف قاعدة قائمة.');
assert.equal(existsSync(join(root, '.env')), false); assert.equal(JSON.parse(readFileSync(join(root, 'release-edition.json'))).edition, manifest.edition);
assert.match(readFileSync(join(root, '.env.example'), 'utf8'), /^ADMIN_PASSWORD=\s*$/m);
if (!demo) assert.equal(manifest.files.some(file => /^examples\/.*\.(xlsx|csv|pdf)$/.test(file.path)), false);
function checkManifest() {
  for (const file of manifest.files) {
    const path = realpathSync(resolve(root, file.path)); assert.ok(path.startsWith(root + sep), file.path);
    const bytes = readFileSync(path); assert.equal(bytes.length, file.bytes, file.path); assert.equal(createHash('sha256').update(bytes).digest('hex'), file.sha256, file.path);
  }
}
checkManifest();
const socket = createServer(); await new Promise(resolvePromise => socket.listen(0, '127.0.0.1', resolvePromise)); const port = socket.address().port; await new Promise(resolvePromise => socket.close(resolvePromise));
const base = `http://127.0.0.1:${port}`; const freshInstall = !existsSync(join(root, 'node_modules/express/package.json'));
async function start() {
  const launcher = demo ? 'launch-demo.mjs' : 'launch-production.mjs';
  const child = spawn(process.execPath, [join(root, 'scripts', launcher), '--no-open'], { cwd: root, detached: true, env: { ...process.env, RASD_DEMO_PORT: String(port), RASD_PORT: String(port), PORT: String(port), RASD_NO_OPEN: '1', ADMIN_PASSWORD: '', ADMIN_USERNAME: 'admin', ADMIN_NAME: '', COMPANY_NAME: '', DATABASE_PATH: join(root, expected.database) }, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = ''; let ready = false; const exited = new Promise(resolvePromise => child.once('close', (code, signal) => resolvePromise({ code, signal })));
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) { try { process.kill(-child.pid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; } }
    const fallback = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, 10000); try { await exited; } finally { clearTimeout(fallback); }
  };
  try {
    await new Promise((resolvePromise, reject) => {
      const timeout = setTimeout(() => reject(new Error(`انتهت مهلة التشغيل.\n${logs}`)), 180000);
      child.once('error', error => { clearTimeout(timeout); reject(error); }); child.once('close', code => { clearTimeout(timeout); if (!ready) reject(new Error(`فشل التشغيل (${code}).\n${logs}`)); });
      const output = chunk => { logs = `${logs}${chunk}`.slice(-100000); if (!ready && logs.includes('Rasd workforce ready')) { ready = true; clearTimeout(timeout); resolvePromise(); } };
      child.stdout.on('data', output); child.stderr.on('data', output);
    });
    assert.equal(logs.includes('جارٍ بناء الواجهة'), false, 'Prebuilt dist must run without a rebuild.'); console.log(`Verified ${manifest.edition} launcher on isolated port ${port}.`); return { stop };
  } catch (error) { await stop(); throw error; }
}
async function api(path, { method = 'GET', body, cookie } = {}) {
  const response = await fetch(base + '/api' + path, { method, signal: AbortSignal.timeout(12000), headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] };
}
let running; let browserVerified = false;
try {
  console.log('This verification writes synthetic checks only into this NEW extracted copy.'); running = await start();
  assert.equal((await api('/health')).data.ok, true);
  const response = await fetch(base); assert.equal(response.status, 200); const html = await response.text(); assert.match(html, /lang="ar"/); assert.match(html, /dir="rtl"/);
  for (const match of html.matchAll(/(?:src|href)="(\/assets\/[^\"]+)"/g)) assert.equal((await fetch(base + match[1])).status, 200, match[1]);
  for (const path of ['/attendance', '/payments', '/manifest.webmanifest', '/sw.js', '/icon-192.png', '/icon-512.png']) assert.equal((await fetch(base + path)).status, 200, path);
  assert.equal((await api('/bootstrap')).status, 401); assert.equal((await api('/auth/demo', { method: 'POST', body: { role: 'admin' } })).status, 404);
  const config = await api('/auth/config'); assert.equal(config.data.setupRequired, true); assert.equal(config.data.demoMode, demo);
  const reader = new DatabaseSync(join(root, expected.database), { readOnly: true });
  try {
    assert.equal(reader.prepare('SELECT COUNT(*) AS n FROM workers').get().n, expected.workers); assert.equal(reader.prepare('SELECT COUNT(*) AS n FROM sites').get().n, expected.sites); assert.equal(reader.prepare("SELECT COUNT(*) AS n FROM users WHERE role='supervisor'").get().n, expected.supervisors); assert.equal(reader.prepare('SELECT COUNT(*) AS n FROM payroll_payments').get().n, expected.payments);
    if (!demo) { for (const table of ['daily_logs', 'attendance_entries', 'stored_logs', 'weekly_archives', 'payroll_payment_items', 'payroll_payment_allocations', 'audit_events']) assert.equal(reader.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0, table); assert.equal(reader.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1); assert.equal(reader.prepare('SELECT credential_ready FROM users').get().credential_ready, 0); }
  } finally { reader.close(); }
  const setupCode = readFileSync(join(root, 'data/first-run-setup.txt'), 'utf8').match(/SETUP_CODE=([A-Za-z0-9_-]+)/)?.[1]; assert.ok(setupCode);
  const managerPassword = randomBytes(24).toString('base64url'); const admin = await api('/auth/setup', { method: 'POST', body: { setupCode, name: 'مدير فحص الحزمة', username: 'admin', password: managerPassword } }); assert.equal(admin.status, 200);
  const bootstrap = await api('/bootstrap', { cookie: admin.cookie }); assert.equal(bootstrap.status, 200); assert.equal(bootstrap.data.workers.length, expected.workers); assert.equal(bootstrap.data.sites.length, expected.sites); assert.equal(bootstrap.data.archivePolicy.automaticPurge, false);
  if (!demo) { assert.equal(bootstrap.data.companyName, 'رَصد'); assert.equal(bootstrap.data.companyLogo, ''); assert.equal(bootstrap.data.logs.length, 0); }
  const supervisorAccount = await api('/supervisors', { method: 'POST', cookie: admin.cookie, body: { name: 'مشرف فحص الحزمة', username: 'verify_supervisor', pin: '0042', active: true, allowDailyOverrides: true, confirmationPassword: managerPassword } }); assert.equal(supervisorAccount.status, 201);
  const worker = await api('/workers', { method: 'POST', cookie: admin.cookie, body: { code: 'BUNDLE-VERIFY-001', name: 'عامل فحص الحزمة', trade: 'بنّاء', dailyWage: 50000, active: true } }); assert.equal(worker.status, 201);
  const site = await api('/sites', { method: 'POST', cookie: admin.cookie, body: { code: 'BUNDLE-VERIFY-SITE', name: 'موقع فحص الحزمة', location: 'بغداد', supervisorId: supervisorAccount.data.id, active: true } }); assert.equal(site.status, 201);
  const supervisor = await api('/auth/login', { method: 'POST', body: { username: 'verify_supervisor', password: '0042' } }); assert.equal(supervisor.status, 200);
  const field = await api('/bootstrap', { cookie: supervisor.cookie }); assert.equal(field.status, 200); assert.equal(field.data.sites.length, 1); for (const key of ['dailyWage', 'wageSnapshot', 'totalWages']) assert.equal(JSON.stringify(field.data).includes(`"${key}"`), false, key);
  const date = bootstrap.data.today; const params = new URLSearchParams({ siteId: site.data.id, start: date, end: date }); const query = '?' + params;
  const saved = await api('/attendance', { method: 'POST', cookie: supervisor.cookie, body: { transactionId: randomUUID(), expectedUserId: supervisor.data.user.id, siteId: site.data.id, date, expectedRevision: 0, entries: [{ workerId: worker.data.id, hours: 8 }], note: '' } }); assert.equal(saved.status, 201);
  const approved = await api(`/logs/${saved.data.id}/approve`, { method: 'POST', cookie: admin.cookie, body: { expectedRevision: saved.data.revision } }); assert.equal(approved.status, 200);
  assert.equal((await api('/reports/site' + query, { cookie: supervisor.cookie })).status, 403); assert.equal((await api('/payroll/balances' + query, { cookie: supervisor.cookie })).status, 403); assert.equal((await api('/payroll/payments' + query, { cookie: supervisor.cookie })).status, 403);
  const report = await api('/reports/site' + query, { cookie: admin.cookie }); assert.equal(report.status, 200); assert.equal(report.data.totalWages, 50000); assert.equal(report.data.rows[0].workingDays, 1);
  const input = { transactionId: randomUUID(), siteId: site.data.id, start: date, end: date, paymentDate: date, method: 'cash', reference: 'فحص فك الحزمة', note: 'بيانات اختبار في نسخة الفحص المستقلة فقط', items: [{ workerId: worker.data.id, amount: 20000 }], confirmationPassword: managerPassword };
  const payment = await api('/payroll/payments', { method: 'POST', cookie: admin.cookie, body: input }); assert.equal(payment.status, 201, JSON.stringify(payment.data)); const repeated = await api('/payroll/payments', { method: 'POST', cookie: admin.cookie, body: input }); assert.equal(repeated.status, 200); assert.equal(repeated.data.id, payment.data.id);
  const recovered = await api('/payroll/transactions/' + input.transactionId, { cookie: admin.cookie }); assert.equal(recovered.data.id, payment.data.id);
  const balance = await api('/payroll/balances' + query, { cookie: admin.cookie }); assert.equal(balance.data.paid, 20000); assert.equal(balance.data.balance, 30000); assert.equal(balance.data.rows[0].status, 'partial'); assert.equal((await api('/reports/site' + query, { cookie: admin.cookie })).data.totalWages, 50000);
  const deniedEdit = await api(`/logs/${saved.data.id}`, { method: 'PATCH', cookie: admin.cookie, body: { expectedRevision: approved.data.revision, entries: [{ workerId: worker.data.id, hours: 6 }], note: '' } }); assert.equal(deniedEdit.status, 409); assert.equal(deniedEdit.data.code, 'PAID_LOG_LOCKED');
  if (process.env.RASD_VERIFY_BROWSER === '1') {
    const require = createRequire(join(root, 'package.json')); const imported = await import(pathToFileURL(require.resolve('playwright')).href); const { chromium } = imported.default || imported; const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage(); await page.goto(base + '/payments' + query.replace('siteId=', 'site=')); await page.getByLabel('اسم المستخدم', { exact: true }).fill('admin'); await page.locator('input[type="password"]').fill(managerPassword); await page.locator('form button[type="submit"]').click(); await page.getByRole('heading', { name: 'سجل صرف الرواتب', exact: true }).waitFor(); await page.locator('.payment-balances-table tbody tr').waitFor(); assert.ok((await page.locator('.payment-balances-table tbody').innerText()).includes('30,000')); browserVerified = true;
    } finally { await browser.close(); }
  }
  await running.stop(); running = undefined; running = await start();
  const nextLogin = await api('/auth/login', { method: 'POST', body: { username: 'admin', password: managerPassword } }); assert.equal(nextLogin.status, 200); const persisted = await api('/bootstrap', { cookie: nextLogin.cookie }); assert.equal(persisted.data.workers.length, expected.workers + 1); assert.equal(persisted.data.sites.length, expected.sites + 1); assert.ok(persisted.data.workers.some(row => row.code === 'BUNDLE-VERIFY-001')); assert.equal((await api('/payroll/balances' + query, { cookie: nextLogin.cookie })).data.balance, 30000); assert.equal((await api('/payroll/payments/' + payment.data.id, { cookie: nextLogin.cookie })).data.amount, 20000);
  checkManifest(); assert.equal(existsSync(join(root, '.env')), false);
  const wrong = spawnSync(process.execPath, [join(root, 'scripts', demo ? 'launch-production.mjs' : 'launch-demo.mjs'), '--check'], { cwd: root, encoding: 'utf8', timeout: 10000 }); assert.equal(wrong.status, 1, 'The other edition launcher must refuse this bundle.');
  console.log(JSON.stringify({ edition: manifest.edition, version: manifest.version, manifestFilesVerified: manifest.files.length, installedFromCleanExtraction: freshInstall, prebuiltFrontendVerified: true, initialWorkers: expected.workers, initialSites: expected.sites, initialSupervisors: expected.supervisors, initialPayments: expected.payments, emptyProductionBusinessTablesVerified: !demo, supervisorFinancialPrivacy: true, privateOwnerSetupAndPinVerified: true, disbursementIdempotencyAndRecovery: true, grossWeeklyPayrollUnchanged: true, paidAttendanceProtected: true, databaseAndPaymentsPersistAcrossRestart: true, browserVerified, sourceAndBuiltFilesUnmodified: true, platformTested: process.platform }, null, 2));
} finally { await running?.stop(); }
