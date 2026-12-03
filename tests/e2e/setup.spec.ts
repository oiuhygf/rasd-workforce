import { test, expect } from '@playwright/test';
import express from 'express';
import { resolve } from 'node:path';
import { openDatabase, seedDatabase } from '../../server/db.mjs';
import { createApplication } from '../../server/index.mjs';

test('first-run manager setup is completed only with the local one-time code and a private password', async ({ page }, testInfo) => {
  const before = process.env.ADMIN_PASSWORD; delete process.env.ADMIN_PASSWORD;
  const db = openDatabase(':memory:'); seedDatabase(db, true);
  if (before !== undefined) process.env.ADMIN_PASSWORD = before;
  const app = createApplication(db, { demo: true, setupCode: 'BrowserSetupCodeForLocalTest2026' });
  app.use(express.static(resolve('dist'))); app.get('/{*path}', (_req, res) => res.sendFile('index.html', { root: resolve('dist') }));
  const server = app.listen(0, '127.0.0.1'); await new Promise<void>(resolvePromise => server.once('listening', resolvePromise));
  const url = `http://127.0.0.1:${(server.address() as any).port}`;
  try {
    await page.goto(url); await expect(page.getByRole('heading', { name: 'تأمين حساب المدير', exact: true })).toBeVisible();
    await expect(page.locator('.stat-value')).toHaveCount(0); await page.screenshot({ path: testInfo.outputPath('secure-first-setup.png') });
    await page.getByLabel('رمز التهيئة الأولية', { exact: false }).fill('BrowserSetupCodeForLocalTest2026');
    await page.getByLabel('اسم مسؤول الرواتب', { exact: false }).fill('مدير تجربة الحماية'); await page.getByLabel('اسم المستخدم', { exact: true }).fill('admin');
    await page.getByLabel('كلمة مرور المدير الجديدة', { exact: true }).fill('PrivateBrowserSetup@2026!'); await page.getByLabel('تأكيد كلمة المرور', { exact: false }).fill('PrivateBrowserSetup@2026!');
    await page.getByRole('button', { name: 'حفظ كلمة المرور وفتح الإدارة', exact: true }).click(); await expect(page.getByRole('heading', { name: 'الإعدادات والصلاحيات', exact: true })).toBeVisible();
    const config = await page.evaluate(() => fetch('/api/auth/config').then(response => response.json())); expect(config.setupRequired).toBe(false); expect(JSON.stringify(config)).not.toContain('BrowserSetupCodeForLocalTest2026');
    await page.getByRole('tab', { name: 'المشرفون والصلاحيات', exact: true }).click(); await expect(page.locator('.supervisors-table tbody tr')).toHaveCount(8); await expect(page.locator('.supervisors-table')).toContainText('يحتاج تعيين رمز');
    await page.screenshot({ path: testInfo.outputPath('supervisor-permissions.png') });
  } finally { await new Promise<void>(resolvePromise => server.close(() => resolvePromise())); db.close(); }
});
