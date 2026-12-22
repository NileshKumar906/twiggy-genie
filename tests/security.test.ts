import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createMcpHandler, MissingRequiredClientCapabilityError, ProtocolError, ProtocolErrorCode, UrlElicitationRequiredError } from '@modelcontextprotocol/server';
import { expect, test, vi } from 'vitest';
import { z } from 'zod';
import { createApp } from '../src/app.ts';
import { readConfig } from '../src/config/env.ts';
import { users } from '../src/db/schema.ts';
import { DomainError } from '../src/domain/errors.ts';
import { toolServer } from '../src/mcp/safely.ts';
import { testUrl, useServer } from './fixture.ts';

const f = useServer();
test.each([['/auth/login', 20], ['/auth/signup', 10], ['/eval/token', 240]] as const)(
  '%s rate limits attempts before expensive work', async (path, count) => {
    // Fixture has already minted one evaluation token.
    const invalid = [{ email: 'no-at' }, { password: 'short' }, { password: 'x'.repeat(129) }, { userId: randomUUID() }];
    for (let i = path === '/eval/token' ? 1 : 0; i < count; i++) {
      const body = path.startsWith('/auth/') && invalid[i]
        ? { email: randomUUID() + '@example.com', password: randomUUID(), ...invalid[i] } : {};
      expect((await f.api(path, 'POST', body)).status).toBe(400);
    }
    const denied = await f.api(path, 'POST', {}, '', { 'x-forwarded-for': '203.0.113.1' });
    expect(denied.status).toBe(429);
    expect(denied.headers.has('retry-after')).toBe(true);
  }, 15000);

async function withServer(env: NodeJS.ProcessEnv, check: (url: string) => Promise<void>) {
  const service = createApp(env);
  const server = service.app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP');
    await check('http://127.0.0.1:' + address.port);
  } finally {
    server.close();
    await once(server, 'close');
    await service.close();
  }
}

test('readiness checks DB while liveness does not; no database errors or old bearer bypass', async () => {
  expect((await fetch(f.url + '/readyz')).status).toBe(200);
  const dead = new URL(testUrl());
  dead.port = '1';
  const old = 'x'.repeat(43);
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  await withServer({ NODE_ENV: 'development', DATABASE_URL: dead.href, MCP_DEV_TOKEN: old }, async url => {
    expect((await fetch(url + '/healthz')).status).toBe(200);
    const res = await fetch(url + '/readyz');
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: 'unavailable' });
    const failed = await fetch(url + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + old } });
    expect(failed.status).toBe(503);
    expect(await failed.json()).toEqual({ error: 'SERVICE_UNAVAILABLE' });
  });
  const lines = log.mock.calls.map(call => JSON.parse(String(call[0])));
  log.mockRestore();
  expect(lines).toEqual(['GET /readyz', 'POST /mcp'].map(where => (
    { event: 'failure', where, type: expect.any(String), code: 'ECONNREFUSED' })));
  expect((await f.mcp(old)).status).toBe(401);
});

test('tool failures reach neither the client nor the log with SQL or parameters', async () => {
  const secret = 'sensitive-parameter';
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const handler = createMcpHandler(() => toolServer({ name: 'test', version: '1' }, register => {
    const inputSchema = z.strictObject({});
    register('broken', { inputSchema }, async () => {
      // A real PostgreSQL error: this is not a UUID.
      await f.db.insert(users).values({ id: secret, kind: 'evaluation' });
      return { content: [] };
    });
    register('refused', { inputSchema }, async () => { throw new DomainError('CART_EMPTY'); });
    register('protocol', { inputSchema }, async () => { throw new ProtocolError(ProtocolErrorCode.InternalError, secret); });
    register('capability', { inputSchema }, async () => {
      throw new MissingRequiredClientCapabilityError({ requiredCapabilities: { sampling: {} } }, secret);
    });
    register('url', { inputSchema }, async () => { throw new UrlElicitationRequiredError([], secret); });
  }), { legacy: 'stateless' });
  const call = async (name: string) => {
    const res = await handler.fetch(new Request('http://localhost/mcp', {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-11-25' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } }),
    }));
    const event = (await res.text()).split('\n').find(line => line.startsWith('data:'));
    const rpc = JSON.parse(event?.slice(5) ?? '');
    expect(JSON.stringify(rpc)).not.toContain(secret);
    return rpc.result ?? rpc.error;
  };
  const broken = await call('broken'), refused = await call('refused');
  expect(await call('protocol')).toEqual(broken);
  expect(await call('capability')).toMatchObject({ isError: true });
  const modern = await handler.fetch(new Request('http://localhost/mcp', {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/call', 'mcp-name': 'capability' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'capability', arguments: {},
      _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {},
        'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' } } } }),
  }));
  const rpc = await modern.json();
  expect(rpc.error).toMatchObject({ code: ProtocolErrorCode.MissingRequiredClientCapability });
  expect(JSON.stringify(rpc)).not.toContain(secret);
  expect(await call('url')).toMatchObject({ code: ProtocolErrorCode.UrlElicitationRequired });
  const lines = log.mock.calls.map(args => String(args[0]));
  log.mockRestore();
  await handler.close();
  expect(broken).toMatchObject({ isError: true, structuredContent: { code: 'INTERNAL_ERROR' } });
  expect(refused).toMatchObject({ isError: true, structuredContent: { code: 'CART_EMPTY' } });
  expect(lines).toHaveLength(2);
  expect(JSON.parse(lines[0]!)).toEqual({ event: 'failure', where: 'tool broken', type: 'DrizzleQueryError', code: '22P02' });
  expect(lines[0]).not.toContain(secret);
});

