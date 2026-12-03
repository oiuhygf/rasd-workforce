import { test, expect, type Page } from '@playwright/test';
import ExcelJS from 'exceljs';
import { randomUUID } from 'node:crypto';
import { ADMIN_PASSWORD, configureTestSupervisor, signInAdmin, signInSupervisor } from './auth-helpers';
test.beforeAll(async ({ request }) => { await configureTestSupervisor(request); });

async function openApp(page: Page) {
  await page.goto('/');
  await signInAdmin(page);
  await expect(page.getByRole('heading', { name: 'نظرة عامة', exact: true })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}
async function supervisor(page: Page) {
  await page.locator('.profile-button').click();
  await page.getByRole('button', { name: 'حساب مشرف الموقع', exact: true }).click();
  await signInSupervisor(page);
  await expect(page.getByRole('heading', { name: 'تسجيل الحضور', exact: true })).toBeVisible();
  await expect(page.locator('.worker-attendance-card').first()).toBeVisible();
}
async function queueRows(page: Page): Promise<any[]> {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('rasd-workforce-v1');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => { const db = request.result; const get = db.transaction('queue').objectStore('queue').getAll(); get.onsuccess = () => { resolve(get.result); db.close(); }; get.onerror = () => reject(get.error); };
  }));
}
const past = (date: string, days: number) => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - days); return d.toISOString().slice(0, 10); };

