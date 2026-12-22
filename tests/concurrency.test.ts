import { setTimeout as delay } from 'node:timers/promises';
import { and, eq, isNull } from 'drizzle-orm';
import { expect, test } from 'vitest';
import { carts, confirmations, orders } from '../src/db/schema.ts';
import { address, dosa, request, shop } from './shop.ts';

const { a, f } = shop();
const post = (path: string, body: unknown) => f.api(path, 'POST', body, a.cookie);
const place = (id: string) => post('/orders', request(id));
const count = (id: string) => f.db.$count(orders, eq(orders.cartId, id));

test('concurrent first-cart creation and 16 additive edits lose no increments', async () => {
  const results = await Promise.all(Array.from({ length: 16 }, () => a.add()));
  expect(new Set(results.map(r => r.cartId)).size).toBe(1);
  expect(await f.db.$count(carts, and(eq(carts.userId, a.id), isNull(carts.closedAt)))).toBe(1);
  expect(await a.call('/cart')).toMatchObject({ version: 16, items: [{ quantity: 16 }], total: 16 * 343 });
}, 20000);

test('24 simultaneous placements create exactly one order and one consumed confirmation', async () => {
  await a.add();
  const p = await a.preview();
  const all = await Promise.all(Array.from({ length: 24 }, () => place(p.confirmation_id)));
  expect(all.filter(r => r.status === 201)).toHaveLength(1);
  const losers = all.filter(r => r.status === 409);
  expect(losers).toHaveLength(23);
  for (const r of losers) expect((await r.json()).code).toBe('CONFIRMATION_USED');
  expect(await count(p.cartId)).toBe(1);
  const [proof] = await f.db.select().from(confirmations).where(eq(confirmations.id, p.confirmation_id));
  expect(proof?.consumedAt).not.toBeNull();
  expect((await a.call('/cart')).cartId).toBeNull();
}, 20000);

test('competing simultaneous previews leave exactly one winner for this cart', async () => {
  await a.add();
  const previews = await Promise.all(Array.from({ length: 6 }, () => a.preview()));
  expect(new Set(previews.map(p => p.confirmation_id)).size).toBe(6);
  expect(await f.db.$count(confirmations, and(eq(confirmations.cartId, previews[0].cartId),
    isNull(confirmations.revokedAt)))).toBe(1);
  const results = await Promise.all(previews.map(p => place(p.confirmation_id)));
  expect(results.filter(r => r.status === 201)).toHaveLength(1);
  for (const r of results.filter(r => r.status !== 201)) expect((await r.json()).code).toBe('CONFIRMATION_REVOKED');
  expect(await count(previews[0].cartId)).toBe(1);
});

