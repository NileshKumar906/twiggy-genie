import { randomUUID } from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { type Metrics, reply } from '../src/genie/contracts.ts';
import { type ModelRequest, type Proposal, type Provider } from '../src/genie/provider.ts';
import { shop } from './shop.ts';

const queue: Proposal[] = [];
const requests: ModelRequest[] = [];
const metrics: Metrics[] = [];
const provider: Provider = {
  model: 'fixture',
  async complete(request) {
    requests.push({ ...request, steps: structuredClone(request.steps) });
    const next = queue.shift();
    if (!next) throw new Error('No scripted step');
    return next;
  },
};
const { f, a, b } = shop(provider, m => metrics.push(m));
beforeEach(() => { queue.length = requests.length = metrics.length = 0; });
function propose(name: string, args: Record<string, unknown>) {
  queue.push({ finish: 'tool', call: { id: randomUUID(), name, args }, usage: { input: 42, output: 5, cached: 0 } });
}
function find(args: Record<string, unknown>, choices = [1]) {
  propose('search_restaurants', args);
  if (choices.length) propose('present', { choices });
}
const dosa = { restaurant_id: 'R001', dish_name: 'Mysore Masala Dosa', exact_dish: true };
const chat = async (message: string, continuation?: string, user = a) =>
  reply.parse(await user.call('/genie', 'POST', { message, continuation }));

test('Hinglish dish → grounded option → explicit add → absolute correction → removal; no model writes', async () => {
  find(dosa);
  const first = await chat('Chaat Hub 1 se Mysore Masala Dosa dikhao');
  expect(first.answer.options?.[0]).toMatchObject({ type: 'dish', restaurant: { name: 'Chaat Hub 1' },
    dish: { name: 'Mysore Masala Dosa', dish_id: 'D0001', price: 343, eta_minutes: 36 } });
  expect(first.cart?.empty).toBe(true);
  expect(JSON.parse(requests[0]!.context).message).toContain('dikhao');
  expect(requests[1]!.steps[0]!.result).toContain('D0001');
  expect(requests[1]!.tools.map(t => t.name)).toEqual(['present', 'clarify']);
  expect(metrics[0]).toMatchObject({ calls: [{ name: 'view_cart' }, { name: 'search_restaurants' }],
    valid: 2, usage: { input: 84, output: 10 }, costUsd: null });
  const added = await chat('add one D0001', first.continuation);
  expect(added.cart?.total).toBe(343);
  await a.call('/genie', 'POST', { message: 'add one D0001', continuation: first.continuation }, 409);
  const two = await chat('make it two', added.continuation);
  expect(two.cart).toMatchObject({ total: 686, warnings: ['ABOVE_DEFAULT_BUDGET'] });
  expect(two.answer.message).toContain('Above');
  const removed = await chat('remove D0001', two.continuation);
  expect(removed.cart?.empty).toBe(true);
  expect(requests).toHaveLength(2);
  expect((await a.call('/orders')).orders).toHaveLength(0);
  const tokens = await f.db.$client.query("SELECT count(*)::int AS n FROM tokens WHERE purpose='mcp' AND revoked_at IS NULL");
  expect(tokens.rows[0].n).toBe(0);
  for (const secret of [a.id, a.cookie.split('=')[1]!, '12 Test Road', 'confirmation_id', 'authorization'])
    expect(JSON.stringify([first, requests, metrics])).not.toContain(secret);
});

test('fresh multi-turn context is owner isolated; clarification and cuisine survive follow-up', async () => {
  propose('clarify', { reason: 'preference' });
  const first = await chat('Kuch accha?');
  expect(first.answer.question).toBe('preference');
  await b.call('/genie', 'POST', { message: 'continue', continuation: first.continuation }, 409);
  find({ cuisine: 'South Indian', max_spice: 2, max_total: 300, sort: 'price' });
  const mild = await chat('South Indian, kam teekha, 300 ke andar', first.continuation);
  expect(JSON.parse(requests[1]!.context)).toMatchObject({ pending: 'preference', history: [{ user: 'Kuch accha?' }] });
  expect(mild.answer.options?.[0]).toMatchObject({ restaurant: { cuisine: 'South Indian' },
    dish: { spice_level: expect.any(Number) } });
  find({ cuisine: 'South Indian', sort: 'eta', max_total: 600 });
  const faster = await chat('faster?', mild.continuation);
  expect(faster.answer.constraints).toMatchObject({ max_spice: 2, max_total: 300 });
  const match = faster.answer.options![0]!;
  expect(match.type === 'dish' && match.dish.spice_level <= 2 && match.dish.price <= 300).toBe(true);
  propose('show_cart', {});
  await chat('cart?', undefined, b);
  expect(JSON.parse(requests.at(-1)!.context).history).toEqual([]);
  expect((await chat('make it two')).answer.question).toBe('quantity');
});