test('Arabic dashboard, live data, global search, and every admin section render', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await openApp(page);
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar'); await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.locator('.stat-value').first()).toContainText('248');
  await page.keyboard.press('Control+k'); await expect(page.getByRole('dialog', { name: 'البحث السريع' })).toBeVisible();
  await page.getByRole('textbox', { name: 'البحث السريع', exact: true }).fill('W-001');
  await page.locator('.command-results>button').first().click(); await expect(page.getByRole('dialog', { name: 'بطاقة العامل' })).toBeVisible();
  await page.keyboard.press('Escape');
  for (const label of ['المواقع والمشاريع', 'مراجعة السجلات', 'مركز المزامنة']) {
    await page.getByRole('button', { name: label, exact: true }).click(); await expect(page.getByRole('heading', { name: label, exact: true })).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test('worker create, edit, archive, and reactivation persist in the server', async ({ page }) => {
  await openApp(page); await page.getByRole('button', { name: 'دليل العمال', exact: true }).click();
  await page.getByRole('button', { name: 'إضافة عامل', exact: true }).first().click();
  const dialog = page.getByRole('dialog'); const code = `E2E-${randomUUID().slice(0, 8)}`;
  await dialog.getByLabel('الاسم الكامل', { exact: false }).fill('عامل اختبار آلي متكامل');
  await dialog.getByLabel('رقم العامل', { exact: false }).fill(code);
  await dialog.getByLabel('صفة العامل', { exact: false }).fill('نجّار');
  await dialog.getByLabel('أجرة اليوم الواحد', { exact: false }).fill('64000');
  await dialog.getByRole('button', { name: 'إضافة العامل', exact: true }).click(); await expect(dialog).toHaveCount(0);
  await page.getByRole('textbox', { name: 'البحث في دليل العمال' }).fill(code);
  await expect(page.locator('.workers-data-table tbody tr')).toHaveCount(1); await expect(page.locator('.wage-cell')).toHaveText('64,000');
  await page.getByRole('button', { name: 'تعديل عامل اختبار آلي متكامل', exact: true }).click();
  await page.getByRole('dialog').getByLabel('أجرة اليوم الواحد', { exact: false }).fill('72000');
  await page.getByRole('button', { name: 'حفظ التعديلات', exact: true }).click(); await expect(page.locator('.wage-cell')).toHaveText('72,000');
  await page.getByRole('button', { name: 'إيقاف عامل اختبار آلي متكامل', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'إيقاف العامل', exact: true }).click();
  await expect(page.locator('.workers-data-table tbody')).toContainText('غير نشط');
  await page.getByRole('button', { name: 'إعادة تفعيل عامل اختبار آلي متكامل', exact: true }).click();
  await expect(page.locator('.workers-data-table tbody .badge')).toHaveText('نشط');
});

test('Excel import validates, previews, and creates real worker records', async ({ page }) => {
  await openApp(page); await page.getByRole('button', { name: 'دليل العمال', exact: true }).click();
  await page.getByRole('button', { name: 'استيراد Excel / CSV', exact: true }).click();
  const workbook = new ExcelJS.Workbook(); const sheet = workbook.addWorksheet('العمال');
  const code = `XLSX-${randomUUID().slice(0, 6)}`;
  sheet.addRow(['رقم العامل', 'اسم العامل', 'صفة العامل', 'أجرة اليوم الواحد', 'الحالة']);
  sheet.addRow([code, 'عامل استيراد إكسل تجريبي', 'كهربائي', 65000, 'نشط']);
  const buffer = await workbook.xlsx.writeBuffer();
  await page.locator('input[type=file]').setInputFiles({ name: 'workers.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(buffer) });
  await expect(page.locator('.import-preview-table')).toContainText('عامل استيراد إكسل تجريبي');
  await page.getByRole('button', { name: 'استيراد 1 عامل', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('textbox', { name: 'البحث في دليل العمال' }).fill(code); await expect(page.locator('.workers-data-table tbody tr')).toHaveCount(1);
  await expect(page.locator('.wage-cell')).toHaveText('65,000');
  await page.getByRole('button', { name: 'استيراد Excel / CSV', exact: true }).click();
  const csvCode = `CSV-${randomUUID().slice(0, 6)}`;
  const csv = `رقم العامل,اسم العامل,صفة العامل,أجرة اليوم الواحد,الحالة\n${csvCode},عامل استيراد أرقام عربية,بنّاء,٥٥٬٠٠٠,نشط`;
  await page.locator('input[type=file]').setInputFiles({ name: 'workers.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
  await expect(page.locator('.import-preview-table')).toContainText('55,000');
  await page.getByRole('button', { name: 'استيراد 1 عامل', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('textbox', { name: 'البحث في دليل العمال' }).fill(csvCode);
  await expect(page.locator('.wage-cell')).toHaveText('55,000');
});

test('weekly site report matches the supplied 25-line form in print and Excel', async ({ page }, testInfo) => {
  await openApp(page); await page.getByRole('button', { name: 'التقارير الأسبوعية', exact: true }).click();
  await expect(page.locator('.weekly-form-table').first()).toBeVisible();
  const headers = ['ت', 'الاسم الثلاثي', 'صفة العمل', 'مقدار اجر اليوم الواحد', 'عدد ايام العمل', 'مجموع الاجر', 'اسم وتوقيع المسلم', 'اسم وتوقيع المستلم'];
  expect((await page.locator('.weekly-form-table').first().locator('thead th').allInnerTexts()).map(value => value.replace(/\s+/g, ' ').trim())).toEqual(headers);
  const report = await page.evaluate(async () => {
    const siteId = (document.querySelector('[aria-label="موقع التقرير"]') as HTMLSelectElement).value;
    const start = (document.querySelector('[aria-label="بداية فترة التقرير"]') as HTMLInputElement).value;
    const end = (document.querySelector('[aria-label="نهاية فترة التقرير"]') as HTMLInputElement).value;
    return fetch(`/api/reports/site?${new URLSearchParams({ siteId, start, end })}`).then(response => response.json());
  });
  const expectedPages = Math.ceil(report.rows.length / 25);
  await expect(page.locator('.weekly-form-sheet')).toHaveCount(expectedPages);
  for (const table of await page.locator('.weekly-form-table').all()) await expect(table.locator('tbody tr')).toHaveCount(25);
  const downloadPromise = page.waitForEvent('download'); await page.getByRole('button', { name: 'تصدير Excel', exact: true }).click();
  const download = await downloadPromise; expect(download.suggestedFilename()).toMatch(/\.xlsx$/);
  await download.saveAs(testInfo.outputPath('site-payroll.xlsx'));
  const workbook = new ExcelJS.Workbook(); await workbook.xlsx.readFile((await download.path())!);
  const sheet = workbook.worksheets[0];
  expect((sheet.getRow(3).values as any[]).slice(1).map(value => String(value).replace(/\s+/g, ' '))).toEqual(headers);
  expect(sheet.views[0].rightToLeft).toBe(true); expect(sheet.pageSetup.paperSize).toBe(9); expect(sheet.pageSetup.orientation).toBe('portrait');
  expect(sheet.getCell('A4').value).toBe(1); expect(typeof sheet.getCell('D4').value).toBe('number');
  expect(typeof sheet.getCell('E4').value).toBe('number'); expect(sheet.getCell('E4').numFmt).toBe(Number.isInteger(sheet.getCell('E4').value) ? '0' : '0.###');
  expect(sheet.getCell('B29').value).toBe('المجموع الكلي'); expect(sheet.getCell('A31').value).toBe('توقيع مهندس الموقع :'); expect(sheet.getCell('G31').value).toBe('رئيس القسم:');
  let totals = 0; for (let i = 0; i < expectedPages; i++) totals += Number(sheet.getCell(29 + i * 31, 8).result);
  expect(totals).toBeCloseTo(report.totalWages, 2);
  await page.emulateMedia({ media: 'print' }); await expect(page.locator('.sidebar')).toBeHidden();
  await page.evaluate(() => document.fonts.ready);
  const pdf = await page.pdf({ path: testInfo.outputPath('site-payroll.pdf'), preferCSSPageSize: true, printBackground: true, displayHeaderFooter: false });
  expect((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length).toBe(expectedPages);
  await page.emulateMedia({ media: 'screen' });
  await page.getByRole('tab', { name: 'ملخص العمال عبر المواقع', exact: true }).click();
  await expect(page.locator('.payroll-table thead')).toContainText('إجمالي الساعات'); await expect(page.locator('.payroll-table tbody tr').first()).toBeVisible();
  const rows = report.rows.slice(0, 15).map((row: any, index: number) => {
    const totalHours = [8, 16, 17, 20, 22, 24, 26][index % 7];
    return { ...row, trade: 'نجّار', dailyWage: 50000, totalHours, workingDays: totalHours / 8, totalWages: totalHours * 6250, rateVaries: false };
  });
  const sample = { ...report, rows, site: { ...report.site, name: 'الموقع التجريبي' }, start: '2026-11-27', end: '2026-12-03', pendingCount: 0, workerCount: rows.length, totalHours: rows.reduce((sum: number, row: any) => sum + row.totalHours, 0), workingDays: rows.reduce((sum: number, row: any) => sum + row.workingDays, 0), totalWages: rows.reduce((sum: number, row: any) => sum + row.totalWages, 0) };
  await page.route('**/api/reports/site?**', route => route.fulfill({ json: sample }));
  await page.getByRole('tab', { name: 'تقرير الموقع الأسبوعي', exact: true }).click();
  await expect(page.locator('.weekly-form-sheet')).toHaveCount(1); await expect(page.locator('.weekly-form-blank-row')).toHaveCount(10);
  await expect(page.locator('.weekly-form-title')).toContainText('اجور العمال النجارين');
  await page.evaluate(() => document.fonts.ready);
  await page.locator('.weekly-form-sheet').screenshot({ path: testInfo.outputPath('weekly-form-sample.png') });
  const sampleDownload = page.waitForEvent('download'); await page.getByRole('button', { name: 'تصدير Excel', exact: true }).click();
  await (await sampleDownload).saveAs(testInfo.outputPath('weekly-form-sample.xlsx'));
  await page.emulateMedia({ media: 'print' });
  const samplePdf = await page.pdf({ path: testInfo.outputPath('weekly-form-sample.pdf'), preferCSSPageSize: true, printBackground: true, displayHeaderFooter: false });
  expect((samplePdf.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length).toBe(1);
});

test('supervisor privacy is enforced by API and role-scoped offline storage', async ({ page }) => {
  await openApp(page); await supervisor(page);
  await expect(page.locator('.sidebar nav')).toHaveCount(1);
  for (const label of ['دليل العمال', 'التقارير الأسبوعية', 'نظرة عامة', 'المواقع والمشاريع']) await expect(page.locator('.sidebar').getByRole('button', { name: label, exact: true })).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText('أجرة'); await expect(page.locator('main')).not.toContainText('د.ع');
  const result = await page.evaluate(async () => { const response = await fetch('/api/bootstrap'); const data = await response.json(); const forbidden = await fetch('/api/reports/workers?start=2026-01-01&end=2026-01-07'); return { data, reportStatus: forbidden.status }; });
  expect(result.data.sites).toHaveLength(1); expect(result.reportStatus).toBe(403);
  const json = JSON.stringify(result.data); expect(json).not.toContain('dailyWage'); expect(json).not.toContain('totalWages'); expect(json).not.toContain('wageSnapshot');
  const snapshot = await page.evaluate(() => new Promise<any>(resolve => { const request = indexedDB.open('rasd-workforce-v1'); request.onsuccess = () => { const db = request.result; const get = db.transaction('snapshot').objectStore('snapshot').get('current'); get.onsuccess = () => { resolve(get.result); db.close(); }; }; }));
  expect(snapshot.user.role).toBe('supervisor'); expect(JSON.stringify(snapshot)).not.toContain('dailyWage');
  await contextOfflineLogout(page);
});
async function contextOfflineLogout(page: Page) {
  await page.context().setOffline(true);
  await page.locator('.profile-button').click(); await page.getByRole('button', { name: 'تسجيل الخروج', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'مرحباً بعودتك', exact: true })).toBeVisible();
  await page.context().setOffline(false); await page.reload();
  await expect(page.getByRole('heading', { name: 'مرحباً بعودتك', exact: true })).toBeVisible();
}

test('copy yesterday resets to eight hours and search blocks duplicate additions', async ({ page }) => {
  await openApp(page); await supervisor(page);
  await page.getByRole('button', { name: 'نسخ كشف الأمس', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'نسخ فريق الأمس', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const values = await page.locator('.hours-controls input').evaluateAll(inputs => inputs.map(input => (input as HTMLInputElement).value));
  expect(values.length).toBeGreaterThan(10); expect(values.every(value => value === '8')).toBeTruthy();
  const selectedCode = await page.locator('.worker-card-identity small>bdi').first().innerText(); const count = await page.locator('.worker-attendance-card').count();
  await page.getByRole('combobox', { name: 'البحث عن عامل لإضافته' }).fill(selectedCode);
  await expect(page.locator('.worker-search-results')).toContainText('لا توجد نتائج'); expect(await page.locator('.worker-attendance-card').count()).toBe(count);
});

test('offline attendance survives reload, auto-syncs on reconnection, and never duplicates', async ({ page, context }) => {
  await openApp(page); await supervisor(page);
  await page.evaluate(() => navigator.serviceWorker.ready); await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  const bootstrap = await page.evaluate(() => fetch('/api/bootstrap').then(response => response.json()));
  const date = past(bootstrap.today, 60);
  await page.getByLabel('تاريخ الحضور', { exact: true }).fill(date);
  await expect(page.locator('.worker-attendance-card')).toHaveCount(0);
  for (const code of ['W-002', 'W-003']) {
    await page.getByRole('combobox', { name: 'البحث عن عامل لإضافته' }).fill(code);
    await page.getByRole('option').filter({ hasText: code }).click();
  }
  await expect(page.locator('.worker-attendance-card')).toHaveCount(2);
  await page.locator('.hours-controls input').nth(0).fill('4'); await page.locator('.hours-controls input').nth(1).fill('12');
  await context.setOffline(true); await expect(page.locator('.connection-state')).toContainText('وضع عدم الاتصال');
  await page.getByLabel('ملاحظات المشرف', { exact: false }).fill('كشف محفوظ بالكامل دون اتصال');
  await page.getByRole('button', { name: 'حفظ الكشف محلياً', exact: true }).click();
  await expect.poll(() => queueRows(page)).toHaveLength(1); const transactionId = (await queueRows(page))[0].id;
  expect(transactionId).toMatch(/^[a-f0-9-]{36}$/); expect(JSON.stringify(await queueRows(page))).not.toContain('Wage');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await signInSupervisor(page);
  await expect(page.getByRole('heading', { name: 'تسجيل الحضور', exact: true })).toBeVisible();
  await expect(page.locator('.worker-attendance-card')).toHaveCount(2); await expect(page.locator('.hours-controls input').nth(0)).toHaveValue('4'); await expect(page.locator('.hours-controls input').nth(1)).toHaveValue('12');
  expect((await queueRows(page))[0].id).toBe(transactionId);
  await context.setOffline(false);
  await expect.poll(() => queueRows(page), { timeout: 25_000 }).toHaveLength(0);
  await expect(page.locator('.connection-state')).toHaveText('متصل بالإنترنت');
  await expect(page.locator('.worker-attendance-card')).toHaveCount(2);
  await expect(page.locator('.hours-controls input').nth(0)).toHaveValue('4');
  const logs = await page.evaluate(date => fetch(`/api/logs?from=${date}&to=${date}`).then(response => response.json()), date);
  expect(logs).toHaveLength(1); expect(logs[0].entries).toHaveLength(2); expect(logs[0].revision).toBe(1); expect(logs[0].totalHours).toBe(16);
  await page.locator('.sync-action').click(); await expect(page.locator('.toast-stack')).toContainText('جميع بياناتك محدّثة');
  const after = await page.evaluate(date => fetch(`/api/logs?from=${date}&to=${date}`).then(response => response.json()), date); expect(after[0].revision).toBe(1);
});

test('site creation, editing, archive, and assignment operate through the UI', async ({ page }) => {
  await openApp(page); await page.getByRole('button', { name: 'المواقع والمشاريع', exact: true }).click();
  await page.getByRole('button', { name: 'إضافة موقع جديد', exact: true }).click();
  const name = `موقع اختبار ${randomUUID().slice(0, 5)}`; const dialog = page.getByRole('dialog');
  await dialog.getByLabel('اسم الموقع / المشروع', { exact: false }).fill(name); await dialog.getByLabel('الموقع الجغرافي', { exact: false }).fill('بغداد، المنصور');
  await dialog.getByLabel('المشرف المسؤول', { exact: false }).selectOption('u-sup-2'); await dialog.getByRole('button', { name: 'إضافة الموقع', exact: true }).click();
  await expect(dialog).toHaveCount(0); await page.getByRole('textbox', { name: 'البحث في المواقع' }).fill(name);
  await expect(page.locator('.project-card')).toHaveCount(1); await expect(page.locator('.project-card')).toContainText('أحمد الجبوري');
  await page.getByRole('button', { name: `تعديل ${name}`, exact: true }).click(); await page.getByRole('dialog').getByLabel('الموقع الجغرافي', { exact: false }).fill('بغداد، الكرادة');
  await page.getByRole('button', { name: 'حفظ التعديلات', exact: true }).click(); await expect(page.locator('.project-card')).toContainText('بغداد، الكرادة');
  await page.getByRole('button', { name: `أرشفة ${name}`, exact: true }).click(); await page.getByRole('dialog').getByRole('button', { name: 'أرشفة الموقع', exact: true }).click();
  await expect(page.locator('.project-card')).toHaveCount(0); await page.getByRole('tab', { name: /المؤرشفة/ }).click(); await expect(page.locator('.project-card')).toHaveCount(1);
});

test('daily review edits hours, rejects with a reason, and approves through real endpoints', async ({ page }) => {
  await openApp(page); await page.getByRole('button', { name: /مراجعة السجلات/, exact: false }).first().click();
  await page.getByRole('button', { name: 'مراجعة', exact: true }).first().click(); const dialog = page.getByRole('dialog');
  await expect(dialog.locator('.review-detail-table tbody tr').first()).toBeVisible();
  await dialog.locator('.hours-review-input').first().fill('7.5'); await dialog.getByRole('button', { name: 'حفظ التعديلات للمراجعة', exact: true }).click();
  await expect(dialog).toHaveCount(0); await page.getByRole('button', { name: 'مراجعة', exact: true }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'إرجاع للتعديل', exact: true }).click();
  await page.getByRole('dialog').getByLabel('سبب إرجاع الكشف', { exact: false }).fill('يرجى تدقيق ساعات الحضور مع المشرف.');
  await page.getByRole('dialog').getByRole('button', { name: 'تأكيد إرجاع الكشف', exact: true }).click(); await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: 'مراجعة', exact: true }).first().click(); await page.getByRole('dialog').getByRole('button', { name: 'اعتماد الكشف', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0); await expect(page.locator('.toast-stack')).toContainText('تم اعتماد الكشف بنجاح');
});

test('mobile layout has no horizontal overflow and provides large field controls', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage(); await page.goto('http://127.0.0.1:3100/'); await signInAdmin(page); await expect(page.getByRole('heading', { name: 'نظرة عامة', exact: true })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.getByRole('button', { name: 'الحضور', exact: true }).click(); await expect(page.getByRole('heading', { name: 'تسجيل الحضور', exact: true })).toBeVisible();
  await expect(page.locator('.worker-attendance-card').first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  const touchTarget = await page.locator('.hours-controls>button').first().boundingBox(); expect(touchTarget!.height).toBeGreaterThanOrEqual(44); expect(touchTarget!.width).toBeGreaterThanOrEqual(44);
  await expect(page.locator('.attendance-mobile-action')).toBeVisible();
  await page.getByRole('button', { name: 'فتح القائمة الرئيسية', exact: true }).click(); await expect(page.locator('.sidebar')).toBeVisible();
  await page.locator('.profile-button').click(); await page.getByRole('button', { name: 'حساب مشرف الموقع', exact: true }).click();
  await signInSupervisor(page);
  await expect(page.getByRole('heading', { name: 'تسجيل الحضور', exact: true })).toBeVisible(); await expect(page.locator('.sidebar')).toBeHidden();
  await page.screenshot({ path: 'test-results/mobile-field.png' }); await context.close();
});

test('sync conflicts preserve the local version until explicit resolution and old dates remain reviewable', async ({ page, context, request }) => {
  await openApp(page); await supervisor(page);
  const bootstrap = await page.evaluate(() => fetch('/api/bootstrap').then(response => response.json()));
  const date = past(bootstrap.today, 61);
  await page.getByLabel('تاريخ الحضور', { exact: true }).fill(date);
  await expect(page.locator('.worker-attendance-card')).toHaveCount(0);
  await page.getByRole('combobox', { name: 'البحث عن عامل لإضافته' }).fill('W-004');
  await page.getByRole('option').filter({ hasText: 'W-004' }).click();
  await context.setOffline(true); await page.getByRole('button', { name: 'حفظ الكشف محلياً', exact: true }).click();
  await expect.poll(() => queueRows(page)).toHaveLength(1);
  await request.post('/api/auth/login', { data: { username: 'admin', password: ADMIN_PASSWORD } });
  const remote = await request.post('/api/attendance', { data: { transactionId: randomUUID(), expectedUserId: 'u-admin', siteId: 's1', date, expectedRevision: 0, entries: [{ workerId: 'w5', hours: 6 }], note: 'نسخة أحدث من جهاز الإدارة' } });
  expect(remote.status()).toBe(201);
  await context.setOffline(false);
  await expect.poll(async () => (await queueRows(page))[0]?.status, { timeout: 25_000 }).toBe('conflict');
  await expect(page.locator('.hours-controls input').first()).toHaveValue('8');
  await page.getByRole('button', { name: 'معالجة التعارض', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'استبدال بالنسخة الأحدث', exact: true }).click();
  await expect.poll(() => queueRows(page)).toHaveLength(0);
  await expect(page.locator('.worker-attendance-card')).toHaveCount(1); await expect(page.locator('.hours-controls input').first()).toHaveValue('6');
  await page.locator('.profile-button').click(); await page.getByRole('button', { name: 'حساب مدير الرواتب', exact: true }).click();
  await signInAdmin(page);
  await expect(page.getByRole('heading', { name: 'نظرة عامة', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'مراجعة السجلات', exact: true }).click();
  await page.getByLabel('تصفية السجلات حسب التاريخ').fill(date); await page.getByRole('tab', { name: /كافة السجلات/ }).click();
  await expect(page.locator('.review-data-table tbody tr')).toHaveCount(1);
  await page.getByRole('button', { name: 'مراجعة', exact: true }).click();
  await expect(page.getByRole('dialog').locator('.hours-review-input').first()).toHaveValue('6');
  await page.getByRole('dialog').getByRole('button', { name: 'اعتماد الكشف', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0); await expect(page.locator('.review-data-table tbody .badge')).toHaveText('معتمد');
  await page.goto(`/attendance?site=s1&date=${date}`);
  await signInAdmin(page);
  await expect(page.locator('.worker-attendance-card')).toHaveCount(1); await expect(page.locator('.hours-controls input').first()).toHaveValue('6');
  await expect(page.locator('.attendance-status-notice')).toContainText('تم اعتماد هذا الكشف');
  await context.setOffline(true); await page.reload({ waitUntil: 'domcontentloaded' });
  await signInAdmin(page);
  await expect(page.locator('.worker-attendance-card')).toHaveCount(1); await expect(page.locator('.hours-controls input').first()).toHaveValue('6');
  await expect(page.locator('.attendance-status-notice')).toContainText('تم اعتماد هذا الكشف'); await context.setOffline(false);
});

test('HTTPS embedded preview authenticates using secure partitioned demo cookies', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  await context.route('https://arena-shell.test/**', route => route.fulfill({ contentType: 'text/html', body: '<html><body style="margin:0"><iframe src="https://rasd-preview.test/" style="width:100vw;height:100vh;border:0"></iframe></body></html>' }));
  await context.route('https://rasd-preview.test/**', async route => {
    const url = new URL(route.request().url());
    const response = await route.fetch({ url: `http://127.0.0.1:3100${url.pathname}${url.search}`, headers: { ...route.request().headers(), cookie: route.request().headers().cookie || '', host: 'rasd-preview.test', 'x-forwarded-proto': 'https' } });
    await route.fulfill({ response });
  });
  const page = await context.newPage(); await page.goto('https://arena-shell.test/');
  await signInAdmin(page.frameLocator('iframe'));
  await expect(page.frameLocator('iframe').getByRole('heading', { name: 'نظرة عامة', exact: true })).toBeVisible({ timeout: 20_000 });
  const cookies = await context.cookies('https://rasd-preview.test'); const session = cookies.find(cookie => cookie.name === 'rasd_session');
  expect(session?.sameSite).toBe('None'); expect(session?.secure).toBe(true); expect(session?.httpOnly).toBe(true);
  await context.close();
});
