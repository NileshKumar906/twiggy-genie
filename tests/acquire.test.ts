import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { zipSync } from 'fflate';
import { expect, test } from 'vitest';

test('manual ZIP fallback preserves exact bytes, refuses a mismatched existing file, and rejects bad input', () => {
  const cwd = join(process.env.TEST_WORK!, 'acquire');
  mkdirSync(join(cwd, 'docs'), { recursive: true });
  copyFileSync('docs/official-sha256.json', join(cwd, 'docs/official-sha256.json'));
  const pins = JSON.parse(readFileSync('docs/official-sha256.json', 'utf8'));
  const archive = join(cwd, 'manual.zip');
  const files = Object.fromEntries(Object.keys(pins).map(name => ['nested/' + name, readFileSync('data/' + name)]));
  writeFileSync(archive, zipSync(files));
  const run = () => spawnSync(process.execPath, ['--experimental-strip-types', resolve('scripts/acquire.ts'), archive],
    { cwd, encoding: 'utf8', windowsHide: true, timeout: 10000 });
  expect(run().stdout).toContain('files added: 6');
  expect(run().stdout).toContain('files added: 0');
  for (const name of Object.keys(pins)) expect(readFileSync(join(cwd, 'data', name)).equals(files['nested/' + name]!)).toBe(true);
  const changed = join(cwd, 'data', 'README.md');
  writeFileSync(changed, 'different');
  expect(run().stderr).toContain('Existing file differs');
  expect(readFileSync(changed, 'utf8')).toBe('different');
  writeFileSync(archive, zipSync({ ...files, 'nested/README.md': Buffer.from('wrong') }));
  expect(run().stderr).toContain('ZIP mismatch');
}, 30000);
