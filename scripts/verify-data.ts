import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { ZodError } from 'zod';
import { verifyDataset } from './dataset.ts';

const sha256: Record<string, string> = {};
const pins: Record<string, string> = JSON.parse(readFileSync('docs/official-sha256.json', 'utf8'));
function read(file: string) {
  const bytes = readFileSync(new URL('../data/' + file, import.meta.url));
  sha256[file] = createHash('sha256').update(bytes).digest('hex');
  if (sha256[file] !== pins[file]) throw new Error('Official SHA-256 mismatch: ' + file);
  return bytes.toString('utf8');
}

function check() {
  try {
    read('README.md');
    return verifyDataset({
      restaurants: JSON.parse(read('restaurants.json')),
      dishes: JSON.parse(read('dishes.json')),
      intents: JSON.parse(read('intents.json')),
      restaurantCsv: read('restaurants.csv'),
      dishCsv: read('dishes.csv'),
    });
  } catch (error) {
    process.exitCode = 1;
    const reason = error instanceof ZodError ? error.issues.slice(0, 5)
      : error instanceof Error ? error.message : 'Verification failed';
    return { status: 'fail', reason };
  }
}

const json = JSON.stringify({ ...check(), sha256 }, null, 2);
const docs = new URL('../docs/', import.meta.url);
mkdirSync(docs, { recursive: true });
if (!process.exitCode) writeFileSync(new URL('dataset-integrity.json', docs), json + '\n');
console.log(json);
