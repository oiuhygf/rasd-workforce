import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import { ADMIN_PASSWORD, configureTestSupervisor, signInAdmin, signInSupervisor } from './auth-helpers';

test.beforeAll(async ({ request }) => { await configureTestSupervisor(request); });
async function fixture(request: APIRequestContext, count = 2) {
  expect((await request.post('/api/auth/login', { data: { username: 'admin', password: ADMIN_PASSWORD } })).status()).toBe(200);
  const bootstrap = await (await request.get('/api/bootstrap')).json(); const value = new Date(`${bootstrap.weekStart}T12:00:00Z`); value.setUTCDate(value.getUTCDate() - 7); const date = value.toISOString().slice(0, 10);
  const site = await (await request.post('/api/sites', { data: { code: `EP-${randomUUID().slice(0, 6)}`, name: `موقع صرف تجريبي ${randomUUID().slice(0, 5)}`, location: 'بغداد', supervisorId: 'u-sup-1', active: true } })).json(); const workers = [];
  for (let index = 0; index < count; index++) workers.push(await (await request.post('/api/workers', { data: { code: `PW-${randomUUID().slice(0, 6)}`, name: `عامل صرف تجريبي ${index + 1}`, trade: 'نجّار', dailyWage: 40000, active: true } })).json());
  const saved = await (await request.post('/api/attendance', { data: { transactionId: randomUUID(), expectedUserId: 'u-admin', siteId: site.id, date, expectedRevision: 0, entries: workers.map(worker => ({ workerId: worker.id, hours: 8 })), note: '' } })).json(); expect((await request.post(`/api/logs/${saved.id}/approve`, { data: { expectedRevision: saved.revision } })).status()).toBe(200);
  return { site, workers, date, today: bootstrap.today, log: saved, path: `/payments?site=${site.id}&start=${date}&end=${date}` };
}
async function open(page: Page, path: string) { await page.goto(path); await signInAdmin(page); }
async function clean(request: APIRequestContext, f: Awaited<ReturnType<typeof fixture>>) { await request.post(`/api/sites/${f.site.id}/delete`, { data: { confirmationPassword: ADMIN_PASSWORD } }); for (const worker of f.workers) await request.post(`/api/workers/${worker.id}/delete`, { data: { confirmationPassword: ADMIN_PASSWORD } }); }
async function register(request: APIRequestContext, f: Awaited<ReturnType<typeof fixture>>, amount = 10000) {
  const response = await request.post('/api/payroll/payments', { data: { transactionId: randomUUID(), siteId: f.site.id, start: f.date, end: f.date, paymentDate: f.today, method: 'cash', reference: 'اختبار واجهة الصرف', note: '', items: [{ workerId: f.workers[0].id, amount }], confirmationPassword: ADMIN_PASSWORD } }); expect(response.status()).toBe(201); return response.json();
}
async function savedIntent(page: Page) { return page.evaluate(() => new Promise<any>(resolve => { const request = indexedDB.open('rasd-workforce-v1'); request.onsuccess = () => { const db = request.result; const store = db.transaction('meta').objectStore('meta'); const keys = store.getAllKeys(); keys.onsuccess = () => { const key = keys.result.find(key => String(key).startsWith('paymentIntent:')); if (!key) { db.close(); resolve(undefined); return; } const read = store.get(key); read.onsuccess = () => { resolve(read.result); db.close(); }; }; }; })); }
const balances = async (request: APIRequestContext, f: Awaited<ReturnType<typeof fixture>>) => (await request.get(`/api/payroll/balances?siteId=${f.site.id}&start=${f.date}&end=${f.date}`)).json();

