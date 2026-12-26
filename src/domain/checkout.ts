import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.ts';
import { carts, confirmations, orderItems, orders } from '../db/schema.ts';
import { inspectCart } from './cart.ts';
import { context, databaseTime, revokePreviews, type Context } from './context.ts';
import { DomainError, errorBody } from './errors.ts';
import { requireSession } from '../auth/tokens.ts';

function validate(cart: Awaited<ReturnType<typeof inspectCart>>, state: Context) {
  if (cart.reasons[0]) throw new DomainError(cart.reasons[0]);
  if (!cart.cartId || !cart.restaurant) throw new DomainError('CART_EMPTY');
  const { userId, version, city, lat, lng, address } = state.profile;
  return { ...cart, cartId: cart.cartId, restaurantId: cart.restaurant.id, userId, profileVersion: version,
    destination: { city, lat, lng, address, reference: address === null ? 'CITY_CENTRE' : 'SAVED_ADDRESS' } };
}

// Compare JSON values, not JSONB key order, JS undefined fields or driver-specific timestamp objects.
function snapshot(summary: ReturnType<typeof validate>, expiresAt: Date): unknown {
  return JSON.parse(JSON.stringify({ ...summary, expiresAt: expiresAt.toISOString() }));
}

export function previewOrder(db: Db, userId: string) {
  return db.transaction(async tx => {
    const state = await context(tx, userId);
    const summary = validate(await inspectCart(tx, state), state);
    await revokePreviews(tx, userId);
    const createdAt = await databaseTime(tx);
    const expiresAt = new Date(createdAt.getTime() + 5 * 60000);
    const id = randomUUID();
    await tx.insert(confirmations).values({ id, userId, cartId: summary.cartId, createdAt, expiresAt,
      profileVersion: summary.profileVersion, total: summary.total, snapshot: snapshot(summary, expiresAt) });
    return { confirmation_id: id, expiresAt, ...summary };
  });
}

const placement = z.strictObject({ confirmation_id: z.uuid(), acknowledgement: z.uuid().optional() });

export function placeOrder(db: Db, userId: string, input: unknown, secondsPerMinute: number, parent?: string) {
  const { confirmation_id: id, acknowledgement } = placement.parse(input);
  return db.transaction(async tx => {
    const state = await context(tx, userId);
    await requireSession(tx, userId, parent);
    const owned = and(eq(confirmations.id, id), eq(confirmations.userId, userId));
    const [proof] = await tx.select().from(confirmations).where(owned).for('update');
    if (!proof) throw new DomainError('NOT_FOUND');
    if (proof.consumedAt) {
      const [original] = await tx.select({ id: orders.id }).from(orders)
        .where(and(eq(orders.userId, userId), eq(orders.confirmationId, id)));
      throw new DomainError('CONFIRMATION_USED', original?.id);
    }
    if (proof.revokedAt) throw new DomainError('CONFIRMATION_REVOKED');
    if (state.cart?.id !== proof.cartId) throw new DomainError('CHECKOUT_CHANGED');
    const current = validate(await inspectCart(tx, state), state);
    if (proof.expiresAt <= await databaseTime(tx)) throw new DomainError('CONFIRMATION_EXPIRED');
    if (proof.total !== current.total || proof.profileVersion !== current.profileVersion
      || !isDeepStrictEqual(proof.snapshot, snapshot(current, proof.expiresAt))) throw new DomainError('CHECKOUT_CHANGED');

    const valid = and(owned, isNull(confirmations.revokedAt), isNull(confirmations.consumedAt),
      gt(confirmations.expiresAt, sql`clock_timestamp()`));
    if (current.additionalConfirmation && (!proof.challenge || acknowledgement !== proof.challenge)) {
      const challenge = proof.challenge ?? randomUUID();
      const [saved] = await tx.update(confirmations).set({ challenge }).where(valid).returning({ id: confirmations.id });
      if (!saved) throw new DomainError('CONFIRMATION_EXPIRED');
      // A refusal here must COMMIT the challenge, not throw and roll it back.
      return { ...errorBody(new DomainError('RECONFIRMATION_REQUIRED')), challenge, confirmation_id: id,
        total: current.total, expiresAt: proof.expiresAt };
    }

    const [order] = await tx.insert(orders).values({ userId, cartId: proof.cartId, confirmationId: id,
      createdAt: sql`clock_timestamp()`, secondsPerMinute, destination: current.destination,
      etaMinutes: current.etaMinutes, total: current.total }).returning();
    if (!order) throw new Error('Order not persisted');
    await tx.insert(orderItems).values(current.items.map(({ dishId, name, quantity, unitPrice }) => ({
      orderId: order.id, dishId, name, quantity, unitPrice,
    })));
    const [used] = await tx.update(confirmations).set({ consumedAt: sql`clock_timestamp()`,
      reconfirmedAt: current.additionalConfirmation ? sql`clock_timestamp()` : null }).where(valid)
      .returning({ id: confirmations.id });
    if (!used) throw new DomainError('CONFIRMATION_EXPIRED');
    await tx.update(carts).set({ closedAt: sql`clock_timestamp()`, version: current.version + 1 })
      .where(eq(carts.id, proof.cartId));
    return { orderId: order.id, status: order.status, total: order.total, etaMinutes: order.etaMinutes,
      createdAt: order.createdAt, warnings: current.warnings,
      items: current.items.map(({ dishId, name, quantity, unitPrice, subtotal }) => ({
        dishId, name, quantity, unitPrice, subtotal,
      })) };
  });
}
