import { randomBytes, randomUUID, createHash, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { rateLimit } from 'express-rate-limit';
import { hashPassword, verifyPassword } from './db.mjs';

export const fail = (status, message, code) => Object.assign(new Error(message), { status, code });
export const digest = value => createHash('sha256').update(value).digest('hex');
export const normalizeDigits = value => String(value).trim().replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, digit => String(digit.charCodeAt(0) - 0x6f0));
export const readSetting = (db, key, fallback = '') => db.prepare('SELECT value FROM app_settings WHERE key=?').get(key)?.value ?? fallback;
export const saveSetting = (db, key, value) => db.prepare('INSERT INTO app_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value));
export const publicUser = user => ({ id: user.id, name: user.name, username: user.username, role: user.role, credentialVersion: user.credential_version, allowDailyOverrides: Boolean(user.allow_daily_overrides) });
const safeEqual = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
export const adminPasswordSchema = z.string().min(12, 'كلمة مرور المدير لا تقل عن ١٢ حرفاً').max(128).refine(value => value !== 'Rasd@2026Demo!', 'اختر كلمة مرور خاصة بدلاً من كلمة العرض القديمة');
export const pinSchema = z.string().transform(normalizeDigits).pipe(z.string().regex(/^\d{4}$/, 'رمز المشرف يجب أن يتكون من ٤ أرقام بالضبط'));

export function initializeSecurity(db, options = {}) {
  let instanceId = readSetting(db, 'instanceId');
  if (!instanceId) { instanceId = randomUUID(); saveSetting(db, 'instanceId', instanceId); }
  for (const user of db.prepare("SELECT * FROM users WHERE role='admin' AND deleted_at IS NULL").all()) {
    if (verifyPassword('Rasd@2026Demo!', user.password_hash)) {
      const configured = adminPasswordSchema.safeParse(process.env.ADMIN_PASSWORD);
      db.prepare('UPDATE users SET password_hash=?,credential_ready=?,credential_version=credential_version+1 WHERE id=?').run(hashPassword(configured.success ? configured.data : randomBytes(32).toString('base64url')), Number(configured.success), user.id);
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(user.id);
    }
  }
  const setupRequired = Boolean(db.prepare("SELECT id FROM users WHERE role='admin' AND active=1 AND deleted_at IS NULL AND credential_ready=0").get());
  let setupCode;
  let setupFile;
  if (setupRequired) {
    const file = db.prepare('PRAGMA database_list').all().find(item => item.name === 'main')?.file;
    if (file) setupFile = join(dirname(file), 'first-run-setup.txt');
    if (setupFile && existsSync(setupFile)) {
      const previous = readFileSync(setupFile, 'utf8').match(/SETUP_CODE=([A-Za-z0-9_-]+)/)?.[1];
      if (previous && safeEqual(digest(previous), readSetting(db, 'setupTokenHash')) && Number(readSetting(db, 'setupTokenExpires')) > Date.now()) setupCode = previous;
    }
    if (!setupCode) {
      setupCode = options.setupCode || randomBytes(18).toString('base64url');
      saveSetting(db, 'setupTokenHash', digest(setupCode));
      saveSetting(db, 'setupTokenExpires', Date.now() + 24 * 60 * 60 * 1000);
      if (setupFile) {
        mkdirSync(dirname(setupFile), { recursive: true });
        writeFileSync(setupFile, `رَصد — رمز تهيئة مسؤول الرواتب لأول مرة\n\nSETUP_CODE=${setupCode}\n\nأدخل هذا الرمز في صفحة إعداد المدير، ثم اختر كلمة مرور خاصة بك.\nالرمز صالح لمدة ٢٤ ساعة ولمرة واحدة، ولا يدخل ضمن حزمة المشروع.\n`, { mode: 0o600 });
      }
    }
  }
  return { instanceId, setupRequired, setupCode, setupFile };
}

export function installSecurity(app, db, { demo, localHttp = false, audit, setupCode: fixedSetupCode } = {}) {
  const initial = initializeSecurity(db, { setupCode: fixedSetupCode });
  const setupRequired = () => Boolean(db.prepare("SELECT id FROM users WHERE role='admin' AND active=1 AND deleted_at IS NULL AND credential_ready=0").get());
  function cookieOptions(req) {
    const preview = demo && req.secure;
    return { httpOnly: true, secure: req.secure || (!demo && !localHttp && process.env.NODE_ENV === 'production'), sameSite: preview ? 'none' : 'strict', partitioned: preview, path: '/' };
  }
  function tokenFrom(req) { return (req.headers.cookie || '').split(';').map(value => value.trim()).find(value => value.startsWith('rasd_session='))?.slice(13); }
  function currentSession(req) {
    const token = tokenFrom(req); if (!token) return null;
    return db.prepare('SELECT u.*,s.expires_at AS expiresAt FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>? AND u.active=1 AND u.deleted_at IS NULL AND u.credential_ready=1').get(digest(token), Date.now());
  }
  function createSession(req, res, user) {
    const old = tokenFrom(req); if (old) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(digest(old));
    const token = randomBytes(32).toString('base64url'); const expiresAt = Date.now() + 12 * 60 * 60 * 1000;
    db.prepare('DELETE FROM sessions WHERE expires_at<?').run(Date.now());
    db.prepare('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)').run(digest(token), user.id, expiresAt);
    res.cookie('rasd_session', token, { ...cookieOptions(req), maxAge: expiresAt - Date.now() });
    return { user: publicUser(user), expiresAt, demoMode: demo, instanceId: initial.instanceId };
  }
  const attempts = rateLimit({ windowMs: 15 * 60 * 1000, limit: 100, standardHeaders: 'draft-8', legacyHeaders: false, message: { error: 'محاولات دخول كثيرة من هذا الاتصال. يرجى المحاولة لاحقاً.' } });
  const setupAttempts = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false, message: { error: 'محاولات تهيئة كثيرة. يرجى المحاولة بعد ١٥ دقيقة.' } });
  function checkCredential(user, secret) {
    if (!user || !user.active || user.deleted_at || !user.credential_ready) throw fail(401, 'بيانات الدخول غير صحيحة أو الحساب غير مفعّل', 'INVALID_CREDENTIALS');
    if (user.locked_until > Date.now()) throw fail(429, 'تم قفل الحساب مؤقتاً بعد محاولات غير صحيحة. حاول بعد ١٥ دقيقة.', 'ACCOUNT_LOCKED');
    const value = user.role === 'supervisor' ? normalizeDigits(secret) : secret;
    if ((user.role === 'supervisor' && !/^\d{4}$/.test(value)) || !verifyPassword(value, user.password_hash)) {
      const count = user.failed_attempts + 1;
      db.prepare('UPDATE users SET failed_attempts=?,locked_until=? WHERE id=?').run(count >= 5 ? 0 : count, count >= 5 ? Date.now() + 15 * 60 * 1000 : 0, user.id);
      throw fail(401, user.role === 'supervisor' ? 'رمز الدخول غير صحيح' : 'اسم المستخدم أو كلمة المرور غير صحيحة', 'INVALID_CREDENTIALS');
    }
    db.prepare('UPDATE users SET failed_attempts=0,locked_until=0 WHERE id=?').run(user.id);
  }
  app.get('/api/auth/config', (_req, res) => res.json({
    demoMode: demo, setupRequired: setupRequired(), instanceId: initial.instanceId,
    companyName: readSetting(db, 'companyName', 'رَصد — إدارة الحضور والأجور'), companyLogo: readSetting(db, 'companyLogo'),
    adminUsername: db.prepare("SELECT username FROM users WHERE role='admin' AND active=1 AND deleted_at IS NULL LIMIT 1").get()?.username || 'admin',
    supervisors: db.prepare("SELECT id,name,username FROM users WHERE role='supervisor' AND active=1 AND deleted_at IS NULL AND credential_ready=1 ORDER BY name").all()
  }));
  app.post('/api/auth/setup', setupAttempts, (req, res) => {
    if (!setupRequired()) throw fail(409, 'تم إعداد المدير مسبقاً. استخدم تسجيل الدخول.', 'SETUP_COMPLETE');
    const input = z.object({ setupCode: z.string().min(12).max(200), name: z.string().trim().min(3).max(150), username: z.string().trim().regex(/^[A-Za-z0-9_.-]{3,50}$/), password: adminPasswordSchema }).strict().parse(req.body);
    if (Number(readSetting(db, 'setupTokenExpires')) < Date.now() || !safeEqual(digest(input.setupCode.trim()), readSetting(db, 'setupTokenHash'))) throw fail(403, 'رمز التهيئة غير صحيح أو انتهت صلاحيته. استخدم الرمز الظاهر في نافذة تشغيل الخادم.', 'SETUP_CODE_INVALID');
    db.exec('BEGIN IMMEDIATE');
    try {
      const admin = db.prepare("SELECT id FROM users WHERE role='admin' AND active=1 AND credential_ready=0 LIMIT 1").get();
      if (!admin) throw fail(409, 'تم إعداد المدير من نافذة أخرى.');
      db.prepare("UPDATE users SET name=?,username=?,password_hash=?,credential_kind='password',credential_ready=1,credential_version=credential_version+1,failed_attempts=0,locked_until=0 WHERE id=?").run(input.name, input.username, hashPassword(input.password), admin.id);
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(admin.id);
      db.prepare("DELETE FROM app_settings WHERE key IN ('setupTokenHash','setupTokenExpires')").run();
      audit(admin.id, 'security.admin.setup', admin.id, 'تم تعيين كلمة مرور خاصة لمسؤول الرواتب وإيقاف الدخول التلقائي');
      db.exec('COMMIT');
      if (initial.setupFile) writeFileSync(initial.setupFile, 'تم إتمام تهيئة مسؤول الرواتب. رمز التهيئة السابق لم يعد صالحاً.\n', { mode: 0o600 });
      res.json(createSession(req, res, db.prepare('SELECT * FROM users WHERE id=?').get(admin.id)));
    } catch (error) { try { db.exec('ROLLBACK'); } catch {} throw error; }
  });
  app.post('/api/auth/login', attempts, (req, res) => {
    const input = z.object({ username: z.string().trim().min(1).max(100), password: z.string().min(1).max(256) }).strict().parse(req.body);
    const user = db.prepare('SELECT * FROM users WHERE username=?').get(input.username);
    checkCredential(user, input.password);
    audit(user.id, 'security.login', user.id, `تم تسجيل الدخول إلى حساب ${user.name}`);
    res.json(createSession(req, res, user));
  });
  app.post('/api/auth/demo', (_req, _res) => { throw fail(404, 'الدخول المباشر دون كلمة مرور غير متاح.', 'PASSWORD_REQUIRED'); });
  app.use('/api', (req, _res, next) => {
    const user = currentSession(req); if (!user) return next(fail(401, 'يرجى تسجيل الدخول بكلمة المرور أو رمز المشرف.', 'UNAUTHENTICATED'));
    req.user = user; next();
  });
  const adminOnly = (req, _res, next) => req.user.role === 'admin' ? next() : next(fail(403, 'هذه الصلاحية مخصصة للمدير ومسؤول الرواتب.', 'FORBIDDEN'));
  function requirePassword(req, password) {
    if (req.user.role !== 'admin') throw fail(403, 'هذه الصلاحية مخصصة للمدير.');
    try { checkCredential(db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id), z.string().min(1, 'أدخل كلمة مرور المدير لتأكيد العملية').max(256).parse(password)); }
    catch (error) { if (error.status === 401) throw fail(403, 'كلمة مرور تأكيد العملية غير صحيحة.', 'CONFIRMATION_FAILED'); throw error; }
  }
  app.get('/api/auth/me', (req, res) => res.json({ user: publicUser(req.user), expiresAt: req.user.expiresAt, demoMode: demo, instanceId: initial.instanceId }));
  app.post('/api/auth/logout', (req, res) => { const token = tokenFrom(req); if (token) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(digest(token)); res.clearCookie('rasd_session', cookieOptions(req)); res.json({ ok: true }); });
  app.post('/api/auth/change-password', attempts, (req, res) => {
    const input = z.object({ currentPassword: z.string().min(1).max(256), newPassword: z.string().min(1).max(128) }).strict().parse(req.body);
    checkCredential(req.user, input.currentPassword);
    const secret = req.user.role === 'admin' ? adminPasswordSchema.parse(input.newPassword) : pinSchema.parse(input.newPassword);
    db.prepare('UPDATE users SET password_hash=?,credential_version=credential_version+1,failed_attempts=0,locked_until=0 WHERE id=?').run(hashPassword(secret), req.user.id);
    db.prepare('DELETE FROM sessions WHERE user_id=?').run(req.user.id);
    audit(req.user.id, 'security.credential.change', req.user.id, 'تم تغيير بيانات الدخول وإلغاء الجلسات السابقة');
    res.json(createSession(req, res, db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id)));
  });
  return { adminOnly, requirePassword, initial, publicUser };
}
