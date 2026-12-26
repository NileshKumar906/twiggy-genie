import { randomUUID } from 'node:crypto';
import { and, eq, gt, isNull, or, sql } from 'drizzle-orm';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { delegateTurn, type Identity } from '../auth/tokens.ts';
import type { Db } from '../db/client.ts';
import { approvals, confirmations, orders, tokens } from '../db/schema.ts';
import { databaseTime } from '../domain/context.ts';
import * as wire from '../mcp/schemas.ts';
import { CommerceFailure, connectOrders, endpoint, type OrderChannel } from './mcp.ts';

const reference = z.uuid();
export const orderAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('preview') }),
  z.strictObject({ action: z.enum(['approve', 'reconfirm', 'decline', 'status']), reference }),
  z.strictObject({ action: z.literal('track'), order_id: reference.optional() }),
  z.strictObject({ action: z.literal('cancel'), order_id: reference }),
]);
type Action = z.infer<typeof orderAction>;
const reviewed = wire.preview.omit({ confirmation_id: true, message: true }).extend({
  destination: wire.preview.shape.destination.omit({ lat: true, lng: true }),
});
export const orderReply = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('awaiting_approval'), reference, preview: reviewed }),
  z.strictObject({ state: z.literal('reconfirmation_required'), reference, total: wire.challenge.shape.total,
    expires_at: wire.challenge.shape.expires_at }),
  z.strictObject({ state: z.enum(['confirmed', 'recovered', 'tracking', 'cancelled']), order: wire.tracking }),
  z.strictObject({ state: z.enum(['rejected', 'cancel_rejected', 'cart_changed', 'expired', 'declined',
    'placing', 'placement_uncertain', 'cancellation_uncertain', 'unavailable']),
    code: z.string().regex(/^[A-Z_]+$/), order: wire.tracking.optional() }),
]);
type Reply = z.infer<typeof orderReply>;
type Approval = Extract<Action, { reference: string }>;
type Claim = { proof: string; challenge: string | null; total: number };

function failure(code: string): Reply {
  if (code === 'CONFIRMATION_EXPIRED') return { state: 'expired', code };
  if (['CHECKOUT_CHANGED', 'CART_CHANGED', 'CONFIRMATION_REVOKED'].includes(code))
    return { state: 'cart_changed', code };
  return { state: code.startsWith('MCP_') ? 'unavailable' : 'rejected', code };
}

// Linearize the human event before dispatch. Never hold a pool connection across MCP.
// A claimed action is read-only on replay, including after worker death.
async function resolve(db: Db, who: Identity, event: Approval): Promise<Claim | Reply | { receipt: string; total: number }> {
  return db.transaction(async tx => {
    const [row] = await tx.select({ handle: approvals, proof: confirmations.id, expires: confirmations.expiresAt,
      total: confirmations.total, revoked: confirmations.revokedAt, challenge: confirmations.challenge,
      consumed: confirmations.consumedAt })
      .from(approvals).innerJoin(confirmations, eq(approvals.proofId, confirmations.id))
      .innerJoin(tokens, eq(approvals.sessionId, tokens.id))
      .where(and(eq(confirmations.userId, who.userId), eq(tokens.userId, who.userId),
        eq(tokens.id, who.tokenId), eq(tokens.purpose, 'session'), isNull(tokens.revokedAt),
        gt(tokens.expiresAt, sql`clock_timestamp()`), gt(approvals.createdAt, sql`clock_timestamp() - interval '24 hours'`),
        or(eq(approvals.id, event.reference), eq(approvals.secondId, event.reference))))
      .for('update', { of: [approvals, confirmations] });
    if (!row) return failure('NOT_FOUND');
    const { handle, proof, total, challenge, expires } = row;
    const second = event.reference === handle.secondId;
    if ((event.action === 'approve' && second) || (event.action === 'reconfirm' && !second))
      return failure('WRONG_STAGE');
    if (row.consumed) {
      const [order] = await tx.select({ id: orders.id }).from(orders)
        .where(and(eq(orders.userId, who.userId), eq(orders.confirmationId, proof)));
      return order ? { receipt: order.id, total } : { state: 'placement_uncertain', code: 'NO_RECEIPT' };
    }
    if (row.revoked) return failure('CONFIRMATION_REVOKED');
    const now = await databaseTime(tx);
    if (expires <= now) return failure('CONFIRMATION_EXPIRED');
    if (handle.firstAt && challenge && !second && !handle.secondAt) {
      const id = handle.secondId ?? randomUUID();
      if (!handle.secondId) await tx.update(approvals).set({ secondId: id }).where(eq(approvals.id, handle.id));
      return { state: 'reconfirmation_required', total, reference: id, expires_at: expires.toISOString() };
    }
    const claimed = handle.secondAt ?? (!second ? handle.firstAt : null);
    if (claimed) return { state: now.getTime() - claimed.getTime() < 10000 ? 'placing' : 'placement_uncertain',
      code: 'CHECK_STATUS' };
    if (event.action === 'status') return failure('NOT_SUBMITTED');
    if (event.action === 'decline') {
      await tx.update(confirmations).set({ revokedAt: now }).where(eq(confirmations.id, proof));
      return { state: 'declined', code: 'DECLINED' };
    }
    if (second !== !!challenge) return failure('WRONG_STAGE');
    await tx.update(approvals).set(second ? { secondAt: now } : { firstAt: now }).where(eq(approvals.id, handle.id));
    return { proof, challenge, total };
  });
}

