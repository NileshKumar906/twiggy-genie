import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { expect, test, vi } from 'vitest';
import { digest } from '../src/auth/tokens.ts';
import { cleanup } from '../src/db/maintenance.ts';
import { carts, confirmations, orders, users } from '../src/db/schema.ts';
import { mutateCart } from '../src/domain/cart.ts';
import { placeOrder, previewOrder } from '../src/domain/checkout.ts';
import { progress } from '../src/domain/orders.ts';
import { dosa, request, shop } from './shop.ts';

const { a, b, f } = shop();
const db = () => f.db.$client;

test('confirmation required, owner scoped, supersession, cart edit, profile edit and replay', async () => {
  await a.add();
  await a.call('/orders', 'POST', {}, 400);
  await a.place(randomUUID(), 404);
  const first = await a.preview();
  expect(first).toMatchObject({ total: 343, restaurantId: 'R001', userId: a.id,
    destination: { reference: 'SAVED_ADDRESS' }, additionalConfirmation: false });
  expect(await f.db.$count(orders, eq(orders.cartId, first.cartId))).toBe(0);
  expect(await b.place(first.confirmation_id, 404)).toEqual(await b.place(randomUUID(), 404));
  const second = await a.preview();
  expect((await a.place(first.confirmation_id, 409)).code).toBe('CONFIRMATION_REVOKED');
  await a.add();
  expect((await a.place(second.confirmation_id, 409)).code).toBe('CONFIRMATION_REVOKED');
  const third = await a.preview();
  await a.profile({ address: 'New address' });
  expect((await a.place(third.confirmation_id, 409)).code).toBe('CONFIRMATION_REVOKED');
  const final = await a.preview();
  await a.profile({ address: 'New address' }); // no-op
  const order = await a.place(final.confirmation_id);
  expect(order).toMatchObject({ status: 'PLACED', total: 686 });
  expect((await a.place(final.confirmation_id, 409)).code).toBe('CONFIRMATION_USED');
  expect((await a.call('/cart')).cartId).toBeNull();
  const path = '/orders/' + order.orderId;
  expect(await a.call(path)).toEqual(await a.call('/orders/latest'));
  expect((await a.call('/orders')).orders[0].orderId).toBe(order.orderId);
  expect(await b.call(path, 'GET', undefined, 404)).toEqual(await b.call('/orders/' + randomUUID(), 'GET', undefined, 404));
  await b.call(path + '/cancel', 'POST', {}, 404);
  await a.call('/orders/bad/cancel', 'POST', {}, 400);
  expect((await b.call('/orders')).orders).toEqual([]);
  await b.call('/orders/latest', 'GET', undefined, 404);
});

test('authoritative data changes block checkout even without an application-level revocation', async () => {
  await a.profile({ allergens: ['peanut'] });
  await a.add();
  const p = await a.preview();
  const check = async (code: string, status = 409) => expect((await a.place(p.confirmation_id, status)).code).toBe(code);
  try {
    await db().query("UPDATE restaurants SET is_open=false WHERE id='R001'");
    await check('RESTAURANT_CLOSED');
    await db().query("UPDATE restaurants SET is_open=true WHERE id='R001'");
    await db().query("UPDATE dishes SET price=344 WHERE id='D0001'");
    await check('CHECKOUT_CHANGED');
    await db().query("UPDATE dishes SET price=343, veg_type='nonveg' WHERE id='D0001'");
    await check('DIET_CONFLICT', 422);
    await db().query("UPDATE dishes SET veg_type='veg', allergens='{peanut}' WHERE id='D0001'");
    await check('ALLERGEN_CONFLICT', 422);
    await db().query("UPDATE dishes SET allergens='{}' WHERE id='D0001'");
    await db().query('UPDATE cart_items SET quantity=2 WHERE cart_id=$1', [p.cartId]);
    await check('CHECKOUT_CHANGED');
    await db().query('UPDATE cart_items SET quantity=1 WHERE cart_id=$1', [p.cartId]);
    await db().query('UPDATE carts SET constraints=$1 WHERE id=$2', [{ orderLimit: 400 }, p.cartId]);
    await check('CHECKOUT_CHANGED');
    await db().query("UPDATE carts SET constraints='{}' WHERE id=$1", [p.cartId]);
    await db().query('UPDATE profiles SET version=version+1 WHERE user_id=$1', [a.id]);
    await check('CHECKOUT_CHANGED');
    expect(await f.db.$count(orders, eq(orders.cartId, p.cartId))).toBe(0);
  } finally {
    await db().query("UPDATE restaurants SET is_open=true WHERE id='R001'");
    await db().query("UPDATE dishes SET price=343, veg_type='veg', allergens='{}' WHERE id='D0001'");
  }
});

