import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { shop } from './shop.ts';
import { ProviderFailure, type Provider } from '../src/genie/provider.ts';
import { streamGenie, type GenieEvent } from '../src/genie/browser.ts';
import { ledger } from '../src/genie/quota.ts';
import { openStream } from '../src/genie/stream.ts';
import type { Response as HttpResponse } from 'express';

function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

const decide: Provider['complete'] = async () => ({ finish: 'tool', usage: { input: 1, output: 1, cached: 0 },
  call: { name: 'search_restaurants', id: 'call', args: { dish_name: 'dosa' } } });
let respond = decide;
const { a, b, f } = shop({ model: 'fixture', localRanking: true, complete: r => respond(r) }, () => {});
const path = '/genie/stream';
const headers = (key: string = randomUUID()) => ({ 'Idempotency-Key': key });
const send = (body: object, key?: string, cookie = a.cookie) => f.api(path, 'POST', body, cookie, headers(key));
const query = { message: 'find dosa' };
const frames = (raw: string) => raw.trim().split('\n\n').map(s => JSON.parse(s.slice(6)) as GenieEvent);
beforeEach(async () => {
  // Keep the real per-IP turn limit, but don't inherit other tests' requests or polling retries.
  await f.restart('3');
  respond = decide;
});
afterEach(() => { vi.restoreAllMocks(); });

test('real HTTP flushes verified progress while inference waits; same owner busy, duplicate refused, other account isolated', async () => {
  await a.add();
  const gate = latch();
  respond = async r => { await gate.promise; return decide(r); };
  const key = randomUUID();
  const response = await send(query, key);
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  expect(response.headers.get('cache-control')).toContain('no-transform');
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let raw = '';
  try {
    while (!raw.includes('"understanding"')) {
      const chunk = await reader.read();
      expect(chunk.done).toBe(false);
      raw += chunk.value;
    }
    expect(frames(raw).map(e => e.type)).toEqual(['accepted', 'progress', 'progress', 'understanding']);
    expect((await send(query, key)).status).toBe(409);
    expect((await send(query)).status).toBe(429);
    const other = await send({ message: 'show cart' }, key, b.cookie);
    expect(frames(await other.text()).at(-2)).toMatchObject({ result: { cart: { empty: true } } });
  } finally { gate.resolve(); }
  for (;;) { const next = await reader.read(); if (next.done) break; raw += next.value; }
  const events = frames(raw);
  expect(events.slice(-4)).toMatchObject([{ operation: { action: 'search', status: 'started' } },
    { operation: { action: 'search', status: 'completed' } },
    { type: 'final', result: { assistance: 'model', answer: { kind: 'recommendations' }, cart: { empty: false } } },
    { type: 'done' }]);
  expect(raw).not.toMatch(/bearer|confirmation_id|acknowledgement|authorization|cookie|reasoning|postgresql:|tool_calls/i);
  expect(raw).not.toContain(a.cookie.split('=')[1]!);
  expect((await send(query, key)).status).toBe(409);
  const last = events.at(-2);
  if (last?.type !== 'final') throw new Error('final missing');
  const continuation = last.result.continuation;
  expect((await send({ ...query, continuation }, undefined, b.cookie)).status).toBe(409);
  expect((await a.call('/genie', 'POST', { message: 'show cart', continuation })).answer.kind).toBe('cart');
});

test('session, Origin, request key and strict shopping-only payload checked before SSE', async () => {
  expect((await send(query, undefined, '')).status).toBe(401);
  expect((await f.api(path, 'POST', query, a.cookie, { ...headers(), origin: 'https://example.org' })).status).toBe(403);
  expect((await send(query, 'bad')).status).toBe(400);
  for (const body of [{ action: 'approve', reference: randomUUID() }, { message: 'hi', userId: b.id }, { message: '' }]) {
    const res = await send(body);
    expect(res.status).toBe(400);
    expect(res.headers.get('content-type')).toContain('application/json');
  }
});

test('quota, timeout, provider and MCP errors are recoverable; manual catalogue remains available', async () => {
  for (const code of ['MODEL_RATE_LIMIT', 'MODEL_TIMEOUT', 'MODEL_UNAVAILABLE'] as const) {
    respond = async () => { throw new ProviderFailure(code); };
    const events = frames(await (await send(query)).text());
    expect(events.at(-2)).toMatchObject({ result: { answer: { error: { code, recoverable: true } },
      assistance: code === 'MODEL_RATE_LIMIT' ? 'quota_exhausted' : 'unavailable' } });
    expect(events.at(-1)?.type).toBe('done');
  }
  expect(frames(await (await send({ browse: { dish_name: 'dosa' } })).text()).at(-2))
    .toMatchObject({ result: { assistance: 'catalogue', answer: { kind: 'recommendations' } } });
  const real = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (String(url).endsWith('/mcp')) throw new Error('private fault');
    return real(url, init);
  });
  const raw = await (await send(query)).text();
  expect(raw).not.toContain('private fault');
  expect(frames(raw).at(-2)).toMatchObject({ result: { answer: { error: { code: 'MCP_UNAVAILABLE' } } } });
});

test('fetch cancellation stops inference and preserves the unknown charge; no repeated dispatch', async () => {
  const started = latch(), cancelled = latch();
  let attempts = 0;
  respond = async ({ signal }) => {
    attempts++;
    await ledger(f.db)('stream-fixture', 8000);
    started.resolve();
    return new Promise((_, reject) => signal.addEventListener('abort', () => {
      cancelled.resolve(); reject(new Error('private'));
    }, { once: true }));
  };
  const stop = new AbortController();
  const key = randomUUID();
  const response = await fetch(f.url + '/api' + path, { method: 'POST', signal: stop.signal,
    headers: { ...headers(key), cookie: a.cookie, origin: f.url, 'content-type': 'application/json' }, body: JSON.stringify(query) });
  await started.promise;
  stop.abort();
  await expect(response.text()).rejects.toThrow();
  await cancelled.promise;
  expect((await send(query, key)).status).toBe(409);
  expect(attempts).toBe(1);
  await expect(ledger(f.db)('stream-fixture', 1)).rejects.toThrow('MODEL_RATE_LIMIT');
});

