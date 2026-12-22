import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.ts';
import { tokens, users } from '../db/schema.ts';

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
  }).from(tokens).innerJoin(users, eq(tokens.userId, users.id)).where(and(
    eq(tokens.hash, digest(token)), isNull(tokens.revokedAt), gt(tokens.expiresAt, sql`now()`),
    inArray(tokens.purpose, channel === 'session' ? ['session'] : ['mcp', 'evaluation']),
  ));
  if (identity && (identity.kind === 'evaluation') === (identity.purpose === 'evaluation')) return identity;
  return undefined;
}

export type Identity = NonNullable<Awaited<ReturnType<typeof authenticate>>>;
