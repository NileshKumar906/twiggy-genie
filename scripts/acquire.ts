import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { unzipSync } from 'fflate';

const source = 'https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip';
const expected: Record<string, string> = JSON.parse(readFileSync('docs/official-sha256.json', 'utf8'));
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const input = process.argv[2];
const zip = input ? readFileSync(input) : await fetch(source, { redirect: 'error', signal: AbortSignal.timeout(30000) }).then(async r => {
  if (!r.ok) throw new Error('Official ZIP unavailable; pass the downloaded ZIP path instead');
  return new Uint8Array(await r.arrayBuffer());
});
const files = unzipSync(zip, { filter: entry => entry.originalSize <= 1000000
  && Object.hasOwn(expected, basename(entry.name)) && !entry.name.startsWith('__MACOSX/') });
const pending = new Map<string, Uint8Array>();
for (const [name, hash] of Object.entries(expected)) {
  const matches = Object.entries(files).filter(([key]) => basename(key) === name);
  const bytes = matches[0]?.[1];
  if (matches.length !== 1 || !bytes || digest(bytes) !== hash) throw new Error('ZIP mismatch: ' + name);
  const path = join('data', name);
  if (!existsSync(path)) pending.set(path, bytes);
  else if (digest(readFileSync(path)) !== hash) throw new Error('Existing file differs: ' + path);
}
mkdirSync('data', { recursive: true });
for (const [path, bytes] of pending) writeFileSync(path, bytes, { flag: 'wx' });
console.log('Six official SHA-256 digests verified; files added:', pending.size);