test.each([1999, 2000, 2001])('₹%i: authoritative price, exact challenge and immutable order lines', async total => {
  // Only this test file's disposable PostgreSQL copy is adjusted; the source files never change.
  await db().query("UPDATE dishes SET price=$1 WHERE id='D0001'", [total]);
  let orderId: string;
  try {
    await a.add();
    const p = await a.preview();
    expect(p.additionalConfirmation).toBe(total > 2000);
    const proof = request(p.confirmation_id);
    let result;
    if (total > 2000) {
      await a.call('/orders', 'POST', { ...proof, confirmed: true }, 400);
      const challenge = await a.call('/orders', 'POST', { ...proof, acknowledgement: randomUUID() }, 409);
      expect(challenge).toMatchObject({ code: 'RECONFIRMATION_REQUIRED', total, expiresAt: p.expiresAt });
      expect((await a.place(p.confirmation_id, 409)).challenge).toBe(challenge.challenge);
      expect((await a.call('/orders', 'POST', { ...proof, acknowledgement: randomUUID() }, 409)).challenge)
        .toBe(challenge.challenge);
      expect(await f.db.$count(orders, eq(orders.cartId, p.cartId))).toBe(0);
      const accepted = { ...proof, acknowledgement: challenge.challenge };
      await b.call('/orders', 'POST', accepted, 404);
      await db().query("UPDATE dishes SET price=2000 WHERE id='D0001'");
      expect((await a.call('/orders', 'POST', accepted, 409)).code).toBe('CHECKOUT_CHANGED');
      await db().query("UPDATE dishes SET price=2001 WHERE id='D0001'");
      const next = await a.preview();
      expect((await a.call('/orders', 'POST', accepted, 409)).code).toBe('CONFIRMATION_REVOKED');
      const retry = { ...accepted, confirmation_id: next.confirmation_id };
      const fresh = await a.call('/orders', 'POST', retry, 409);
      expect(fresh.challenge).not.toEqual(challenge.challenge);
      result = await a.call('/orders', 'POST', { ...retry, acknowledgement: fresh.challenge }, 201);
      expect(await a.call('/orders', 'POST', { ...retry, acknowledgement: fresh.challenge }, 409))
        .toMatchObject({code:'CONFIRMATION_USED',order_id:result.orderId});
      expect((await db().query('SELECT reconfirmed_at FROM confirmations WHERE id=$1', [next.confirmation_id]))
        .rows[0].reconfirmed_at).toBeInstanceOf(Date);
    } else result = await a.place(p.confirmation_id);
    expect(result.total).toBe(total);
    orderId = result.orderId;
  } finally { await db().query("UPDATE dishes SET price=343 WHERE id='D0001'"); }
  const tracked = await a.call('/orders/' + orderId);
  expect(tracked.items[0]).toMatchObject({ name: 'Mysore Masala Dosa', unitPrice: total, subtotal: total });
});

test('clock-controlled exact stage boundaries, monotone floor and terminal cancellation', () => {
  const base = { createdAt: new Date(0), status: 'PLACED', etaMinutes: 20, secondsPerMinute: 3, cancelledAt: null } as const;
  for (const [ms, status, canCancel] of [[0, 'PLACED', true], [5999, 'PLACED', true], [6000, 'ACCEPTED', true],
    [11999, 'ACCEPTED', true], [12000, 'PREPARING', false], [39000, 'OUT_FOR_DELIVERY', false],
    [60000, 'DELIVERED', false], [90000, 'DELIVERED', false]] as const) {
    expect(progress(base, new Date(ms))).toMatchObject({ status, canCancel });
  }
  expect(progress({ ...base, status: 'DELIVERED' }, new Date(0))).toMatchObject({ status: 'DELIVERED', remainingMinutes: 0 });
  expect(progress({ ...base, status: 'CANCELLED', cancelledAt: new Date(10000) }, new Date(80000)))
    .toMatchObject({ status: 'CANCELLED', canCancel: false, remainingMinutes: 0 });
});

