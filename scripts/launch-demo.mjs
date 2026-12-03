import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export function supportsNode(version) {
  const [major, minor] = String(version).replace(/^v/, '').split('.').map(Number);
  return Number.isInteger(major) && Number.isInteger(minor) && (major > 22 || (major === 22 && minor >= 13));
}

export function demoPort(value = '3000') {
  const text = String(value).trim();
  const port = Number(text);
  if (!/^\d+$/.test(text) || !Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('رقم المنفذ غير صالح. استخدم رقماً بين 1024 و65535.');
  }
  return port;
}

export function demoEnvironment(root, port, inherited = process.env) {
  return {
    ...inherited,
    NODE_ENV: 'development',
    DEMO_MODE: 'true',
    HOST: '0.0.0.0',
    RASD_LOCAL_HTTP: 'false',
    DATABASE_PATH: join(root, 'data', 'demo.sqlite'),
    PORT: String(port),
    TZ: 'Asia/Baghdad',
    ADMIN_USERNAME: 'admin',
    ADMIN_NAME: 'عمر الكرخي',
    ADMIN_PASSWORD: '',
    COMPANY_NAME: 'شركة البُنيان للمقاولات',
    TRUSTED_ORIGINS: '',
    FRAME_ANCESTORS: ''
  };
}

export function hasDependencies(root, names) {
  return names.every(name => existsSync(join(root, 'node_modules', name, 'package.json')));
}

export async function ensurePortAvailable(port, setting = 'RASD_DEMO_PORT') {
  await new Promise((resolvePromise, reject) => {
    const server = createServer();
    server.once('error', error => {
      if (error.code === 'EADDRINUSE') reject(new Error(`المنفذ ${port} مستخدم بالفعل. أغلق النسخة الأخرى أو شغّل الحزمة بمنفذ مختلف عبر ${setting}.`));
      else reject(new Error(`تعذّر استخدام المنفذ ${port}: ${error.message}`));
    });
    server.listen({ host: '0.0.0.0', port, exclusive: true }, () => server.close(error => error ? reject(error) : resolvePromise()));
  });
}

export function npmCommand(args, root) {
  const options = { cwd: root, stdio: 'inherit', env: { ...process.env, NODE_ENV: args[0] === 'ci' ? 'development' : 'production' } };
  const result = process.platform === 'win32'
    ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `npm ${args.join(' ')}`], options)
    : spawnSync('npm', args, options);
  if (result.error?.code === 'ENOENT') throw new Error('لم يتم العثور على npm. أعد تثبيت Node.js مع مدير الحزم npm من https://nodejs.org/');
  if (result.error || result.status !== 0) throw new Error('لم تكتمل خطوة الإعداد. راجع الرسالة أعلاه، وتحقق من اتصال الإنترنت، ثم أعد التشغيل. لن تُحذف قاعدة البيانات.');
}

export function openBrowser(url) {
  let command;
  let args;
  if (process.platform === 'win32') { command = process.env.ComSpec || 'cmd.exe'; args = ['/d', '/s', '/c', `start "" "${url}"`]; }
  else if (process.platform === 'darwin') { command = 'open'; args = [url]; }
  else { command = 'xdg-open'; args = [url]; }
  const browser = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
  browser.once('error', () => console.log(`افتح الرابط يدوياً في متصفحك: ${url}`));
  browser.unref();
}

