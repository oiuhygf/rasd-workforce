import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { supportsNode, demoPort, demoEnvironment, hasDependencies, ensurePortAvailable } from '../scripts/launch-demo.mjs';
import { productionEnvironment } from '../scripts/launch-production.mjs';

test('demo launcher accepts supported Node versions only', () => {
  for (const version of ['22.13.0', '22.23.1', 'v24.0.0', '25.1.0']) assert.equal(supportsNode(version), true, version);
  for (const version of ['20.19.0', '22.12.0', '18.20.0', '', 'unknown']) assert.equal(supportsNode(version), false, version);
});

test('demo launcher validates the selected local port', () => {
  assert.equal(demoPort(), 3000); assert.equal(demoPort(' 3105 '), 3105); assert.equal(demoPort('65535'), 65535);
  for (const value of ['0', '80', '-1', '65536', '3000.1', 'abc', '3000;command']) assert.throws(() => demoPort(value));
});

test('demo launcher isolates trial data and credentials from production environment variables', () => {
  const root = resolve('sample-release');
  const inherited = { NODE_ENV: 'production', DEMO_MODE: 'false', DATABASE_PATH: '/production/private.sqlite', ADMIN_PASSWORD: 'example-production-secret', ADMIN_USERNAME: 'production-user', COMPANY_NAME: 'منشأة فعلية', PORT: '4000', OTHER_SETTING: 'keep' };
  const env = demoEnvironment(root, 3105, inherited);
  assert.equal(env.DEMO_MODE, 'true'); assert.equal(env.DATABASE_PATH, join(root, 'data', 'demo.sqlite')); assert.equal(env.PORT, '3105');
  assert.equal(env.ADMIN_PASSWORD, ''); assert.equal(env.ADMIN_USERNAME, 'admin'); assert.equal(env.OTHER_SETTING, 'keep');
  assert.equal(inherited.DATABASE_PATH, '/production/private.sqlite'); assert.equal(inherited.ADMIN_PASSWORD, 'example-production-secret');
});

test('empty-edition launcher never seeds demo data and binds local HTTP to loopback only', () => {
  const root = resolve('empty-release'); const env = productionEnvironment(root, 3205, { DEMO_MODE: 'true', NODE_ENV: 'development', HOST: '0.0.0.0', RASD_LOCAL_HTTP: 'false' });
  assert.equal(env.NODE_ENV, 'production'); assert.equal(env.DEMO_MODE, 'false'); assert.equal(env.HOST, '127.0.0.1'); assert.equal(env.RASD_LOCAL_HTTP, 'true'); assert.equal(env.DATABASE_PATH, join(root, 'data', 'production.sqlite')); assert.equal(env.ADMIN_PASSWORD, ''); assert.equal(env.COMPANY_NAME, 'رَصد'); assert.equal(env.PORT, '3205');
});
test('empty-edition launcher resolves an explicit database path without resetting or replacing it', () => {
  const root = resolve('empty-release'); const inherited = { DATABASE_PATH: './private/company.sqlite', ADMIN_PASSWORD: 'private-owner-password', COMPANY_NAME: 'منشأة فعلية' }; const env = productionEnvironment(root, 3000, inherited);
  assert.equal(env.DATABASE_PATH, join(root, 'private', 'company.sqlite')); assert.equal(env.ADMIN_PASSWORD, inherited.ADMIN_PASSWORD); assert.equal(env.COMPANY_NAME, inherited.COMPANY_NAME); assert.equal(inherited.DATABASE_PATH, './private/company.sqlite');
});
test('demo launcher detects missing local dependencies without relying on a parent directory', () => {
  const parent = resolve('.release-check'); mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(join(parent, 'dependency-check-'));
  try {
    assert.equal(hasDependencies(root, ['express']), false);
    mkdirSync(join(root, 'node_modules', 'express'), { recursive: true }); writeFileSync(join(root, 'node_modules', 'express', 'package.json'), '{}');
    assert.equal(hasDependencies(root, ['express']), true); assert.equal(hasDependencies(root, ['express', 'zod']), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('demo launcher never terminates a process occupying the requested port', async () => {
  const occupied = createServer(); await new Promise(resolvePromise => occupied.listen(0, '0.0.0.0', resolvePromise));
  const port = occupied.address().port;
  try { await assert.rejects(ensurePortAvailable(port), /مستخدم بالفعل/); assert.equal(occupied.listening, true); }
  finally { await new Promise(resolvePromise => occupied.close(resolvePromise)); }
  await ensurePortAvailable(port);
});
