import process from 'node:process';
import { existsSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { supportsNode, demoPort, hasDependencies, ensurePortAvailable, npmCommand, openBrowser } from './launch-demo.mjs';

export function productionEnvironment(root, port, inherited = process.env) {
  const database = inherited.DATABASE_PATH || join(root, 'data', 'production.sqlite');
  return { ...inherited, NODE_ENV: 'production', DEMO_MODE: 'false', HOST: '127.0.0.1', RASD_LOCAL_HTTP: 'true', PORT: String(port), TZ: inherited.TZ || 'Asia/Baghdad', DATABASE_PATH: isAbsolute(database) ? database : resolve(root, database), ADMIN_USERNAME: inherited.ADMIN_USERNAME || 'admin', ADMIN_NAME: inherited.ADMIN_NAME || 'مدير النظام', ADMIN_PASSWORD: inherited.ADMIN_PASSWORD || '', COMPANY_NAME: inherited.COMPANY_NAME || 'رَصد', FRAME_ANCESTORS: '' };
}
export async function launchProduction() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  if (!supportsNode(process.versions.node)) throw new Error('ثبّت Node.js 22.13 أو أحدث مع npm ثم أعد التشغيل.');
  const marker = join(root, 'release-edition.json');
  if (existsSync(marker) && JSON.parse(readFileSync(marker, 'utf8')).edition === 'demo') throw new Error('هذه حزمة التجربة. استخدم start-demo للتجربة، وحزمة production-empty المنفصلة للبيانات الفعلية.');
  if (existsSync(join(root, '.env'))) process.loadEnvFile(join(root, '.env'));
  const port = demoPort(process.env.RASD_PORT || process.env.PORT || '3000');
  for (const path of ['package.json', 'package-lock.json', 'server/index.mjs', 'server/db.mjs']) if (!existsSync(join(root, path))) throw new Error(`ملف مطلوب غير موجود: ${path}. فك ضغط الحزمة كاملة أولاً.`);
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const built = existsSync(join(root, 'dist', 'index.html')) && existsSync(join(root, 'dist', 'sw.js'));
  const installed = hasDependencies(root, Object.keys(pkg.dependencies || {}));
  const tools = hasDependencies(root, Object.keys(pkg.devDependencies || {}));
  if (process.argv.includes('--check')) {
    console.log(`رَصد ${pkg.version} — النسخة الفارغة، دون إنشاء بيانات تجريبية`);
    console.log(`Node.js: ${process.versions.node} — الواجهة المبنية: ${built ? 'موجودة' : 'ستُبنى'} — التبعيات: ${installed ? 'مثبتة' : 'تحتاج تثبيتاً أول مرة'}`);
    console.log(`قاعدة البيانات: ${productionEnvironment(root, port).DATABASE_PATH}`); return;
  }
  await ensurePortAvailable(port, 'RASD_PORT');
  console.log('\nرَصد — تشغيل النسخة الفارغة محلياً\n');
  console.log('تبدأ القاعدة الجديدة دون عمال أو مواقع أو مشرفين أو حضور أو صرف. لا تُمسح أي قاعدة قائمة.');
  console.log('هذه الأداة تربط الخادم بجهازك فقط. للنشر عبر الإنترنت اتبع DEPLOYMENT-AR.md وشغّل npm start خلف HTTPS.\n');
  if (!installed || (!built && !tools)) npmCommand(['ci', '--include=dev', '--no-audit', '--no-fund'], root);
  if (!built) { console.log('جارٍ بناء الواجهة...'); npmCommand(['run', 'build'], root); }
  const url = `http://localhost:${port}/`;
  const child = spawn(process.execPath, [join(root, 'server', 'index.mjs')], { cwd: root, env: productionEnvironment(root, port), stdio: ['inherit', 'pipe', 'pipe'] });
  let ready = false; let output = ''; let stopping = false;
  const stop = () => { if (stopping) return; stopping = true; if (child.exitCode === null) child.kill('SIGTERM'); };
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  child.stdout.on('data', chunk => {
    process.stdout.write(chunk); output = `${output}${chunk}`.slice(-5000);
    if (!ready && output.includes('Rasd workforce ready')) {
      ready = true; console.log(`\nالنسخة الفارغة جاهزة محلياً: ${url}`); console.log('في أول تشغيل انسخ SETUP_CODE من هذه النافذة، واختر اسم المدير وكلمة مروره. لا توجد كلمة مرور عامة.'); console.log('اترك النافذة مفتوحة أثناء الاستخدام. للإيقاف اضغط Ctrl+C.\n');
      if (process.env.RASD_NO_OPEN !== '1' && !process.argv.includes('--no-open')) openBrowser(url);
    }
  });
  child.stderr.on('data', chunk => process.stderr.write(chunk));
  child.once('error', error => { console.error(`تعذّر تشغيل الخادم: ${error.message}`); process.exitCode = 1; });
  await new Promise(resolvePromise => child.once('close', (code, signal) => { process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop); if (!ready && !stopping) console.error('لم يبدأ الخادم؛ راجع التفاصيل أعلاه.'); process.exitCode = stopping ? 0 : code ?? (signal ? 1 : 0); resolvePromise(); }));
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) launchProduction().catch(error => { console.error(`\nتعذّر التشغيل: ${error.message}\n`); process.exitCode = 1; });
