import { readFileSync } from 'node:fs';
import { afterEach, expect, test } from 'vitest';
import { connectClient, evaluation, sdkCall } from '../scripts/mcp-contract.ts';
import { dishMatcher } from '../src/domain/terms.ts';
import { useServer } from './fixture.ts';

const f = useServer(true);

test('all six cities: no irrelevant hits against independent catalogue word-family oracle', () => {
  const dishes: { name: string }[] = JSON.parse(readFileSync('data/dishes.json', 'utf8'));
  for (const [query, family] of [
    ['biryanis', /biryani/i],
    ['dosas', /dosa/i],
    ['gulab jamuns', /gulab jamun/i],
    ['idly', /idli/i],
    ['chhole', /chole/i],
    ['pao bhaji', /pav bhaji/i],
    ['biryani chicken', /chicken biryani/i],
    ['szechuan fried rice', /schezwan fried rice/i],
    ['kadhai paneer', /kadai paneer/i],
  ] as const) {
    const match = dishMatcher(query);
    const expected = dishes.filter((d) => family.test(d.name));
    expect(expected.length).toBeGreaterThan(0);
    expect(dishes.filter((d) => match(d.name) !== 2)).toEqual(expected);
  }
});

test('bounded same-menu combinations respect full cost, safety, distinct bases and max ETA without edits', async () => {
  const { call } = await buyer();
  const query = { restaurant_id: 'R001', meal: [{ dish_name: 'upma' }, { dish_name: 'lemon rice' }], max_total: 456 };
  const run = (extra = {}) => call('search_restaurants', { ...query, ...extra });
  const result = await run();
  expect(result).toEqual(await run());
  expect(result).toMatchObject({ meal_status: 'FOUND', matches: [] });
  const options = result.combinations as { items: { dish_id: string }[]; eta_minutes: number; total: number }[];
  expect(options.length).toBeGreaterThan(0);
  const menu = (await call('get_menu', { restaurant_id: 'R001' })).dishes as { dish_id: string; eta_minutes: number }[];
  for (const option of options) {
    expect(option.total).toBe(456);
    expect(option.items[0]?.dish_id).toBe('D0009');
    expect(option.eta_minutes).toBe(
      Math.max(...option.items.map((i) => menu.find((d) => d.dish_id === i.dish_id)!.eta_minutes)),
    );
  }
  expect((await run({ max_total: 455 })).meal_status).toBe('TOTAL_LIMIT');
  expect((await run({ allergens: ['cashew'] })).combinations).toEqual([]);
  expect((await run({ meal: [{ dish_name: 'lemon rice' }, { dish_name: 'lemon rice' }] })).combinations).toEqual([]);
  expect(await run({ meal: [{ dish_name: 'upma', quantity: 2 }] })).toMatchObject({ combinations: [{ total: 456 }] });
  const broad = await call('search_restaurants', { meal: [{}, {}], max_total: 500 });
  const totals = (broad.combinations as { total: number }[]).map((m) => m.total);
  expect(totals).toHaveLength(5);
  expect(totals).toEqual([...totals].sort((a, b) => a - b));
  expect((await call('view_cart')).empty).toBe(true);
});

test('broader reads retain limits; revisions revoke proofs and cannot erase safety exclusions', async () => {
  const { call, client } = await buyer({ allergens: ['cashews'] });
  await call('update_order_constraints', { max_total: 700, max_price: 350, min_spice: 1, allergens: ['prawns'] });
  const read = await call('search_restaurants', { diet: 'nonveg', max_total: 900, min_spice: 0 });
  expect(read.retained).toEqual(['diet', 'max_total', 'min_spice']);
  expect(read.effective).toMatchObject({
    diet: 'veg',
    max_total: 700,
    min_spice: 1,
    allergens: ['shellfish', 'tree_nut'],
  });
  await call('add_to_cart', { dish_id: 'D0001' });
  const proof = await call('preview_order');
  const updated = await call('update_order_constraints', {
    revise: true,
    max_total: 1200,
    reset: ['max_price'],
    diet: 'jain',
  });
  expect(updated.total).toBe(343);
  expect(updated.effective).not.toHaveProperty('max_price');
  const replay = await client.callTool({ name: 'place_order', arguments: { confirmation_id: proof.confirmation_id } });
  expect(replay.structuredContent).toMatchObject({ code: 'CONFIRMATION_REVOKED' });
  for (const args of [
    { revise: true, diet: 'nonveg' },
    { reset: ['max_total'] },
    { revise: true, reset: ['allergens'] },
    { revise: true, reset: ['diet'], diet: 'veg' },
  ]) {
    expect((await client.callTool({ name: 'update_order_constraints', arguments: args })).isError).toBe(true);
  }
  expect((await call('update_order_constraints', { revise: true, reset: ['diet'] })).effective).toMatchObject({
    diet: 'veg',
    max_total: 1200,
    allergens: ['shellfish', 'tree_nut'],
  });
});

