#!/usr/bin/env python3
"""Create a portable Rasd release without runtime data, sessions, or local secrets."""
from pathlib import Path
from datetime import datetime, timezone
import argparse
import hashlib
import json
import re
import stat
import zipfile
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[1]
ROOT_FILES = (
    'package.json', 'package-lock.json', 'index.html', 'tsconfig.json', 'vite.config.ts',
    'playwright.config.ts', '.env.example', '.gitignore', '.dockerignore', 'Dockerfile',
    'compose.demo.yaml', 'compose.production.yaml', 'README.md', 'QUICKSTART-AR.md', 'DEPLOYMENT-AR.md', 'RELEASE-NOTES-AR.md', 'START-HERE.html',
    'start-demo.bat', 'start-demo.sh', 'start-demo.command', 'start-production.bat', 'start-production.sh', 'start-production.command', 'THIRD-PARTY-NOTICES.md'
)
DIRECTORIES = ('src', 'server', 'public', 'dist', 'functions', 'tests', 'scripts', 'examples', 'deploy', 'third-party-licenses')
SKIP_DIRS = {'node_modules', '__pycache__', '.git', '.e2e', '.release-check', 'test-results', 'playwright-report', 'deliverables'}


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def is_private(path):
    name = path.name.lower()
    return (
        (name.startswith('.env') and name != '.env.example')
        or name.endswith(('.log', '.tsbuildinfo', '.pyc', '.pem', '.key', '.sqlite', '.sqlite-wal', '.sqlite-shm', '.db', '.db-wal', '.db-shm'))
        or any(part in SKIP_DIRS for part in path.parts)
    )


