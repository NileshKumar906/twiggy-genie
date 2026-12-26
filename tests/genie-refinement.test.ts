import { expect, test } from 'vitest';
import { mutateCart } from '../src/domain/cart.ts';
import type { Option } from '../src/genie/contracts.ts';
import { shop } from './shop.ts';
import { interpret } from '../src/genie/constraints.ts';
import { groq } from '../src/genie/groq.ts';
import { ledger } from '../src/genie/quota.ts';

let query: Record<string, unknown> = {};
const reservations: number[] = [];
const adapter = groq(
  { GENIE_MODE: 'free-only', GENIE_FREE_VERIFIED: 'yes', GENIE_GROQ_API_KEY: 'offline-fixture-only' },
  async (_, n) => {
    reservations.push(n);
    return async () => {};
  },
  async () =>
    Response.json({
      choices: [
        {
          finish_reason: 'tool_calls',
          message: {
            role: 'assistant',
            tool_calls: [
              {
                type: 'function',
                id: 'one',
                function: { name: 'search_restaurants', arguments: JSON.stringify(query) },
              },
            ],
          },
        },
      ],
      usage: { prompt_tokens: 1000, completion_tokens: 80, total_tokens: 1080 },
    }),
);
const { a, f } = shop(adapter, () => {});
const say = (message: string, before?: { continuation: string }) =>
  a.call('/genie', 'POST', { message, continuation: before?.continuation });

test('clause boundaries, ordinary negation, aliases and unsupported allergies', () => {
  for (const [text, expected] of [
    ['no peanuts, I am vegetarian', ['peanuts']],
    ['No egg, around 200.', ['egg']],
    ['bina moongfali aur soy, mujhe idli dikhao', ['peanut', 'soy']],
    ['allergic to sesame and fish', ['sesame', 'fish']],
    ['no dairy, please show soup', ['dairy']],
    ["I don't want dosa, show me idli.", undefined],
    ['No idea, surprise me.', undefined],
    ['idli nahi, dosa please', undefined],
  ] as const) {
    const value = interpret(text, {});
    expect(value.limits?.allergens, text).toEqual(expected);
  }
  expect(interpret('no onion', {})).toMatchObject({ question: 'exclusion' });
  expect(interpret('raise the budget to 0', {})).toHaveProperty('question');
  expect(interpret('actually under 600 is fine', { max_total: 150, allergens: ['soy'] })).toMatchObject({
    limits: { max_total: 600, allergens: ['soy'] },
  });
});

test('a higher or lower total amends only the observed bag and never the profile', async () => {
  query = { restaurant_id: 'R001', dish_name: 'Mysore Masala Dosa', exact_dish: true, max_total: 400 };
  const list = await say('dosa under 400');
  const added = await say('Add it', list);
  expect(added.cart.total).toBe(343);
  const raised = await say('raise the budget to 600', added);
  expect(raised.cart.constraints.max_total).toBe(600);
  const fresh = await say('show cart');
  const lower = await say('lower the budget to 250', fresh);
  expect(lower.cart.total).toBe(343);
  expect(lower.cart.reasons).toContain('ORDER_LIMIT');
  await a.clear();
  expect((await say('raise the budget to 700', lower)).answer.question).toBe('cart');
  expect((await a.call('/profile')).defaultBudget).toBe(500);
});

test('per-dish cap permits two units above the individual price ceiling', async () => {
  query = { restaurant_id: 'R001', dish_name: 'dosa', max_total: 300 };
  const list = await say('dosa under 300 rupees each');
  expect(list.answer.constraints.max_price).toBe(300);
  expect(list.answer.constraints.max_total).toBeUndefined();
  const added = await say("I'll take the first one", list);
  expect((await say('make it two', added)).cart.total).toBeGreaterThan(300);
});

test('unique dish names resolve for both add and remove', async () => {
  query = { restaurant_id: 'R001', dish_name: 'Mysore Masala Dosa', exact_dish: true };
  const one = await say('Add the dosa', await say('show Mysore masala dosa'));
  expect((await say('Remove the dosa', one)).cart.empty).toBe(true);
});

test('grounded ordinals remain selectable after adding the first dish', async () => {
  query = { restaurant_id: 'R001' };
  const first = await say('Add the first one', await say('show the menu'));
  expect((await say('Add the second one', first)).cart.items).toHaveLength(2);
});

test('ambiguous requests, surprise, dinner, atomic meal and same-venue continuation', async () => {
  query = {};
  expect((await say('something nice')).answer.question).toBe('preference');
  expect((await say('No idea, surprise me.')).answer.kind).toBe('recommendations');
  query = { meal: [{}, {}] };
  const list = await say('Dinner for two');
  const options: Extract<Option, { type: 'meal' }>[] = list.answer.options;
  expect(options[0]!.meal.items).toHaveLength(2);
  const pairs = new Set(
    options.map((o) =>
      o.meal.items
        .map((i) => i.name)
        .sort()
        .join(),
    ),
  );
  expect(pairs.size).toBe(3);
  expect(
    options[0]!.meal.items.some((i) =>
      /rice|biryani|roti|naan|thali|curry|dal|dosa|noodles|paratha|kulcha/i.test(i.name ?? ''),
    ),
  ).toBe(true);
  const added = await say('add the first meal', list);
  expect(added.cart.total).toBe(options[0]!.meal.total);
  expect(added.cart.cart_version).toBe(1);
  query = {};
  const more = await say('show more', added);
  expect(more.answer.options[0].restaurant.restaurant_id).toBe(added.cart.restaurant.restaurant_id);
  const book = ledger(f.db);
  const n = reservations.at(-1)!;
  const batch = await Promise.allSettled(Array.from({ length: 4 }, () => book('offline', n)));
  console.log(
    'offline reservations',
    reservations,
    'concurrent',
    batch.filter((r) => r.status === 'fulfilled').length,
  );
  expect(batch.filter((r) => r.status === 'fulfilled')).toHaveLength(Math.min(4, Math.floor(8000 / n)));
});

test('failure on the companion price rolls back both lines and their limits', async () => {
  const command = {
    dishId: 'D0001',
    quantity: 1,
    restaurantId: 'R001',
    constraints: { orderLimit: 900 },
    companion: { dishId: 'D0002', quantity: 1, price: 1 },
  };
  await expect(mutateCart(f.db, a.id, 'add', command)).rejects.toMatchObject({ code: 'CART_CHANGED' });
  expect(await a.call('/cart')).toMatchObject({ items: [], total: 0, constraints: {} });
});

test('a blocked biryani pair cannot turn into dessert', async () => {
  query = { meal: [{ dish_name: 'chicken biryani', quantity: 2 }] };
  const result = await say('chicken biryani for two');
  expect(['alternatives', 'no_match']).toContain(result.answer.kind);
  for (const o of result.answer.options ?? []) expect(o.meal.items[0].name).toMatch(/biryani/i);
});
