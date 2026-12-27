import { expect, test } from 'vitest';
import { recommend } from '../src/domain/recommend.ts';
import { reply } from '../src/genie/contracts.ts';
import { connectClient, evaluation, sdkCall } from '../scripts/mcp-contract.ts';
import { shop } from './shop.ts';

test('rank by literal relevance, meal fit, normalized dish, venue, then stable quality', () => {
  const rows = [
    { venue: 'A', names: ['Brownie'] },
    { venue: 'A', names: ['Rice (Small)'] },
    { venue: 'B', names: ['RICE (Large)'] },
    { venue: 'A', names: ['Lentil Bowl'] },
    { venue: 'C', names: ['Flatbread'] },
  ];
  const result = recommend(rows, row => row, 'meal');
  expect(result).toEqual([rows[1], rows[4], rows[3], rows[2], rows[0]]);
  expect(recommend(rows, row => ({ ...row, relevance: row === rows[0] ? 0 : 1 }), 'variety')[0]).toBe(rows[0]);
  expect(recommend(rows.slice(1, 3), row => row, 'variety')).toEqual(rows.slice(1, 3));
});

test('meal shortlist sees beyond five variants, ignores line order and never invents filler', () => {
  const sweets = Array.from({ length: 6 }, (_, i) => ({ venue: String(i), names: ['Custard', 'Brownie'] }));
  const best = { venue: 'A', names: ['Rice', 'Lentils'] };
  const variant = { venue: 'B', names: ['Lentils (Small)', 'Rice'] };
  const other = { venue: 'A', names: ['Puri', 'Chaat'] };
  expect(recommend([...sweets, best, variant, other], row => row, 'combination')).toEqual([best, other]);
  expect(recommend(sweets, row => row, 'combination')).toEqual([sweets[0]]);
  expect(recommend([], row => row, 'combination')).toEqual([]);
});

let args: Record<string, unknown> = {};
const { a, f } = shop({
  model: 'offline-recommendations', localRanking: true,
  async complete() {
    return { finish: 'tool', call: { name: 'search_restaurants', id: 'decision', args },
      usage: { input: 1, cached: 0, output: 1 } };
  },
}, () => {});

test('real Genie discovery: broad dinner, tight lunch pair, explicit dessert and impossible cap', async () => {
  await a.profile({ city: 'Pune', lat: 18.5204, lng: 73.8567, allergens: ['peanut'] });
  async function ask(message: string, proposal: Record<string, unknown>) {
    args = proposal;
    const turn = reply.parse(await a.call('/genie', 'POST', { message }));
    expect(turn.cart?.empty).toBe(true);
    return turn.answer;
  }
  const dinner = await ask('Recommend vegetarian dinner under ₹350', { max_total: 350 });
  const dishes = dinner.options?.flatMap(o => o.type === 'dish' ? [o.dish] : []) ?? [];
  expect(dishes).toHaveLength(3);
  expect(new Set(dishes.map(d => d.name.split(' (')[0])).size).toBe(3);
  expect(new Set(dinner.options?.map(o => o.restaurant.restaurant_id)).size).toBe(3);
  for (const dish of dishes) {
    expect(dish.eligible).toBe(true);
    expect(dish.veg_type).toBe('veg');
    expect(dish.allergens).not.toContain('peanut');
    expect(dish.price).toBeLessThanOrEqual(350);
    expect(dish.name).not.toMatch(/brownie|chikki|custard|jamun|rasmalai/i);
  }
  const lunch = await ask('Two dishes for lunch under ₹350', { meal: [{}, {}], max_total: 350 });
  const first = lunch.options?.[0];
  if (first?.type !== 'meal') throw Error('Missing feasible lunch');
  expect(first.meal.total).toBeLessThanOrEqual(350);
  expect(first.meal.items.some(i => /bhaji/i.test(i.name!))).toBe(true);
  const sweet = await ask('Desserts for dinner', { cuisine: 'Desserts' });
  expect(sweet.options?.length).toBeGreaterThan(0);
  for (const option of sweet.options!) expect(option.restaurant.cuisine).toBe('Desserts');
  expect((await ask('Lunch under ₹1', { max_total: 1 })).kind).toBe('no_match');
});

test('MCP opt-in leaves price, ETA, rating and named slots unchanged; default pairs remain cheapest first', async () => {
  const { client } = await connectClient(f.url, await evaluation(f.url));
  try {
    const call = sdkCall(client);
    const run = (query: Record<string, unknown>) => call('search_restaurants', query);
    const meal = [{}, {}];
    const plain = await run({ meal });
    const totals = (plain.combinations as { total: number }[]).map(m => m.total);
    expect(totals).toHaveLength(5);
    expect(totals).toEqual([...totals].sort((a,b) => a-b));
    for (const sort of ['price', 'eta', 'rating']) {
      for (const q of [{ sort }, { sort, meal }]) {
        expect(await run({ ...q, recommendation_context: 'meal' })).toEqual(await run(q));
      }
    }
    const named = { meal: [{ dish_name: 'rice' }, { dish_name: 'dosa' }] };
    expect(await run({ ...named, recommendation_context: 'meal' })).toEqual(await run(named));
  } finally {
    await client.close();
  }
});
