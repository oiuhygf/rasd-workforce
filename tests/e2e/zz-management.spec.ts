import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { ADMIN_PASSWORD, configureTestSupervisor, signInAdmin, signInSupervisor } from './auth-helpers';

test.beforeAll(async ({ request }) => { await configureTestSupervisor(request); });
async function adminApi(request: APIRequestContext) { const response = await request.post('/api/auth/login', { data: { username: 'admin', password: ADMIN_PASSWORD } }); expect(response.status()).toBe(200); }
async function open(page: Page, path = '/') { await page.goto(path); await signInAdmin(page); }
async function confirm(page: Page, label: string, password = ADMIN_PASSWORD) { const modal = page.getByRole('dialog'); await modal.getByLabel('كلمة مرور تأكيد العملية', { exact: true }).fill(password); await modal.getByRole('button', { name: label, exact: true }).click(); }

 test('company identity and a private four-digit supervisor PIN are managed through the UI', async ({ page, request }) => {
  await adminApi(request); const original = await (await request.get('/api/settings')).json();
  const username = `pin${randomUUID().slice(0, 7)}`; let createdId: string | undefined;
  try {
    await open(page, '/settings'); await expect(page.getByRole('heading', { name: 'الإعدادات والصلاحيات', exact: true })).toBeVisible();
    await page.getByLabel('اسم الشركة', { exact: false }).fill('شركة تجربة الصلاحيات');
    await page.locator('input[type=file]').setInputFiles(resolve('public/icon-192.png'));
    await expect(page.locator('.company-logo-preview img')).toBeVisible();
    await page.getByRole('button', { name: 'حفظ بيانات الشركة', exact: true }).click(); await confirm(page, 'حفظ اسم الشركة والشعار');
    await expect(page.getByRole('dialog')).toHaveCount(0); await expect(page.locator('.company-switch')).toContainText('شركة تجربة الصلاحيات'); await expect(page.locator('.sidebar-brand .brand-company-logo')).toBeVisible();
    await page.getByRole('tab', { name: 'المشرفون والصلاحيات', exact: true }).click(); await page.getByRole('button', { name: 'إضافة مشرف', exact: true }).click();
    const editor = page.getByRole('dialog');
    await editor.getByLabel('اسم المشرف', { exact: false }).fill('مشرف رمز خاص للتجربة'); await editor.getByLabel('اسم دخول المشرف', { exact: false }).fill(username);
    await editor.getByLabel('رمز دخول من ٤ أرقام', { exact: false }).fill('0007'); await editor.getByLabel('كلمة مرور المدير للتأكيد', { exact: false }).fill(ADMIN_PASSWORD);
    await editor.getByRole('button', { name: 'حفظ حساب المشرف', exact: true }).click(); await expect(editor).toHaveCount(0);
    const account = (await (await request.get('/api/supervisors')).json()).find((item: any) => item.username === username); expect(account.pinReady).toBe(true); createdId = account.id;
    expect(JSON.stringify(account)).not.toContain('0007');
    await page.locator('.profile-button').click(); await page.getByRole('button', { name: 'حساب مشرف الموقع', exact: true }).click();
    await page.getByLabel('حساب المشرف', { exact: true }).selectOption(username); await page.getByLabel('رمز الدخول — ٤ أرقام', { exact: true }).fill('9999'); await page.getByRole('button', { name: 'دخول المشرف', exact: true }).click();
    await expect(page.locator('.inline-error')).toContainText('رمز الدخول غير صحيح'); await expect(page.locator('.login-page')).toBeVisible();
    await page.getByLabel('رمز الدخول — ٤ أرقام', { exact: true }).fill('0007'); await page.getByRole('button', { name: 'دخول المشرف', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'تسجيل الحضور', exact: true })).toBeVisible();
    expect(await page.evaluate(() => fetch('/api/settings').then(response => response.status))).toBe(403);
  } finally {
    if (createdId) await request.post(`/api/supervisors/${createdId}/delete`, { data: { confirmationPassword: ADMIN_PASSWORD } });
    await request.put('/api/settings/company', { data: { companyName: original.companyName, companyLogo: original.companyLogo, confirmationPassword: ADMIN_PASSWORD } });
  }
});