test('startup names the invalid variables without printing their values', () => {
  const start = (env: NodeJS.ProcessEnv) => spawnSync(process.execPath, ['--experimental-strip-types', 'src/server.ts'],
    { env: { SystemRoot: process.env.SystemRoot, ...env }, encoding: 'utf8', timeout: 10000 });
  const port = start({ NODE_ENV: 'development', DATABASE_URL: testUrl(), PORT: 'private-value' });
  expect(port.status).toBe(1);
  expect(port.stderr).toContain('Invalid configuration: PORT');
  expect(port.stderr).not.toContain('private-value');
  const proxy = start({ NODE_ENV: 'production', DATABASE_URL: testUrl(), PUBLIC_ORIGIN: 'https://private.example' });
  expect(proxy.status).toBe(1);
  expect(proxy.stderr).toContain('TRUSTED_PROXY');
  expect(proxy.stderr).not.toMatch(/private\.example|twiggy_test/);
}, 15000);

test('production requires HTTPS origin, explicit proxy, safe DB URL and valid port', () => {
  const env = { NODE_ENV: 'production', DATABASE_URL: testUrl(), TRUSTED_PROXY: '127.0.0.1',
    PUBLIC_ORIGIN: 'https://genie.example', HOST: '0.0.0.0' };
  expect(readConfig(env).production).toBe(true);
  for (const override of [
    { PORT: '0' }, { PORT: '65536' }, { TRUSTED_PROXY: 'true' }, { TRUSTED_PROXY: undefined },
    { PUBLIC_ORIGIN: 'https://genie.example/path' }, { PUBLIC_ORIGIN: 'http://genie.example' },
    { DATABASE_URL: 'not-a-url' }, { DATABASE_URL: testUrl().replace('127.0.0.1', 'db.example') },
    { DATABASE_URL: testUrl() + '?host=db.example' },
  ]) expect(() => readConfig({ ...env, ...override })).toThrow();
});

test('HTTPS proxy issues Secure host-only cookie; untrusted forwarding is rejected', async () => {
  const base = { NODE_ENV: 'production', DATABASE_URL: testUrl(), PUBLIC_ORIGIN: 'https://127.0.0.1' };
  // Set Host explicitly: fetch normally replaces it with the test socket address.
  const { request } = await import('node:http');
  for (const trusted of [true, false]) {
    await withServer({ ...base, TRUSTED_PROXY: trusted ? '127.0.0.1' : '192.0.2.1' }, async url => {
      const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
        const req = request(url + '/api/auth/signup', { method: 'POST', headers: {
          host: '127.0.0.1', origin: base.PUBLIC_ORIGIN, 'content-type': 'application/json', 'x-forwarded-proto': 'https',
        } }, resolve);
        req.on('error', reject);
        req.end(JSON.stringify({ email: randomUUID() + '@example.com', password: randomUUID() }));
      });
      response.resume();
      expect(response.statusCode).toBe(trusted ? 201 : 403);
      if (trusted) {
        const cookie = response.headers['set-cookie']?.[0] ?? '';
        expect(cookie.startsWith('__Host-twiggy=') && cookie.includes('; Secure') && !cookie.includes('Domain=')).toBe(true);
      }
    });
  }
});

test('production internal probe authority is exact and never trusted for app routes or browser requests', async () => {
  const env = { NODE_ENV: 'production', DATABASE_URL: testUrl(), PUBLIC_ORIGIN: 'https://genie.example',
    TRUSTED_PROXY: '127.0.0.1', PROBE_HOST: 'service.internal:3000' };
  for (const override of [{ PROBE_HOST: '*' }, { PROBE_HOST: 'service.internal:99999' },
    { SIM_SECONDS_PER_MINUTE: '0' }, { SIM_SECONDS_PER_MINUTE: '61' }]) {
    expect(() => readConfig({ ...env, ...override })).toThrow();
  }
  const { request } = await import('node:http');
  await withServer(env, async url => {
    const get = (path: string, headers: Record<string, string> = {}) => new Promise((resolve, reject) => {
      const req = request(url + path, { headers: { host: env.PROBE_HOST, ...headers } }, res => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on('error', reject);
      req.end();
    });
    expect(await get('/healthz')).toBe(200);
    expect(await get('/readyz')).toBe(200);
    expect(await get('/readyz', { host: 'service.internal:3001' })).toBe(403);
    expect(await get('/healthz', { origin: env.PUBLIC_ORIGIN })).toBe(403);
    expect(await get('/api/cart', { 'x-forwarded-proto': 'https' })).toBe(403);
    expect(await get('/mcp', { 'x-forwarded-proto': 'https' })).toBe(403);
    expect(await get('/api/cart', { host: 'genie.example', 'x-forwarded-proto': 'https, http' })).toBe(403);
    expect(await get('/api/cart', { host: 'genie.example', 'x-forwarded-proto': 'https',
      'x-forwarded-host': 'spoof.example' })).toBe(403);
  });
});
