import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { openDatabase, seedDatabase } from '../server/db.mjs';
import { createApplication } from '../server/index.mjs';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PASSWORD = 'ProductionStartupTests@2026Strong';
function isolated(edition, action) {
  const parent = join(root, '.release-check'); mkdirSync(parent, { recursive: true }); const folder = mkdtempSync(join(parent, 'startup-'));
  try { cpSync(join(root, 'server'), join(folder, 'server'), { recursive: true }); if (edition) writeFileSync(join(folder, 'release-edition.json'), JSON.stringify({ edition })); return action(folder); }
  finally { rmSync(folder, { recursive: true, force: true }); }
}
function environment(extra = {}) { const env = { ...process.env }; for (const key of ['DEMO_MODE', 'NODE_ENV', 'HOST', 'RASD_LOCAL_HTTP', 'ADMIN_PASSWORD', 'DATABASE_PATH']) delete env[key]; return { ...env, ...extra }; }
function inspect(folder, extra = {}) { return spawnSync(process.execPath, ['--input-type=module', '-e', `import {demoMode} from ${JSON.stringify(pathToFileURL(join(folder, 'server/db.mjs')).href)};import {releaseEdition} from ${JSON.stringify(pathToFileURL(join(folder, 'server/release-edition.mjs')).href)};process.stdout.write(JSON.stringify({demoMode,edition:releaseEdition,nodeEnv:process.env.NODE_ENV||null}));`], { cwd: folder, env: environment(extra), encoding: 'utf8' }); }

test('source startup does not implicitly enable example data', () => isolated(null, folder => { const result = inspect(folder); assert.equal(result.status, 0, result.stderr); assert.deepEqual(JSON.parse(result.stdout), { demoMode: false, edition: 'source', nodeEnv: null }); assert.equal(existsSync(join(folder, 'data')), false); }));
test('release markers select explicit demo or empty-production defaults', () => {
  isolated('demo', folder => { const result = inspect(folder); assert.equal(result.status, 0, result.stderr); assert.equal(JSON.parse(result.stdout).demoMode, true); });
  isolated('production-empty', folder => { const result = inspect(folder); assert.equal(result.status, 0, result.stderr); assert.deepEqual(JSON.parse(result.stdout), { demoMode: false, edition: 'production-empty', nodeEnv: 'production' }); });
});
test('the empty edition refuses a demo-mode launch before creating any database', () => isolated('production-empty', folder => { const database = join(folder, 'must-not-be-created.sqlite'); const result = spawnSync(process.execPath, [join(folder, 'server/index.mjs')], { cwd: folder, env: environment({ NODE_ENV: 'production', DEMO_MODE: 'true', DATABASE_PATH: database }), encoding: 'utf8', timeout: 10000 }); assert.equal(result.status, 1, result.stderr); assert.match(result.stderr, /حزمة الإنتاج الفارغة/); assert.equal(existsSync(database), false); }));
test('local HTTP is refused on a publicly bound server', () => isolated('production-empty', folder => { const database = join(folder, 'must-not-be-created.sqlite'); const result = spawnSync(process.execPath, [join(folder, 'server/index.mjs')], { cwd: folder, env: environment({ NODE_ENV: 'production', DEMO_MODE: 'false', RASD_LOCAL_HTTP: 'true', HOST: '0.0.0.0', DATABASE_PATH: database }), encoding: 'utf8', timeout: 10000 }); assert.equal(result.status, 1, result.stderr); assert.match(result.stderr, /loopback/); assert.equal(existsSync(database), false); }));
test('an invalid release marker fails closed', () => isolated('unknown-edition', folder => { const result = inspect(folder); assert.equal(result.status, 1); assert.match(result.stderr, /Invalid release edition/); }));

async function withProduction(localHttp, action) {
  const previous = { NODE_ENV: process.env.NODE_ENV, ADMIN_PASSWORD: process.env.ADMIN_PASSWORD, RASD_LOCAL_HTTP: process.env.RASD_LOCAL_HTTP };
  process.env.NODE_ENV = 'production'; process.env.ADMIN_PASSWORD = PASSWORD; delete process.env.RASD_LOCAL_HTTP;
  const db = openDatabase(':memory:'); seedDatabase(db, false); const server = createApplication(db, { demo: false, localHttp }).listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  try { await action(`http://127.0.0.1:${server.address().port}`); }
  finally { await new Promise(resolve => server.close(resolve)); db.close(); for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
}
test('the production service keeps secure cookies, HTTPS policy, and no-store API responses', async () => withProduction(false, async base => {
  const response = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: PASSWORD }) }); assert.equal(response.status, 200); assert.match(response.headers.get('set-cookie'), /Secure/); assert.match(response.headers.get('set-cookie'), /SameSite=Strict/); assert.match(response.headers.get('content-security-policy'), /upgrade-insecure-requests/); assert.ok(response.headers.get('strict-transport-security')); assert.match(response.headers.get('cache-control'), /no-store/);
}));
test('the local empty-edition launcher works over loopback HTTP without weakening HTTPS sessions', async () => withProduction(true, async base => {
  const options = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: PASSWORD }) };
  const response = await fetch(base + '/api/auth/login', options); assert.equal(response.status, 200); assert.doesNotMatch(response.headers.get('set-cookie'), /; Secure/); assert.equal(response.headers.get('content-security-policy').includes('upgrade-insecure-requests'), false); assert.equal(response.headers.get('strict-transport-security'), null);
  const secure = await fetch(base + '/api/auth/login', { ...options, headers: { ...options.headers, 'X-Forwarded-Proto': 'https' } }); assert.match(secure.headers.get('set-cookie'), /; Secure/); assert.match(secure.headers.get('set-cookie'), /SameSite=Strict/);
}));