export async function checkout(db: Db, who: Identity, event: Action, open: () => Promise<OrderChannel>): Promise<Reply> {
  let client: OrderChannel | undefined;
  const close = async () => { await client?.close().catch(() => {}); client = undefined; };
  const channel = async () => client ??= await open();
  const track = async (id?: string) => {
    const order = await (await channel()).call('track_order', { order_id: id });
    if (id && order.order_id !== id) throw new CommerceFailure('MCP_CONTRACT');
    return order;
  };
  const uncertain: Reply = { state: 'placement_uncertain', code: 'CHECK_STATUS' };
  let submitted = false;
  try {
    if (event.action === 'preview') {
      const { confirmation_id, message: _, destination, ...summary } = await (await channel()).call('preview_order', {});
      const { lat: _lat, lng: _lng, ...location } = destination;
      const preview = reviewed.parse({ ...summary, destination: location });
      const [handle] = await db.insert(approvals).values({ sessionId: who.tokenId, proofId: confirmation_id })
        .returning({ id: approvals.id });
      return { state: 'awaiting_approval', reference: handle!.id, preview };
    }
    if (event.action === 'track') return { state: 'tracking', order: await track(event.order_id) };
    if (event.action === 'cancel') {
      const id = event.order_id;
      try {
        const order = await (await channel()).call('cancel_order', { order_id: id });
        if (order.order_id !== id || order.status !== 'CANCELLED') throw new CommerceFailure('MCP_CONTRACT');
        return { state: 'cancelled', order };
      } catch (e) {
        const code = e instanceof CommerceFailure ? e.message : 'MCP_UNAVAILABLE';
        if (code === 'NOT_FOUND') return { state: 'cancel_rejected', code };
        await close();
        const order = await track(id).catch(() => undefined);
        if (!code.startsWith('MCP_')) return { state: 'cancel_rejected', code, order };
        if (order?.status === 'CANCELLED') return { state: 'cancelled', order };
        return { state: 'cancellation_uncertain', code: 'CHECK_STATUS', order };
      }
    }
    const decision = await resolve(db, who, event);
    if ('state' in decision) return decision;
    if ('receipt' in decision) {
      const order = await track(decision.receipt);
      return order.total === decision.total ? { state: 'recovered', order } : uncertain;
    }
    let placed: string | undefined;
    submitted = true;
    try {
      const outcome = await (await channel()).call('place_order', { confirmation_id: decision.proof,
        ...(decision.challenge ? { acknowledgement: decision.challenge } : {}) });
      if (outcome.code === 'PLACED') placed = wire.placed.parse(outcome).order_id;
      else wire.challenge.parse(outcome);
    } catch (e) {
      if (e instanceof CommerceFailure && !e.message.startsWith('MCP_') && e.message !== 'CONFIRMATION_USED')
        return failure(e.message);
      await close();
    }
    // Recover by this exact consumed proof, never by latest, matching prices or a second write.
    const evidence = await resolve(db, who, { action: 'status', reference: event.reference });
    if ('receipt' in evidence) {
      const order = await track(evidence.receipt);
      if (order.total !== evidence.total) return uncertain;
      return { state: placed === order.order_id ? 'confirmed' : 'recovered', order };
    }
    if ('state' in evidence && evidence.state !== 'placing') return evidence;
    return uncertain;
  } catch (e) {
    if (submitted) return uncertain;
    return failure(e instanceof CommerceFailure ? e.message : 'MCP_UNAVAILABLE');
  } finally { await close(); }
}

export function orderRoute(db: Db, origin: URL | undefined) {
  let active = 0;
  return async (who: Identity, req: Request, res: Response) => {
    const event = orderAction.parse(req.body);
    if (active >= 8) { res.set('Retry-After', '2').status(429).json({ error: 'GENIE_BUSY' }); return; }
    active++;
    const abort = new AbortController();
    const disconnect = () => abort.abort();
    res.once('close', disconnect);
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(25000)]);
    try {
      const lease = await delegateTurn(db, who);
      if (!lease) { res.status(401).json({ error: 'SESSION_EXPIRED' }); return; }
      try {
        if (res.destroyed) return;
        const url = endpoint(origin, req.socket.localPort);
        const output = await checkout(db, who, event, () => connectOrders(url, lease.token, signal));
        if (!res.destroyed) res.json(orderReply.parse(output));
      } finally { await lease.revoke(); }
    } finally {
      res.off('close', disconnect);
      active--;
    }
  };
}