export async function launchDemo() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const marker = join(root, 'release-edition.json');
  if (existsSync(marker) && JSON.parse(readFileSync(marker, 'utf8')).edition === 'production-empty') throw new Error('هذه حزمة الإنتاج الفارغة. استخدم start-production أو npm start. البيانات التجريبية متاحة في حزمة التجربة المنفصلة فقط.');
  const port = demoPort(process.env.RASD_DEMO_PORT || '3000');
  if (!supportsNode(process.versions.node)) throw new Error(`إصدار Node.js الحالي هو ${process.versions.node}. ثبّت Node.js 22.13 أو أحدث من https://nodejs.org/ ثم أعد التشغيل.`);
  for (const path of ['package.json', 'package-lock.json', 'server/index.mjs', 'server/db.mjs']) {
    if (!existsSync(join(root, path))) throw new Error(`ملف مطلوب غير موجود: ${path}. فك ضغط الحزمة كاملة قبل تشغيلها.`);
  }
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const built = existsSync(join(root, 'dist', 'index.html')) && existsSync(join(root, 'dist', 'sw.js'));
  const installed = hasDependencies(root, Object.keys(pkg.dependencies || {}));
  const buildTools = hasDependencies(root, Object.keys(pkg.devDependencies || {}));
  if (process.argv.includes('--check')) {
    console.log(`إصدار Node.js مدعوم: ${process.versions.node}`);
    console.log(`ملفات المشروع: مكتملة — رَصد ${pkg.version}`);
    console.log(`النسخة المبنية: ${built ? 'موجودة' : 'ستُبنى تلقائياً عند التشغيل'}`);
    console.log(`التبعيات: ${installed ? 'مثبّتة' : 'ستُثبّت تلقائياً؛ يلزم الإنترنت في أول تشغيل'}`);
    console.log(`قاعدة التجربة المستقلة: ${join(root, 'data', 'demo.sqlite')}`);
    return;
  }
  await ensurePortAvailable(port);
  console.log('\nرَصد — حزمة التجربة الكاملة\n');
  console.log('هذه نسخة تجريبية ببيانات اصطناعية. لا تستخدمها لحفظ بيانات حقيقية.');
  console.log('سيتم استخدام data/demo.sqlite فقط، دون تعديل قاعدة الإنتاج أو ملف .env.\n');
  if (!installed || (!built && !buildTools)) {
    console.log('جارٍ تثبيت التبعيات. يلزم اتصال بالإنترنت لهذه الخطوة فقط...\n');
    npmCommand(['ci', '--include=dev', '--no-audit', '--no-fund'], root);
  }
  if (!built) {
    console.log('\nجارٍ بناء الواجهة وتجهيز ملفات العمل دون اتصال...\n');
    npmCommand(['run', 'build'], root);
  }
  const url = `http://localhost:${port}/`;
  const child = spawn(process.execPath, [join(root, 'server', 'index.mjs')], {
    cwd: root,
    env: demoEnvironment(root, port),
    stdio: ['inherit', 'pipe', 'pipe']
  });
  let ready = false;
  let output = '';
  let stopping = false;
  const stop = () => { if (stopping) return; stopping = true; if (child.exitCode === null) child.kill('SIGTERM'); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  child.stdout.on('data', chunk => {
    process.stdout.write(chunk);
    output = `${output}${chunk}`.slice(-5000);
    if (!ready && output.includes('Rasd workforce ready')) {
      ready = true;
      console.log(`\nالتطبيق جاهز للتجربة: ${url}`);
      console.log('اترك هذه النافذة مفتوحة أثناء التجربة. للإيقاف اضغط Ctrl+C.');
      console.log('في أول تشغيل: انسخ SETUP_CODE الظاهر أدناه إلى صفحة التهيئة، واختر كلمة مرور خاصة للمدير.');
      console.log('بعد ذلك عيّن لكل مشرف رمزاً من ٤ أرقام من الإعدادات. لا يوجد دخول مباشر دون كلمة مرور.\n');
      if (process.env.RASD_NO_OPEN !== '1' && !process.argv.includes('--no-open')) openBrowser(url);
    }
  });
  child.stderr.on('data', chunk => process.stderr.write(chunk));
  child.once('error', error => { console.error(`تعذّر تشغيل الخادم: ${error.message}`); process.exitCode = 1; });
  await new Promise(resolvePromise => child.once('close', (code, signal) => {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    if (!ready && !stopping) console.error('لم يبدأ الخادم. راجع التفاصيل أعلاه قبل إعادة المحاولة.');
    process.exitCode = stopping ? 0 : (code ?? (signal ? 1 : 0));
    resolvePromise();
  }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  launchDemo().catch(error => { console.error(`\nتعذّر بدء التجربة: ${error.message}\n`); process.exitCode = 1; });
}
