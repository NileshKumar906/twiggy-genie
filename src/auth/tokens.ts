import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.ts';
import { tokens, users } from '../db/schema.ts';
import { DomainError } from '../domain/errors.ts';

const hours = { session: 24, mcp: 24 * 30, evaluation: 24 };
export const sessionMs = hours.session * 3600000;

export function digest(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

export async function issue(db: Db | Tx, userId: string, purpose: keyof typeof hours) {
  const token = randomBytes(32).toString('base64url');
  const [issued] = await db.insert(tokens).values({
    userId, purpose, hash: digest(token),
    expiresAt: sql`now() + ${hours[purpose]} * interval '1 hour'`,
  }).returning({ id: tokens.id, expiresAt: tokens.expiresAt });
  if (!issued) throw new Error('Token issuance failed');
  return { token, ...issued };
}

export async function authenticate(db: Db, token: string | undefined, channel: 'session' | 'bearer') {
  if (!token || !/^[\w-]{43}$/.test(token)) return;
  const [identity] = await db.select({
    userId: users.id, email: users.email, kind: users.kind, tokenId: tokens.id, purpose: tokens.purpose,
    parentSessionId: tokens.parentSessionId,
  }).from(tokens).innerJoin(users, eq(tokens.userId, users.id)).where(and(
    eq(tokens.hash, digest(token)), isNull(tokens.revokedAt), gt(tokens.expiresAt, sql`now()`),
    inArray(tokens.purpose, channel === 'session' ? ['session'] : ['mcp', 'evaluation']),
    // Revocation must survive a lost worker, not just an in-process abort.
    sql`(${tokens.parentSessionId} IS NULL OR EXISTS (
      SELECT FROM tokens parent WHERE parent.id = ${tokens.parentSessionId}
        AND parent.user_id = ${tokens.userId} AND parent.purpose = 'session'
        AND parent.revoked_at IS NULL AND parent.expires_at > now()
    ))`,
  ));
  if (identity && (identity.kind === 'evaluation') === (identity.purpose === 'evaluation')) return identity;
  return undefined;
}

export type Identity = NonNullable<Awaited<ReturnType<typeof authenticate>>>;

// A delegated order write can wait behind the owner lock after HTTP authentication.
// Serialize its final authorization against logout; never trust a client-supplied ID.
export async function requireSession(tx: Tx, userId: string, sessionId?: string) {
  if (!sessionId) return;
  const [live] = await tx.select({ id: tokens.id }).from(tokens).where(and(
    eq(tokens.id, sessionId), eq(tokens.userId, userId), eq(tokens.purpose, 'session'),
    isNull(tokens.revokedAt), gt(tokens.expiresAt, sql`clock_timestamp()`),
  )).for('share');
  if (!live) throw new DomainError('NOT_FOUND');
}

// A turn never receives the user's cookie or long-lived external credential.
// Share-locking the session orders issuance against concurrent logout.
export async function delegateTurn(db: Db, identity: Identity) {
  if (identity.purpose !== 'session' || identity.kind !== 'ordinary') return;
  const { tokenId, userId } = identity;
  return db.transaction(async tx => {
    const [session] = await tx.select({ id: tokens.id }).from(tokens).where(and(
      eq(tokens.id, tokenId), eq(tokens.userId, userId), eq(tokens.purpose, 'session'),
      isNull(tokens.revokedAt), gt(tokens.expiresAt, sql`clock_timestamp() + interval '40 seconds'`),
    )).for('share');
    if (!session) return;
    const token = randomBytes(32).toString('base64url');
    // Recycle only spent short leases for this owner. Never reuse an external
    // credential, revive its token, or let a late finally revoke a newer lease.
    const [spent] = await tx.select({ id: tokens.id }).from(tokens).where(and(
      eq(tokens.userId, userId), eq(tokens.purpose, 'mcp'),
      sql`${tokens.parentSessionId} IS NOT NULL`,
      sql`(${tokens.revokedAt} IS NOT NULL OR ${tokens.expiresAt} <= now())`,
    )).limit(1).for('update', { skipLocked: true });
    const lease = { parentSessionId: tokenId, hash: digest(token), createdAt: sql`now()`, revokedAt: null,
      expiresAt: sql`now() + interval '40 seconds'` };
    const [issued] = spent
      ? await tx.update(tokens).set(lease).where(eq(tokens.id, spent.id)).returning({ id: tokens.id })
      : await tx.insert(tokens).values({ userId, purpose: 'mcp', ...lease }).returning({ id: tokens.id });
    if (!issued) throw new Error('Delegation failed');
    return { token, revoke: async () => {
      await db.update(tokens).set({ revokedAt: sql`clock_timestamp()` })
        .where(and(eq(tokens.id, issued.id), eq(tokens.hash, lease.hash)));
    } };
  });
}
