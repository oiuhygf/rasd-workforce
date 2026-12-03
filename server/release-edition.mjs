import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const file = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'release-edition.json');
let edition = 'source';
if (existsSync(file)) {
  const marker = JSON.parse(readFileSync(file, 'utf8'));
  if (!['production-empty', 'demo'].includes(marker.edition)) throw new Error('Invalid release edition marker.');
  edition = marker.edition;
}
export const releaseEdition = edition;
if (edition === 'production-empty' && !process.env.NODE_ENV) process.env.NODE_ENV = 'production';
