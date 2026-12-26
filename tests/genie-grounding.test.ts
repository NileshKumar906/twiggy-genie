import { readFileSync } from 'node:fs';
import { beforeEach, expect, test } from 'vitest';
import { words } from '../src/domain/terms.ts';
import { generic, ground } from '../src/genie/constraints.ts';
import type { Metrics } from '../src/genie/contracts.ts';
import type { Provider } from '../src/genie/provider.ts';
import { shop } from './shop.ts';

// Synthetic wording only. The scripted model proposes a deliberate over-specification.
let args: Record<string, unknown> = {};
let name = 'search_restaurants';
let context: { filters?: Record<string, unknown> } = {};
const metrics: Metrics[] = [];
const provider: Provider = { model: 'scripted', localRanking: true, async complete(request) {
  context = JSON.parse(request.context);
  return { finish: 'tool', usage: { input: 0, cached: 0, output: 0 }, call: { id: 'one', name, args } };
} };
const { a } = shop(provider, m => metrics.push(m));
beforeEach(() => { metrics.length = 0; name = 'search_restaurants'; });

type Item = { name: string; quantity: number };
type Shown = { type: string; restaurant: { cuisine: string }; differs?: string;
  dish: { name: string; jain_friendly: boolean; dish_id: string }; meal: { items: Item[] } };
async function ask(message: string, proposal: Record<string, unknown>, continuation?: string) {
  args = proposal;
  const { answer, ...rest } = await a.call('/genie', 'POST', { message, continuation });
  const m = metrics.at(-1)!;
  return { answer, options: (answer.options ?? []) as Shown[], relaxed: m.relaxed, continuation: rest.continuation as string,
    searches: m.calls.filter(c => c.name === 'search_restaurants').length };
}
const thali = [{ dish_name: 'thali' }];

test('a broad request ignores an invented cuisine and dish, in one search', async () => {
  await a.profile({ diet: 'jain' });
  for (const [message, extra] of [
    ['Our guests are strictly jain, what should we serve them tonight?', { cuisine: 'North Indian', meal: thali }],
    ['Bhai raat ke liye kuch jain dikhao', { cuisine: 'Chinese', meal: [{ dish_name: 'dal' }, { dish_name: 'roti' }] }],
    ['Something jain for dinner please', { cuisine: 'Jain', dish_name: 'jain dinner', sort: 'price' }],
  ] as const) {
    const r = await ask(message, { diet: 'jain', ...extra });
    expect(r.answer.kind, message).toBe('recommendations');
    expect(r.searches).toBe(1);
    expect(r.options).toHaveLength(3);
    expect(r.options.every(o => o.type === 'dish' && o.dish.jain_friendly)).toBe(true);
    expect(r.answer.constraints.diet).toBe('jain');
    expect(r.relaxed).toContain('cuisine');
    // The next turn must not inherit the guess as an earlier requirement.
    await ask('Another idea please', { diet: 'jain' }, r.continuation);
    expect(context.filters).toBeDefined();
    expect(context.filters).not.toHaveProperty('cuisine');
    expect(context.filters).not.toHaveProperty('meal');
  }
});

test('an unread word turns the retry into disclosed alternatives, never a direct match', async () => {
  await a.profile({ diet: 'jain' });
  const proposal = { diet: 'jain', cuisine: 'North Indian', meal: thali };
  const r = await ask('A zorblat jain dinner please', proposal);
  expect(r.answer.kind).toBe('alternatives');
  expect(r.answer.message).toMatch(/^I read this as a specific cuisine and found no eligible match/);
  expect(r.options.every(o => o.differs && o.dish.jain_friendly)).toBe(true);
  expect(r.searches).toBe(2);
  const strict = await ask('A zorblat jain dinner, no alternatives', proposal);
  expect(strict.answer.kind).toBe('no_match');
  expect(strict.searches).toBe(1);
});

test('a requested cuisine is kept, even when the diet makes it impossible', async () => {
  await a.profile({ diet: 'jain' });
  const south = await ask('Jain South Indian dinner', { diet: 'jain', cuisine: 'South Indian', meal: [{}] });
  expect(south.answer.kind).toBe('recommendations');
  expect(south.options.every(o => o.restaurant.cuisine === 'South Indian')).toBe(true);
  expect(south.relaxed).toBeUndefined();
  await ask('Something cheaper please', { diet: 'jain', cuisine: 'South Indian', sort: 'price' }, south.continuation);
  expect(metrics.at(-1)!.relaxed).toBeUndefined();
  expect(context.filters).toMatchObject({ cuisine: 'South Indian' });
  const chinese = await ask('Jain Chinese food please', { diet: 'jain', cuisine: 'Chinese' });
  expect(chinese.answer.kind).toBe('alternatives');
  expect(chinese.answer.message).toContain('Different cuisine; review before choosing');
  expect((await ask('Jain Chinese noodles please', { diet: 'jain', cuisine: 'Chinese', dish_name: 'noodles' })).answer.kind)
    .not.toBe('recommendations');
});

