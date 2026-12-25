import { afterEach, expect, test, vi } from 'vitest';
import { shop } from './shop.ts';
import { connectCommerce, endpoint, type Commerce } from '../src/genie/mcp.ts';
import { fresh } from '../src/genie/contracts.ts';
import { execute } from '../src/genie/controller.ts';

const { f, a } = shop();
afterEach(() => { vi.restoreAllMocks(); });

// Stop the actual SDK POST after Genie read the cart. A second authenticated client
// commits in the gap. No sleeps, mocked state or production data.
async function race(message: string, tool: string, intervene: (other: Commerce) => Promise<unknown>,
  withRecommendation = false) {
  const signal = AbortSignal.timeout(12000);
  const url = endpoint(undefined, Number(new URL(f.url).port));
  const issue = async () => (await a.call('/mcp/tokens', 'POST', {}, 201)).token as string;
  const token = await issue();
  const open = () => connectCommerce(url, token, signal);
  const other = await connectCommerce(url, await issue(), signal);
  try {
    const state = fresh();
    state.cart = await other.call('view_cart', {});
    if (withRecommendation) {
      const menu = await other.call('get_menu', { restaurant_id: 'R001' });
      state.options = [{ type: 'dish', restaurant: menu.restaurant, dish: menu.dishes.find(d => d.dish_id === 'D0001')! }];
      state.limits = { max_total: 700 };
    } else state.lastEdited = 'D0001';
    const send = globalThis.fetch;
    let hits = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (target, init) => {
      if (String(target) === url.href && new Headers(init?.headers).get('authorization') === 'Bearer ' + token
        && String(init?.body).includes('"name":"' + tool + '"')) {
        hits++;
        await intervene(other);
      }
      return send(target, init);
    });
    const result = await execute({ message }, state, { model: 'unused', complete: async () => {
      throw new Error('No inference expected');
    } }, open, signal, () => {});
    expect(hits).toBe(1);
    return { result, observed: await other.call('view_cart', {}) };
  } finally { await other.close(); }
}

test('an external addition cannot be overwritten by a stale absolute correction', async () => {
  await a.add();
  const { result, observed } = await race('make it two', 'update_cart_item',
    other => other.call('add_to_cart', { dish_id: 'D0001', quantity: 3 }));
  expect(observed.items[0]?.quantity).toBe(4);
  expect(result.answer.question).toBe('cart');
  expect(result.cart).toEqual(observed);
});

test('guard both writes: intervention after installing limits cannot silently change the selected basket', async () => {
  const { result, observed } = await race('add the first', 'add_to_cart',
    other => other.call('add_to_cart', { dish_id: 'D0005' }), true);
  expect(observed.items.map(i => i.dish_id)).toEqual(['D0005']);
  expect(observed.constraints.max_total).toBe(700);
  expect(result.answer.question).toBe('cart');
  expect(result.answer.message).toContain('limits were saved');
});

test('an unchanged cart revision does not permit a changed recommendation price', async () => {
  try {
    const { result, observed } = await race('add the first', 'add_to_cart',
      () => f.db.$client.query("UPDATE dishes SET price=price+1 WHERE id='D0001'"), true);
    expect(result.answer.question).toBe('cart');
    expect(observed.items).toHaveLength(0);
  } finally { await f.db.$client.query("UPDATE dishes SET price=343 WHERE id='D0001'"); }
});

test('concurrent additions require a fresh decision, not an extra unit plus a warning', async () => {
  await a.add();
  const { result, observed } = await race('one more', 'add_to_cart',
    other => other.call('add_to_cart', { dish_id: 'D0001', quantity: 1 }));
  expect(observed.items[0]?.quantity).toBe(2);
  expect(result.answer.question).toBe('cart');
});

test('clear and recreate with identical contents and version cannot revive an old selection', async () => {
  await a.add();
  const { result, observed } = await race('remove D0001', 'remove_from_cart', async other => {
    await a.clear();
    await other.call('add_to_cart', { dish_id: 'D0001', quantity: 1 });
  });
  expect(observed.items).toHaveLength(1);
  expect(result.answer.question).toBe('cart');
});

test('removed target and restaurant switches refresh the authoritative cart', async () => {
  await a.add();
  const first = await race('make it two', 'update_cart_item', other => other.call('remove_from_cart', { dish_id: 'D0001' }));
  expect(first.result.cart?.empty).toBe(true);
  expect(first.result.answer.question).toBe('cart');
  vi.restoreAllMocks();
  await a.add();
  const second = await race('one more', 'add_to_cart', async other => {
    const match = (await other.call('search_restaurants', { restaurant_id: 'R007' })).matches[0]!;
    await other.call('add_to_cart', { dish_id: match.dish_id, replace_cart: true });
  });
  expect(second.result.cart?.restaurant?.restaurant_id).toBe('R007');
  expect(second.result.answer.question).toBe('cart');
});
