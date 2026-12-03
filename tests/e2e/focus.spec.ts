import { test, expect } from '@playwright/test';
import { ADMIN_PASSWORD, configureTestSupervisor, signInAdmin } from './auth-helpers';
test.beforeAll(async ({ request }) => { await configureTestSupervisor(request); });

test('modal input keeps focus while typing every character without clicking again', async ({ page }) => {
  await page.goto('/workers'); await signInAdmin(page);
  await page.getByRole('button', { name: 'إضافة عامل', exact: true }).first().click();
  const name = page.getByRole('dialog').getByLabel('الاسم الكامل', { exact: false });
  await name.click(); await name.pressSequentially('ABCDEFGH', { delay: 45 });
  await expect(name).toHaveValue('ABCDEFGH'); await expect(name).toBeFocused();
  const trade = page.getByRole('dialog').getByLabel('صفة العامل', { exact: false });
  await trade.click(); await trade.pressSequentially('Carpenter', { delay: 35 });
  await expect(trade).toHaveValue('Carpenter'); await expect(trade).toBeFocused();
  await page.keyboard.press('Escape'); await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: 'الإعدادات والصلاحيات', exact: true }).click();
  await page.getByRole('button', { name: 'حفظ بيانات الشركة', exact: true }).click();
  const password = page.getByRole('dialog').getByLabel('كلمة مرور تأكيد العملية', { exact: true });
  await password.click(); await password.pressSequentially(ADMIN_PASSWORD, { delay: 35 });
  await expect(password).toHaveValue(ADMIN_PASSWORD); await expect(password).toBeFocused();
  await page.keyboard.press('Escape'); await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('login password accepts continuous typing without resetting the input', async ({ page }) => {
  await page.goto('/'); const password = page.getByLabel('كلمة المرور', { exact: true });
  await password.click(); await password.pressSequentially(ADMIN_PASSWORD, { delay: 30 });
  await expect(password).toHaveValue(ADMIN_PASSWORD); await expect(password).toBeFocused();
  await page.getByRole('button', { name: 'تسجيل الدخول', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'نظرة عامة', exact: true })).toBeVisible();
});