test('workers and sites can be deleted and restored without erasing their history', async ({ page, request }) => {
  await adminApi(request); const code = `DEL-${randomUUID().slice(0, 6)}`; const name = `عامل حذف ${code}`;
  const employee = await (await request.post('/api/workers', { data: { code, name, trade: 'بنّاء', dailyWage: 50000, active: true } })).json();
  const location = await (await request.post('/api/sites', { data: { code: `S-${code}`, name: `موقع ${code}`, location: 'بغداد', supervisorId: 'u-sup-1', active: true } })).json();
  try {
    await open(page, '/workers'); await page.getByRole('textbox', { name: 'البحث في دليل العمال' }).fill(code);
    await page.getByRole('button', { name: `حذف ${name}`, exact: true }).click(); await confirm(page, 'حذف العامل', 'incorrect-password');
    await expect(page.getByRole('dialog').locator('.inline-error')).toContainText('غير صحيحة'); await confirm(page, 'حذف العامل'); await expect(page.getByRole('dialog')).toHaveCount(0); await expect(page.locator('.workers-data-table tbody tr')).toHaveCount(0);
    await page.getByRole('button', { name: 'الإعدادات والصلاحيات', exact: true }).click(); await page.getByRole('tab', { name: /سلة المحذوفات/ }).click();
    await page.locator('.data-table tbody tr').filter({ hasText: name }).getByRole('button', { name: 'استعادة', exact: true }).click(); await confirm(page, 'استعادة العنصر'); await expect(page.getByRole('dialog')).toHaveCount(0);
    expect((await (await request.get('/api/workers')).json()).some((row: any) => row.id === employee.id)).toBe(true);
    await page.getByRole('button', { name: 'المواقع والمشاريع', exact: true }).click(); await page.getByRole('textbox', { name: 'البحث في المواقع' }).fill(location.name);
    await page.getByRole('button', { name: `حذف ${location.name}`, exact: true }).click(); await confirm(page, 'حذف الموقع'); await expect(page.getByRole('dialog')).toHaveCount(0); await expect(page.locator('.project-card')).toHaveCount(0);
    await page.getByRole('button', { name: 'الإعدادات والصلاحيات', exact: true }).click(); await page.getByRole('tab', { name: /سلة المحذوفات/ }).click();
    await page.locator('.data-table tbody tr').filter({ hasText: location.name }).getByRole('button', { name: 'استعادة', exact: true }).click(); await confirm(page, 'استعادة العنصر'); await expect(page.getByRole('dialog')).toHaveCount(0);
    expect((await (await request.get('/api/sites')).json()).some((row: any) => row.id === location.id)).toBe(true);
  } finally { await request.post(`/api/workers/${employee.id}/delete`, { data: { confirmationPassword: ADMIN_PASSWORD } }); await request.post(`/api/sites/${location.id}/delete`, { data: { confirmationPassword: ADMIN_PASSWORD } }); }
});

test('supervisor daily overrides are editable for the day and copy-yesterday clears them', async ({ page, request }) => {
  await adminApi(request); const bootstrap = await (await request.get('/api/bootstrap')).json(); const today = bootstrap.today;
  const date = new Date(`${today}T12:00:00Z`); date.setUTCDate(date.getUTCDate() - 1); const yesterday = date.toISOString().slice(0, 10);
  const location = await (await request.post('/api/sites', { data: { code: `DAY-${randomUUID().slice(0, 5)}`, name: 'موقع استثناء يومي للتجربة', location: 'بغداد', supervisorId: 'u-sup-1', active: true } })).json();
  const previous = await (await request.post('/api/attendance', { data: { transactionId: randomUUID(), expectedUserId: 'u-admin', siteId: location.id, date: yesterday, expectedRevision: 0, entries: [{ workerId: 'w1', hours: 12, tradeOverride: 'حدّاد', dailyWageOverride: 70000 }], note: '' } })).json();
  await request.post(`/api/logs/${previous.id}/approve`, { data: { expectedRevision: previous.revision } });
  try {
    await open(page); await page.locator('.profile-button').click(); await page.getByRole('button', { name: 'حساب مشرف الموقع', exact: true }).click(); await signInSupervisor(page);
    await page.getByLabel('موقع العمل', { exact: true }).selectOption(location.id);
    await expect(page.locator('.worker-attendance-card')).toHaveCount(0);
    await page.getByRole('combobox', { name: 'البحث عن عامل لإضافته' }).fill('W-001'); await page.getByRole('option').filter({ hasText: 'W-001' }).click();
    await page.getByRole('button', { name: 'صفة وأجر هذا اليوم فقط', exact: true }).click();
    await page.getByLabel(/^صفة اليوم للعامل/).fill('نجّار'); await page.getByLabel(/^أجر اليوم للعامل/).fill('60000');
    await page.getByRole('button', { name: 'نسخ كشف الأمس', exact: true }).click(); await page.getByRole('dialog').getByRole('button', { name: 'نسخ فريق الأمس', exact: true }).click();
    await expect(page.locator('.hours-controls input')).toHaveValue('8'); await expect(page.getByLabel(/^أجر اليوم للعامل/)).toHaveValue(''); await expect(page.getByLabel(/^صفة اليوم للعامل/)).toHaveValue('');
    await page.getByLabel(/^صفة اليوم للعامل/).fill('نجّار'); await page.getByLabel(/^أجر اليوم للعامل/).fill('60000'); await page.locator('.hours-controls input').fill('4');
    await page.getByRole('button', { name: 'حفظ وإرسال الكشف', exact: true }).click();
    await expect(page.locator('.unsynced-badge')).toHaveCount(0);
    await expect.poll(async () => (await (await request.get(`/api/logs?from=${today}&to=${today}`)).json()).find((log: any) => log.siteId === location.id)?.entries[0]?.dailyWageOverride).toBe(60000);
    const master = (await (await request.get('/api/workers')).json()).find((worker: any) => worker.id === 'w1'); expect(master.dailyWage).toBe(50000); expect(master.trade).toBe('بنّاء');
    const daily = (await (await request.get(`/api/logs?from=${today}&to=${today}`)).json()).find((log: any) => log.siteId === location.id);
    await request.post(`/api/logs/${daily.id}/approve`, { data: { expectedRevision: daily.revision } });
    const report = await (await request.get(`/api/reports/site?siteId=${location.id}&start=${today}&end=${today}`)).json(); expect(report.totalWages).toBe(30000); expect(report.rows[0].trade).toBe('نجّار');
  } finally { await request.post(`/api/sites/${location.id}/delete`, { data: { confirmationPassword: ADMIN_PASSWORD } }); }
});

