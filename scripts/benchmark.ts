// Isolated synthetic benchmark: the client and service share a process, PostgreSQL is separate.
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createApp } from '../src/app.ts';
import { seed } from '../src/db/maintenance.ts';
import { testUrl } from '../tests/test-url.ts';
import { connectClient, evaluation } from '../scripts/mcp-contract.ts';
import { evaluationInput } from '../src/domain/profile.ts';
import { estimateMinutes } from '../src/domain/eta.ts';

const service = createApp({ NODE_ENV: 'test', DATABASE_URL: testUrl() });
await seed(service.db);
const server = service.app.listen(0, '127.0.0.1');
await once(server, 'listening');
const address = server.address();
if (!address || typeof address === 'string') throw Error('No port');
const base = 'http://127.0.0.1:' + address.port;
const pool = service.db.$client;
const quantile = (samples: number[], q: number) =>
  Math.round(samples.sort((a, b) => a - b)[Math.ceil(q * samples.length) - 1]! * 10) / 10;
const clients: Awaited<ReturnType<typeof connectClient>>['client'][] = [];
async function user(profile: object = {}) {
  const { client } = await connectClient(base, await evaluation(base, { allergens: [], ...profile }));
  clients.push(client);
  return async (name: string, args: object = {}) => {
    const res = await client.callTool({ name, arguments: { ...args } });
    return {
      data: JSON.parse((res.content[0] as { text: string }).text),
      bytes: Buffer.byteLength(JSON.stringify(res)),
      error: !!res.isError,
    };
  };
}
const fixed = process.argv.includes('--fixed');
try {
  if (!fixed) {
    for (const city of ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune']) {
      const all = await user({ diet: 'nonveg', city });
      const counts: number[] = [];
      for (const name of [
        'biryanis',
        'dosas',
        'gulab jamuns',
        'idly',
        'chhole',
        'pao bhaji',
        'biryani chicken',
        'dessert',
      ]) {
        const r = await all('search_restaurants', name === 'dessert' ? { cuisine: name } : { dish_name: name });
        counts.push(r.data.total_matches);
      }
      console.log(city, counts.join(','));
    }
    const intents = JSON.parse(readFileSync('data/intents.json', 'utf8'));
    for (const [i, q] of [
      [5, { dish_name: 'paneer biryani' }],
      [6, { restaurant_name: 'Spice House 7' }],
      [15, { dish_name: 'chicken biryani' }],
      [20, { cuisine: 'desserts', max_total: 149 }],
      [29, { dish_name: 'chicken biryani' }],
      [34, { cuisine: 'desserts', max_total: 149 }],
    ] as const) {
      const call = await user(intents[i - 1].profile);
      const r = await call('search_restaurants', q);
      console.log('intent', i, r.data.total_matches, r.data.excluded);
    }
    const a = await user();
    for (const [name, args] of [
      ['search_restaurants', { diet: 'nonveg' }],
      ['search_restaurants', { allergens: ['cashew'] }],
      ['add_to_cart', { dish_id: 'D0001', quantity: 3 }],
      ['update_order_constraints', { max_total: 300 }],
      ['update_order_constraints', { max_total: 2000 }],
      ['update_cart_item', { dish_id: 'D0001', quantity: 2 }],
    ] as const) {
      const r = await a(name, args);
      console.log(name, r.data.code ?? r.data.total_matches ?? r.data.total, r.data.effective?.unsupported_allergens);
    }
    for (const payload of [{ budget: null, allergens: [] }, {}]) {
      const r = await fetch(base + '/api/eval/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ diet: 'veg', city: 'Delhi', ...payload }),
      });
      console.log('eval', r.status);
      await r.body?.cancel();
    }
    const menu: { restaurant_id: string; name: string; price: number; veg_type: string; prep_minutes: number }[] =
      JSON.parse(readFileSync('data/dishes.json', 'utf8'));
    const shops: { id: string; lat: number; lng: number; city: string; is_open: boolean }[] = JSON.parse(
      readFileSync('data/restaurants.json', 'utf8'),
    );
    const times: number[] = [];
    let pairs = 0;
    for (const r of shops.filter((r) => r.is_open)) {
      const profile = evaluationInput.parse({ city: r.city, allergens: [], diet: 'veg' });
      const rows = menu.filter((d) => d.restaurant_id === r.id);
      for (const d of rows) times.push(estimateMinutes(profile, r, d.prep_minutes));
      if (
        rows.some(
          (d) =>
            d.veg_type === 'veg' &&
            rows.some(
              (e) =>
                e.veg_type === 'veg' && d.name.split(' (')[0] !== e.name.split(' (')[0] && d.price + e.price <= 500,
            ),
        )
      )
        pairs++;
    }
    console.log(
      'ETA n/min/p50/p95/max; veg pair <=500 restaurants',
      times.length,
      Math.min(...times),
      quantile(times, 0.5),
      quantile(times, 0.95),
      Math.max(...times),
      pairs,
    );
    const rows = (await a('search_restaurants')).data.matches;
    console.log(
      'top8',
      rows.map((x: { restaurant_id: string; name: string }) => x.restaurant_id + ':' + x.name),
    );
  }
  for (const n of fixed ? [32] : [1, 8, 32]) {
    const stats = new Map<string, { ms: number[]; bytes: number[] }>();
    let errors = 0,
      peak = 0,
      waiting = 0,
      memory = 0;
    const timer = setInterval(() => {
      peak = Math.max(peak, pool.totalCount);
      waiting = Math.max(waiting, pool.waitingCount);
      memory = Math.max(memory, process.memoryUsage().rss);
    }, 5);
    try {
      const who = await Promise.all(
        Array.from({ length: n }, async (_, i) => {
          const start = performance.now();
          const call = await user({ diet: i % 2 ? 'nonveg' : 'veg' });
          stats.set('session', stats.get('session') ?? { ms: [], bytes: [] });
          stats.get('session')!.ms.push(performance.now() - start);
          return call;
        }),
      );
      await Promise.all(
        who.map(async (call) => {
          async function timed(name: string, args: object = {}) {
            const start = performance.now();
            const r = await call(name, args);
            const entry = stats.get(name) ?? { ms: [], bytes: [] };
            entry.ms.push(performance.now() - start);
            entry.bytes.push(r.bytes);
            stats.set(name, entry);
            if (r.error) throw Error('tool error');
            return r.data;
          }
          for (let i = 0; i < (fixed ? 10 : Math.ceil(100 / n)); i++)
            try {
              // Keep broad/dosa search load but decouple checkout from changes in ranking.
              const hits = (await timed('search_restaurants', i % 2 ? { dish_name: 'dosa' } : {})).matches;
              const hit = fixed ? { restaurant_id: 'R001', dish_id: 'D0001' } : hits[0];
              await timed('get_menu', { restaurant_id: hit.restaurant_id });
              await timed('add_to_cart', { dish_id: hit.dish_id });
              const p = await timed('preview_order');
              const o = await timed('place_order', { confirmation_id: p.confirmation_id });
              if (o.status !== 'PLACED') throw Error('not placed');
              if (
                fixed &&
                (o.total !== 343 ||
                  o.items.length !== 1 ||
                  o.items[0].dish_id !== hit.dish_id ||
                  o.items[0].quantity !== 1)
              )
                throw Error('unexpected receipt');
            } catch {
              errors++;
              break;
            }
        }),
      );
    } finally {
      clearInterval(timer);
    }
    console.log({ n, errors, peak, waiting, rssMiB: Math.round(memory / 1048576) });
    for (const [name, s] of stats)
      console.log(
        name,
        s.ms.length,
        (s.ms.length >= 100 ? [0.5, 0.95, 0.99] : [0.5]).map((q) => quantile(s.ms, q)),
        s.bytes.length ? quantile(s.bytes, 0.5) : '-',
      );
    if (errors) process.exitCode = 1;
  }
} finally {
  await Promise.all(clients.map((c) => c.close()));
  server.close();
  await service.close();
}
