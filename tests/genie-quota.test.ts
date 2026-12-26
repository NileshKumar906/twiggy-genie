import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { beforeEach, expect, test, vi } from 'vitest';
import { authorized } from '../scripts/free-eval.ts';
import { connect } from '../src/db/client.ts';
import { ledger } from '../src/genie/quota.ts';
import { webProvider } from '../src/genie/settings.ts';
import { useServer } from './fixture.ts';

const f = useServer(true);
let ms = 0;
const clock = async () => new Date(ms);
const caps = { rpm: 2, rpd: 3, tpm: 100, tpd: 150 };
beforeEach(async () => {
  ms = Date.now();
  await f.db.$client.query('DELETE FROM groq_reservations');
});

test('independent pools serialize concurrent reservations across models; restart and minute/day boundaries', async () => {
  const other = connect(f.db.$client.options.connectionString!);
  try {
    const a = ledger(f.db, clock, caps), b = ledger(other, clock, caps);
    const results = await Promise.allSettled([a('m1', 30), b('m2', 30), a('m1', 30), b('m2', 30)]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(2);
    await f.restart('3');
    const fresh = ledger(f.db, clock, caps);
    ms += 69999;
    await expect(fresh('m2', 1)).rejects.toThrow('MODEL_RATE_LIMIT');
    ms++;
    await fresh('m2', 30);
    ms += 70000;
    await expect(fresh('m1', 1)).rejects.toThrow('MODEL_RATE_LIMIT');
    ms += 86400000;
    await fresh('m1', 100);
  } finally { await other.$client.end(); }
});

test('actual noncached usage releases estimate only once; unknown reservations retain full token charge', async () => {
  const book = ledger(f.db, clock, { ...caps, rpm: 10, rpd: 20 });
  const settle = await book('m', 99);
  await expect(book('m', 2)).rejects.toThrow('MODEL_RATE_LIMIT');
  await settle(new Response(), { input: 50, output: 10, cached: 40 });
  await expect(settle(new Response())).rejects.toThrow('MODEL_UNAVAILABLE');
  await book('m', 80);
  ms += 70000;
  await expect(book('m', 51)).rejects.toThrow('MODEL_RATE_LIMIT');
  await book('m', 50);
});

test('a second OS process cannot reserve through an existing organization token cap', async () => {
  const name = (await f.db.$client.query('SELECT current_database() AS name')).rows[0].name;
  await ledger(f.db)('first', 8000);
  const child = await promisify(execFile)(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', `
    import { ledger, Capacity } from './src/genie/quota.ts';
    import { connect } from './src/db/client.ts';
    import { testUrl } from './tests/test-url.ts';
    const url = new URL(testUrl());
    if (!/^commerce_[a-f0-9]{32}$/.test(process.argv[1])) throw Error('Expected isolated database');
    url.pathname = '/' + process.argv[1];
    const db = connect(url.href);
    try { await ledger(db)('second', 1); }
    catch (e) { if (!(e instanceof Capacity)) throw e; console.log('refused'); }
    finally { await db.$client.end(); }
  `, name], { windowsHide: true, timeout: 12000 });
  expect(child.stdout.trim()).toBe('refused');
}, 15000);

test('429 cooldown and remaining header durations apply across model switches', async () => {
  const book = ledger(f.db, clock);
  const settle = await book('m', 10);
  await settle(new Response(null, { status: 429, headers: { 'retry-after': '12',
    'x-ratelimit-remaining-tokens': '4', 'x-ratelimit-reset-tokens': '1m0.50s',
    'x-ratelimit-remaining-requests': '1', 'x-ratelimit-reset-requests': '3m' } }));
  await expect(book('other', 1)).rejects.toThrow('MODEL_RATE_LIMIT');
  ms += 12000;
  await expect(book('other', 5)).rejects.toThrow('MODEL_RATE_LIMIT');
  ms += 48500;
  await book('other', 5);
  await expect(book('other', 5)).rejects.toThrow('MODEL_RATE_LIMIT');
  ms += 120000;
  await book('other', 5);
});

test('demo access requires explicit mode, data gate and owner; database outage fails closed', async () => {
  const id = randomUUID();
  const env = { GENIE_DEMO_USERS: id, GENIE_FREE_VERIFIED: 'yes', GENIE_ALLOW_DATA: 'demo',
    GENIE_GROQ_API_KEY: 'fixture-only-value', GENIE_OPENAI_API_KEY: 'not-used', GENIE_BUDGET_USD: '1' };
  expect(webProvider(env, f.db)(id)).toBeUndefined();
  const free = { ...env, GENIE_MODE: 'free-only' };
  expect(webProvider(free, f.db)(randomUUID())).toBeUndefined();
  expect(webProvider({ ...free, GENIE_MODEL: 'gpt-5.4-mini-2026-03-17' }, f.db)(id)).toBeUndefined();
  expect(webProvider({ ...free, GENIE_ALLOW_DATA: '' }, f.db)(id)).toBeUndefined();
  const down = connect(f.db.$client.options.connectionString!);
  await down.$client.end();
  const p = webProvider(free, down)(id)!;
  expect(p.model).toBe('openai/gpt-oss-120b');
  await expect(p.complete({ instructions: '', context: '', steps: [], tools: [],
    signal: new AbortController().signal })).rejects.toThrow('MODEL_UNAVAILABLE');
});

test('configuration check validates a migrated loopback DB without inference; smoke needs independent data authorization', async () => {
  const env = { ...process.env, GENIE_MODE: 'free-only', GENIE_FREE_VERIFIED: 'yes', GENIE_GROQ_API_KEY: 'fixture-only-value',
    GENIE_QUOTA_DATABASE_URL: f.db.$client.options.connectionString!, GENIE_AUTHORIZE_RUN: 'yes', GENIE_ALLOW_DATA: 'diagnostic' };
  const cli = (...args: string[]) => promisify(execFile)(process.execPath,
    ['--experimental-strip-types', 'scripts/test.ts', '--genie-eval', ...args], { env, windowsHide: true, timeout: 10000 });
  const result = await cli('--free-check');
  expect(JSON.parse(result.stdout)).toMatchObject({ localConfiguration: 'valid', inference: false, billingVerifiedByApi: false });
  expect(JSON.parse((await cli('--free-smoke')).stdout)).toMatchObject({ maximumRequests: 1, live: false });
  const send = vi.fn();
  try {
    for (const [name, value] of Object.entries(env)) if (name.startsWith('GENIE_')) vi.stubEnv(name, value);
    await expect(authorized('smoke', send)).rejects.toThrow('approval required');
    expect(send).not.toHaveBeenCalled();
  } finally { vi.unstubAllEnvs(); }
  expect((await f.db.$client.query('SELECT * FROM groq_reservations')).rowCount).toBe(0);
}, 20000);
