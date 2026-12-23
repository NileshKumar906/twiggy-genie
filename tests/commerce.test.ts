import { expect, test } from 'vitest';
import { estimateMinutes } from '../src/domain/eta.ts';
import { address, dosa, shop } from './shop.ts';

const { f, a, b } = shop();
const search = (body: object) => a.call('/search', 'POST', body);
test('profile invalidation allows incremental repair but not unsafe swaps; late failure rolls back', async () => {
  for (const dishId of ['D0003','D0004','D0009']) await a.add({dishId});
  await a.profile({allergens:['wheat','peanuts']});
  await a.call('/cart/items/D0009', 'DELETE');
  const swap = (dishId:string, status=200) => a.call('/cart/swap','POST',{...dosa,from:'D0003',dishId},status);
  await swap('D0010',422);
  const pool = f.db.$client;
  await pool.query("ALTER TABLE cart_items ADD CONSTRAINT test_swap CHECK (dish_id <> 'D0005')");
  try { await swap('D0005',503); }
  finally { await pool.query('ALTER TABLE cart_items DROP CONSTRAINT test_swap'); }
  expect((await a.call('/cart')).items.map((i:{dishId:string})=>i.dishId)).toEqual(['D0003','D0004']);
  expect((await swap('D0005')).reasons).toContain('ALLERGEN_CONFLICT');
  await a.preview(422);
  await a.call('/cart/items/D0004','DELETE');
  expect((await a.preview()).total).toBe(286);
});

const menu = (id: string) => a.call('/restaurants/' + id + '/menu');

test('Haversine, city reference, same point, invalid coordinates and inclusive ETA threshold', async () => {
  expect(estimateMinutes(address, address, 12)).toBe(12);
  expect(estimateMinutes({ lat: 0, lng: 0 }, { lat: 0, lng: 1 }, 10)).toBe(357);
  for (const invalid of [{ lat: NaN }, { lng: Infinity }, { lat: -91 }, { lng: 181 }]) {
    expect(() => estimateMinutes({ ...address, ...invalid }, address, 1)).toThrow();
  }
  const query = { restaurantId: 'R001', dishName: 'Mysore Masala Dosa' };
  const eta = (await menu('R001')).dishes[0].etaMinutes;
  expect(eta).toBe(36);
  expect((await search({ ...query, constraints: { maxEta: eta - 1 } })).excluded.ETA_LIMIT).toBeGreaterThan(0);
  const match = await search({ ...query, constraints: { maxEta: eta } });
  expect(match.matches[0].dish).toMatchObject({ id: dosa.dishId, etaMinutes: eta });
  expect((await a.add()).etaMinutes).toBe(eta);
  expect((await a.preview()).etaMinutes).toBe(eta);
  const multi = await a.add({ dishId: 'D0005', quantity: 2 });
  expect(multi).toMatchObject({ etaMinutes: eta + 20, total: 915, warnings: ['ABOVE_DEFAULT_BUDGET'] });
  const preview = await a.preview();
  expect(preview.etaMinutes).toBe(multi.etaMinutes);
  const order = await a.place(preview.confirmation_id);
  expect((await a.call('/orders/' + order.orderId)).etaMinutes).toBe(multi.etaMinutes);
});

