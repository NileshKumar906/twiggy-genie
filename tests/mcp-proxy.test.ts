import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { expect, test } from 'vitest';
import { connectClient, discover, evaluation, sdkCall } from '../scripts/mcp-contract.ts';
import { createApp } from '../src/app.ts';
import { testUrl } from './test-url.ts';

test.each([undefined, 'enforce', 'isolated'])('production mode: simulated proxy streams both MCP eras (Railway mode: %s)', async mode => {
  const service = createApp({ NODE_ENV: 'production', DATABASE_URL: testUrl(), TRUSTED_PROXY: mode === 'isolated' ? undefined : '127.0.0.1',
    RAILWAY_ENVIRONMENT_ID: 'reviewed', RAILWAY_TRUSTED_ENVIRONMENT_ID: 'reviewed',
    PUBLIC_ORIGIN: 'https://genie.example', RAILWAY_EDGE_MODE: mode });
  const app = service.app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const backend = app.address();
  if (!backend || typeof backend === 'string') throw new Error('Expected TCP');
  // Local HTTP only. Model the headers after TLS termination, not TLS or a specific hosting provider.
  const proxy = createServer((req, res) => {
    const forward = request({ hostname: '127.0.0.1', port: backend.port, path: req.url, method: req.method,
      headers: { ...req.headers, host: 'genie.example', 'x-forwarded-proto': 'https',
        'x-real-ip': '192.0.2.15', 'x-forwarded-for': '192.0.2.99', 'x-forwarded-host': 'genie.example' } }, upstream => {
      res.writeHead(upstream.statusCode!, upstream.headers);
      upstream.pipe(res);
    });
    forward.on('error', () => res.destroy());
    req.pipe(forward);
  }).listen(0, '127.0.0.1');
  try {
    await once(proxy, 'listening');
    const edge = proxy.address();
    if (!edge || typeof edge === 'string') throw new Error('Expected TCP');
    const base = 'http://127.0.0.1:' + edge.port;
    for (const era of ['modern', 'legacy'] as const) {
      const { client } = await connectClient(base, await evaluation(base), era);
      try {
        discover((await client.listTools()).tools);
        expect(await sdkCall(client)('view_cart')).toMatchObject({ empty: true, effective: { diet: 'veg' } });
      } finally { await client.close(); }
    }
  } finally {
    proxy.close();
    app.close();
    await service.close();
  }
}, 20000);
