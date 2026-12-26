import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { argon2id, hash, verify } from 'argon2';
import { parseCookie } from 'cookie';
import { and, eq, isNull, sql } from 'drizzle-orm';
import express, { type RequestHandler } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { commerceRoutes } from '../commerce.ts';
import { lockUser, revokePreviews } from '../domain/context.ts';
import type { Db } from '../db/client.ts';
import { users, profiles, tokens } from '../db/schema.ts';
import { evaluationInput, profileInput } from '../domain/profile.ts';
import { authenticate, issue, sessionMs, type Identity } from './tokens.ts';
import type { genieRoutes } from '../genie/routes.ts';
import { orderRoute } from '../genie/checkout.ts';

const credentials = z.strictObject({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  password: z.string().min(12).max(128),
});
const hashOptions = { type: argon2id, memoryCost: 32768, timeCost: 3, parallelism: 1 } as const;
// Verify an equally expensive hash even when there is no matching ordinary account.
const dummy = hash(randomBytes(32), hashOptions);
const limit = (count: number) => rateLimit({
  keyGenerator: (req, res) => ipKeyGenerator(res.locals.edgeIp ?? req.ip ?? 'unknown'),
  windowMs: 60000, limit: count, standardHeaders: 'draft-8', legacyHeaders: false,
  message: { error: 'RATE_LIMITED' },
  validate: { xForwardedForHeader: false, forwardedHeader: false },
});

export function apiRoutes(db: Db, production: boolean, secondsPerMinute: number,
  admitEvaluation: (run: (req: express.Request, res: express.Response) => Promise<void>) => RequestHandler,
  genie: ReturnType<typeof genieRoutes>, origin?: URL) {
  const api = express.Router();
  const cookieName = production ? '__Host-twiggy' : 'twiggy';
  const cookie = { path: '/', httpOnly: true, sameSite: 'strict', secure: production } as const;
  const json = express.json({ limit: '8kb', inflate: false });
  api.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  api.post('/eval/token', limit(240), json, admitEvaluation(async (req, res) => {
    const input = evaluationInput.parse(req.body);
    const token = await db.transaction(async tx => {
      const [user] = await tx.insert(users).values({ kind: 'evaluation' }).returning({ id: users.id });
      if (!user) throw new Error('Account creation failed');
      await tx.insert(profiles).values({ ...input, userId: user.id });
      return (await issue(tx, user.id, 'evaluation')).token;
    });
    res.json({ token });
  }));

  // app.ts already validated any supplied Origin. Require it on all web mutations,
  // including login/signup (login CSRF). No credentialed cross-origin access.
  api.use((req, res, next) => {
    if (!['GET', 'HEAD'].includes(req.method) && !req.headers.origin) {
      res.status(403).json({ error: 'ORIGIN_REQUIRED' });
      return;
    }
    next();
  });

  const setSession = (signup: boolean): RequestHandler => async (req, res) => {
    const { email, password } = credentials.parse(req.body);
    let userId: string;
    let session: Awaited<ReturnType<typeof issue>>;
    if (signup) {
      const passwordHash = await hash(password, hashOptions);
      const created = await db.transaction(async tx => {
        const [account] = await tx.insert(users).values({ kind: 'ordinary', email, passwordHash })
          .onConflictDoNothing({ target: users.email }).returning({ id: users.id });
        if (account) return { id: account.id, session: await issue(tx, account.id, 'session') };
        return undefined;
      });
      if (!created) { res.status(409).json({ error: 'EMAIL_UNAVAILABLE' }); return; }
      userId = created.id;
      session = created.session;
    } else {
      const [account] = await db.select({ id: users.id, passwordHash: users.passwordHash }).from(users)
        .where(and(eq(users.kind, 'ordinary'), eq(users.email, email)));
      const valid = await verify(account?.passwordHash ?? await dummy, password);
      if (!valid || !account?.passwordHash) { res.status(401).json({ error: 'INVALID_CREDENTIALS' }); return; }
      userId = account.id;
      session = await issue(db, userId, 'session');
    }
    res.cookie(cookieName, session.token, { ...cookie, maxAge: sessionMs });
    res.status(signup ? 201 : 200).json({ id: userId, email });
  };
  api.post('/auth/signup', limit(10), json, setSession(true));
  api.post('/auth/login', limit(20), json, setSession(false));

  function web(handler: (identity: Identity, req: express.Request, res: express.Response) => Promise<void>): RequestHandler {
    return async (req, res) => {
      const raw = parseCookie(req.headers.cookie ?? '')[cookieName];
      const identity = await authenticate(db, raw, 'session');
      if (!identity) { res.status(401).json({ error: 'UNAUTHORIZED' }); return; }
      await handler(identity, req, res);
    };
  }

  api.get('/auth/me', web(async (identity, _req, res) => {
    res.json({ id: identity.userId, email: identity.email });
  }));
  const turnLimit = limit(30);
  api.post('/genie', turnLimit, json, web(genie.handle));
  api.post('/genie/stream', turnLimit, json, web(genie.stream));
  api.post('/genie/orders', limit(45), json, web(orderRoute(db, origin)));
  api.post('/auth/logout', web(async (identity, _req, res) => {
    await db.update(tokens).set({ revokedAt: sql`now()` }).where(eq(tokens.id, identity.tokenId));
    genie.forget(identity);
    res.clearCookie(cookieName, cookie).sendStatus(204);
  }));
  api.post('/mcp/tokens', limit(30), json, web(async ({ userId }, req, res) => {
    z.strictObject({}).parse(req.body ?? {});
    res.status(201).json(await issue(db, userId, 'mcp'));
  }));
  api.delete('/mcp/tokens/:id', web(async ({ userId }, req, res) => {
    const id = z.uuid().parse(req.params.id);
    const [revoked] = await db.update(tokens).set({ revokedAt: sql`now()` }).where(and(
      eq(tokens.id, id), eq(tokens.userId, userId), eq(tokens.purpose, 'mcp'), isNull(tokens.revokedAt),
    )).returning({ id: tokens.id });
    if (!revoked) { res.status(404).json({ error: 'NOT_FOUND' }); return; }
    res.sendStatus(204);
  }));

  api.get('/profile', web(async ({ userId }, _req, res) => {
    const [profile] = await db.select().from(profiles).where(eq(profiles.userId, userId));
    if (!profile) { res.status(404).json({ error: 'PROFILE_NOT_SET' }); return; }
    res.json(profile);
  }));
  api.put('/profile', json, web(async ({ userId }, req, res) => {
    const input = profileInput.parse(req.body);
    const profile = await db.transaction(async tx => {
      await lockUser(tx, userId);
      const where = eq(profiles.userId, userId);
      const [current] = await tx.select().from(profiles).where(where);
      if (!current) return (await tx.insert(profiles).values({ userId, ...input }).returning())[0];
      if (isDeepStrictEqual(current, { ...current, ...input })) return current;
      await revokePreviews(tx, userId);
      return (await tx.update(profiles).set({
        ...input, version: current.version + 1, updatedAt: sql`clock_timestamp()`,
      }).where(where).returning())[0];
    });
    res.json(profile);
  }));
  commerceRoutes(api, db, web, json, secondsPerMinute);
  return api;
}
