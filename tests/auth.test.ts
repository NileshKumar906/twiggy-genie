import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { expect, test } from 'vitest';
import { authenticate, digest } from '../src/auth/tokens.ts';
import { tokens, users } from '../src/db/schema.ts';
import { useServer } from './fixture.ts';

const f = useServer();
const credentials = () => ({ email: randomUUID() + '@example.com', password: randomUUID() });
const profile = {
  address: '12 Example Road', city: ' bangalore ', lat: 12.91, lng: 77.5,
  diet: 'eggetarian', allergens: ['Nuts', 'milk', 'Sesame'], defaultBudget: 500,
};
function cookie(res: Response) {
  const value = res.headers.get('set-cookie')?.split(';')[0];
  if (!value) throw new Error('Expected session cookie');
  return value;
}
async function signup() {
  const res = await f.api('/auth/signup', 'POST', credentials());
  expect(res.status).toBe(201);
  return cookie(res);
}
async function expire(token: string) {
  await f.db.update(tokens).set({
    createdAt: sql`now() - interval '2 days'`, expiresAt: sql`now() - interval '1 day'`,
  }).where(eq(tokens.hash, digest(token)));
}

test('ordinary account: normalization, Argon2id, duplicate email, login, me and logout', async () => {
  const input = credentials();
  const res = await f.api('/auth/signup', 'POST', { ...input, email: ' ' + input.email.toUpperCase() + ' ' });
  const result = await res.json();
  expect(res.status).toBe(201);
  expect(result).toEqual({ email: input.email, id: expect.any(String) });
  const set = res.headers.get('set-cookie') ?? '';
  expect(set.includes('HttpOnly') && set.includes('SameSite=Strict')).toBe(true);
  const [user] = await f.db.select().from(users).where(eq(users.id, result.id));
  expect(user?.passwordHash?.startsWith('$argon2id$')).toBe(true);
  expect((await f.api('/auth/signup', 'POST', input)).status).toBe(409);
  const bad = await f.api('/auth/login', 'POST', { ...input, password: randomUUID() });
  expect(bad.status).toBe(401);
  expect(await bad.json()).toEqual({ error: 'INVALID_CREDENTIALS' });
  const login = await f.api('/auth/login', 'POST', input);
  expect(await login.json()).toEqual(result);
  const session = cookie(login);
  expect(session !== cookie(res)).toBe(true);
  expect(await (await f.api('/auth/me', 'GET', undefined, session)).json()).toEqual(result);
  expect((await f.api('/auth/logout', 'POST', {}, session)).status).toBe(204);
  expect((await f.api('/auth/me', 'GET', undefined, session)).status).toBe(401);
  expect((await f.api('/auth/me', 'GET', undefined, cookie(res))).status).toBe(200);
});

test('invalid cookies, session expiry and credential purpose separation', async () => {
  const session = await signup();
  const raw = session.slice(session.indexOf('=') + 1);
  expect((await f.mcp(raw)).status).toBe(401);
  const issued = await (await f.api('/mcp/tokens', 'POST', {}, session)).json();
  for (const value of ['broken', issued.token, f.authorization.slice(7)]) {
    expect((await f.api('/auth/me', 'GET', undefined, 'twiggy=' + value)).status).toBe(401);
  }
  const [record] = await f.db.select().from(tokens).where(eq(tokens.hash, digest(raw)));
  expect(record?.hash === digest(raw) && record.hash !== raw).toBe(true);
  await expire(raw);
  expect((await f.api('/profile', 'GET', undefined, session)).status).toBe(401);
});

test('CSRF rejects missing and foreign origins, including login and logout', async () => {
  const session = await signup();
  for (const path of ['/auth/login', '/auth/logout', '/mcp/tokens', '/profile']) {
    for (const headers of [{ cookie: session }, { cookie: session, origin: 'https://attacker.invalid' }]) {
      const res = await fetch(f.url + '/api' + path, { method: path === '/profile' ? 'PUT' : 'POST', headers });
      expect(res.status).toBe(403);
    }
  }
  expect((await f.api('/auth/me', 'GET', undefined, session)).status).toBe(200);
});

test('MCP credentials are opaque, expiring, owner-revocable and valid immediately', async () => {
  const a = await signup(), b = await signup();
  const issue = async () => (await f.api('/mcp/tokens', 'POST', {}, a)).json();
  const first = await issue();
  const acting = await authenticate(f.db, first.token, 'bearer');
  const account = await (await f.api('/auth/me', 'GET', undefined, a)).json();
  expect(acting?.userId).toBe(account.id);
  const path = '/mcp/tokens/' + first.id;
  expect((await f.api(path, 'DELETE', undefined, b)).status).toBe(404);
  expect((await f.mcp(first.token)).status).toBe(200);
  expect((await f.api(path, 'DELETE', undefined, a)).status).toBe(204);
  expect((await f.mcp(first.token)).status).toBe(401);
  const second = await issue();
  await expire(second.token);
  expect((await f.mcp(second.token)).status).toBe(401);
  expect((await f.api('/mcp/tokens', 'POST', { userId: account.id }, b)).status).toBe(400);
});

test('profiles are owner-only; normalized no-op and concurrent changes version correctly', async () => {
  const a = await signup(), b = await signup();
  const put = (input: unknown, session = a) => f.api('/profile', 'PUT', input, session);
  const first = await (await put(profile)).json();
  expect(first).toMatchObject({
    city: 'Bengaluru', version: 1, allergens: ['dairy', 'peanut', 'tree_nut'], unsupportedAllergens: ['sesame'],
  });
  const same = await put({ ...profile, city: 'Bengaluru', allergens: ['dairy', 'nuts', 'sesame', 'milk'] });
  expect(await same.json()).toEqual(first);
  expect((await f.api('/profile?userId=' + first.userId, 'GET', undefined, b)).status).toBe(404);
  expect((await put({ ...profile, userId: first.userId }, b)).status).toBe(400);
  const other = await (await put({ ...profile, diet: 'veg' }, b)).json();
  expect(other.userId).not.toBe(first.userId);
  const updates = await Promise.all([300, 400].map(defaultBudget => put({ ...profile, defaultBudget })));
  expect((await Promise.all(updates.map(async r => (await r.json()).version))).sort()).toEqual([2, 3]);
  expect(await (await f.api('/profile', 'GET', undefined, b)).json()).toEqual(other);
  for (const change of [{ lat: 91 }, { lng: -181 }, { city: 'Paris' }, { diet: 'egg' },
    { defaultBudget: 0 }, { defaultBudget: 1.2 }, { allergens: [''] }, { address: ' ' }]) {
    expect((await put({ ...profile, ...change })).status).toBe(400);
  }
});
