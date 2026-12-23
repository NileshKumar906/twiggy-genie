import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../db/client.ts';
import { carts, confirmations, profiles, users } from '../db/schema.ts';
import { DomainError } from './errors.ts';
import { diets, mergeConstraints } from './policy.ts';

export type Profile = typeof profiles.$inferSelect;
export const amount = z.int().min(1).max(2147483647);
export const restrictions = z.strictObject({
  diet: z.enum(diets).optional(),
  allergens: z.array(z.string().trim().min(1).max(80).regex(/^[^\x00-\x1f]+$/)).max(32).optional(),
  itemLimit: amount.optional(), orderLimit: amount.optional(),
  maxEta: amount.optional(), minSpice: z.int().min(0).max(5).optional(), maxSpice: z.int().min(0).max(5).optional(),
});
type Limits = z.infer<typeof restrictions>;

// Keep temporary limits separate from the saved profile. Only a deliberate revision can loosen them.
export function mergeLimits(profile: Profile, old: Limits, next: Limits, mode: 'tighten' | 'revise' | 'search' = 'tighten'): Limits {
  const combined = { ...old };
  if (next.diet) {
    const proposed = diets.indexOf(next.diet);
    if (mode === 'search') {
      combined.diet = diets[Math.min(proposed, diets.indexOf(profile.diet), diets.indexOf(old.diet ?? profile.diet))]!;
    } else if (proposed > diets.indexOf(profile.diet) || (mode === 'tighten' && old.diet && proposed > diets.indexOf(old.diet))) {
      throw new DomainError('INVALID_CONSTRAINT');
    } else combined.diet = next.diet;
  }
  for (const key of ['itemLimit', 'orderLimit', 'maxEta', 'maxSpice', 'minSpice'] as const) {
    if (next[key] === undefined) continue;
    const prior = old[key];
    if (mode !== 'revise' && prior !== undefined && (key === 'minSpice' ? next[key] < prior : next[key] > prior)) {
      if (mode === 'search') continue;
      throw new DomainError('INVALID_CONSTRAINT');
    }
    combined[key] = next[key];
  }
  if ((combined.minSpice ?? 0) > (combined.maxSpice ?? 5)) throw new DomainError('INVALID_CONSTRAINT');
  if (next.allergens) combined.allergens = [...new Set([...(old.allergens ?? []), ...next.allergens])].sort();
  // Two individually valid declarations can exceed the cumulative bound. Never truncate exclusions.
  const checked = restrictions.safeParse(combined);
  if (!checked.success) throw new DomainError('INVALID_CONSTRAINT');
  return checked.data;
}

export function effective(profile: Profile, limits: Limits) {
  const merged = mergeConstraints(profile, { allergens: limits.allergens ?? [],
    itemLimit: limits.itemLimit, orderLimit: limits.orderLimit }, limits.diet ? { diet: limits.diet } : {});
  return { ...merged, maxEta: limits.maxEta, minSpice: limits.minSpice, maxSpice: limits.maxSpice };
}

export async function lockUser(tx: Tx, userId: string) {
  const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
  if (!user) throw new DomainError('NOT_FOUND');
}

export async function context(tx: Tx, userId: string) {
  await lockUser(tx, userId);
  const [profile] = await tx.select().from(profiles).where(eq(profiles.userId, userId)).for('share');
  if (!profile) throw new DomainError('PROFILE_REQUIRED');
  const [cart] = await tx.select().from(carts).where(and(eq(carts.userId, userId), isNull(carts.closedAt))).for('update');
  const limits = restrictions.parse(cart?.constraints ?? {});
  return { profile, cart, limits };
}
export type Context = Awaited<ReturnType<typeof context>>;

export async function revokePreviews(tx: Tx, userId: string) {
  await tx.update(confirmations).set({ revokedAt: sql`clock_timestamp()` }).where(and(
    eq(confirmations.userId, userId), isNull(confirmations.consumedAt), isNull(confirmations.revokedAt),
  ));
}

export async function databaseTime(tx: Tx) {
  // Drizzle's raw pg adapter returns timestamp text. Select epoch milliseconds explicitly.
  const result = await tx.execute<{ ms: number }>(sql`SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::float8 AS ms`);
  return new Date(result.rows[0]!.ms);
}
