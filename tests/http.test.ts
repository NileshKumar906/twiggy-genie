import { request } from 'node:http';
import { expect, test } from 'vitest';
import { createApp } from '../src/app.ts';
import { useServer } from './fixture.ts';

const fixture = useServer();
const version = '2026-07-28';
const meta = {
  'io.modelcontextprotocol/protocolVersion': version,
  'io.modelcontextprotocol/clientCapabilities': {},
  'io.modelcontextprotocol/clientInfo': { name: 'raw-http', version: '1' },
};
const headers = { 'MCP-Protocol-Version': version, 'Mcp-Method': 'tools/list' };
const list = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: meta } };

function post(body: string, extra: Record<string, string> = {}) {
  return fetch(fixture.url + '/mcp', {
    method: 'POST',
    headers: {
      authorization: fixture.authorization,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...extra,
    },
    body,
  });
}

test('health is public; empty evaluation requests fail validation', async () => {
  const res = await fetch(fixture.url + '/healthz');
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ status: 'ok' });
  expect((await fetch(fixture.url + '/api/eval/token', { method: 'POST' })).status).toBe(400);
});

test('unauthorized requests are challenged before reading even malformed JSON', async () => {
  for (const authorization of [undefined, 'Basic invalid', 'Bearer ' + 'x'.repeat(64)]) {
    const res = await fetch(fixture.url + '/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(authorization && { authorization }) },
      body: '{',
    });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe('Bearer realm="twiggy-genie"');
    expect(await res.json()).toEqual({ error: 'Unauthorized' });
  }
});

test('rejects invalid origins', async () => {
  for (const origin of [
    'null', 'https://localhost.example', 'https://evil.example', 'not-a-url',
    'http://127.0.0.1:1', fixture.url + '/path', 'file://localhost',
  ]) {
    expect((await post('{}', { origin })).status).toBe(403);
  }
});

test.each(['attacker.example', 'localhost:1', 'external@localhost'])('rejects Host %s', async host => {
  // Node fetch manages Host itself, so send a real HTTP/1.1 request.
  const status = await new Promise<number | undefined>((resolve, reject) => {
    const req = request(fixture.url + '/mcp', {
      method: 'POST', headers: { host, authorization: fixture.authorization },
    }, res => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
    req.end();
  });
  expect(status).toBe(403);
});

test('modern list works without handshake or session, even on a new socket', async () => {
  for (const id of [1, 2]) {
    const res = await post(JSON.stringify({ ...list, id }), {
      ...headers, origin: fixture.url, connection: 'close',
    });
    expect(res.status).toBe(200);
    expect(res.headers.has('mcp-session-id')).toBe(false);
    expect(await res.json()).toMatchObject({ id, result: { tools: expect.arrayContaining([expect.objectContaining({ name: 'view_cart' })]) } });
  }
});

test('rejects malformed JSON, oversized bodies and mismatched metadata', async () => {
  const malformed = await post('{', headers);
  expect(malformed.status).toBe(400);
  expect(await malformed.json()).toMatchObject({ error: { code: -32700 } });
  expect((await post('x'.repeat(65537), headers)).status).toBe(413);
  const mismatch = await post(JSON.stringify(list), { ...headers, 'Mcp-Method': 'tools/call' });
  expect(mismatch.status).toBe(400);
  expect(await mismatch.json()).toHaveProperty('error');
});

test('rejects unexpected tool arguments', async () => {
  const res = await post(JSON.stringify({
    ...list, method: 'tools/call',
    params: { _meta: meta, name: 'view_cart', arguments: { userId: 'not-the-caller' } },
  }), { ...headers, 'Mcp-Method': 'tools/call', 'Mcp-Name': 'view_cart' });
  expect(await res.json()).toMatchObject({ result: { isError: true } });
});

test('legacy initialization is stateless, with no standalone stream or session deletion', async () => {
  const protocolVersion = '2025-06-18';
  const res = await post(JSON.stringify({
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion, capabilities: {}, clientInfo: { name: 'raw-http', version: '1' } },
  }));
  expect(res.status).toBe(200);
  expect(res.headers.has('mcp-session-id')).toBe(false);
  expect(res.headers.get('content-type')).toContain('text/event-stream');
  const event = (await res.text()).split(/\r?\n/).find(line => line.startsWith('data:'));
  expect(JSON.parse(event?.slice(5) ?? '')).toMatchObject({ id: 1, result: { protocolVersion } });
  for (const method of ['GET', 'DELETE']) {
    const unsupported = await fetch(fixture.url + '/mcp', {
      method, headers: { authorization: fixture.authorization, 'MCP-Protocol-Version': protocolVersion },
    });
    expect(unsupported.status).toBe(405);
  }
});

test('old spike credentials, incomplete production settings and invalid ports cannot start the app', () => {
  const local = { NODE_ENV: 'development', MCP_DEV_TOKEN: 'a'.repeat(32) };
  for (const env of [
    {}, { NODE_ENV: 'development' }, { ...local, NODE_ENV: 'production' },
    { ...local, MCP_DEV_TOKEN: 'short' }, { ...local, PORT: '65536' }, { ...local, PORT: '0' },
  ]) {
    expect(() => createApp(env)).toThrow(/^Invalid configuration: [A-Z_, ]+$/);
  }
});
