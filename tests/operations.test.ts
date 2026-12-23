import { fork } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as pause } from 'node:timers/promises';
import { expect, test } from 'vitest';
import { connect } from '../src/db/client.ts';
import { connectClient, evaluation, prepare, sdkCall } from '../scripts/mcp-contract.ts';
import { testUrl, useServer, evalProfile } from './fixture.ts';

const f = useServer(true);
async function databaseName() {
  const db = (await f.db.$client.query('SELECT current_database() AS name')).rows[0].name;
  if (!/^commerce_[a-f0-9]{32}$/.test(db)) throw Error('Not an isolated fixture');
  return db as string;
}

test('two independent HTTP processes: lost response and 23 replays identify one owned receipt', async () => {
  const peer = fork('scripts/test-peer.ts', [await databaseName()], {
    execArgv: ['--experimental-strip-types'],
    silent: true,
  });
  const clients: Awaited<ReturnType<typeof connectClient>>['client'][] = [];
  try {
    const [port] = await once(peer, 'message', { signal: AbortSignal.timeout(15000) });
    const auth = await evaluation(f.url);
    for (const endpoint of [f.url, 'http://127.0.0.1:' + port]) {
      clients.push((await connectClient(endpoint, auth)).client);
    }
    const confirmation_id = await prepare(sdkCall(clients[0]!));
    const results = await Promise.all(
      Array.from({ length: 24 }, (_, i) =>
        clients[i % 2]!.callTool({ name: 'place_order', arguments: { confirmation_id } }),
      ),
    );
    expect(results.filter((r) => !r.isError)).toHaveLength(1);
    const db = await f.db.$client.query('SELECT id FROM orders WHERE confirmation_id=$1', [confirmation_id]);
    expect(db.rowCount).toBe(1);
    const order_id = db.rows[0].id;
    for (const r of results.filter((r) => r.isError))
      expect(r.structuredContent).toMatchObject({ code: 'CONFIRMATION_USED', order_id });
    expect((await sdkCall(clients[1]!)('track_order', { order_id })).order_id).toBe(order_id);
  } finally {
    await Promise.all(clients.map((c) => c.close()));
    if (peer.connected) peer.disconnect();
    if (peer.exitCode === null) await once(peer, 'exit', { signal: AbortSignal.timeout(10000) });
  }
}, 40000);

test('evaluation burst: reserve admission for existing clients, recover after database lock', async () => {
  const lock = await f.db.$client.connect();
  let requests: Promise<Response>[] = [];
  try {
    await lock.query('BEGIN; LOCK TABLE users IN ACCESS EXCLUSIVE MODE');
    requests = Array.from({ length: 48 }, () => f.api('/eval/token', 'POST', evalProfile));
    for (let i = 0; i < 150 && f.db.$client.waitingCount < 41; i++) await pause(10);
    expect(f.db.$client.waitingCount).toBe(41);
    const overflow = await Promise.all(Array.from({ length: 8 }, () => f.api('/eval/token', 'POST', evalProfile)));
    requests.push(...overflow.map((reply) => Promise.resolve(reply)));
    expect((await fetch(f.url + '/healthz')).status).toBe(200);
  } finally {
    await lock.query('ROLLBACK');
    lock.release();
  }
  const replies = await Promise.all(requests);
  expect(replies.filter((r) => r.status === 503 && r.headers.get('retry-after') === '2')).toHaveLength(8);
  expect(replies.filter((r) => r.ok)).toHaveLength(48);
  await Promise.all(replies.map((r) => r.body?.cancel()));
  expect((await f.api('/eval/token', 'POST', evalProfile)).status).toBe(200);
}, 15000);

test('liveness during real DB refusal; readiness and existing token recover without restarting app', async () => {
  const db = await databaseName();
  const admin = connect(testUrl());
  try {
    await admin.$client.query('ALTER DATABASE ' + db + ' ALLOW_CONNECTIONS false');
    await admin.$client.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1', [db]);
    expect((await fetch(f.url + '/healthz')).status).toBe(200);
    expect((await fetch(f.url + '/readyz')).status).toBe(503);
  } finally {
    await admin.$client.query('ALTER DATABASE ' + db + ' ALLOW_CONNECTIONS true');
    await admin.$client.end();
  }
  expect((await fetch(f.url + '/readyz')).status).toBe(200);
  expect((await f.api('/eval/token', 'POST', evalProfile)).status).toBe(200);
  const { client } = await connectClient(f.url, f.authorization);
  try {
    expect((await client.listTools()).tools).toHaveLength(13);
  } finally {
    await client.close();
  }
});

test.each([
  ['/api/eval/token', 48],
  ['/mcp', 64],
] as const)(
  '%s: disconnected clients cannot free admission while PostgreSQL is blocked',
  async (path, capacity) => {
    const lock = await f.db.$client.connect();
    const controller = new AbortController();
    const evaluation = path === '/api/eval/token';
    const send = async (signal?: AbortSignal) => {
      const response = await fetch(f.url + path, {
        method: 'POST',
        ...(signal ? { signal } : {}),
        headers: {
          'content-type': 'application/json',
          ...(evaluation
            ? {}
            : {
                authorization: f.authorization,
                accept: 'application/json, text/event-stream',
                'MCP-Protocol-Version': '2025-11-25',
              }),
        },
        body: JSON.stringify(
          evaluation
            ? evalProfile
            : { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'view_cart', arguments: {} } },
        ),
      });
      await response.text();
      return { status: response.status, retry: response.headers.get('retry-after') };
    };
    const pending: Promise<unknown>[] = [];
    try {
      await lock.query(
        evaluation
          ? 'BEGIN; LOCK TABLE users IN ACCESS EXCLUSIVE MODE'
          : 'BEGIN; LOCK TABLE carts IN ACCESS EXCLUSIVE MODE',
      );
      const first = send(controller.signal).catch((e: Error) => e.name);
      pending.push(first);
      // Ensure the disconnected request is doing real work, not just waiting to authenticate.
      for (let i = 0; i < 100; i++) {
        const blocked = await lock.query(
          'SELECT 1 FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))',
        );
        if (blocked.rowCount) break;
        if (i === 99) throw Error('The initial request did not reach the locked table');
        await pause(10);
      }
      for (let i = 1; i < capacity; i++) pending.push(send());
      for (let i = 0; i < 150 && f.db.$client.waitingCount < capacity - 7; i++) await pause(10);
      expect(f.db.$client.waitingCount).toBe(capacity - 7);
      controller.abort();
      expect(await first).toBe('AbortError');
      await pause(100);
      const overflow = send();
      pending.push(overflow);
      expect(await Promise.race([overflow, pause(400, 'queued')])).toEqual({ status: 503, retry: '2' });
      expect(f.db.$client.waitingCount).toBe(capacity - 7);
    } finally {
      await lock.query('ROLLBACK');
      lock.release();
      const responses = await Promise.all(pending);
      expect(responses.slice(1, capacity)).toEqual(Array(capacity - 1).fill({ status: 200, retry: null }));
    }
    expect((await send()).status).toBe(200);
  },
  15000,
);
