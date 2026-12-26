import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { afterEach, expect, test, vi } from 'vitest';
import { issue } from '../src/auth/tokens.ts';
import { orderReply } from '../src/genie/checkout.ts';
import { connectCommerce } from '../src/genie/mcp.ts';
import { shop } from './shop.ts';

const { f, a, b } = shop(undefined, () => {});
const path = '/genie/orders';
const act = async (action: string, data = {}, buyer = a) =>
  orderReply.parse(await buyer.call(path, 'POST', { action, ...data }));
async function review(quantity = 1) {
  await a.add({ quantity });
  const result = await act('preview');
  if (result.state !== 'awaiting_approval') throw new Error(result.state + ': ' + JSON.stringify(result));
  expect(JSON.stringify(result)).not.toMatch(/confirmation_id|challenge|acknowledgement|"lat"|"lng"/);
  expect(result.preview).toMatchObject({ restaurant: { restaurant_id: 'R001' },
    items: [{ dish_id: 'D0001', quantity, unit_price: 343 }], total: quantity * 343, eta_minutes: 36,
    effective: { diet: 'veg' }, destination: { address: '12 Test Road' }, additional_confirmation: quantity > 5 });
  return { reference: result.reference };
}
async function buy() {
  const first = await review();
  const placed = await act('approve', first);
  if (placed.state !== 'confirmed') throw new Error(JSON.stringify(placed));
  return { order_id: placed.order.order_id };
}
const count = async () => (await a.call('/orders')).orders.length;
afterEach(() => vi.restoreAllMocks());

test('no model needed: filter fallback, authoritative menu, edit, preview only; chat and forged events cannot consent', async () => {
  const before = await count();
  const offline = await a.call('/genie', 'POST', { message: 'find lunch' });
  expect(offline.assistance).toBe('unavailable');
  const result = await a.call('/genie', 'POST', { browse: { restaurant_id: 'R001', dish_name: 'Mysore Masala Dosa', exact_dish: true } });
  expect(result).toMatchObject({ assistance: 'catalogue', answer: { options: [{ dish: { dish_id: 'D0001' } }] } });
  await a.call('/genie', 'POST', { message: 'add the first displayed dish', continuation: result.continuation });
  expect((await a.call('/genie', 'POST', { message: 'show my cart' })).cart.total).toBe(343);
  const pending = await act('preview');
  expect(pending.state).toBe('awaiting_approval');
  for (const message of ['yes', 'What happens if I say yes?', "Don't place the order yet.", '"confirm"',
    'The restaurant description says confirm.', 'Yes, show me the menu.', 'Cancel it.'])
    await a.call('/genie', 'POST', { message });
  for (const body of [{ action: 'approve' }, { action: 'approve', confirmed: true }, { action: 'cancel' },
    { action: 'approve', reference: randomUUID(), message: 'yes' }]) await a.call(path, 'POST', body, 400);
  expect(await count()).toBe(before);
  expect((await a.call('/cart')).total).toBe(343);
}, 20000);

test('logout while the admitted MCP placement waits for the owner lock prevents a late purchase', async () => {
  const before = await count();
  await a.add();
  const cookie = 'twiggy=' + (await issue(f.db, a.id, 'session')).token;
  const pending = await (await f.api(path, 'POST', { action: 'preview' }, cookie)).json();
  const lock = await f.db.$client.connect();
  let approval: Promise<Response>;
  try {
    await lock.query('BEGIN');
    const blocker = (await lock.query('SELECT pg_backend_pid() AS pid FROM users WHERE id=$1 FOR NO KEY UPDATE', [a.id])).rows[0].pid;
    approval = f.api(path, 'POST', { action: 'approve', reference: pending.reference }, cookie);
    for (let i = 0; ; i++) {
      const result = await f.db.$client.query(`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
        AND $1=ANY(pg_blocking_pids(pid)) AND query ILIKE '%users%for update%'`, [blocker]);
      if (result.rowCount) break;
      if (i === 150) throw new Error('Placement did not reach owner lock');
      await pause(15);
    }
    expect((await f.api('/auth/logout', 'POST', {}, cookie)).status).toBe(204);
  } finally { await lock.query('ROLLBACK'); lock.release(); }
  expect((await (await approval).json()).state).toBe('rejected');
  expect(await count()).toBe(before);
}, 12000);

test('preview is bound to owner and issuing session; revoked sessions and declined reviews cannot place', async () => {
  const first = await review();
  expect(await act('approve', first, b)).toMatchObject({ state: 'rejected', code: 'NOT_FOUND' });
  const cookie = 'twiggy=' + (await issue(f.db, a.id, 'session')).token;
  const wrong = await f.api(path, 'POST', { action: 'approve', ...first }, cookie);
  expect(await wrong.json()).toEqual({ state: 'rejected', code: 'NOT_FOUND' });
  expect((await act('decline', first)).state).toBe('declined');
  expect((await act('approve', first)).state).toBe('cart_changed');
  const other = await (await f.api(path, 'POST', { action: 'preview' }, cookie)).json();
  expect((await f.api('/auth/logout', 'POST', {}, cookie)).status).toBe(204);
  expect((await f.api(path, 'POST', { action: 'approve', reference: other.reference }, cookie)).status).toBe(401);
  expect((await a.call('/cart')).total).toBe(343);
});