test('full and partial disbursements retain keyboard focus and produce a printable receipt', async ({ page, request }, testInfo) => {
  const f = await fixture(request);
  try {
    await open(page, f.path); await expect(page.locator('.payment-balances-table tbody tr')).toHaveCount(2);
    await page.getByLabel('تحديد أصحاب الرصيد في الصفحة', { exact: true }).check(); await page.getByRole('button', { name: 'صرف المحدد (2)', exact: true }).click(); const dialog = page.getByRole('dialog', { name: 'تسجيل صرف رواتب', exact: true });
    await dialog.getByLabel(`مبلغ صرف ${f.workers[0].name}`, { exact: true }).fill('10000');
    const reference = dialog.getByLabel('مرجع الصرف', { exact: true }); await reference.pressSequentially('PAYMENT-FOCUS-2026', { delay: 30 }); await expect(reference).toHaveValue('PAYMENT-FOCUS-2026'); await expect(reference).toBeFocused();
    const password = dialog.getByLabel('كلمة مرور تأكيد الصرف', { exact: true }); await password.pressSequentially(ADMIN_PASSWORD, { delay: 25 }); await expect(password).toHaveValue(ADMIN_PASSWORD); await expect(password).toBeFocused();
    await dialog.getByRole('button', { name: 'تأكيد تسجيل الصرف', exact: true }).click(); await expect(page.locator('.payment-receipt-sheet')).toHaveCount(1); await expect(page.locator('.receipt-grand-total')).toContainText('50,000');
    const result = await balances(request, f); expect(result.paid).toBe(50000); expect(result.balance).toBe(30000); expect(result.rows.find((row: any) => row.workerId === f.workers[0].id).status).toBe('partial'); expect(result.rows.find((row: any) => row.workerId === f.workers[1].id).status).toBe('paid');
    await page.emulateMedia({ media: 'print' }); await expect(page.locator('.sidebar')).toBeHidden(); await expect(page.getByRole('button', { name: 'طباعة سند الصرف', exact: true })).toBeHidden(); await page.evaluate(() => document.fonts.ready);
    const pdf = await page.pdf({ path: testInfo.outputPath('payment-receipt.pdf'), preferCSSPageSize: true, printBackground: true, displayHeaderFooter: false }); expect((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length).toBe(1);
    await page.emulateMedia({ media: 'screen' }); await page.screenshot({ path: testInfo.outputPath('payment-receipt.png'), fullPage: true });
    await page.getByRole('button', { name: 'العودة لسجل الصرف', exact: true }).click(); await expect(page.locator('.payment-balances-table tbody')).toContainText('صرف جزئي'); await expect(page.locator('.payment-balances-table tbody')).toContainText('مكتمل الصرف');
    await page.locator('.payment-balances-table tbody tr').filter({ hasText: f.workers[0].code }).getByRole('button', { name: 'تسجيل صرف', exact: true }).click(); await page.getByRole('dialog').getByLabel('كلمة مرور تأكيد الصرف', { exact: true }).fill(ADMIN_PASSWORD); await page.getByRole('dialog').getByRole('button', { name: 'تأكيد تسجيل الصرف', exact: true }).click();
    await expect(page.locator('.receipt-grand-total')).toContainText('30,000'); expect((await balances(request, f)).balance).toBe(0);
  } finally { await clean(request, f); }
});

test('journal exports actual XLSX records and documents a void without erasing the receipt', async ({ page, request }, testInfo) => {
  const f = await fixture(request, 1); const payment = await register(request, f, 23000);
  try {
    await open(page, f.path); await page.getByRole('tab', { name: 'سجل السندات', exact: true }).click(); await expect(page.locator('.payment-journal-table tbody tr')).toHaveCount(1);
    const downloadPromise = page.waitForEvent('download'); await page.getByRole('button', { name: 'تصدير Excel', exact: true }).click(); const download = await downloadPromise; await download.saveAs(testInfo.outputPath('payment-journal.xlsx'));
    const book = new ExcelJS.Workbook(); await book.xlsx.readFile((await download.path())!); expect(book.worksheets).toHaveLength(3); expect(book.worksheets[0].views[0].rightToLeft).toBe(true); expect(book.worksheets[0].getCell('A2').value).toBe(payment.receiptNumber); expect(book.worksheets[0].getCell('G2').value).toBe(23000); expect(book.worksheets[1].getCell('H2').value).toBe(23000);
    await page.getByRole('button', { name: 'عرض السند', exact: true }).click(); await expect(page.locator('.receipt-document-type')).toContainText(payment.receiptNumber); await page.getByRole('button', { name: 'إلغاء قيد الصرف', exact: true }).click(); const dialog = page.getByRole('dialog');
    const reason = dialog.getByLabel('سبب إلغاء قيد الصرف', { exact: true }); await reason.pressSequentially('PAYMENT ENTERED BY MISTAKE', { delay: 20 }); await expect(reason).toHaveValue('PAYMENT ENTERED BY MISTAKE'); await expect(reason).toBeFocused();
    await dialog.getByRole('checkbox').check(); await dialog.getByLabel('كلمة مرور تأكيد العملية', { exact: true }).fill(ADMIN_PASSWORD); await dialog.getByRole('button', { name: 'تأكيد إلغاء قيد الصرف', exact: true }).click(); await expect(dialog).toHaveCount(0); await expect(page.locator('.receipt-void-notice')).toContainText('PAYMENT ENTERED BY MISTAKE');
    expect((await balances(request, f)).balance).toBe(40000); expect((await (await request.get(`/api/payroll/payments/${payment.id}`)).json()).status).toBe('voided');
  } finally { await clean(request, f); }
});

test('a committed payment with a lost response is recovered after reload without duplicate payment', async ({ page, request }) => {
  const f = await fixture(request, 1); let intercepted = false; let posts = 0; page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/api/payroll/payments')) posts++; });
  await page.route('**/api/payroll/payments', async route => { if (route.request().method() === 'POST' && !intercepted) { intercepted = true; const response = await route.fetch(); expect(response.status()).toBe(201); await route.abort('failed'); } else await route.continue(); });
  try {
    await open(page, f.path); await page.getByRole('button', { name: 'تسجيل صرف', exact: true }).click(); const dialog = page.getByRole('dialog'); await dialog.getByLabel(/^مبلغ صرف/).fill('10000'); await dialog.getByLabel('كلمة مرور تأكيد الصرف', { exact: true }).fill(ADMIN_PASSWORD); await dialog.getByRole('button', { name: 'تأكيد تسجيل الصرف', exact: true }).click();
    await expect(dialog.locator('.inline-error')).toBeVisible(); await expect(dialog.locator('.payment-frozen-notice')).toBeVisible(); await expect(dialog.getByLabel(/^مبلغ صرف/)).toBeDisabled();
    const pending = await savedIntent(page); expect(pending.packet.encrypted).toBe(true); expect(JSON.stringify(pending)).not.toContain('"amount"'); expect(JSON.stringify(pending)).not.toContain(ADMIN_PASSWORD); expect((await balances(request, f)).paid).toBe(10000);
    await page.reload(); await signInAdmin(page); await expect(page.locator('.payment-pending-intent')).toBeVisible(); await page.getByRole('button', { name: 'التحقق من الطلب السابق', exact: true }).click(); await expect(page.locator('.receipt-grand-total')).toContainText('10,000'); expect(posts).toBe(1);
    const journal = await (await request.get(`/api/payroll/payments?siteId=${f.site.id}&start=${f.date}&end=${f.date}`)).json(); expect(journal.total).toBe(1); expect(journal.rows[0].transactionId).toBe(pending.transactionId); expect(await savedIntent(page)).toBeUndefined();
  } finally { await page.unroute('**/api/payroll/payments'); await clean(request, f); }
});

test('an unsent encrypted request resumes with its original UUID and needs explicit confirmation', async ({ page, request }) => {
  const f = await fixture(request, 1);
  await page.route('**/api/payroll/payments', route => route.request().method() === 'POST' ? route.abort('failed') : route.continue());
  try {
    await open(page, f.path); await page.getByRole('button', { name: 'تسجيل صرف', exact: true }).click(); await page.getByRole('dialog').getByLabel(/^مبلغ صرف/).fill('12000'); await page.getByRole('dialog').getByLabel('كلمة مرور تأكيد الصرف', { exact: true }).fill(ADMIN_PASSWORD); await page.getByRole('dialog').getByRole('button', { name: 'تأكيد تسجيل الصرف', exact: true }).click(); await expect(page.getByRole('dialog').locator('.inline-error')).toBeVisible();
    const pending = await savedIntent(page); expect((await balances(request, f)).paid).toBe(0); await page.unroute('**/api/payroll/payments'); await page.reload(); await signInAdmin(page);
    await page.getByRole('button', { name: 'التحقق من الطلب السابق', exact: true }).click(); const dialog = page.getByRole('dialog'); await expect(dialog.getByLabel(/^مبلغ صرف/)).toHaveValue('12000'); await expect(dialog.getByLabel(/^مبلغ صرف/)).toBeDisabled(); expect((await balances(request, f)).paid).toBe(0);
    await dialog.getByLabel('كلمة مرور تأكيد الصرف', { exact: true }).fill(ADMIN_PASSWORD); await dialog.getByRole('button', { name: 'إعادة محاولة الطلب نفسه', exact: true }).click(); await expect(page.locator('.receipt-grand-total')).toContainText('12,000');
    const journal = await (await request.get(`/api/payroll/payments?siteId=${f.site.id}&start=${f.date}&end=${f.date}`)).json(); expect(journal.total).toBe(1); expect(journal.rows[0].transactionId).toBe(pending.transactionId);
  } finally { await page.unroute('**/api/payroll/payments'); await clean(request, f); }
});

test('paid source attendance is visibly read-only in attendance and review', async ({ page, request }) => {
  const f = await fixture(request, 1); await register(request, f, 40000);
  try {
    await open(page, `/attendance?site=${f.site.id}&date=${f.date}`); await expect(page.locator('.attendance-status-notice')).toContainText('مرتبط بصرف رواتب'); await expect(page.locator('.hours-controls input')).toBeDisabled(); await expect(page.getByRole('button', { name: 'تعديل الكشف', exact: true })).toHaveCount(0);
    await page.goto(`/review?site=${f.site.id}&date=${f.date}`); await signInAdmin(page); await page.getByRole('button', { name: 'مراجعة', exact: true }).click(); const dialog = page.getByRole('dialog'); await expect(dialog).toContainText('مرتبط بصرف رواتب'); await expect(dialog.locator('.hours-review-input')).toBeDisabled(); await expect(dialog.getByRole('button', { name: 'إرجاع للتعديل', exact: true })).toBeDisabled();
  } finally { await clean(request, f); }
});

test('weekly form links to the same site and period without changing its eight columns', async ({ page, request }) => {
  const f = await fixture(request, 1);
  try {
    await open(page, `/reports?site=${f.site.id}`); await page.getByLabel('بداية فترة التقرير', { exact: true }).fill(f.date); await page.getByLabel('نهاية فترة التقرير', { exact: true }).fill(f.date); await page.getByRole('button', { name: 'عرض التقرير', exact: true }).click(); await expect(page.locator('.weekly-form-table thead th')).toHaveCount(8);
    await page.getByRole('button', { name: 'سجل الصرف للفترة', exact: true }).click(); await expect(page.getByRole('heading', { name: 'سجل صرف الرواتب', exact: true })).toBeVisible(); await expect(page.getByLabel('موقع سجل الصرف', { exact: true })).toHaveValue(f.site.id); await expect(page.getByLabel('بداية استحقاق الصرف', { exact: true })).toHaveValue(f.date); await expect(page.getByLabel('نهاية استحقاق الصرف', { exact: true })).toHaveValue(f.date); await expect(page.locator('.payment-balances-table tbody tr')).toHaveCount(1);
  } finally { await clean(request, f); }
});

test('the mobile payment register confines table scrolling and supervisors cannot open it', async ({ page, request }) => {
  const f = await fixture(request, 1); await page.setViewportSize({ width: 390, height: 844 });
  try {
    await open(page, f.path); await expect(page.locator('.payment-balances-table tbody tr')).toHaveCount(1); expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await page.getByRole('button', { name: 'تسجيل صرف', exact: true }).click(); await expect(page.getByRole('dialog')).toBeVisible(); const reference = page.getByRole('dialog').getByLabel('مرجع الصرف', { exact: true }); await reference.pressSequentially('MOBILE-OK', { delay: 20 }); await expect(reference).toHaveValue('MOBILE-OK'); await expect(reference).toBeFocused(); await page.getByRole('dialog').getByRole('button', { name: 'إلغاء', exact: true }).click();
    await page.getByRole('button', { name: 'فتح القائمة الرئيسية', exact: true }).click(); await page.locator('.profile-button').click(); await page.getByRole('button', { name: 'حساب مشرف الموقع', exact: true }).click(); await signInSupervisor(page); await expect(page.getByRole('heading', { name: 'تسجيل الحضور', exact: true })).toBeVisible(); expect(await page.evaluate(() => fetch('/api/payroll/payments?start=2026-01-01&end=2026-01-02').then(response => response.status))).toBe(403);
    await page.goto('/payments'); await signInSupervisor(page); await expect(page.getByRole('heading', { name: 'تسجيل الحضور', exact: true })).toBeVisible(); await expect(page.getByRole('heading', { name: 'سجل صرف الرواتب', exact: true })).toHaveCount(0);
  } finally { await clean(request, f); }
});

test('receipt pagination keeps signatures and totals on separate A4 pages', async ({ page, request }, testInfo) => {
  const f = await fixture(request, 1); const payment = await register(request, f); const items = Array.from({ length: 16 }, (_, index) => ({ ...payment.items[0], id: randomUUID(), workerId: randomUUID(), workerName: `عامل سند تجريبي ${index + 1}`, workerCode: `PR-${index + 1}` })); const sample = { ...payment, items, amount: items.reduce((sum, item) => sum + item.amount, 0) };
  await page.route(`**/api/payroll/payments/${payment.id}`, route => route.fulfill({ json: sample }));
  try {
    await open(page, `/payments?payment=${payment.id}`); await expect(page.locator('.payment-receipt-sheet')).toHaveCount(2); await expect(page.locator('.receipt-signatures')).toHaveCount(2); await page.evaluate(() => document.fonts.ready); const pdf = await page.pdf({ path: testInfo.outputPath('multi-page-receipt.pdf'), preferCSSPageSize: true, printBackground: true, displayHeaderFooter: false }); expect((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length).toBe(2);
  } finally { await page.unroute(`**/api/payroll/payments/${payment.id}`); await clean(request, f); }
});