test('requested dishes and quantities survive an invented cuisine', async () => {
  const pair = await ask('Masala dosa and idli together', { cuisine: 'North Indian',
    meal: [{ dish_name: 'masala dosa' }, { dish_name: 'idli' }] });
  expect(pair.answer.kind).toBe('recommendations');
  expect(pair.options.every(o => o.meal.items.some(i => /masala dosa/i.test(i.name))
    && o.meal.items.some(i => /idli/i.test(i.name)))).toBe(true);
  const two = await ask('Dosa for two people', { cuisine: 'Chinese', meal: [{ dish_name: 'dosa', quantity: 2 }] });
  expect(two.answer.kind).toBe('recommendations');
  expect(two.options.every(o => o.meal.items.length === 1 && o.meal.items[0]!.quantity === 2
    && /dosa/i.test(o.meal.items[0]!.name))).toBe(true);
  expect(two.relaxed).toEqual(['cuisine']);
});

test('nothing unrelated replaces an absent dish and no limit is relaxed', async () => {
  for (const [message, proposal] of [
    ['I want sushi', { dish_name: 'sushi', cuisine: 'Japanese' }],
    ['Sushi for dinner', { cuisine: 'Japanese', meal: [{ dish_name: 'sushi' }] }],
    ['Dinner without sesame', { cuisine: 'Chinese', allergens: ['sesame'] }],
    ['Dinner under 2', { cuisine: 'Chinese', max_total: 2, meal: [{}] }],
  ] as const) {
    const r = await ask(message, proposal);
    expect(r.answer.kind, message).toBe('no_match');
    expect(r.options).toHaveLength(0);
  }
  const capped = await ask('Dinner under 200, no peanuts', { cuisine: 'Biryani', max_total: 200, allergens: ['peanut'] });
  expect(capped.answer.constraints).toMatchObject({ max_total: 200, allergens: ['peanut'], diet: 'veg' });
  expect(capped.answer.kind).toBe('recommendations');
});

test('clarification still wins and manual catalogue filters are exact', async () => {
  name = 'clarify';
  expect((await ask('Snack or a full meal, I cannot decide', { reason: 'preference' })).answer.kind).toBe('clarification');
  const manual = await a.call('/genie', 'POST', { browse: { cuisine: 'Not A Cuisine', meal: thali } });
  expect(manual.answer.kind).toBe('no_match');
  expect(metrics.at(-1)!.relaxed).toBeUndefined();
});

test('grounding touches names only and leaves unread scripts to the model', () => {
  const limits = { diet: 'jain', allergens: ['peanut'], max_total: 300, max_price: 200, max_eta_minutes: 30,
    max_spice: 2, restaurant_id: 'R001', restaurant_name: 'Any', restaurant_contains: 'Any' };
  const { query, dropped } = ground({ ...limits, cuisine: 'Chinese', meal: [{ dish_name: 'dal', quantity: 3 }] },
    'Dinner please', {});
  expect(query).toEqual({ ...limits, meal: [{ quantity: 3 }] });
  expect(dropped).toEqual(['cuisine', 'meal']);
  expect(ground({ dish_name: 'dosa' }, 'मुझे डोसा चाहिए', {}).query).toEqual({ dish_name: 'dosa' });
  expect(ground({ cuisine: 'Desserts' }, 'Kuch meetha chahiye', {}).query).toEqual({ cuisine: 'Desserts' });
  for (const [dish_name, message] of [['pizza', 'Two pizzas'], ['sandwich', 'some sandwiches'], ['burgers', 'a burger']] as const)
    expect(ground({ dish_name }, message, {})).toMatchObject({ query: { dish_name }, dropped: [] });
  expect(ground({ dish_name: 'pizza' }, 'Two pizzas', {}).loose).toBeUndefined();
  // An excluded ingredient is not evidence for a dish of that name.
  expect(ground({ dish_name: 'peanut chikki' }, 'Dinner, no peanuts', { allergens: ['peanuts'] }).query).toEqual({});
  expect(ground({ sort: 'price' as const }, 'Cheapest dinner please', {}).query).toEqual({ sort: 'price' });
});

test('the generic word list never hides a catalogue cuisine or dish word', () => {
  const load = (file: string) => JSON.parse(readFileSync('data/' + file + '.json', 'utf8'));
  const text: string[] = [...load('dishes').map((d: { name: string }) => d.name),
    ...load('restaurants').map((r: { cuisine: string }) => r.cuisine)];
  const known = new Set(text.flatMap(t => words(t).split(' ')));
  expect([...generic].filter(w => known.has(w)).sort()).toEqual(['food', 'veg']);
});
