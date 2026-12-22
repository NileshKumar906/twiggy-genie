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
  const { production, host, port, origin, proxy, databaseUrl, probe, secondsPerMinute } = readConfig(env);
  const db = connect(databaseUrl);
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
  app.get('/healthz', (_req, res) => { res.json({ status: 'ok' }); });
  app.get('/readyz', async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      await db.$client.query(`SELECT carts.version, confirmations.consumed_at, orders.seconds_per_minute, order_items.name
        FROM users, profiles, tokens, restaurants, dishes, carts, cart_items, confirmations, orders, order_items LIMIT 0`);
      res.json({ status: 'ready' });
    } catch (error) {
      logFailure('GET /readyz', error);
      res.status(503).json({ status: 'unavailable' });
    }
  });
  app.use((req, res, next) => {
    if (production && (!req.secure || req.headers['x-forwarded-proto'] !== 'https')) { res.status(403).json({ error: 'HTTPS_REQUIRED' }); return; }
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