// Hold a *separate connection's* row lock until PostgreSQL confirms that the HTTP transaction is waiting.
async function blocked(lock: string, id: string, actions: (() => Promise<Response>)[], until?: Date) {
  const client = await f.db.$client.connect();
  const pending: Promise<Response>[] = [];
  try {
    await client.query('BEGIN');
    await client.query(lock, [id]);
    for (const action of actions) {
      pending.push(action());
      let waiting = 0;
      for (let i = 0; i < 200 && waiting < pending.length; i++) {
        const q = await client.query(`SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname=current_database() AND wait_event_type='Lock' AND pid<>pg_backend_pid()`);
        waiting = q.rows[0].n;
        if (waiting < pending.length) {
          await client.query('SELECT pg_stat_clear_snapshot()');
          await delay(10);
        }
      }
      expect(waiting).toBeGreaterThanOrEqual(pending.length);
    }
    if (until) {
      const remain = await client.query('SELECT extract(epoch FROM $1::timestamptz - clock_timestamp())::float AS seconds', [until]);
      expect(remain.rows[0].seconds).toBeGreaterThan(0);
      await client.query('SELECT pg_sleep($1)', [remain.rows[0].seconds + 0.05]);
    }
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
  return Promise.all(pending);
}
const userLock = 'SELECT id FROM users WHERE id=$1 FOR UPDATE';

test.each(['cart', 'profile'])('%s edit queued ahead of placement invalidates the original proof', async kind => {
  await a.add();
  const p = await a.preview();
  const edit = () => kind === 'cart' ? post('/cart/items', dosa)
    : f.api('/profile', 'PUT', { ...address, diet: 'jain' }, a.cookie);
  const [changed, rejected] = await blocked(userLock, a.id, [edit, () => place(p.confirmation_id)]);
  expect(changed!.status).toBe(200);
  expect((await rejected!.json()).code).toBe('CONFIRMATION_REVOKED');
  expect(await count(p.cartId)).toBe(0);
}, 15000);

test('placement queued first buys the original quantity; a later addition starts a new cart', async () => {
  await a.add();
  const p = await a.preview();
  const [placed, edited] = await blocked(userLock, a.id, [() => place(p.confirmation_id), () => post('/cart/items', dosa)]);
  expect(placed!.status).toBe(201);
  expect((await placed!.json()).total).toBe(343);
  expect((await edited!.json()).cartId).not.toBe(p.cartId);
  expect(await count(p.cartId)).toBe(1);
}, 15000);

test('expiry while waiting on the restaurant lock defeats transaction-start time', async () => {
  await a.add();
  const p = await a.preview();
  const { rows } = await f.db.$client.query("SELECT date_trunc('milliseconds', clock_timestamp()) + interval '2 seconds' AS deadline");
  const deadline: Date = rows[0].deadline;
  await f.db.$client.query(`UPDATE confirmations SET expires_at=$2,
    snapshot=jsonb_set(snapshot,'{expiresAt}',to_jsonb($3::text)) WHERE id=$1`,
    [p.confirmation_id, deadline, deadline.toISOString()]);
  const [response] = await blocked('SELECT id FROM restaurants WHERE id=$1 FOR UPDATE', 'R001',
    [() => place(p.confirmation_id)], deadline);
  expect((await response!.json()).code).toBe('CONFIRMATION_EXPIRED');
  expect((await a.place(p.confirmation_id, 409)).code).toBe('CONFIRMATION_EXPIRED');
  expect(await count(p.cartId)).toBe(0);
}, 15000);

test('simultaneous cancellations: one winner, terminal status, no cart resurrection or replay', async () => {
  await a.add();
  const p = await a.preview();
  const order = await a.place(p.confirmation_id);
  const path = '/orders/' + order.orderId;
  await f.db.$client.query("UPDATE orders SET created_at=clock_timestamp()-interval '15 seconds' WHERE id=$1", [order.orderId]);
  expect((await a.call(path)).status).toBe('ACCEPTED');
  const results = await Promise.all(Array.from({ length: 5 }, () => post(path + '/cancel', {})));
  expect(results.filter(r => r.status === 200)).toHaveLength(1);
  for (const r of results.filter(r => r.status !== 200)) expect((await r.json()).code).toBe('ALREADY_CANCELLED');
  const tracked = await a.call(path);
  expect(tracked).toMatchObject({ status: 'CANCELLED', remainingMinutes: 0, canCancel: false });
  expect(tracked.timeline.map((s: { status: string }) => s.status)).toEqual(['PLACED','ACCEPTED','CANCELLED']);
  expect((await a.call('/cart')).cartId).toBeNull();
  expect((await a.place(p.confirmation_id, 409)).code).toBe('CONFIRMATION_USED');
  expect((await a.add()).cartId).not.toBe(p.cartId);
});

test('cancellation waiting across PREPARING boundary uses fresh time after order lock', async () => {
  await a.add();
  const order = await a.place((await a.preview()).confirmation_id);
  const path = '/orders/' + order.orderId;
  const { rows } = await f.db.$client.query(`UPDATE orders SET created_at=clock_timestamp()
    + interval '2 seconds' - eta_minutes*seconds_per_minute*interval '0.2 seconds' WHERE id=$1
    RETURNING created_at + eta_minutes*seconds_per_minute*interval '0.2 seconds' AS deadline`, [order.orderId]);
  expect((await a.call(path)).status).toBe('ACCEPTED');
  const [r] = await blocked('SELECT id FROM orders WHERE id=$1 FOR UPDATE', order.orderId,
    [() => post(path + '/cancel', {})], rows[0].deadline);
  expect((await r!.json()).code).toBe('CANCELLATION_CLOSED');
  expect((await a.call(path)).status).toBe('PREPARING');
}, 15000);
