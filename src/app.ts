import { isIP } from 'node:net';
import { hostHeaderValidation } from '@modelcontextprotocol/express';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler } from '@modelcontextprotocol/server';
import express, { type ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import { apiRoutes } from './auth/routes.ts';
import { authenticate } from './auth/tokens.ts';
import { readConfig } from './config/env.ts';
import { connect } from './db/client.ts';
import { DomainError, errorBody } from './domain/errors.ts';
import { logFailure } from './log.ts';
import { buildServer } from './mcp/server.ts';

export function createApp(env: NodeJS.ProcessEnv) {
  const { production, host, port, origin, proxy, databaseUrl, databaseCa, probe, secondsPerMinute, edge } = readConfig(env);
  const db = connect(databaseUrl, databaseCa);
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', proxy ?? false);
  app.use(hostHeaderValidation(origin ? [origin.hostname, ...(probe ? [probe.hostname] : [])] : ['127.0.0.1', 'localhost']));
  app.use((req, res, next) => {
    const suffix = req.socket.localPort === 80 ? '' : ':' + req.socket.localPort;
    const authority = req.headers.host;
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
      await db.$client.query(`SELECT carts.version, confirmations.consumed_at, orders.seconds_per_minute, order_items.name
        FROM users, profiles, tokens, restaurants, dishes, carts, cart_items, confirmations, orders, order_items LIMIT 0`);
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
    if (production && (!req.secure || req.headers['x-forwarded-proto'] !== 'https')) { res.status(403).json({ error: 'HTTPS_REQUIRED' }); return; }
    if (edge === 'enforce') {
      // req.secure above requires the socket peer to match the explicit proxy list.
      const ip = req.get('X-Real-IP') ?? '';
      if (req.get('X-Forwarded-Host') !== origin?.host || !isIP(ip) || ip.includes('%')) {
        res.status(403).json({ error: 'FORBIDDEN' }); return;
      }
      // Never derive rate-limit identity from a client-supplied chain.
      req.headers['x-forwarded-for'] = ip;
      delete req.headers.forwarded;
    }
    next();
  });
  app.use('/api', apiRoutes(db, production, secondsPerMinute));

  const onerror = (error: Error) => logFailure('mcp', error);
  const mcp = createMcpHandler(ctx => buildServer(ctx, db, secondsPerMinute), { legacy: 'stateless', onerror });
  const handle = toNodeHandler(mcp, { maxRequestBodySize: 64 * 1024, onerror });
  app.all('/mcp', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const raw = /^Bearer +([\w-]{43})$/i.exec(req.headers.authorization ?? '')?.[1];
    const identity = await authenticate(db, raw, 'bearer');
    if (!identity || !raw) {
      res.set('WWW-Authenticate', 'Bearer realm="twiggy-genie"');
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    // The official adapter forwards req.auth to the per-request factory.
    await handle(Object.assign(req, { auth: {
      token: raw, clientId: identity.userId, scopes: ['mcp'], extra: { identity },
    } }), res);
  });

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
  return { app, db, host, port, close: async () => {
    try { await mcp.close(); } finally { await db.$client.end(); }
  } };
}
