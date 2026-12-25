import { randomUUID } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { authenticate, delegateTurn } from '../src/auth/tokens.ts';
import { connectCommerce, endpoint } from '../src/genie/mcp.ts';
import { shop } from './shop.ts';

const complete = vi.fn(async () => { throw new Error('Unexpected inference'); });
const { f, a, b } = shop({ model: 'fixture', complete }, () => {});
test.each(['modern', 'legacy'] as const)('Genie %s: discovery, delegation, reconnect, isolation and revocation', async era => {
  const url = endpoint(undefined, Number(new URL(f.url).port));
  const owner = (await authenticate(f.db, a.cookie.split('=')[1], 'session'))!;
  const credential = (await delegateTurn(f.db, owner))!;
  const identity = await authenticate(f.db, credential.token, 'bearer');
  expect(identity).toMatchObject({ userId: a.id, purpose: 'mcp', kind: 'ordinary' });
  expect(await delegateTurn(f.db, identity!)).toBeUndefined();
  const open = () => connectCommerce(url, credential.token, AbortSignal.timeout(15000), era);
  const client = await open();
  try {
    // @ts-expect-error Runtime protection even from an untyped caller.
    await expect(client.call('place_order', {})).rejects.toThrow('MCP_CONTRACT');
    await expect(client.call('add_to_cart', { dish_id: 'invalid' })).rejects.toThrow('MCP_CONTRACT');
    await client.call('add_to_cart', { dish_id: 'D0001', quantity: 1 });
  } finally { await client.close(); }
  const again = await open();
  try {
    expect((await again.call('view_cart', {})).total).toBe(343);
    expect((await a.call('/cart')).total).toBe(343);
    expect((await b.call('/cart')).total).toBe(0);
    await credential.revoke();
    await expect(again.call('view_cart', {})).rejects.toThrow('MCP_AUTH');
  } finally { await again.close(); }
}, 20000);

test('only configured HTTPS in production, never a private forwarding workaround', () => {
  expect(endpoint(new URL('https://shop.example'), 3000).href).toBe('https://shop.example/mcp');
  expect(() => endpoint(new URL('http://shop.example'), 3000)).toThrow();
});

test('every actual SDK fetch pins the same URL, refuses redirects and sends only bearer identity', async () => {
  const url = endpoint(undefined, Number(new URL(f.url).port));
  const send = globalThis.fetch;
  const observations: boolean[] = [];
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (target, init) => {
    const headers = new Headers(init?.headers);
    observations.push(String(target) === url.href && init?.redirect === 'error' && init.credentials === 'omit'
      && headers.get('authorization') === f.authorization && !headers.has('cookie')
      && ![...headers.keys()].some(h => /^(x-forwarded-|forwarded|x-real-ip)/.test(h)));
    return send(target, init);
  });
  try {
    const client = await connectCommerce(url, f.authorization.slice(7), AbortSignal.timeout(5000));
    try { await client.call('view_cart', {}); } finally { await client.close(); }
  } finally { spy.mockRestore(); }
  expect(observations.length).toBeGreaterThanOrEqual(2);
  expect(observations.every(Boolean)).toBe(true);
});

test('session, Origin, strict payload, no evaluator login, no profile, no authority leakage', async () => {
  const body = { message: 'Dosa' };
  expect((await f.api('/genie', 'POST', body, '', { authorization: f.authorization })).status).toBe(401);
  expect((await f.api('/genie', 'POST', body, a.cookie, { origin: 'https://attacker.invalid' })).status).toBe(403);
  expect((await fetch(f.url + '/api/genie', { method: 'POST', headers: { cookie: a.cookie } })).status).toBe(403);
  for (const extra of [{ url: f.url }, { userId: b.id }, { message: f.authorization }, { message: 'x'.repeat(1001) }])
    await a.call('/genie', 'POST', { ...body, ...extra }, 400);
  const res = await f.api('/auth/signup', 'POST', { email: randomUUID() + '@example.com', password: randomUUID() });
  const missing = await f.api('/genie', 'POST', body, res.headers.get('set-cookie')!.split(';')[0]!);
  expect((await missing.json()).answer.error.code).toBe('PROFILE_REQUIRED');
  expect(complete).not.toHaveBeenCalled();
});

test('delegated rows rotate hashes after revocation and expiry; delayed cleanup cannot revoke a new turn', async () => {
  const owner = (await authenticate(f.db, a.cookie.split('=')[1], 'session'))!;
  const external = await a.call('/mcp/tokens', 'POST', {}, 201);
  const first = (await delegateTurn(f.db, owner))!;
  await first.revoke();
  const next = (await delegateTurn(f.db, owner))!;
  await first.revoke();
  expect(await authenticate(f.db, first.token, 'bearer')).toBeUndefined();
  expect((await authenticate(f.db, next.token, 'bearer'))?.userId).toBe(a.id);
  await f.db.$client.query("UPDATE tokens SET created_at=now()-interval '41 seconds', expires_at=now()-interval '1 second' WHERE user_id=$1 AND purpose='mcp' AND expires_at-created_at=interval '40 seconds'", [a.id]);
  expect((await f.mcp(next.token)).status).toBe(401);
  const last = (await delegateTurn(f.db, owner))!;
  try {
    expect((await f.db.$client.query("SELECT count(*)::int AS n FROM tokens WHERE user_id=$1 AND purpose='mcp' AND expires_at-created_at=interval '40 seconds'", [a.id])).rows[0].n).toBe(1);
    expect((await authenticate(f.db, external.token, 'bearer'))?.tokenId).toBe(external.id);
  } finally { await last.revoke(); }
});

test('a shared loopback IP does not spend the 30/minute web issuance or Genie quota on MCP traffic', async () => {
  const url = endpoint(undefined, Number(new URL(f.url).port));
  const owner = (await authenticate(f.db, a.cookie.split('=')[1], 'session'))!;
  const credential = (await delegateTurn(f.db, owner))!;
  const client = await connectCommerce(url, credential.token, AbortSignal.timeout(15000));
  try {
    for (let i = 0; i < 32; i++) await client.call('view_cart', {});
    const res = await a.call('/genie', 'POST', { message: 'make it three' });
    expect(res.answer.question).toBe('quantity');
    await a.call('/mcp/tokens', 'POST', {}, 201);
  } finally { await client.close(); await credential.revoke(); }
}, 20000);

test('logout invalidates a delegated bearer even if its issuing process never runs cleanup', async () => {
  const signup = await f.api('/auth/signup', 'POST', { email: randomUUID() + '@example.com', password: randomUUID() });
  const cookie = signup.headers.get('set-cookie')!.split(';')[0]!;
  const session = (await authenticate(f.db, cookie.split('=')[1], 'session'))!;
  const external = await (await f.api('/mcp/tokens', 'POST', {}, cookie)).json();
  const credential = (await delegateTurn(f.db, session))!;
  try {
    expect((await f.mcp(credential.token)).status).toBe(200);
    expect((await f.api('/auth/logout', 'POST', {}, cookie)).status).toBe(204);
    expect((await f.mcp(credential.token)).status).toBe(401);
    expect(await delegateTurn(f.db, session)).toBeUndefined();
    expect((await f.mcp(external.token)).status).toBe(200);
  } finally { await credential.revoke(); }
});
