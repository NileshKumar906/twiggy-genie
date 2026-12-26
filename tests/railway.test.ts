import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { request } from 'node:http';
import { rootCertificates } from 'node:tls';
import { expect, test, vi } from 'vitest';
import { createApp } from '../src/app.ts';
import { readConfig, readDatabaseConfig } from '../src/config/env.ts';
import { connect } from '../src/db/client.ts';
import { cleanup, cleanupRun, migrateDatabase, seed } from '../src/db/maintenance.ts';
import { ledger } from '../src/genie/quota.ts';
import { deploymentContract } from '../scripts/deployment-contract.ts';
import { testUrl } from './test-url.ts';

test('Railway jobs require a private URL, verify-full and exactly one CA; no listener config', async () => {
  const env = { RAILWAY_PROJECT_ID: 'test', DATABASE_CA: rootCertificates[0]!,
    DATABASE_URL: 'postgresql://job:test@postgres.railway.internal:5432/railway?sslmode=verify-full' };
  const config = readDatabaseConfig(env);
  const db = connect(config.databaseUrl, config.databaseCa, 1);
  try {
    expect(db.$client.options.ssl).toMatchObject({ ca: config.databaseCa, rejectUnauthorized: true });
    expect(db.$client.options.connectionString).not.toContain('sslmode');
    expect(db.$client.options.max).toBe(1);
  } finally { await db.$client.end(); }
  for (const override of [
    { DATABASE_CA: 'not a CA' }, { DATABASE_CA: undefined }, { DATABASE_CA: env.DATABASE_CA.repeat(2) },
    { NODE_TLS_REJECT_UNAUTHORIZED: '0' }, { DATABASE_URL: testUrl() },
    { DATABASE_URL: env.DATABASE_URL.replace('verify-full', 'require') },
    { DATABASE_URL: env.DATABASE_URL.replace('postgres.railway.internal', 'proxy.example') },
  ]) expect(() => readDatabaseConfig({ ...env, ...override })).toThrow();
});

const authority = 'genie.example';
const headers = { host: authority, 'x-forwarded-host': authority, 'x-forwarded-proto': 'https', 'x-real-ip': '192.0.2.5' };
async function edgeServer(mode: string, trusted?: string, url = testUrl()) {
  const env = { NODE_ENV: 'production', PUBLIC_ORIGIN: 'https://' + authority, DATABASE_URL: url,
    RAILWAY_ENVIRONMENT_ID: 'reviewed', RAILWAY_TRUSTED_ENVIRONMENT_ID: 'reviewed',
    PROBE_HOST: 'healthcheck.railway.app', RAILWAY_EDGE_MODE: mode, TRUSTED_PROXY: trusted };
  const service = createApp(env);
  const server = service.app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP');
  return {
    async close() { server.close(); await service.close(); },
    send(path: string, extra: Record<string, string | string[]> = {}, method = 'GET') {
      return new Promise<number | undefined>((resolve, reject) => {
        const req = request({ hostname: '127.0.0.1', port: address.port, method, path,
          headers: { ...headers, 'content-type': 'application/json', ...extra } }, res => {
          res.resume();
          resolve(res.statusCode);
        });
        req.on('error', reject);
        req.end(method === 'POST' ? '{}' : undefined);
      });
    },
  };
}

test('observation accepts probes only and redacts diagnostics', async () => {
  const server = await edgeServer('observe');
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    expect(await server.send('/healthz', { 'x-twiggy-probe': 'edge', authorization: 'secret',
      'x-real-ip': '192.0.2.123' })).toBe(200);
    expect(log.mock.calls).toHaveLength(1);
    expect(JSON.parse(log.mock.calls[0]![1])).toEqual({ peer: '127.0.0.1', https: true, host: true,
      singleIp: true, spoofSurvived: true, xffPresent: false });
    expect(await server.send('/api/eval/token', {}, 'POST')).toBe(503);
    expect(await server.send('/mcp')).toBe(503);
  } finally { log.mockRestore(); await server.close(); }
});