def collect_licenses():
    lock = json.loads((ROOT / 'package-lock.json').read_text(encoding='utf-8'))
    destination = ROOT / 'third-party-licenses'
    destination.mkdir(exist_ok=True)
    if destination.is_symlink():
        raise RuntimeError('The license destination must not be a symbolic link.')
    packages = []
    seen = set()
    for relative in sorted(lock.get('packages', {})):
        if not relative.startswith('node_modules/'):
            continue
        directory = ROOT / relative
        metadata = directory / 'package.json'
        if not metadata.is_file() or metadata.is_symlink():
            continue
        package = json.loads(metadata.read_text(encoding='utf-8'))
        name = package.get('name', relative.removeprefix('node_modules/'))
        version = package.get('version', '')
        identity = f'{name}@{version}'
        if identity in seen:
            continue
        seen.add(identity)
        folder = re.sub(r'[^A-Za-z0-9._@+-]', '_', identity)
        target = destination / folder
        target.mkdir(exist_ok=True)
        if target.is_symlink():
            raise RuntimeError(f'Unexpected symbolic link: {target.name}')
        license_value = package.get('license', package.get('licenses', 'غير محدد في بيانات الحزمة'))
        if not isinstance(license_value, str):
            license_value = json.dumps(license_value, ensure_ascii=False)
        candidates = [path for path in directory.iterdir() if path.is_file() and not path.is_symlink()
                      and re.match(r'^(licen[cs]e|copying|notice|copyright)([._ -]|$)', path.name, re.I)]
        if not candidates:
            for filename in ('README.md', 'readme.md', 'README', 'readme'):
                fallback = directory / filename
                if fallback.is_file() and not fallback.is_symlink():
                    text = fallback.read_text(encoding='utf-8', errors='replace')
                    if re.search(r'license|copyright', text, re.I):
                        candidates.append(fallback)
                        break
        files = []
        for source in sorted(candidates):
            output = target / source.name
            output.write_bytes(source.read_bytes())
            files.append(output.relative_to(ROOT).as_posix())
        record = {'name': name, 'version': version, 'license': license_value, 'files': files}
        (target / 'package-info.json').write_text(json.dumps(record, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        packages.append(record)
    if not packages:
        raise RuntimeError('Install dependencies with npm ci before creating a release.')
    (destination / 'INDEX.json').write_text(json.dumps(packages, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    lines = [
        '# إشعارات وتراخيص الأطراف الثالثة', '',
        'يستخدم رَصد مكتبات وخطوطاً مفتوحة المصدر. أُرفقت نصوص التراخيص والإشعارات كما وردت في الحزم المثبتة عند إعداد هذا الإصدار، دون ترجمتها أو تغيير نسبتها إلى أصحابها.', '',
        'تشمل القائمة تبعيات التشغيل والبناء والاختبار المثبتة، وليست كل مكتبة في هذه القائمة جزءاً من واجهة المتصفح المبنية. يحتفظ كل مكوّن بترخيصه المستقل؛ لا يعيد هذا الملف ترخيص أي مكوّن.', '',
        'توجد تراخيص الخطوط المحلية، ومنها IBM Plex Sans Arabic وInter، ضمن المجلد نفسه. تبقى ملفات node_modules خارج الحزمة، وتُثبَّت من package-lock.json عند أول تشغيل.', '',
        '| الحزمة | الإصدار | الترخيص المعلن | النص الأصلي |', '|---|---|---|---|'
    ]
    for item in packages:
        link = quote(item['files'][0], safe='/@+._-') if item['files'] else quote(f"third-party-licenses/{re.sub(r'[^A-Za-z0-9._@+-]', '_', item['name'] + '@' + item['version'])}/package-info.json", safe='/@+._-')
        license_text = item['license'].replace('|', '\\|').replace('\n', ' ')
        lines.append(f"| `{item['name']}` | {item['version']} | {license_text} | [عرض]({link}) |")
    (ROOT / 'THIRD-PARTY-NOTICES.md').write_text('\n'.join(lines) + '\n', encoding='utf-8')
    return len(packages)


def edition_payload(edition, version):
    production = edition == 'production-empty'
    files = {}
    for name in ROOT_FILES:
        if production and (name.startswith('start-demo.') or name == 'compose.demo.yaml'):
            continue
        if not production and (name.startswith('start-production.') or name == 'compose.production.yaml'):
            continue
        path = ROOT / name
        if not path.is_file() or path.is_symlink():
            raise RuntimeError(f'Missing required release file: {name}')
        files[name] = path.read_bytes()
    for name in DIRECTORIES:
        source = ROOT / name
        for path in source.rglob('*'):
            if not path.is_file() or path.is_symlink() or is_private(path.relative_to(source)):
                continue
            if production and name == 'examples' and path.suffix.lower() != '.md':
                continue
            if path.name == 'capture.mjs':
                continue
            files[path.relative_to(ROOT).as_posix()] = path.read_bytes()
    files['data/README-AR.txt'] = (ROOT / 'data/README-AR.txt').read_bytes()
    pkg = json.loads(files['package.json'])
    pkg['rasdEdition'] = edition
    if not production:
        pkg['scripts']['start'] = 'node scripts/launch-demo.mjs'
        files['Dockerfile'] = files['Dockerfile'].decode().replace('DEMO_MODE=false', 'DEMO_MODE=true').replace('DATABASE_PATH=/app/data/production.sqlite', 'DATABASE_PATH=/app/data/demo.sqlite').encode()
        files['.env.example'] = ('# Test edition only. No public passwords. Owner setup is required.\n'
                                 'NODE_ENV=development\nDEMO_MODE=true\nHOST=0.0.0.0\nPORT=3000\n'
                                 'DATABASE_PATH=./data/demo.sqlite\nADMIN_USERNAME=admin\nADMIN_NAME=مسؤول الاختبار\n'
                                 'ADMIN_PASSWORD=\nCOMPANY_NAME=شركة البُنيان للمقاولات\nTZ=Asia/Baghdad\n'
                                 'TRUSTED_ORIGINS=\nFRAME_ANCESTORS=\nRASD_LOCAL_HTTP=false\n').encode('utf-8')
    files['package.json'] = (json.dumps(pkg, ensure_ascii=False, indent=2) + '\n').encode('utf-8')
    marker = {'edition': edition, 'version': version, 'runtimeDataIncluded': False}
    files['release-edition.json'] = (json.dumps(marker, indent=2) + '\n').encode('utf-8')
    title = 'نسخة الإنتاج الفارغة — أضف بيانات منشأتك بنفسك.' if production else 'نسخة الاختبار — دورة عمل كاملة ببيانات اصطناعية.'
    description = ('صفر عمال ومواقع ومشرفين وحضور وصرف عند الإنشاء الأول. تهيئة حساب المالك فقط؛ لا بيانات تجربة ولا أسرار جاهزة.' if production else '248 عاملاً و8 مواقع و8 مشرفين وحضور حديث وسندا صرف كامل وجزئي. البيانات وهمية وتُنشأ مرة واحدة، والدخول محمي.')
    html = files['START-HERE.html'].decode('utf-8').replace('data-edition="source"', f'data-edition="{edition}"')
    html = html.replace('من حضور الميدان إلى توثيق صرف الرواتب.', title)
    html = html.replace('نسختان مستقلتان: نسخة فارغة للإنتاج ونسخة اصطناعية للاختبار. المصدر والخادم والواجهة المبنية والاختبارات مرفقة، دون كلمات مرور عامة أو بيانات المعاينة الخاصة.', description)
    files['START-HERE.html'] = html.encode('utf-8')
    for name in ('README.md', 'QUICKSTART-AR.md'):
        files[name] = (f'> **نوع هذه الحزمة: {edition} — {title}**\n\n' + files[name].decode('utf-8')).encode('utf-8')
    launcher = 'start-production' if production else 'start-demo'
    database = 'production' if production else 'demo'
    files['EDITION-AR.md'] = (f'# رَصد {version} — {edition}\n\n{title}\n\n{description}\n\n'
                              f'- Windows: `{launcher}.bat`.\n- Linux/macOS: `bash {launcher}.sh`.\n'
                              f'- قاعدة مستقلة تُنشأ عند التشغيل: `data/{database}.sqlite`.\n'
                              '- ابدأ بـ`START-HERE.html`، ثم `QUICKSTART-AR.md`. للنشر الفعلي اقرأ `DEPLOYMENT-AR.md`.\n'
                              '- لا تتضمن الحزمة قاعدة مستخدم أو جلسات أو كلمات مرور أو رموز تهيئة أو ملفات .env خاصة.\n'
                              '- اختر كلمة مرور المدير برمز SETUP_CODE المحلي لمرة واحدة، ثم PIN خاصاً لكل مشرف.\n'
                              '- المصدر والخادم والواجهة المبنية والاختبارات والتراخيص مرفقة. التبعيات تثبت عند أول تشغيل.\n'
                              '- لم تُمسح قاعدة المشروع الحالية لإنتاج نسخة فارغة. لا تنقل قاعدة تجربة إلى الإنتاج.\n'
                              '- سجل الصرف محاسبي ولا ينفّذ تحويل أموال. فورمة الأجر الأسبوعية المعتمدة لم تتغيّر.\n').encode('utf-8')
    return files


def create_release(edition, version, package, license_count, force=False):
    directory = ROOT / 'deliverables'
    directory.mkdir(exist_ok=True)
    output = directory / f'rasd-workforce-{edition}-v{version}.zip'
    if output.exists() and not force:
        raise RuntimeError(f'{output.name} already exists. Inspect it, then use --force to replace this generated archive.')
    files = edition_payload(edition, version)
    entries = [{'path': relative, 'bytes': len(content), 'sha256': sha256(content)} for relative, content in sorted(files.items())]
    production = edition == 'production-empty'
    manifest = {
        'application': 'رَصد — إدارة الحضور والأجور', 'package': package['name'], 'version': version, 'edition': edition,
        'createdAt': datetime.now(timezone.utc).isoformat(timespec='seconds'),
        'nodeRequired': package['engines']['node'], 'prebuiltFrontend': True,
        'dependenciesIncluded': False, 'firstInstallRequiresInternet': True,
        'expectedFreshData': {'workers': 0 if production else 248, 'sites': 0 if production else 8, 'supervisors': 0 if production else 8, 'payments': 0 if production else 2, 'database': f'data/{"production" if production else "demo"}.sqlite'},
        'sampleFilesIncluded': not production, 'demoSeedEnabled': not production,
        'runtimeDatabasesIncluded': False, 'privateEnvironmentFilesIncluded': False,
        'security': {'passwordRequiredForManager': True, 'supervisorPinDigits': 4, 'publicDemoLoginEnabled': False, 'firstOwnerSetupRequired': True, 'defaultCredentialsIncluded': False, 'productionRequiresHttps': True},
        'payrollRegister': {'partialAndFull': True, 'idempotentRequests': True, 'allocationsByAttendanceDay': True, 'documentedVoids': True, 'automaticBankTransfers': False, 'weeklyFormUnchanged': True},
        'managerDeviceArchive': {'formats': ['xlsx', 'json', 'zip'], 'localPermissionRequired': True, 'automaticPurgeEnabledByDefault': False},
        'thirdPartyPackagesDocumented': license_count, 'manifestExcludesItself': True, 'files': entries
    }
    manifest_bytes = (json.dumps(manifest, ensure_ascii=False, indent=2) + '\n').encode('utf-8')
    prefix = f'rasd-workforce-{edition}/'
    timestamp = datetime.now().timetuple()[:6]
    with zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for relative, content in sorted({**files, 'BUNDLE-MANIFEST.json': manifest_bytes}.items()):
            info = zipfile.ZipInfo(prefix + relative, timestamp)
            info.create_system = 3
            executable = relative.startswith('start-') and relative.endswith(('.sh', '.command'))
            info.external_attr = ((stat.S_IFREG | (0o755 if executable else 0o644)) << 16) | 0x20
            archive.writestr(info, content, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    with zipfile.ZipFile(output) as archive:
        bad = archive.testzip()
        if bad:
            raise RuntimeError(f'Archive integrity check failed: {bad}')
        names = archive.namelist()
        if any('/node_modules/' in name or '/uploads/' in name or name.endswith(('.sqlite', '.sqlite-wal', '.sqlite-shm', '/.env', '/first-run-setup.txt')) for name in names):
            raise RuntimeError('Unexpected runtime data in release.')
        if production and any(name.endswith(('.xlsx', '.csv', '.pdf')) and '/examples/' in name for name in names):
            raise RuntimeError('Example business files must not enter the empty edition.')
    digest = sha256(output.read_bytes())
    output.with_suffix('.zip.sha256').write_text(f'{digest}  {output.name}\n', encoding='utf-8')
    return {'archive': str(output.relative_to(ROOT)), 'edition': edition, 'bytes': output.stat().st_size, 'files': len(files) + 1, 'sha256': digest}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--force', action='store_true', help='Replace an inspected generated archive.')
    parser.add_argument('--edition', choices=('all', 'production-empty', 'demo'), default='all')
    arguments = parser.parse_args()
    package = json.loads((ROOT / 'package.json').read_text(encoding='utf-8'))
    version = package['version']
    if not re.fullmatch(r'[A-Za-z0-9.+-]+', version):
        raise RuntimeError('Invalid release version.')
    for relative in ('dist/index.html', 'dist/sw.js', 'dist/manifest.webmanifest', 'examples/workers-import.xlsx', 'examples/workers-import.csv', 'data/README-AR.txt'):
        if not (ROOT / relative).is_file():
            raise RuntimeError(f'Missing {relative}. Build the project and example files before packaging.')
    license_count = collect_licenses()
    editions = ('production-empty', 'demo') if arguments.edition == 'all' else (arguments.edition,)
    results = [create_release(edition, version, package, license_count, arguments.force) for edition in editions]
    print(json.dumps({'releases': results, 'thirdPartyPackages': license_count}, ensure_ascii=False, indent=2))