test('disconnect after an actual add commits cannot replay it; fresh authoritative read reflects one item', async () => {
  const first = await a.call('/genie', 'POST', { browse: { restaurant_id: 'R001', dish_name: 'Mysore Masala Dosa' } });
  const body = { edit: { action: 'add', dish_id: 'D0001', quantity: 1 }, continuation: first.continuation };
  const real = globalThis.fetch;
  const committed = latch(), release = latch();
  let writes = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const res = await real(url, init);
    if (String(url).endsWith('/mcp') && String(init?.body).includes('"name":"add_to_cart"')) {
      writes++;
      await res.arrayBuffer();
      committed.resolve();
      await release.promise;
      throw new Error('response lost');
    }
    return res;
  });
  const key = randomUUID();
  const response = await send(body, key);
  try { await committed.promise; await response.body!.cancel(); } finally { release.resolve(); }
  expect((await send(body, key)).status).toBe(409);
  await vi.waitFor(async () => expect((await send(body)).status).toBe(409));
  expect((await a.call('/cart')).items).toMatchObject([{ quantity: 1 }]);
  expect(writes).toBe(1);
});

test('browser treats a missing terminal frame as interrupted, never auto-reconnects', async () => {
  const mock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('data: {"type":"accepted"}\n\ndata: {"type":"final","result":{}}\n\n', {
    headers: { 'content-type': 'text/event-stream' },
  }));
  const update = vi.fn();
  await expect(streamGenie(query, randomUUID(), AbortSignal.timeout(1000), update)).rejects.toThrow('INCOMPLETE_STREAM');
  expect(update.mock.calls).toEqual([[{ type: 'accepted' }]]);
  expect(mock).toHaveBeenCalledTimes(1);
});

test('browser counts bytes across parsed events and multibyte chunk boundaries', async () => {
  const encode = new TextEncoder();
  const frame = encode.encode('data: ' + JSON.stringify({ type: 'understanding', message: '₹'.repeat(23000) }) + '\n\n');
  const split = frame.indexOf(0xe2) + 1;
  const chunks = [encode.encode('data: {"type":"accepted"}\n\n'), frame.slice(0, split), frame.slice(split), frame];
  const body = new ReadableStream<Uint8Array>({ start(controller) {
    for (const chunk of chunks) controller.enqueue(chunk);
    controller.close();
  } });
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body, { headers: { 'content-type': 'text/event-stream' } }));
  const events: GenieEvent[] = [];
  await expect(streamGenie(query, randomUUID(), AbortSignal.timeout(1000), e => events.push(e))).rejects.toThrow('INVALID_STREAM');
  expect(events.map(e => e.type)).toEqual(['accepted', 'understanding']);
});

test('backpressured progress closes instead of buffering more work', () => {
  const destroy = vi.fn();
  const res = { set: vi.fn(), flushHeaders: vi.fn(), write: () => false, destroy } as unknown as HttpResponse;
  expect(() => openStream(res, AbortSignal.timeout(500))).toThrow('STREAM_BLOCKED');
  expect(destroy).toHaveBeenCalledOnce();
});

test('browser helper consumes the real stream, including a verified cart update and terminal marker', async () => {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => {
    if (url !== '/api/genie/stream') return real(url, init);
    const h = new Headers(init?.headers);
    h.set('cookie', a.cookie);
    h.set('origin', f.url);
    return real(f.url + url, { ...init, headers: h });
  });
  const events: GenieEvent[] = [];
  const run = (input: Parameters<typeof streamGenie>[0]) =>
    streamGenie(input, randomUUID(), AbortSignal.timeout(4000), event => events.push(event));
  const first = await run({ browse: { restaurant_id: 'R001', dish_name: 'Mysore Masala Dosa' } });
  const added = await run({ edit: { action: 'add', dish_id: 'D0001', quantity: 1 }, continuation: first.continuation });
  expect(added.cart?.items[0]?.quantity).toBe(1);
  expect(events.slice(-4)).toMatchObject([{ operation: { action: 'add', status: 'started' } },
    { operation: { action: 'add', status: 'completed' } }, { type: 'final' }, { type: 'done' }]);
});

test('session with insufficient remaining lease is rejected before opening SSE', async () => {
  await f.db.$client.query("UPDATE tokens SET expires_at=now()+interval '20 seconds' WHERE user_id=$1 AND purpose='session'", [b.id]);
  const expired = await send(query, undefined, b.cookie);
  expect(expired.status).toBe(401);
  expect(await expired.json()).toEqual({ error: 'SESSION_EXPIRED' });
  await f.db.$client.query("UPDATE tokens SET expires_at=now()+interval '1 hour' WHERE user_id=$1 AND purpose='session'", [b.id]);
});

test('logout terminates an in-flight stream before its final reply', async () => {
  const entered = latch(), aborted = latch();
  respond = async ({ signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => { aborted.resolve(); reject(new Error('cancelled')); });
    entered.resolve();
  });
  const res = await send(query);
  await entered.promise;
  const finished = expect(res.text()).rejects.toThrow();
  expect((await f.api('/auth/logout', 'POST', {}, a.cookie)).status).toBe(204);
  await aborted.promise;
  await finished;
  expect((await send(query)).status).toBe(401);
});
