import { eq, sql } from 'drizzle-orm';
import { expect, test } from 'vitest';
import { digest } from '../src/auth/tokens.ts';
import { cleanup, cleanupRun } from '../src/db/maintenance.ts';
import { profiles, tokens, users } from '../src/db/schema.ts';
import { evaluateDish, mergeConstraints } from '../src/domain/policy.ts';
import { evalProfile, useServer } from './fixture.ts';

const f = useServer();
const create = (input: unknown) => f.api('/eval/token', 'POST', input);

test('24 diet/city pairs: exact contract, new identity and persisted restrictions per call', async () => {
  const ids = new Set();
  for (const diet of ['veg', 'jain', 'eggetarian', 'nonveg']) {
    for (const city of ['Bengaluru', 'Mumbai', 'Pune', 'Delhi', 'Hyderabad', 'Chennai']) {
      const res = await create({ ...evalProfile, diet, city });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(Object.keys(body)).toEqual(['token']);
      expect(typeof body.token === 'string' && body.token.length === 43).toBe(true);
      const [row] = await f.db.select().from(tokens).innerJoin(users, eq(tokens.userId, users.id))
        .innerJoin(profiles, eq(users.id, profiles.userId)).where(eq(tokens.hash, digest(body.token)));
      if (!row) throw new Error('Missing evaluation profile');
      expect(row.users).toMatchObject({ kind: 'evaluation', email: null, passwordHash: null });
      expect(row.tokens.purpose).toBe('evaluation');
      expect(row.profiles).toMatchObject({ city, diet, allergens: ['peanut'], address: null, defaultBudget: 500 });
      expect(evaluateDish({ veg_type: 'veg', jain_friendly: true, allergens: ['peanut'] },
        mergeConstraints(row.profiles)).eligible).toBe(false);
      ids.add(row.users.id);
    }
  }
  expect(ids.size).toBe(24);
});

test('identical requests are isolated, optional budget means no default, expiry and cleanup are enforced', async () => {
  const input = { diet: 'jain', city: 'Bangalore', allergens: ['soya', 'sesame'] };
  const a = (await (await create(input)).json()).token;
  const b = (await (await create(input)).json()).token;
  const lookup = async (token: string) => (await f.db.select().from(profiles)
    .innerJoin(tokens, eq(profiles.userId, tokens.userId)).where(eq(tokens.hash, digest(token))))[0]?.profiles;
  const first = await lookup(a), second = await lookup(b);
  expect(first?.userId).not.toEqual(second?.userId);
  expect(first).toMatchObject({ city: 'Bengaluru', defaultBudget: null, lat: 12.9716, lng: 77.5946,
    allergens: ['soy'], unsupportedAllergens: ['sesame'] });
  await f.db.update(tokens).set({ createdAt: sql`now() - interval '2 days'`,
    expiresAt: sql`now() - interval '1 hour'` }).where(eq(tokens.hash, digest(a)));
  expect((await f.mcp(a)).status).toBe(401);
  expect((await cleanup(f.db)).removed).toBe(1);
  expect(await lookup(a)).toBeUndefined();
  expect(await lookup(b)).toEqual(second);
  expect((await f.mcp(b)).status).toBe(200);
});

test('bad evaluation input, oversized body and invalid JSON fail safely', async () => {
  for (const input of [null, {}, { diet: 'veg' }, ...[{ diet: 'egg' }, { allergens: 'milk' },
    { city: 'unknown' }, { budget: -1 }, { budget: '500' }, { userId: 'other' }, { allergens: [null] }]
    .map(change => ({ ...evalProfile, ...change }))]) {
    expect((await create(input)).status).toBe(400);
  }
  expect((await create({ ...evalProfile, city: 'a'.repeat(9000) })).status).toBe(413);
  const res = await fetch(f.url + '/api/eval/token', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"secret":',
  });
  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({ error: 'INVALID_REQUEST' });
});

test('scheduled cleanup drains a large fixture in bounded batches',async()=>{
  await f.db.execute(sql`WITH fresh AS (
    INSERT INTO users(kind) SELECT 'evaluation' FROM generate_series(1,2101) RETURNING id
  ) INSERT INTO tokens(user_id,purpose,hash,created_at,expires_at)
    SELECT id,'evaluation',gen_random_uuid()::text,now()-interval '2 days',now()-interval '1 day' FROM fresh`);
  expect(await cleanupRun(f.db,20,0)).toEqual({removed:0,batches:0});
  expect(await cleanupRun(f.db)).toEqual({removed:2000,batches:20});
  expect(await cleanupRun(f.db)).toEqual({removed:101,batches:2});
},60000);

test('cleanup is bounded, removes dependent credentials, and preserves users with carts', async () => {
  const db = f.db;
  // Bulk fixture: 101 expired accounts without history, one expired account with a cart.
  await db.execute(sql`
    WITH accounts AS (
      INSERT INTO users(kind) SELECT 'evaluation' FROM generate_series(1,102) RETURNING id
    ), keep AS (
      INSERT INTO carts(user_id) SELECT id FROM accounts LIMIT 1
    )
    INSERT INTO tokens(user_id, purpose, hash, created_at, expires_at)
    SELECT id, 'evaluation', gen_random_uuid()::text, now() - interval '2 days', now() - interval '1 day'
    FROM accounts`);
  expect((await cleanup(db)).removed).toBe(100);
  expect((await cleanup(db)).removed).toBe(1);
  expect((await cleanup(db)).removed).toBe(0);
  expect(await db.$count(tokens, sql`purpose = 'evaluation' AND expires_at < now()`)).toBe(1);
});