test('folder archives are written and verified before UI clearing, then reopen offline', async ({ page, request, context }) => {
  await adminApi(request); const data = await (await request.get('/api/bootstrap')).json();
  const date = new Date(`${data.weekStart}T12:00:00Z`); date.setUTCDate(date.getUTCDate() - 7); const start = date.toISOString().slice(0, 10); date.setUTCDate(date.getUTCDate() + 6); const end = date.toISOString().slice(0, 10);
  const location = await (await request.post('/api/sites', { data: { code: `ARC-${randomUUID().slice(0, 5)}`, name: 'موقع الأرشفة المحلية للتجربة', location: 'بغداد', supervisorId: 'u-sup-1', active: true } })).json();
  const saved = await (await request.post('/api/attendance', { data: { transactionId: randomUUID(), expectedUserId: 'u-admin', siteId: location.id, date: start, expectedRevision: 0, entries: [{ workerId: 'w1', hours: 8 }], note: '' } })).json(); await request.post(`/api/logs/${saved.id}/approve`, { data: { expectedRevision: saved.revision } });
  await page.addInitScript(() => { (window as any).showDirectoryPicker = async () => navigator.storage.getDirectory(); });
  try {
    await open(page, '/archives');
    await page.getByRole('button', { name: 'اختيار مجلد جهاز المدير', exact: true }).click();
    await page.locator('.archive-create-form select').selectOption(location.id); await page.locator('.archive-create-form input[type=date]').nth(0).fill(start); await page.locator('.archive-create-form input[type=date]').nth(1).fill(end);
    await page.getByRole('button', { name: 'أرشفة الفترة المحددة', exact: true }).click();
    await expect.poll(async () => (await (await request.get('/api/archives')).json()).find((row: any) => row.siteId === location.id)?.localSavedAt, { timeout: 25_000 }).toBeTruthy();
    const archive = (await (await request.get('/api/archives')).json()).find((row: any) => row.siteId === location.id);
    const count = await page.evaluate(async () => { async function files(directory: any): Promise<number> { let count = 0; for await (const entry of directory.values()) count += entry.kind === 'file' ? 1 : await files(entry); return count; } return files(await navigator.storage.getDirectory()); }); expect(count).toBeGreaterThan(0);
    await page.getByRole('button', { name: 'مراجعة وتأكيد التصفير', exact: true }).click(); await page.getByRole('dialog').getByLabel('اكتب كلمة تصفير للتأكيد', { exact: false }).fill('تصفير'); await confirm(page, 'تأكيد التصفير الآمن'); await expect(page.getByRole('dialog')).toHaveCount(0);
    const logs = await (await request.get(`/api/logs?from=${start}&to=${end}`)).json(); expect(logs.find((log: any) => log.id === saved.id).archived).toBe(true);
    await page.locator('.archive-data-table tbody tr').filter({ hasText: location.name }).getByRole('button', { name: 'عرض / طباعة', exact: true }).click();
    await expect(page.locator('.weekly-form-table')).toHaveCount(1); await expect(page.locator('.weekly-form-total')).toHaveText('50,000');
    await page.locator('.profile-button').click(); await page.getByRole('button', { name: 'قفل الشاشة', exact: true }).click(); await expect(page.locator('.login-page')).toBeVisible();
    await context.setOffline(true); await signInAdmin(page); await expect(page.locator('.weekly-form-total')).toHaveText('50,000');
  } finally { await context.setOffline(false); await request.post(`/api/sites/${location.id}/delete`, { data: { confirmationPassword: ADMIN_PASSWORD } }); }
});

test('reloading a valid manager session still requires a password and leaves no plaintext wage cache', async ({ page }) => {
  await open(page);
  const snapshot = await page.evaluate(() => new Promise<any>(resolvePromise => { const request = indexedDB.open('rasd-workforce-v1'); request.onsuccess = () => { const db = request.result; const read = db.transaction('snapshot').objectStore('snapshot').get('current'); read.onsuccess = () => { resolvePromise(read.result); db.close(); }; }; }));
  expect(snapshot.encrypted).toBe(true); expect(typeof snapshot.ciphertext).toBe('string'); expect(JSON.stringify(snapshot)).not.toContain('dailyWage');
  await page.reload(); await expect(page.locator('.login-page')).toBeVisible(); await expect(page.getByRole('heading', { name: 'نظرة عامة', exact: true })).toHaveCount(0);
  await signInAdmin(page); await expect(page.getByRole('heading', { name: 'نظرة عامة', exact: true })).toBeVisible();
});
