import { existsSync, writeFileSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { openDatabase, hashPassword } from '../server/db.mjs';
import { adminPasswordSchema } from '../server/security.mjs';

async function question(prompt, hidden = false) {
  let muted = false;
  const output = new Writable({ write(chunk, encoding, done) { if (!muted) process.stdout.write(chunk, encoding); done(); } });
  output.isTTY = process.stdout.isTTY; output.columns = process.stdout.columns;
  const rl = createInterface({ input: process.stdin, output, terminal: Boolean(process.stdin.isTTY) });
  try { return await new Promise(resolvePromise => { rl.question(prompt, value => { if (hidden) process.stdout.write('\n'); resolvePromise(value); }); muted = hidden; }); }
  finally { rl.close(); }
}
async function main() {
  const selected = process.argv[2] || process.env.DATABASE_PATH;
  if (!selected) throw new Error('حدّد مسار قاعدة البيانات صراحةً لمنع تعديل قاعدة أخرى. مثال: npm run admin:reset-password -- ./data/demo.sqlite');
  const path = resolve(selected); if (!existsSync(path)) throw new Error('قاعدة البيانات المحددة غير موجودة. لن تُنشأ قاعدة جديدة.');
  let password = process.env.NEW_ADMIN_PASSWORD;
  if (!password) {
    if (!process.stdin.isTTY) throw new Error('شغّل الأداة من طرفية تفاعلية لإدخال كلمة المرور دون عرضها. يمكن للإعداد الآلي تمرير NEW_ADMIN_PASSWORD عبر بيئة محمية.');
    const consent = await question(`سيُعاد تعيين كلمة مرور المدير في ${path}\nلن تُحذف بيانات العمال أو الحضور. اكتب إعادة تعيين للمتابعة: `);
    if (consent.trim() !== 'إعادة تعيين') throw new Error('أُلغيت العملية.');
    password = await question('كلمة المرور الجديدة — ١٢ حرفاً على الأقل: ', true);
    const confirmation = await question('أعد كتابة كلمة المرور الجديدة: ', true);
    if (password !== confirmation) throw new Error('كلمتا المرور غير متطابقتين.');
  } else if (!process.argv.includes('--yes')) throw new Error('في التشغيل الآلي يلزم --yes لتأكيد إعادة التعيين على المسار المحدد.');
  const parsed = adminPasswordSchema.safeParse(password); if (!parsed.success) throw new Error('اختر كلمة مرور خاصة بطول ١٢ حرفاً على الأقل، غير كلمة العرض القديمة.');
  const db = openDatabase(path);
  try {
    const admin = db.prepare("SELECT id,name FROM users WHERE role='admin' AND active=1 AND deleted_at IS NULL ORDER BY rowid LIMIT 1").get();
    if (!admin) throw new Error('لا يوجد حساب مدير نشط في هذه القاعدة.');
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare("UPDATE users SET password_hash=?,credential_kind='password',credential_ready=1,credential_version=credential_version+1,failed_attempts=0,locked_until=0 WHERE id=?").run(hashPassword(parsed.data), admin.id);
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(admin.id);
      db.prepare("DELETE FROM app_settings WHERE key IN ('setupTokenHash','setupTokenExpires')").run();
      db.prepare('INSERT INTO audit_events(user_id,action,target_id,detail) VALUES(?,?,?,?)').run(admin.id, 'security.admin.recovery', admin.id, 'أُعيد تعيين كلمة مرور المدير من أداة المالك المحلية وأُلغيت الجلسات السابقة');
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    const setupFile = join(dirname(path), 'first-run-setup.txt');
    if (existsSync(setupFile)) writeFileSync(setupFile, 'أُعيد تعيين كلمة مرور المدير محلياً. رموز التهيئة السابقة غير صالحة.\n', { mode: 0o600 });
    console.log('تم تحديث كلمة مرور المدير وإلغاء الجلسات القديمة. لم تتغيّر بيانات الحضور أو الرواتب.');
  } finally { db.close(); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
