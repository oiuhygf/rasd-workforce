import { existsSync, readFileSync, writeFileSync } from 'node:fs';
const file = new URL('../release-edition.json', import.meta.url);
const requested = process.argv[2] || 'production-empty';
if (!['production-empty', 'demo'].includes(requested)) throw new Error('Unknown container edition.');
if (existsSync(file)) {
  if (!['production-empty', 'demo'].includes(JSON.parse(readFileSync(file, 'utf8')).edition)) throw new Error('Invalid bundled edition.');
} else writeFileSync(file, JSON.stringify({ edition: requested, containerBuild: true }, null, 2) + '\n');
