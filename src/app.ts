import { isIP } from 'node:net';
import { hostHeaderValidation } from '@modelcontextprotocol/express';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler } from '@modelcontextprotocol/server';
import express, { type ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import { apiRoutes } from './auth/routes.ts';
import { authenticate, delegateTurn } from './auth/tokens.ts';
import type { Provider } from './genie/provider.ts';
import { webProvider } from './genie/settings.ts';
import { genieRoutes } from './genie/routes.ts';
import type { Metrics } from './genie/contracts.ts';
import { readConfig } from './config/env.ts';
import { connect } from './db/client.ts';
import { DomainError, errorBody } from './domain/errors.ts';
import { logFailure } from './log.ts';
import { buildServer, ToolWork } from './mcp/server.ts';

export function createApp(env: NodeJS.ProcessEnv, provider?: Provider | ((userId: string) => Provider | undefined),
  record?: (metrics: Metrics) => void) {
  const { production, host, port, origin, proxy, databaseUrl, databaseCa, probe, secondsPerMinute, edge } = readConfig(env);
  const db = connect(databaseUrl, databaseCa);
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', proxy ?? false);
  app.use(hostHeaderValidation(origin ? [origin.hostname, ...(probe ? [probe.hostname] : [])] : ['127.0.0.1', 'localhost']));
  app.use((req, res, next) => {
    const suffix = req.socket.localPort === 80 ? '' : ':' + req.socket.localPort;
    const authority = req.headers.host;
    if (req.headersDistinct.host?.length !== 1) { res.sendStatus(403); return; }
    const isProbe = probe && authority === probe.host && req.method === 'GET'
      && ['/healthz', '/readyz'].includes(req.path) && req.headers.origin === undefined;
    if (isProbe) { next(); return; }
    const validHost = origin ? authority === origin.host
      : authority === '127.0.0.1' + suffix || authority === 'localhost' + suffix;
    const expectedOrigin = origin?.origin ?? 'http://' + authority;
    if (!validHost || (req.headers['x-forwarded-host'] !== undefined && req.headers['x-forwarded-host'] !== authority)
      || (req.headers.origin !== undefined && req.headers.origin !== expectedOrigin)) {
      res.status(403).json({ error: 'FORBIDDEN' });
      return;
    }
    next();
  });
  app.get('/healthz', (req, res) => {
    if (edge === 'observe' && req.headers.host === origin?.host && req.get('X-Twiggy-Probe') === 'edge') {
      const realIp = req.get('X-Real-IP') ?? '';
      // Never log client headers, the real client IP, request URL or credentials.
      console.log('Ingress probe', JSON.stringify({ peer: req.socket.remoteAddress,
        https: req.get('X-Forwarded-Proto') === 'https', host: req.get('X-Forwarded-Host') === origin?.host,
        singleIp: !!isIP(realIp), spoofSurvived: realIp.includes('192.0.2.123'),
        xffPresent: !!req.get('X-Forwarded-For') }));
    }
    res.set('Cache-Control', 'no-store').json({ status: 'ok' });
  });
  app.get('/readyz', async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      await db.$client.query(`SELECT tokens.parent_session_id, carts.version, confirmations.consumed_at, orders.seconds_per_minute,
          order_items.name, genie_approvals.second_id, groq_reservations.tokens
        FROM users, profiles, tokens, restaurants, dishes, carts, cart_items, confirmations, orders, order_items,
          genie_approvals, groq_reservations LIMIT 0`);
      if (edge) {
        const result = await db.$client.query('SELECT (SELECT count(*) FROM restaurants) = 120 AND (SELECT count(*) FROM dishes) = 3000 AS seeded');
        if (!result.rows[0]?.seeded) { res.status(503).json({ status: 'unavailable' }); return; }
      }
      res.json({ status: 'ready' });
    } catch (error) {
      logFailure('GET /readyz', error);
      res.status(503).json({ status: 'unavailable' });
    }
  });
  app.use((req, res, next) => {
    if (edge === 'observe') { res.status(503).json({ error: 'INGRESS_NOT_ENABLED' }); return; }
    if (production && ((!req.secure && edge !== 'isolated') || req.headers['x-forwarded-proto'] !== 'https')) { res.status(403).json({ error: 'HTTPS_REQUIRED' }); return; }
    if (edge === 'enforce' || edge === 'isolated') {
      // In isolated mode all environment peers are trusted for forwarding metadata ONLY.
      // Neither the address nor the headers authenticate an account.
      const ip = req.get('X-Real-IP') ?? '';
      if (['x-real-ip','x-forwarded-proto','x-forwarded-host'].some(h => req.headersDistinct[h]?.length !== 1)
        || req.get('X-Forwarded-Host') !== origin?.host || !isIP(ip) || ip.includes('%')) {
        res.status(403).json({ error: 'FORBIDDEN' }); return;
      }
      // Never derive rate-limit identity from a client-supplied chain.
      res.locals.edgeIp = ip;
      delete req.headers['x-forwarded-for'];
      delete req.headers.forwarded;
    }
    next();
  });
  // Bound waiters ahead of the eight-connection pool; reserve headroom for existing sessions.
  let active = 0, issuing = 0;
  type Handler = (req: express.Request, res: express.Response) => Promise<void>;
  const admit = (evaluation: boolean) => (run: Handler): express.RequestHandler => async (req, res) => {
    if (res.destroyed) return;
    if (active >= 64 || (evaluation && issuing >= 48)) {
      res.set({ 'Retry-After': '2', 'Cache-Control': 'no-store' }).status(503).json({ error: 'BUSY' });
      return;
    }
    active++;
    if (evaluation) issuing++;
    const release = () => {
      active--;
      if (evaluation) issuing--;
    };
    // Socket close does not cancel queued SQL. Hold until both handler and response are done.
    try { await run(req, res); }
    finally {
      if (res.closed) release();
      else res.once('close', release);
    }
  };
  // Only the isolated evaluation harness may supply an account-scoped test selector.
  if (typeof provider === 'function' && env.NODE_ENV !== 'test') throw new Error('Test selector only');
  const select = typeof provider === 'function' ? provider : provider ? () => provider : webProvider(env, db);
  const genie = genieRoutes(select, origin, identity => delegateTurn(db, identity), record);
  app.use('/api', apiRoutes(db, production, secondsPerMinute, admit(true), genie, origin));

  const onerror = (error: Error) => logFailure('mcp', error);
  const mcp = createMcpHandler(ctx => buildServer(ctx, db, secondsPerMinute), { legacy: 'stateless', onerror });
  const handle = toNodeHandler(mcp, { maxRequestBodySize: 64 * 1024, onerror });
  app.all('/mcp', admit(false)(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const raw = /^Bearer +([\w-]{43})$/i.exec(req.headers.authorization ?? '')?.[1];
    const identity = await authenticate(db, raw, 'bearer');
    if (!identity || !raw) {
      res.set('WWW-Authenticate', 'Bearer realm="twiggy-genie"');
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    // The official adapter forwards req.auth to the per-request factory.
    if (res.destroyed) return;
    const work = new ToolWork();
    try {
      await handle(Object.assign(req, { auth: {
        token: raw, clientId: identity.userId, scopes: ['mcp'], extra: { identity, work, parent: identity.parentSessionId },
      } }), res);
    } finally {
      await work.finish();
    }
  }));

  // Only the built client is public. Never use an SPA catch-all over API/MCP paths.
  app.get('/', (_req, res) => {
    res.set({ 'Content-Security-Policy': "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.sendFile('index.html', { root: 'dist/web' });
  });
  app.use('/assets', express.static('dist/web/assets', { index: false, redirect: false, dotfiles: 'deny',
    setHeaders: res => res.setHeader('X-Content-Type-Options', 'nosniff') }));
  app.use((_req, res) => { res.status(404).json({ error: 'NOT_FOUND' }); });
  const onError: ErrorRequestHandler = (error: unknown, req, res, _next) => {
    if (res.headersSent) { res.destroy(); return; }
    if (error instanceof DomainError) { res.status(error.status).json(errorBody(error)); return; }
    const status = error && typeof error === 'object' && 'status' in error ? error.status : null;
    if (error instanceof ZodError || status === 400 || status === 413 || status === 415) {
      res.status(status === 413 || status === 415 ? status : 400).json({ error: 'INVALID_REQUEST' });
    } else {
      // Never serialize SQL errors, parameters, input bodies or request credentials.
      // Log the route pattern, not the URL.
      logFailure(req.method + ' ' + String(req.route?.path ?? 'unmatched'), error);
      res.status(503).json({ error: 'SERVICE_UNAVAILABLE' });
    }
  };
  app.use(onError);
  return { app, db, host, port, stopGenie: genie.shutdown, close: async () => {
    genie.shutdown();
    try { await mcp.close(); } finally { await db.$client.end(); }
  } };
}
