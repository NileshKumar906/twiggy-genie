import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.ts';
import { orders, orderItems, type OrderStatus } from '../db/schema.ts';
import { databaseTime, lockUser } from './context.ts';
import { DomainError } from './errors.ts';
import { requireSession } from '../auth/tokens.ts';

type Order = typeof orders.$inferSelect;
const stages: { status: OrderStatus; fraction: number }[] = [
  { status: 'PLACED', fraction: 0 }, { status: 'ACCEPTED', fraction: 0.1 },
  { status: 'PREPARING', fraction: 0.2 }, { status: 'OUT_FOR_DELIVERY', fraction: 0.65 },
  { status: 'DELIVERED', fraction: 1 },
];

// Pure clock input. Stored status is a monotone floor; cancellation stops the timeline permanently.
export function progress(order: Pick<Order, 'createdAt' | 'status' | 'cancelledAt' | 'etaMinutes' | 'secondsPerMinute'>,
  now: Date) {
  const duration = order.etaMinutes * order.secondsPerMinute * 1000;
  const schedule = stages.map(({ status, fraction }) => ({
    status, at: new Date(order.createdAt.getTime() + Math.round(duration * fraction)),
  }));
  const until = order.cancelledAt ?? now;
  const observed = schedule.findLastIndex(stage => stage.at <= until);
  const floor = stages.findIndex(stage => stage.status === order.status);
  const index = Math.max(0, observed, floor);
  const timeline = schedule.slice(0, index + 1);
  if (order.cancelledAt) timeline.push({ status: 'CANCELLED', at: order.cancelledAt });
  const status = timeline.at(-1)!.status;
  const left = schedule.at(-1)!.at.getTime() - Math.max(now.getTime(), schedule[index]!.at.getTime());
  return { status, timeline, canCancel: status === 'PLACED' || status === 'ACCEPTED',
    remainingMinutes: order.cancelledAt ? 0 : Math.max(0, Math.ceil(left / (1000 * order.secondsPerMinute))) };
}

type Request = { kind: 'history' | 'latest' } | { kind: 'track' | 'cancel'; id: string };

export function readOrders(db: Db, userId: string, request: Request, parent?: string) {
  const id = request.kind === 'cancel' || request.kind === 'track' ? z.uuid().parse(request.id) : undefined;
  return db.transaction(async tx => {
    await lockUser(tx, userId);
    if (request.kind === 'cancel') await requireSession(tx, userId, parent);
    const rows = await tx.select().from(orders).where(and(eq(orders.userId, userId), id ? eq(orders.id, id) : undefined))
      .orderBy(desc(orders.createdAt), desc(orders.id)).limit(request.kind === 'history' ? 25 : 1).for('update');
    if (!rows.length && request.kind !== 'history') throw new DomainError('NOT_FOUND');
    const items = await tx.select().from(orderItems).where(inArray(orderItems.orderId, rows.map(r => r.id)))
      .orderBy(orderItems.dishId);
    const now = await databaseTime(tx);
    const result = [];
    for (const order of rows) {
      let state = progress(order, now);
      if (request.kind === 'cancel') {
        if (state.status === 'CANCELLED') throw new DomainError('ALREADY_CANCELLED');
        if (!state.canCancel) throw new DomainError('CANCELLATION_CLOSED');
        order.cancelledAt = now;
        state = progress(order, now);
      }
      if (state.status !== order.status) {
        await tx.update(orders).set({ status: state.status, cancelledAt: order.cancelledAt }).where(eq(orders.id, order.id));
      }
      result.push({ orderId: order.id, ...state, total: order.total, etaMinutes: order.etaMinutes,
        secondsPerMinute: order.secondsPerMinute, createdAt: order.createdAt, destination: order.destination,
        items: items.filter(i => i.orderId === order.id).map(({ dishId, name, quantity, unitPrice }) => ({
          dishId, name, quantity, unitPrice, subtotal: unitPrice * quantity,
        })) });
    }
    return request.kind === 'history' ? { orders: result } : result[0]!;
  });
}
