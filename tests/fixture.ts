import { once } from 'node:events';
import { beforeAll } from 'vitest';
import { createApp } from '../src/app.ts';
import { randomUUID } from 'node:crypto';
import { migrateDatabase, seed } from '../src/db/maintenance.ts';
import { connect, type Db } from '../src/db/client.ts';

export function testUrl() {
  const url = process.env.TEST_DATABASE_URL;
  if (process.env.NODE_ENV !== 'test' || process.env.DATABASE_URL || !url
    || !/^postgresql:\/\/twiggy_test:[a-f0-9]{64}@127\.0\.0\.1:\d+\/twiggy_test$/.test(url)) {
    throw new Error('Use npm test with its isolated PostgreSQL launcher');
  }
  return url;
}

export const evalProfile = { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 };

export function useServer(isolatedCatalogue = false) {
  let db: Db;
  let databaseUrl: string;
  let stop: () => Promise<void>;
  async function start(speed: string) {
    const service = createApp({ NODE_ENV: 'test', DATABASE_URL: databaseUrl, SIM_SECONDS_PER_MINUTE: speed });
    db = service.db;
    const server = service.app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
    fixture.url = 'http://127.0.0.1:' + address.port;
    stop = async () => {
      const closing = once(server, 'close');
      server.close();
      await closing;
      await service.close();
    };
  }
  const fixture = {
    async restart(speed: string) { await stop(); await start(speed); },
    url: '', authorization: '', get db() { return db; },
    api(path: string, method = 'GET', body?: unknown, cookie = '', headers: Record<string, string> = {}) {
      return fetch(fixture.url + '/api' + path, {
        method, headers: { origin: fixture.url, cookie, 'content-type': 'application/json', ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    },
    mcp(token: string) {
      return fetch(fixture.url + '/mcp', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json',
          accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      });
    },
  };
  beforeAll(async () => {
    const url = new URL(testUrl());
    if (isolatedCatalogue) {
      const admin = connect(url.href);
      const name = 'commerce_' + randomUUID().replaceAll('-', '');
      try { await admin.$client.query('CREATE DATABASE ' + name); }
      finally { await admin.$client.end(); }
      url.pathname = '/' + name;
    }
    databaseUrl = url.href;
    await start('3');
    if (isolatedCatalogue) {
      await migrateDatabase(db);
      await seed(db);
    }
    const res = await fixture.api('/eval/token', 'POST', evalProfile);
    if (!res.ok) throw new Error('Evaluation token setup failed: ' + res.status);
    fixture.authorization = 'Bearer ' + (await res.json()).token;
    return async () => stop();
  }, 30000);
  return fixture;
}