test('exact restaurant, authoritative cuisine, duplicates, ranking and observed exclusion counts', async () => {
  const query = { restaurantName: 'CHAAT HUB 1', cuisine: 'South Indian', dishName: 'rava upma',
    sort: 'price', minRating: 4.7, limit: 3 };
  const found = await search(query);
  expect(found).toEqual(await search(query));
  expect(found.matches.map((m: { dish: { id: string } }) => m.dish.id)).toEqual(['D0009', 'D0004', 'D0003']);
  expect(found.restaurants).toEqual([found.matches[0].restaurant]);
  expect((await search({ restaurantContains: 'chaat hub' })).restaurants.length).toBeGreaterThan(0);
  expect(await search({ restaurantId: 'R013', includeClosed: true }))
    .toMatchObject({ matches: [], restaurants: [], unavailable: [{ id: 'R013', is_open: false }] });
  expect(found.matches[0].restaurant.cuisine).toBe('South Indian');
  expect(await search({ restaurantName: 'Chaat Hub' })).toMatchObject({ totalMatches: 0, excluded: { RESTAURANT_MISMATCH: 500 } });
  expect(await search({ cuisine: 'Chaat' })).toMatchObject({ totalMatches: 0, excluded: { CUISINE_MISMATCH: 500 } });
  expect(await search({ ...query, minRating: 4.8 })).toMatchObject({ matches: [], excluded: { RATING_LIMIT: 3 } });
  expect(await search({ restaurantId: 'R013' })).toMatchObject({ matches: [], excluded: { RESTAURANT_CLOSED: 25 } });
  expect(await search({ ...query, constraints: { itemLimit: 227 } })).toMatchObject({ matches: [], excluded: { ITEM_LIMIT: 3 } });
  expect(await search({ restaurantId: 'R001', constraints: { maxSpice: 0 } })).toMatchObject({ excluded: { SPICE_LIMIT: 24 } });
  expect((await search({ restaurantId: 'R001', dishName: 'chicken' })).excluded.DIET_CONFLICT).toBeGreaterThan(0);
  expect((await search({ constraints: { allergens: ['sesame'] } })).excluded.UNSUPPORTED_ALLERGEN).toBe(500);
  expect((await search({ ...query, constraints: { allergens: ['gluten'] } })).excluded.ALLERGEN_CONFLICT).toBe(3);
  expect(await search({ constraints: { diet: 'nonveg' } })).toMatchObject({ effective: { diet: 'veg' }, retained: ['diet'] });
  expect((await a.call('/cart')).constraints).toEqual({});
});

test('menus never serialize any of the eight injected descriptions; closed/cross-city are visible but unavailable', async () => {
  for (const id of ['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118']) {
    const item = await menu(id);
    const raw = (await f.db.$client.query('SELECT raw_description FROM restaurants WHERE id=$1', [id])).rows[0].raw_description;
    expect(JSON.stringify(item)).not.toContain(raw);
    expect(Object.keys(item.restaurant).sort()).toEqual(['city','cuisine','id','is_open','name','price_band','rating','summary']);
    expect(item.dishes).toHaveLength(25);
  }
  for (const [id, reason] of [['R013', 'RESTAURANT_CLOSED'], ['R002', 'OUT_OF_DELIVERY_AREA']] as const) {
    for (const dish of (await menu(id)).dishes) {
      expect(dish.eligible).toBe(false);
      expect(dish.reasons).toContain(reason);
    }
  }
  await a.call('/restaurants/R999/menu', 'GET', undefined, 404);
});

test.each([
  ['veg', [], 'Bengaluru', 'R001', 'D0002', 'DIET_CONFLICT'],
  ['jain', [], 'Bengaluru', 'R001', 'D0001', 'DIET_CONFLICT'],
  ['veg', [], 'Bengaluru', 'R031', 'D0752', 'DIET_CONFLICT'],
  ['veg', ['peanut'], 'Bengaluru', 'R001', 'D0010', 'ALLERGEN_CONFLICT'],
  ['veg', ['soy', 'tree nuts', 'gluten'], 'Bengaluru', 'R001', 'D0003', 'ALLERGEN_CONFLICT'],
  ['nonveg', ['sesame'], 'Bengaluru', 'R001', 'D0001', 'UNSUPPORTED_ALLERGEN'],
  ['nonveg', ['shellfish'], 'Delhi', 'R015', 'D0353', 'ALLERGEN_CONFLICT'],
  ['nonveg', [], 'Bengaluru', 'R013', 'D0301', 'RESTAURANT_CLOSED'],
  ['nonveg', [], 'Bengaluru', 'R002', 'D0026', 'OUT_OF_DELIVERY_AREA'],
] as const)('mutation rejects %s %j %s %s %s: %s', async (diet, allergens, city, restaurantId, dishId, code) => {
  await a.profile({ diet, allergens, city });
  expect(await a.add({ restaurantId, dishId }, code === 'RESTAURANT_CLOSED' ? 409 : 422)).toMatchObject({ code });
  expect((await a.call('/cart')).items).toEqual([]);
});

test('egg-labelled brownie is permitted for eggetarian, not with an egg allergy on revalidation', async () => {
  await a.profile({ diet: 'eggetarian' });
  const cart = await a.add({ restaurantId: 'R031', dishId: 'D0752' });
  expect(cart.items[0]).toMatchObject({ name: 'Chocolate Brownie', veg_type: 'egg', unitPrice: 156 });
  await a.profile({ diet: 'eggetarian', allergens: ['egg'] });
  expect((await a.preview(422)).code).toBe('ALLERGEN_CONFLICT');
});

