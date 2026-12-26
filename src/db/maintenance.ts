import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { cartItems, carts, confirmations, dishes, orderItems, orders, restaurants, users } from './schema.ts';
import type { Db } from './client.ts';

export async function migrateDatabase(db: Db) {
  await migrate(db, { migrationsFolder: 'migrations' });
}

async function readCatalogue<T>(file: string, hashes: Record<string, string>): Promise<T[]> {
  const bytes = await readFile('data/' + file);
  if (createHash('sha256').update(bytes).digest('hex') !== hashes[file]) {
    throw new Error('Catalogue integrity check failed');
  }
  return JSON.parse(bytes.toString('utf8'));
}

export async function seed(db: Db) {
  const report = JSON.parse(await readFile('docs/dataset-integrity.json', 'utf8'));
  if (!['pass', 'pass_with_warnings'].includes(report.status)) throw new Error('Invalid dataset report');
  const pins = JSON.parse(await readFile('docs/official-sha256.json', 'utf8'));
  const sources = await readCatalogue<typeof restaurants.$inferSelect>('restaurants.json', pins);
  const menu = await readCatalogue<typeof dishes.$inferSelect>('dishes.json', pins);
  return db.transaction(async tx => {
    await tx.execute(sql`LOCK TABLE restaurants, dishes IN SHARE ROW EXCLUSIVE MODE`);
    // Never silently overwrite a conflicting row. Compare the entire result before commit.
    await tx.insert(restaurants).values(sources).onConflictDoNothing();
    for (let i = 0; i < menu.length; i += 500) {
      await tx.insert(dishes).values(menu.slice(i, i + 500)).onConflictDoNothing();
    }
    const stored = await tx.select().from(restaurants).orderBy(restaurants.id);
    const items = await tx.select().from(dishes).orderBy(dishes.id);
    const closed = stored.filter(r => !r.is_open).length;
    const zeroSpice = items.filter(d => d.spice_level === 0).length;
    if (stored.length !== 120 || items.length !== 3000 || closed !== 9 || zeroSpice !== 430
      || !isDeepStrictEqual(stored, sources) || !isDeepStrictEqual(items, menu)) {
      throw new Error('Catalogue differs from official v1');
    }
    return { restaurants: stored.length, dishes: items.length, closed, zeroSpice };
  });
}

// Stop admitting batches at the wall-clock budget; a final in-progress transaction may finish.
export async function cleanupRun(db: Db, maxBatches = 20, budgetMs = 45000) {
  if (budgetMs <= 0 || maxBatches <= 0) return { removed: 0, batches: 0 };
  const deadline = performance.now() + Math.min(budgetMs, 45000);
  await db.$client.query(`DELETE FROM genie_approvals WHERE id IN (
    SELECT id FROM genie_approvals WHERE created_at < now() - interval '24 hours' ORDER BY created_at LIMIT 5000)`);
  await db.$client.query(`DELETE FROM groq_reservations WHERE
    greatest(created_at, settled_at, blocked_until, requests_reset, tokens_reset) < now() - interval '25 hours'`);
  let removed = 0, batches = 0;
  while (batches < Math.min(maxBatches, 20) && performance.now() < deadline) {
    const result = await cleanup(db);
    batches++;
    removed += result.removed ?? 0;
    if (result.removed !== 100) break;
  }
  return { removed, batches };
}

// Explicit maintenance job, not an application timer. Only evaluation owners qualify.
// Wait seven days after the last expiry if there is disposable commerce history.
export async function cleanup(db: Db) {
  return db.transaction(async tx => {
    await tx.execute(sql`SET LOCAL lock_timeout = '1500ms'`);
    const batch = await tx.execute<{ id: string }>(sql`
      SELECT u.id FROM users u WHERE u.kind = 'evaluation'
        AND EXISTS (SELECT FROM tokens WHERE user_id = u.id AND purpose = 'evaluation')
        AND NOT EXISTS (SELECT FROM tokens WHERE user_id = u.id AND expires_at > now())
        AND (NOT EXISTS (SELECT FROM carts WHERE user_id = u.id)
          OR NOT EXISTS (SELECT FROM tokens WHERE user_id = u.id AND expires_at > now() - interval '7 days'))
      ORDER BY u.created_at, u.id LIMIT 100 FOR UPDATE SKIP LOCKED`);
    const ids = batch.rows.map(row => row.id);
    if (!ids.length) return { removed: 0 };
    const ownedOrders = tx.select({ id: orders.id }).from(orders).where(inArray(orders.userId, ids));
    const ownedCarts = tx.select({ id: carts.id }).from(carts).where(inArray(carts.userId, ids));
    await tx.delete(orderItems).where(inArray(orderItems.orderId, ownedOrders));
    await tx.delete(orders).where(inArray(orders.userId, ids));
    await tx.delete(confirmations).where(inArray(confirmations.userId, ids));
    await tx.delete(cartItems).where(inArray(cartItems.cartId, ownedCarts));
    await tx.delete(carts).where(inArray(carts.userId, ids));
    const result = await tx.delete(users).where(and(inArray(users.id, ids), eq(users.kind, 'evaluation')));
    return { removed: result.rowCount };
  });
}