test('budget repair makes progress without authorizing checkout or increasing violations', async () => {
  const { call, client } = await buyer();
  await call('add_to_cart', { dish_id: 'D0001', quantity: 4 });
  await call('update_order_constraints', { max_total: 400 });
  expect((await call('update_cart_item', { dish_id: 'D0001', quantity: 2 })).reasons).toContain('ORDER_LIMIT');
  expect(
    (await client.callTool({ name: 'update_cart_item', arguments: { dish_id: 'D0001', quantity: 3 } })).isError,
  ).toBe(true);
  expect((await client.callTool({ name: 'preview_order', arguments: {} })).isError).toBe(true);
  await call('update_cart_item', { dish_id: 'D0001', quantity: 1 });
  expect((await call('preview_order')).total).toBe(343);
});
const clients: Awaited<ReturnType<typeof connectClient>>['client'][] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
});
async function buyer(profile: object = {}) {
  const { client } = await connectClient(f.url, await evaluation(f.url, { allergens: [], ...profile }));
  clients.push(client);
  return { client, call: sdkCall(client) };
}

test('term recall, held-out variants and strict literal boundaries', () => {
  for (const [term, name] of [
    ['BIRYANIS', 'Egg Biryani'],
    ['dosas', 'Masala Dosa'],
    ['Gulab--Jamuns', 'Gulab Jamun'],
    ['idly', 'Idli Sambar'],
    ['chhole', 'Chole Bhature'],
    ['pao bhaji', 'Pav Bhaji'],
    ['biryani chicken', 'Hyderabadi Chicken Biryani'],
    ['kadhai paneer', 'Kadai Paneer'],
    ['szechuan fried rice', 'Schezwan Fried Rice'],
    ['prawn curries', 'Prawn Curry'],
  ] as const) {
    expect(dishMatcher(term)(name)).toBeLessThan(2);
    expect(dishMatcher(term, true)(name)).toBe(2);
  }
  for (const term of ['egg', 'veg', 'pav', '!!!', 'chick']) expect(dishMatcher(term)('Kung Pao Chicken')).toBe(2);
});

test('default recommendations diversify, explicit sorts stay global, each restaurant has a witness', async () => {
  const { call } = await buyer();
  const result = await call('search_restaurants');
  const matches = result.matches as { restaurant_id: string; dish_id: string }[];
  const ids = matches.map((m) => m.restaurant_id);
  expect(new Set(ids).size).toBeGreaterThanOrEqual(4);
  for (const id of ids) expect(ids.filter((v) => v === id).length).toBeLessThanOrEqual(2);
  for (const r of result.restaurants as { restaurant_id: string; supporting_dish_id: string }[]) {
    expect(matches).toContainEqual(
      expect.objectContaining({ restaurant_id: r.restaurant_id, dish_id: r.supporting_dish_id }),
    );
  }
  for (const [sort, key] of [
    ['eta', 'eta_minutes'],
    ['price', 'price'],
  ] as const) {
    const hits = (await call('search_restaurants', { sort, limit: 20 })).matches as Record<string, number>[];
    const values = hits.map((h) => h[key]!);
    expect(values).toEqual([...values].sort((a, b) => a - b));
  }
  expect((await call('search_restaurants', { cuisine: 'dessert' })).total_matches).toBeGreaterThan(0);
});

