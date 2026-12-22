import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { expect, test } from 'vitest';
import { migrateDatabase, seed } from '../src/db/maintenance.ts';
import { carts, cartItems, confirmations, orders, users, dishes, restaurants } from '../src/db/schema.ts';
import { useServer } from './fixture.ts';

const f = useServer();
test('migration is repeatable; both seeds match every source value and preserve counts', async () => {
  await migrateDatabase(f.db);
  for (let i = 0; i < 2; i++) {
    expect(await seed(f.db)).toEqual({ restaurants: 120, dishes: 3000, closed: 9, zeroSpice: 430 });
  }
  expect(await f.db.$count(restaurants)).toBe(120);
  expect(await f.db.$count(dishes)).toBe(3000);
  expect((await f.db.execute(sql`SELECT FROM dishes d LEFT JOIN restaurants r
    ON d.restaurant_id = r.id WHERE r.id IS NULL`)).rowCount).toBe(0);
  await expect(f.db.update(dishes).set({ spice_level: 6 }).where(eq(dishes.id, 'D0001')))
    .rejects.toMatchObject({ cause: { code: '23514' } });
  await expect(f.db.update(dishes).set({ restaurant_id: 'R999' }).where(eq(dishes.id, 'D0001')))
    .rejects.toMatchObject({ cause: { code: '23503' } });
}, 30000);

test('violating a foreign key rolls back the entire transaction', async () => {
  const id = randomUUID();
  await expect(f.db.transaction(async tx => {
    await tx.insert(users).values({ id, kind: 'evaluation' });
    await tx.insert(carts).values({ userId: randomUUID() });
  })).rejects.toMatchObject({ cause: { code: '23503' } });
  expect(await f.db.$count(users, eq(users.id, id))).toBe(0);
});

test('cart, quantity, confirmation ownership and one-order invariants', async () => {
  const db = f.db;
  const userId = randomUUID(), other = randomUUID(), cartId = randomUUID(), confirmationId = randomUUID();
  await db.insert(users).values([userId, other].map(id => ({ id, kind: 'evaluation' as const })));
  await db.insert(carts).values({ id: cartId, userId });
  await expect(db.insert(carts).values({ userId })).rejects.toMatchObject({ cause: { code: '23505' } });
  await expect(db.insert(cartItems).values({ cartId, dishId: 'D0001', quantity: 0 }))
    .rejects.toMatchObject({ cause: { code: '23514' } });
  const confirmation = { id: confirmationId, cartId, profileVersion: 1, expiresAt: new Date(Date.now() + 60000),
    snapshot: { items: [{ dishId: 'D0001', quantity: 1, unitPrice: 100 }] }, total: 100 };
  await expect(db.insert(confirmations).values({ ...confirmation, userId: other }))
    .rejects.toMatchObject({ cause: { code: '23503' } });
  await db.insert(confirmations).values({ ...confirmation, userId });
  const order = { userId, cartId, confirmationId, total: 100, etaMinutes: 30, destination: { city: 'Pune' } };
  await expect(db.insert(orders).values({ ...order, userId: other })).rejects.toMatchObject({ cause: { code: '23503' } });
  for (const bad of [{ etaMinutes: 0 }, { status: 'CANCELLED' as const }, { cancelledAt: new Date() }]) {
    await expect(db.insert(orders).values({ ...order, ...bad })).rejects.toMatchObject({ cause: { code: '23514' } });
  }
  // A confirmation cannot authorize an order for another cart, even one with the same owner.
  await db.update(carts).set({ closedAt: sql`now()` }).where(eq(carts.id, cartId));
  const nextCart = randomUUID();
  await db.insert(carts).values({ id: nextCart, userId });
  await expect(db.insert(orders).values({ ...order, cartId: nextCart })).rejects.toMatchObject({ cause: { code: '23503' } });
  await db.insert(orders).values(order);
  await expect(db.insert(orders).values(order)).rejects.toMatchObject({ cause: { code: '23505' } });
  // Another valid confirmation for the same cart cannot create a second order.
  const again = randomUUID();
  await db.insert(confirmations).values({ ...confirmation, id: again, userId });
  await expect(db.insert(orders).values({ ...order, confirmationId: again }))
    .rejects.toMatchObject({ cause: { code: '23505', constraint: 'orders_cart_id_unique' } });
  expect(await db.$count(orders, eq(orders.userId, userId))).toBe(1);
});