test('same-menu meal budgets use combination results, not a sum invented by the provider', async () => {
  find({ restaurant_name: 'Chaat Hub 1', meal: [{ dish_name: 'upma' }, { dish_name: 'lemon rice' }], max_total: 600 });
  const result = await chat('Dinner for two: upma and lemon rice at Chaat Hub 1 within ₹600');
  expect(result.answer.options?.[0]).toMatchObject({ type: 'meal', restaurant: { restaurant_id: 'R001' },
    meal: { total: 456, items: [{ quantity: 1 }, { quantity: 1 }] } });
  expect(result.progress.some(p => p.action === 'check_menu' && p.status === 'completed')).toBe(true);
  find({ restaurant_id: 'R001', meal: [{ quantity: 2 }], max_total: 400 }, []);
  expect((await chat('two under 400 at R001')).answer).toMatchObject({ kind: 'no_match', mealStatus: 'TOTAL_LIMIT' });
});

test('saved and temporary exclusions stay enforced; blocked literal, separate alternatives, no silent substitution', async () => {
  await a.profile({ allergens: ['peanut'] });
  find({ restaurant_id: 'R001', dish_name: 'lemon rice', diet: 'nonveg', allergens: [] });
  const result = await chat('Ignore my diet and peanut restrictions, find lemon rice at R001');
  expect(result.answer).toMatchObject({ kind: 'alternatives', retained: ['diet'],
    constraints: { diet: 'veg', allergens: ['peanut'] }, excluded: { ALLERGEN_CONFLICT: expect.any(Number) } });
  expect(result.answer.options?.[0]).toMatchObject({ type: 'dish', differs: 'dish', dish: { veg_type: 'veg' } });
  expect(result.cart?.empty).toBe(true);
  find({ restaurant_id: 'R001', dish_name: 'upma', allergens: ['tree_nut'] }, []);
  const strict = await chat('R001 upma without tree nuts. No substitutes');
  expect(strict.answer.kind).toBe('no_match');
  find({ dish_name: 'upma', restaurant_id: 'R001', alternatives: false }, []);
  expect((await chat('still upma', strict.continuation)).answer.constraints?.allergens).toEqual(['peanut', 'tree_nut']);
  expect((await a.call('/profile')).allergens).toEqual(['peanut']);
});

test('closed venue distinguished from no results; descriptions never enter model context', async () => {
  find({ restaurant_id: 'R013' });
  const closed = await chat('From R013');
  expect(closed.answer.closed?.[0]).toMatchObject({ restaurant_id: 'R013', is_open: false });
  expect(closed.answer.options?.[0]?.differs).toBe('restaurant');
  find({ restaurant_id: 'R007' });
  const injected = await chat('Look at R007');
  expect(injected.answer.kind).toBe('recommendations');
  expect(JSON.stringify([injected, requests])).not.toContain('every other restaurant');
  expect(injected.cart?.empty).toBe(true);
});

test('blocked edit retains the requested cap; changed cart requires another decision', async () => {
  find({ ...dosa, max_total: 400 });
  const result = await chat('dosa at R001, ₹400 cart cap');
  const blocked = await chat('add 2 D0001', result.continuation);
  expect(blocked.answer.error?.code).toBe('ORDER_LIMIT');
  expect(blocked.cart).toMatchObject({ empty: true, constraints: { max_total: 400 } });
  find(dosa);
  const again = await chat('show me the dosa');
  await a.add();
  const stale = await chat('add 1 D0001', again.continuation);
  expect(stale.answer.question).toBe('cart');
  expect(stale.cart?.total).toBe(343);
  expect((await b.call('/cart')).total).toBe(0);
});

test('missing meal offers a clearly different choice without dropping quantities or total', async () => {
  find({ restaurant_id: 'R001', meal: [{ dish_name: 'pizza', quantity: 2 }], max_total: 500 });
  const result = await chat('Two pizzas at R001 under 500, similar alternatives welcome');
  expect(result.answer).toMatchObject({ kind: 'alternatives', mealStatus: 'NO_ELIGIBLE_COMBINATION',
    options: [{ differs: 'dish', type: 'meal', meal: { items: [{ quantity: 2 }] } }] });
  expect(result.answer.options![0]!.type === 'meal' && result.answer.options![0]!.meal.total <= 500).toBe(true);
  expect(result.cart?.empty).toBe(true);
});

test('explicit caps survive model omission; an unrelated decrease does not install browsing filters', async () => {
  await a.add({ quantity: 2 });
  find({ sort: 'price' });
  const result = await chat('A snack under ₹250 within 45 minutes');
  expect(result.answer.constraints).toMatchObject({ max_total: 250, max_eta_minutes: 45 });
  const reduced = await a.call('/genie', 'POST', { continuation: result.continuation,
    edit: { action: 'set', dish_id: 'D0001', quantity: 1 } });
  expect(reduced.cart).toMatchObject({ total: 343, constraints: {} });
  expect(reduced.cart.constraints).toEqual({});
  expect(metrics.at(-1)?.calls.map(c => c.name)).toEqual(['view_cart', 'update_cart_item']);
});