test('six infeasible sample requests: no fabricated matches or safety/budget relaxation', async () => {
  const intents = JSON.parse(readFileSync('data/intents.json', 'utf8'));
  for (const id of [5, 6, 15, 20, 29, 34]) {
    const { profile } = intents[id - 1];
    const { call } = await buyer(profile);
    const query =
      id === 6
        ? { restaurant_name: 'Spice House 7' }
        : [20, 34].includes(id)
          ? { cuisine: 'dessert', max_total: 149 }
          : { dish_name: id === 5 ? 'paneer biryanis' : 'chicken biryani' };
    const result = await call('search_restaurants', query);
    expect(result.matches).toEqual([]);
    const alternatives = result.alternatives as {
      price: number;
      eligible: boolean;
      allergens: string[];
      veg_type: string;
      differs: string;
    }[];
    expect(alternatives.length).toBeLessThanOrEqual(3);
    for (const h of alternatives) {
      expect(h.eligible).toBe(true);
      expect(h.differs).toBe(id === 6 ? 'restaurant' : query.cuisine ? 'cuisine' : 'dish');
      if (profile.diet === 'veg') expect(h.veg_type).toBe('veg');
      if (query.max_total) expect(h.price).toBeLessThan(150);
      for (const a of profile.allergens) expect(h.allergens).not.toContain(a);
    }
    expect((await call('search_restaurants', { ...query, allergens: ['fish'] })).alternatives).toEqual([]);
  }
});

type MealOption = {
  restaurant_id: string;
  items: { dish_id: string; name: string; quantity: number; unit_price: number; subtotal: number }[];
  eta_minutes: number;
  total: number;
};

test('every suggested pair round-trips through real cart and preview with retained limits', async () => {
  const { call } = await buyer({ allergens: ['cashew'] });
  const limits = { max_total: 900, max_price: 350, max_eta_minutes: 50, min_spice: 1, max_spice: 4 };
  await call('update_order_constraints', { ...limits, allergens: ['peanut'] });
  for (const sort of ['recommended', 'price', 'eta', 'rating']) {
    const result = await call('search_restaurants', {
      sort,
      meal: [{ quantity: 2 }, {}],
      max_total: 1200,
      max_price: 500,
      max_eta_minutes: 60,
      min_spice: 0,
      max_spice: 5,
      diet: 'nonveg',
    });
    expect(result.effective).toMatchObject({ ...limits, diet: 'veg', allergens: ['peanut', 'tree_nut'] });
    const options = result.combinations as MealOption[];
    expect(options).toHaveLength(5);
    for (const { restaurant_id, items, total, eta_minutes } of options) {
      expect(items.map((i) => i.quantity)).toEqual([2, 1]);
      expect(total).toBeLessThanOrEqual(limits.max_total);
      expect(eta_minutes).toBeLessThanOrEqual(limits.max_eta_minutes);
      const menu = (await call('get_menu', { restaurant_id, eligible_only: true })).dishes as {
        dish_id: string;
        name: string;
        price: number;
        eta_minutes: number;
        spice_level: number;
        allergens: string[];
        veg_type: string;
      }[];
      const chosen = items.map((i) => menu.find((d) => d.dish_id === i.dish_id)!);
      expect(eta_minutes).toBe(Math.max(...chosen.map((d) => d.eta_minutes)));
      for (const [idx, item] of items.entries()) {
        const d = chosen[idx]!;
        expect(d.veg_type).toBe('veg');
        expect(d.allergens).not.toContain('tree_nut');
        expect(d.allergens).not.toContain('peanut');
        expect(d.price).toBeLessThanOrEqual(limits.max_price);
        expect(d.spice_level).toBeGreaterThanOrEqual(limits.min_spice);
        expect(d.spice_level).toBeLessThanOrEqual(limits.max_spice);
        expect(item).toMatchObject({ name: d.name, unit_price: d.price, subtotal: d.price * item.quantity });
        await call('add_to_cart', { restaurant_id, dish_id: item.dish_id, quantity: item.quantity });
      }
      for (const name of ['view_cart', 'preview_order']) {
        const summary = await call(name);
        expect(summary).toMatchObject({
          total,
          subtotal: total,
          eta_minutes,
          reasons: [],
          restaurant: { restaurant_id },
          effective: result.effective,
        });
        expect(summary.items).toHaveLength(2);
        expect(summary.items).toEqual(expect.arrayContaining(items));
      }
      for (const { dish_id } of items) await call('remove_from_cart', { dish_id });
    }
  }
}, 30000);