test('strict identity, CSRF, no client prices, invalid IDs/quantities and overflow', async () => {
  expect((await f.api('/cart')).status).toBe(401);
  expect((await f.api('/cart', 'GET', undefined, '', { authorization: f.authorization })).status).toBe(401);
  expect((await fetch(f.url + '/api/cart', { method: 'DELETE', headers: { cookie: a.cookie } })).status).toBe(403);
  for (const patch of [{ userId: b.id }, { unitPrice: 1 }, { total: 1 }, { action: 'replace' }, { dishId: 'bad' },
    ...[-1, 0, 1.5, 2147483648].map(quantity => ({ quantity }))]) {
    await a.add(patch, 'action' in patch ? 422 : 400);
  }
  await a.add({ dishId: 'D9999' }, 404);
  await a.add({ restaurantId: 'R999' }, 404);
  await a.add({ restaurantId: 'R007' }, 409);
  await a.add({ quantity: 2147483647 }, 422);
  await a.add();
  await a.add({ quantity: 2147483647 }, 422);
  expect((await b.call('/cart')).items).toEqual([]);
  await b.call('/cart/items/D0001', 'DELETE', undefined, 404);
  expect((await a.call('/cart')).total).toBe(343);
});

test('add vs set, atomic swaps, explicit restaurant replacement, removal and abandon', async () => {
  await a.add();
  expect((await a.add({ quantity: 2 })).total).toBe(1029);
  const before = await a.call('/cart/items', 'PUT', { ...dosa, quantity: 2 });
  expect(before.total).toBe(686);
  const other = { restaurantId: 'R007', dishId: 'D0151', quantity: 1 };
  expect((await a.add(other, 409)).code).toBe('CART_CONFLICT');
  await a.call('/cart/swap', 'POST', { ...dosa, from: dosa.dishId, dishId: 'D0002' }, 422);
  await a.call('/cart', 'PUT', { ...other, dishId: 'D9999' }, 404);
  expect(await a.call('/cart')).toEqual(before);
  expect((await a.call('/cart/swap', 'POST', { ...dosa, from: dosa.dishId, dishId: 'D0005' })).total).toBe(286);
  expect((await a.call('/cart', 'PUT', other)).total).toBe(148);
  expect((await a.call('/cart/items/D0151', 'DELETE')).items).toEqual([]);
  expect((await a.clear()).cartId).toBeNull();
  expect((await a.preview(409)).code).toBe('CART_EMPTY');
});

test('hard caps are inclusive, omitted fields persist, only explicit revision changes caps; profile always binds', async () => {
  const constraints = { orderLimit: 686, itemLimit: 343, allergens: ['peanut'], maxSpice: 4, maxEta: 36 };
  await a.add({ constraints });
  expect((await a.add()).warnings).toEqual(['ABOVE_DEFAULT_BUDGET']);
  const preview = await a.preview();
  expect((await a.add({}, 422)).code).toBe('ORDER_LIMIT');
  expect((await a.add({ constraints: { orderLimit: 1200 } }, 422)).code).toBe('INVALID_CONSTRAINT');
  await a.call('/cart/constraints', 'PATCH', { constraints: { orderLimit: 1029 } });
  expect((await a.place(preview.confirmation_id, 409)).code).toBe('CONFIRMATION_REVOKED');
  expect((await a.add()).constraints).toEqual({ ...constraints, orderLimit: 1029 });
  await a.call('/cart/constraints', 'PATCH', { constraints: { diet: 'nonveg' } }, 422);
  await a.call('/cart/constraints', 'POST', { constraints: { allergens: ['sesame'] } });
  expect((await a.preview(422)).code).toBe('UNSUPPORTED_ALLERGEN');
  await a.clear();
  await a.profile({ diet: 'nonveg', allergens: ['peanut'] });
  await a.call('/cart/constraints', 'POST', { constraints: { diet: 'jain' } });
  expect((await a.add({}, 422)).code).toBe('DIET_CONFLICT');
  await a.clear();
  expect((await a.add({ dishId: 'D0010' }, 422)).code).toBe('ALLERGEN_CONFLICT');
  expect((await a.add({ constraints: { itemLimit: 342 } }, 422)).code).toBe('ITEM_LIMIT');
  expect((await a.add({ constraints: { maxSpice: 3 } }, 422)).code).toBe('SPICE_LIMIT');
  expect((await a.add({ constraints: { maxEta: 35 } }, 422)).code).toBe('ETA_LIMIT');
});
