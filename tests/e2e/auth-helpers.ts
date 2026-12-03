import { expect, type APIRequestContext, type FrameLocator, type Page } from '@playwright/test';
export const ADMIN_PASSWORD = 'SecurePayrollTests@2026!';
export const SUPERVISOR_PIN = '2468';
export async function configureTestSupervisor(request: APIRequestContext) {
  const login = await request.post('/api/auth/login', { data: { username: 'admin', password: ADMIN_PASSWORD } });
  expect(login.status()).toBe(200);
  const configured = await request.put('/api/supervisors/u-sup-1', { data: { name: 'سيف محمود', username: 'supervisor01', pin: SUPERVISOR_PIN, active: true, allowDailyOverrides: true, confirmationPassword: ADMIN_PASSWORD } });
  expect(configured.status()).toBe(200);
}
export async function signInAdmin(target: Page | FrameLocator) {
  await target.getByRole('tab', { name: 'المدير / الرواتب', exact: true }).click();
  await target.getByLabel('اسم المستخدم', { exact: true }).fill('admin');
  await target.getByLabel('كلمة المرور', { exact: true }).fill(ADMIN_PASSWORD);
  await target.getByRole('button', { name: 'تسجيل الدخول', exact: true }).click();
  await expect(target.locator('.login-page')).toHaveCount(0);
}
export async function signInSupervisor(target: Page | FrameLocator, username = 'supervisor01', pin = SUPERVISOR_PIN) {
  await target.getByRole('tab', { name: 'مشرف موقع', exact: true }).click();
  await target.getByLabel('حساب المشرف', { exact: true }).selectOption(username);
  await target.getByLabel('رمز الدخول — ٤ أرقام', { exact: true }).fill(pin);
  await target.getByRole('button', { name: 'دخول المشرف', exact: true }).click();
  await expect(target.locator('.login-page')).toHaveCount(0);
}