test('literal slots obey integer, total, unit and ETA boundaries, including price changes before add', async () => {
  const { call, client } = await buyer();
  const query = (quantity: number, extra = {}) => ({
    restaurant_id: 'R001',
    meal: [{ dish_name: 'Mysore Masala Dosa', exact_dish: true, quantity }],
    ...extra,
  });
  const max = Math.floor(2147483647 / 343);
  for (const quantity of [0, 1.5, 2147483648]) {
    expect((await client.callTool({ name: 'search_restaurants', arguments: query(quantity) })).isError).toBe(true);
  }
  for (const quantity of [max + 1, 2147483647])
    expect((await call('search_restaurants', query(quantity))).combinations).toEqual([]);
  const option = (await call('search_restaurants', query(max))).combinations as MealOption[];
  expect(option).toHaveLength(1);
  expect(option[0]!.total).toBe(max * 343);
  await call('add_to_cart', { dish_id: 'D0001', quantity: max });
  expect(await call('preview_order')).toMatchObject({
    items: option[0]!.items,
    total: max * 343,
    additional_confirmation: true,
  });
  await call('remove_from_cart', { dish_id: 'D0001' });
  await call('update_order_constraints', { max_total: 686, max_price: 343, max_eta_minutes: 36 });
  expect((await call('search_restaurants', query(2))).combinations).toMatchObject([{ total: 686, eta_minutes: 36 }]);
  for (const extra of [{ max_total: 685 }, { max_price: 342 }, { max_eta_minutes: 35 }]) {
    expect((await call('search_restaurants', query(2, extra))).combinations).toEqual([]);
  }
  try {
    await f.db.$client.query("UPDATE dishes SET price=344 WHERE id='D0001'");
    const refused = await client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 2 } });
    expect(refused.structuredContent).toMatchObject({ code: 'ITEM_LIMIT' });
    expect((await call('view_cart')).empty).toBe(true);
    expect((await call('search_restaurants', query(2))).combinations).toEqual([]);
  } finally {
    await f.db.$client.query("UPDATE dishes SET price=343 WHERE id='D0001'");
  }
});

test('literal names never promote variants; each alternative identifies the one relaxed facet', async () => {
  const { call } = await buyer({ allergens: ['cashews'] });
  const exact = { restaurant_name: 'CHAAT HUB 1', dish_name: 'mysore masala dosa', exact_dish: true };
  const limits = { max_price: 343, max_total: 343, max_eta_minutes: 36, min_spice: 2, max_spice: 4 };
  await call('update_order_constraints', { ...limits, allergens: ['peanut'] });
  const search = (extra = {}) => call('search_restaurants', { ...exact, min_rating: 4.7, ...extra });
  expect((await search()).matches).toMatchObject([{ restaurant_id: 'R001', dish_id: 'D0001' }]);
  for (const [patch, differs] of [
    [{ dish_name: 'Mysore Masala dosas' }, 'dish'],
    [{ restaurant_name: 'Chaat Hub' }, 'restaurant'],
    [{ cuisine: '!!!' }, 'cuisine'],
  ] as const) {
    const result = await search(patch);
    expect(result.matches).toEqual([]);
    expect(result.restaurants).toEqual([]);
    const alternatives = result.alternatives as {
      differs: string;
      name: string;
      restaurant: { name: string; rating: number; is_open: boolean };
      price: number;
      eta_minutes: number;
      allergens: string[];
      spice_level: number;
      veg_type: string;
    }[];
    expect(alternatives.length).toBeGreaterThan(0);
    for (const a of alternatives) {
      expect(a.differs).toBe(differs);
      if (differs !== 'dish') expect(a.name.toLowerCase()).toBe(exact.dish_name);
      if (differs !== 'restaurant') expect(a.restaurant.name.toUpperCase()).toBe(exact.restaurant_name);
      expect(a.restaurant.is_open).toBe(true);
      expect(a.restaurant.rating).toBeGreaterThanOrEqual(4.7);
      expect(a.veg_type).toBe('veg');
      expect(a.allergens).not.toContain('tree_nut');
      expect(a.allergens).not.toContain('peanut');
      expect(a.price).toBeLessThanOrEqual(343);
      expect(a.eta_minutes).toBeLessThanOrEqual(36);
      expect(a.spice_level).toBeGreaterThanOrEqual(2);
      expect(a.spice_level).toBeLessThanOrEqual(4);
    }
  }
  expect((await search({ restaurant_name: 'missing', dish_name: 'missing' })).alternatives).toEqual([]);
  expect((await search({ dish_name: 'missing', allergens: ['unknown'] })).alternatives).toEqual([]);
  expect(
    (
      await call('search_restaurants', {
        restaurant_id: 'R001',
        meal: [{ dish_name: 'Mysore Masala dosas', exact_dish: true }],
      })
    ).combinations,
  ).toEqual([]);
});