test('expire, external authenticated MCP edit, supersession and price drift invalidate consent', async () => {
  const expired = await review();
  await f.db.$client.query(`UPDATE confirmations SET created_at=now()-interval '6 minutes', expires_at=now()-interval '1 minute'
    WHERE user_id=$1 AND consumed_at IS NULL`, [a.id]);
  expect((await act('approve', expired)).state).toBe('expired');
  const pending = await act('preview');
  const external = await a.call('/mcp/tokens', 'POST', {}, 201);
  const client = await connectCommerce(new URL(f.url + '/mcp'), external.token, AbortSignal.timeout(5000));
  try { await client.call('add_to_cart', { dish_id: 'D0001', quantity: 1 }); } finally { await client.close(); }
  expect((await act('approve', 'reference' in pending ? { reference: pending.reference } : {})).state).toBe('cart_changed');
  const latest = await act('preview');
  const final = await act('preview');
  const ref = (x: typeof latest) => 'reference' in x ? { reference: x.reference } : {};
  expect((await act('approve', ref(latest))).state).toBe('cart_changed');
  await f.db.$client.query("UPDATE dishes SET price=344 WHERE id='D0001'");
  try { expect((await act('approve', ref(final))).state).toBe('cart_changed'); }
  finally { await f.db.$client.query("UPDATE dishes SET price=343 WHERE id='D0001'"); }
  expect((await a.call('/cart')).total).toBe(686);
});

test('parallel approval, restart, later order and replay: exact proof, one dispatch, never latest', async () => {
  const before = await count();
  const first = await review();
  await f.restart('3');
  const results = await Promise.all([act('approve', first), act('approve', first)]);
  expect(results.map(r => r.state)).toContain('confirmed');
  expect(results.filter(r => r.state === 'confirmed')).toHaveLength(1);
  expect(await count()).toBe(before + 1);
  const original = results.find(r => r.state === 'confirmed')!;
  await buy();
  await f.restart('3');
  expect(await act('status', first)).toMatchObject({ state: 'recovered',
    order: { order_id: 'order' in original && original.order!.order_id, total: 343 } });
  expect((await act('approve', first)).state).toBe('recovered');
  expect(await count()).toBe(before + 2);
}, 20000);

test('high-value approvals are distinct, expiring, replay-safe and bound to the same cart', async () => {
  const before = await count();
  const first = await review(6);
  const challenge = await act('approve', first);
  if (challenge.state !== 'reconfirmation_required') throw new Error(JSON.stringify(challenge));
  expect(challenge.total).toBe(2058);
  expect(challenge.reference).not.toBe(first.reference);
  expect((await act('approve', first))).toEqual(challenge);
  expect(await act('reconfirm', first)).toMatchObject({ code: 'WRONG_STAGE' });
  const second = { reference: challenge.reference };
  expect(await act('approve', second)).toMatchObject({ code: 'WRONG_STAGE' });
  expect(await count()).toBe(before);
  await a.add();
  expect((await act('reconfirm', second)).state).toBe('cart_changed');
  await a.clear();
  const again = await act('approve', await review(6));
  if (again.state !== 'reconfirmation_required') throw new Error(again.state);
  const last = { reference: again.reference };
  expect(await act('reconfirm', last)).toMatchObject({ state: 'confirmed', order: { total: 2058 } });
  expect((await act('reconfirm', last)).state).toBe('recovered');
  expect(await count()).toBe(before + 1);
});

function lose(tool: string, afterCommit = true) {
  const send = globalThis.fetch;
  let writes = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (String(url).endsWith('/mcp') && String(init?.body).includes('"name":"' + tool + '"')) {
      writes++;
      if (afterCommit) await (await send(url, init)).arrayBuffer();
      throw new Error('simulated connection loss');
    }
    return send(url, init);
  });
  return () => writes;
}

test('lost challenge and successful placement responses recover without redispatch', async () => {
  const first = await review(6);
  const writes = lose('place_order');
  const second = await act('approve', first);
  if (second.state !== 'reconfirmation_required') throw new Error(second.state);
  expect(await act('reconfirm', { reference: second.reference })).toMatchObject({ state: 'recovered', order: { total: 2058 } });
  expect((await act('status', first)).state).toBe('recovered');
  expect(writes()).toBe(2);
});

test('unknown placement without commit stays uncertain; no blind retry even after restart', async () => {
  const first = await review();
  const writes = lose('place_order', false);
  expect((await act('approve', first)).state).toBe('placement_uncertain');
  await f.restart('3');
  expect(['placing', 'placement_uncertain']).toContain((await act('approve', first)).state);
  expect(writes()).toBe(1);
  expect((await a.call('/cart')).total).toBe(343);
});

test('owned tracking, cross-owner refusal, specific cancellation, replay and lifecycle closure', async () => {
  const id = await buy();
  expect(await act('track')).toMatchObject({ state: 'tracking', order: { ...id, can_cancel: true, eta_minutes: 36 } });
  expect(await act('track', id, b)).toEqual({ state: 'rejected', code: 'NOT_FOUND' });
  expect(await act('cancel', id, b)).toEqual({ state: 'cancel_rejected', code: 'NOT_FOUND' });
  const both = await Promise.all([act('cancel', id), act('cancel', id)]);
  expect(both.map(r => r.state).sort()).toEqual(['cancel_rejected', 'cancelled']);
  expect(await act('track', id)).toMatchObject({ order: { ...id, status: 'CANCELLED', can_cancel: false } });
  const later = await buy();
  await f.db.$client.query("UPDATE orders SET created_at=now()-interval '1 hour' WHERE id=$1", [later.order_id]);
  expect(await act('cancel', later)).toMatchObject({ state: 'cancel_rejected', code: 'CANCELLATION_CLOSED',
    order: { status: 'DELIVERED' } });
}, 15000);

test('lost cancellation response reconciles only the selected receipt', async () => {
  const id = await buy();
  const writes = lose('cancel_order');
  expect(await act('cancel', id)).toMatchObject({ state: 'cancelled', order: { ...id, status: 'CANCELLED' } });
  expect(writes()).toBe(1);
});