test('private database roles: readiness gates seed, web orders, restricted cleanup deletes expired accounts', async () => {
  // This cluster is disposable and never accepts an external database URL.
  const admin = connect(testUrl());
  const url = new URL(testUrl());
  url.pathname = '/railway_roles';
  try {
    await admin.$client.query('CREATE DATABASE railway_roles');
    for (const role of ['twiggy_web', 'twiggy_cleanup']) {
      await admin.$client.query("CREATE ROLE " + role + " LOGIN PASSWORD '" + url.password + "'");
    }
  } finally { await admin.$client.end(); }
  const owner = connect(url.href);
  url.username = 'twiggy_web';
  const web = createApp({ NODE_ENV: 'test', DATABASE_URL: url.href });
  const edge = await edgeServer('observe', undefined, url.href);
  url.username = 'twiggy_cleanup';
  const job = connect(url.href, undefined, 1);
  const listener = web.app.listen(0, '127.0.0.1');
  try {
    await once(listener, 'listening');
    const address = listener.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP');
    await migrateDatabase(owner);
    await owner.$client.query(await readFile('scripts/railway-grants.sql', 'utf8'));
    const probe = () => edge.send('/readyz', { host: 'healthcheck.railway.app' });
    expect(await probe()).toBe(503);
    await seed(owner);
    expect(await probe()).toBe(200);
    await deploymentContract('http://127.0.0.1:' + address.port);
    const settle = await ledger(web.db)('fixture', 100);
    await settle(new Response(), { input: 10, output: 5, cached: 0 });
    await web.db.$client.query('SELECT * FROM genie_approvals FOR UPDATE');
    await cleanupRun(job);
    await expect(job.$client.query('SELECT proof_id FROM genie_approvals')).rejects.toMatchObject({ code: '42501' });
    await expect(web.db.$client.query('UPDATE dishes SET price=1 WHERE false')).rejects.toMatchObject({ code: '42501' });
    await expect(job.$client.query('SELECT hash FROM tokens')).rejects.toMatchObject({ code: '42501' });
    expect(await cleanup(job)).toEqual({ removed: 0 });
    await owner.$client.query("UPDATE tokens SET created_at=now()-interval '10 days', expires_at=now()-interval '9 days'");
    expect(await cleanup(job)).toEqual({ removed: 2 });
  } finally {
    listener.close();
    await Promise.all([web.close(), edge.close(), job.$client.end(), owner.$client.end()]);
  }
}, 30000);

test('environment trust requires explicit opt-in, no public TCP, and strict singleton headers', async () => {
  const env = { NODE_ENV:'production', PUBLIC_ORIGIN:'https://' + authority, RAILWAY_EDGE_MODE:'isolated',
    RAILWAY_ENVIRONMENT_ID:'production-id', DATABASE_URL:testUrl() };
  expect(() => readConfig(env)).toThrow();
  expect(() => readConfig({...env, RAILWAY_TRUSTED_ENVIRONMENT_ID:'another'})).toThrow();
  expect(() => readConfig({...env, RAILWAY_TRUSTED_ENVIRONMENT_ID:'production-id', RAILWAY_TCP_PROXY_DOMAIN:'proxy.example'})).toThrow();
  const server = await edgeServer('isolated');
  try {
    expect(await server.send('/mcp')).toBe(401);
    for (const key of ['x-real-ip', 'x-forwarded-host', 'x-forwarded-proto'] as const) {
      expect(await server.send('/mcp', { [key]: [headers[key], headers[key]] })).toBe(403);
    }
    for (const [key,bad] of [['x-real-ip','bad'],['x-real-ip','192.0.2.1,192.0.2.2'],
      ['x-forwarded-host','other'],['x-forwarded-proto','https,http'],['x-forwarded-proto','http']] as const) {
      expect(await server.send('/mcp',{[key]:bad})).toBe(403);
    }
  } finally { await server.close(); }
});

test('strict edge requires a pinned peer, single https, host and real IP; spoofed chains cannot rotate rate limits', async () => {
  for (const proxy of [undefined, '*', '1', '127.0.0.1/8', '127.0.0.1,true']) {
    expect(() => readConfig({ NODE_ENV: 'production', PUBLIC_ORIGIN: 'https://' + authority,
      RAILWAY_EDGE_MODE: 'enforce', TRUSTED_PROXY: proxy, DATABASE_URL: testUrl() })).toThrow();
  }
  const untrusted = await edgeServer('enforce', '192.0.2.2');
  try { expect(await untrusted.send('/mcp')).toBe(403); } finally { await untrusted.close(); }
  const trusted = await edgeServer('enforce', '192.0.2.2,127.0.0.1');
  try {
    expect(await trusted.send('/mcp')).toBe(401);
    expect(await trusted.send('/mcp', { 'x-real-ip': '1.2.3.4, 5.6.7.8' })).toBe(403);
    expect(await trusted.send('/mcp', { 'x-forwarded-host': 'bad.example' })).toBe(403);
    expect(await trusted.send('/mcp', { 'x-forwarded-proto': 'https, http' })).toBe(403);
    const signup = (i: number, ip = headers['x-real-ip']) => trusted.send('/api/auth/signup', {
      origin: 'https://' + authority, 'x-forwarded-for': '192.0.2.' + i, forwarded: 'for=192.0.2.' + i,
      'x-real-ip': ip }, 'POST');
    for (let i = 1; i <= 10; i++) expect(await signup(i)).toBe(400);
    expect(await signup(11)).toBe(429);
    expect(await signup(12, '192.0.2.90')).toBe(400);
  } finally { await trusted.close(); }
});
