import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { connectClient, discover, evaluation, finish, prepare, sdkCall } from './mcp-contract.ts';

async function probe(base: string, path: string, init: RequestInit = {}) {
  return fetch(new URL(path, base), { ...init, redirect: 'error', signal: AbortSignal.timeout(20000) });
}

async function checkHealth(base: string) {
  for (const [path, status] of [['/healthz', 'ok'], ['/readyz', 'ready']] as const) {
    const res = await probe(base, path);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status });
  }
}

async function checkStream(base: string, authorization: string) {
  const protocolVersion = '2025-06-18';
  const response = await probe(base, '/mcp', { method: 'POST',
    headers: { authorization, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion, capabilities: {}, clientInfo: { name: 'edge-check', version: '1' } } }) });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /^text\/event-stream\b/);
  assert(!response.headers.has('mcp-session-id'));
  const event = (await response.text()).split(/\r?\n/).find(line => line.startsWith('data:'));
  const message = JSON.parse(event?.slice(5) ?? '');
  assert.equal(message.id, 1);
  assert.equal(message.result.protocolVersion, protocolVersion);
}

// Synthetic orders only. Credentials, proofs and receipts stay in memory, even across the restart pause.
export async function deploymentContract(base: string, restart?: () => Promise<string>) {
  await checkHealth(base);
  for (const authorization of ['', 'Bearer ' + 'x'.repeat(43)]) {
    const res = await probe(base, '/mcp', { method: 'POST', headers: authorization ? { authorization } : {} });
    assert.equal(res.status, 401);
    assert.match(res.headers.get('www-authenticate') ?? '', /^Bearer /);
    await res.body?.cancel();
  }
  assert.equal((await probe(base, '/api/auth/logout', { method: 'POST' })).status, 403);
  assert.equal((await probe(base, '/api/eval/token', { method: 'POST', headers: { origin: 'https://invalid.example' } })).status, 403);
  const owner = await evaluation(base, { budget: 3000, allergens: [] });
  const other = await evaluation(base);
  assert(owner !== other);
  await checkStream(base, owner);
  for (const era of ['modern', 'legacy'] as const) {
    const { client } = await connectClient(base, other, era);
    try {
      discover((await client.listTools()).tools);
      const call = sdkCall(client);
      const proof = await prepare(call);
      const order = await finish(call, proof);
      const replay = await client.callTool({ name: 'place_order', arguments: { confirmation_id: proof } });
      assert(replay.isError);
      assert.partialDeepStrictEqual(replay.structuredContent, { code: 'CONFIRMATION_USED' });
      const stranger = await connectClient(base, owner, era);
      try {
        const result = await stranger.client.callTool({ name: 'track_order', arguments: { order_id: order } });
        assert(result.isError);
        assert.partialDeepStrictEqual(result.structuredContent, { code: 'NOT_FOUND' });
      } finally { await stranger.client.close(); }
      console.log(era, 'discovery, order, cancellation, proof replay and isolation passed');
    } finally { await client.close(); }
  }
  const { client } = await connectClient(base, owner);
  let orderId: string;
  try {
    const call = sdkCall(client);
    const missing = await client.callTool({ name: 'place_order', arguments: {} });
    assert(missing.isError);
    await call('add_to_cart', { dish_id: 'D0001', quantity: 6 });
    const preview = await call('preview_order');
    assert(preview.total === 2058 && preview.additional_confirmation === true);
    const proof = { confirmation_id: preview.confirmation_id };
    const challenge = await call('place_order', proof);
    assert(challenge.code === 'RECONFIRMATION_REQUIRED' && typeof challenge.challenge === 'string');
    const wrong = await call('place_order', { ...proof, acknowledgement: randomUUID() });
    assert(wrong.code === challenge.code && wrong.challenge === challenge.challenge);
    const placed = await call('place_order', { ...proof, acknowledgement: challenge.challenge });
    assert(placed.status === 'PLACED' && placed.total === 2058 && typeof placed.order_id === 'string');
    orderId = placed.order_id;
    assert.equal((await call('cancel_order', { order_id: orderId })).status, 'CANCELLED');
  } finally { await client.close(); }
  if (restart) {
    const resumed = await restart();
    await checkHealth(resumed);
    await checkStream(resumed, owner);
    const after = await connectClient(resumed, owner);
    try {
      const saved = await sdkCall(after.client)('track_order', { order_id: orderId });
      assert(saved.status === 'CANCELLED' && saved.total === 2058 && saved.order_id === orderId);
    } finally { await after.client.close(); }
    console.log('Pre-pause identity and order verified on reconnect');
  }
}