test('simulated order survives fresh reads at every stage and rejects late cancellation', async () => {
  await a.add();
  const order = await a.place((await a.preview()).confirmation_id);
  const path = '/orders/' + order.orderId;
  for (const [fraction, status] of [[0.15, 'ACCEPTED'], [0.4, 'PREPARING'], [0.8, 'OUT_FOR_DELIVERY'], [1.1, 'DELIVERED']] as const) {
    await db().query("UPDATE orders SET created_at=clock_timestamp()-eta_minutes*seconds_per_minute*$1::float*interval '1 second' WHERE id=$2",
      [fraction, order.orderId]);
    const tracked = await a.call(path);
    expect(tracked.status).toBe(status);
    expect(tracked.timeline.at(-1).status).toBe(status);
    if (!tracked.canCancel) expect((await a.call(path + '/cancel', 'POST', {}, 409)).code).toBe('CANCELLATION_CLOSED');
  }
  expect((await a.call(path)).remainingMinutes).toBe(0);
});

test('late SQL failure rolls back order, lines, consumption and close together', async () => {
  await a.add();
  const p = await a.preview();
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  // Inject a failure on the final statement, after order lines and confirmation consumption.
  await db().query("ALTER TABLE carts ADD CONSTRAINT test_failure CHECK (closed_at IS NULL) NOT VALID");
  try {
    expect(await a.place(p.confirmation_id, 503)).toEqual({ error: 'SERVICE_UNAVAILABLE' });
    expect(log).toHaveBeenCalledOnce();
    expect(await f.db.$count(orders, eq(orders.cartId, p.cartId))).toBe(0);
    expect((await a.call('/cart')).cartId).toBe(p.cartId);
    expect((await f.db.select().from(confirmations).where(eq(confirmations.id, p.confirmation_id)))[0]?.consumedAt).toBeNull();
  } finally {
    log.mockRestore();
    await db().query('ALTER TABLE carts DROP CONSTRAINT test_failure');
  }
  await a.place(p.confirmation_id);
});

test('bounded evaluation retention deletes the disposable graph only; ordinary order survives', async () => {
  await a.add();
  const ordinary = await a.place((await a.preview()).confirmation_id);
  const tokenHash = digest(f.authorization.slice(7));
  const owner = (await db().query('SELECT user_id FROM tokens WHERE hash=$1', [tokenHash])).rows[0].user_id;
  await mutateCart(f.db, owner, 'add', dosa);
  const preview = await previewOrder(f.db, owner);
  expect(preview.destination).toMatchObject({ reference: 'CITY_CENTRE', address: null, lat: 12.9716, lng: 77.5946 });
  await placeOrder(f.db, owner, request(preview.confirmation_id), 3);
  await db().query("UPDATE tokens SET created_at=now()-interval '10 days', expires_at=now()-interval '1 day' WHERE user_id=$1", [owner]);
  expect((await cleanup(f.db)).removed).toBe(0);
  await db().query("UPDATE tokens SET expires_at=now()-interval '8 days' WHERE user_id=$1", [owner]);
  expect((await cleanup(f.db)).removed).toBe(1);
  expect(await f.db.$count(users, eq(users.id, owner))).toBe(0);
  expect(await f.db.$count(carts, eq(carts.userId, owner))).toBe(0);
  expect(await f.db.$count(orders, eq(orders.userId, owner))).toBe(0);
  expect((await a.call('/orders/' + ordinary.orderId)).total).toBe(343);
});

test('a new app, listener and pool reconstruct the original schedule despite a new speed setting', async () => {
  await a.add();
  const order = await a.place((await a.preview()).confirmation_id);
  const path = '/orders/' + order.orderId;
  await db().query("UPDATE orders SET created_at=clock_timestamp()-interval '40 seconds' WHERE id=$1", [order.orderId]);
  await f.restart('60');
  try {
    expect(await a.call(path)).toMatchObject({ secondsPerMinute: 3, status: 'PREPARING', canCancel: false });
    await a.add();
    const next = await a.place((await a.preview()).confirmation_id);
    expect((await a.call('/orders/' + next.orderId)).secondsPerMinute).toBe(60);
  } finally { await f.restart('3'); }
}, 15000);

test('a high-value acknowledgement cannot extend the original deadline', async () => {
  await a.add({ quantity: 6 });
  const p = await a.preview();
  const challenge = await a.place(p.confirmation_id, 409);
  expect(challenge.total).toBe(2058);
  await db().query(`UPDATE confirmations SET created_at=now()-interval '6 minutes', expires_at=now()-interval '1 minute'
    WHERE id=$1`, [p.confirmation_id]);
  const result = await a.call('/orders', 'POST', { ...request(p.confirmation_id), acknowledgement: challenge.challenge }, 409);
  expect(result.code).toBe('CONFIRMATION_EXPIRED');
  expect(await f.db.$count(orders, eq(orders.cartId, p.cartId))).toBe(0);
});
