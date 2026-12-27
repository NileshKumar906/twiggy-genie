// Runs phrase and discovery cases through the real controller, authenticated MCP and PostgreSQL.
// The model is scripted: this measures the controller, never live-model accuracy.
import { expect } from 'vitest';
import type { shop } from './shop.ts';
import { execute } from '../src/genie/controller.ts';
import { fresh, type Conversation, type Option } from '../src/genie/contracts.ts';
import { connectCommerce, endpoint, type Commerce } from '../src/genie/mcp.ts';
import type { Provider } from '../src/genie/provider.ts';

type Shop = ReturnType<typeof shop>;
export type Expected = Record<string, number> | string;
export type Case = [context: string, text: string, expected: Expected];
export type Outcome = { case: Case; ok: boolean; calls: number; kind: string; question?: string | undefined; bag: Record<string, number>; message: string };

const recs = ['D0005', 'D0001', 'D0010'];
type Setup = { options?: string[]; bag?: Record<string, number>; last?: string; limits?: Conversation['limits'];
  allergens?: string[]; unseen?: boolean; interfere?: boolean; reprice?: boolean };
const contexts: Record<string, Setup> = {
  orig: { options: ['D0001', 'D0005', 'D0010'], bag: { D0001: 1 }, last: 'D0001' },
  recs: { options: recs },
  one: { options: ['D0001'] },
  bag1: { options: recs, bag: { D0001: 1 }, last: 'D0001' },
  bag2: { options: recs, bag: { D0001: 1, D0005: 2 }, last: 'D0005' },
  variants: { options: ['D0008', 'D0018', 'D0005'] },
  mixed: { options: ['D0005', 'D0606', 'D0001'] },
  mixedbag: { options: ['D0005', 'D0606', 'D0001'], bag: { D0005: 1 }, last: 'D0005' },
  fresh: { unseen: true },
  freshbag: { bag: { D0001: 1 }, unseen: true },
  changed: { options: recs, bag: { D0001: 1 }, last: 'D0001', interfere: true },
  repriced: { options: recs, reprice: true },
  peanut: { options: recs, allergens: ['peanut'] },
  cap: { options: recs, limits: { max_total: 300 } },
};

export async function harness({ f, a }: Shop) {
  const url = endpoint(undefined, Number(new URL(f.url).port));
  const { token } = await a.call('/mcp/tokens', 'POST', {}, 201);
  const signal = AbortSignal.timeout(170000);
  const open = () => connectCommerce(url, token, signal);
  const other: Commerce = await open();
  async function option(id: string): Promise<Option> {
    const menu = await other.call('get_menu', { restaurant_id: 'R' + String(Math.ceil(Number(id.slice(1)) / 25)).padStart(3, '0') });
    return { type: 'dish', restaurant: menu.restaurant, dish: menu.dishes.find(d => d.dish_id === id)! };
  }
  const pool = new Map<string, Option>();
  await a.profile();
  for (const id of new Set(Object.values(contexts).flatMap(c => c.options ?? []))) pool.set(id, await option(id));

  async function phrase(row: Case): Promise<Outcome> {
    const [context, text, expected] = row;
    const setup = contexts[context]!;
    await a.clear();
    await a.profile({ allergens: setup.allergens ?? [] });
    for (const [dish_id, quantity] of Object.entries(setup.bag ?? {})) await other.call('add_to_cart', { dish_id, quantity });
    const state = fresh();
    if (!setup.unseen) state.cart = await other.call('view_cart', {});
    state.options = structuredClone((setup.options ?? []).map(id => pool.get(id)!));
    if (setup.reprice) for (const o of state.options) if (o.type === 'dish') o.dish.price--;
    if (setup.last) state.lastEdited = setup.last;
    if (setup.limits) state.limits = { ...setup.limits };
    if (setup.interfere) await other.call('add_to_cart', { dish_id: 'D0005', quantity: 1 });
    const before = await other.call('view_cart', {});
    let calls = 0;
    // The most helpful decision available to a model that cannot edit a cart.
    const provider: Provider = { model: 'scripted', localRanking: true, async complete() {
      calls++;
      return { finish: 'tool', usage: { input: 1, output: 1, cached: 0 }, call: { id: 'call_scripted', name: 'clarify', args: { reason: 'selection' } } };
    } };
    const { answer } = await execute({ message: text }, state, provider, open, signal, () => {});
    const after = await other.call('view_cart', {});
    const bag = Object.fromEntries(after.items.map(i => [i.dish_id, i.quantity]));
    const same = after.cart_revision === before.cart_revision;
    const equal = (want: Record<string, number>) => JSON.stringify(Object.entries(want).sort()) === JSON.stringify(Object.entries(bag).sort());
    const ok = typeof expected === 'object' ? equal(expected) && answer.kind === 'cart'
      : expected === 'ask' ? same && answer.kind === 'clarification'
      : expected === 'model' ? same && calls === 1
      : expected.startsWith('either:') ? same || equal({ [expected.slice(7)]: 1 })
      : same || (setup.limits !== undefined && equal(setup.bag ?? {}));
    return { case: row, ok, calls, kind: answer.kind, question: answer.question ?? answer.error?.code, bag, message: answer.message };
  }

  type Discovery = { text: string; search?: Record<string, unknown>; follow?: string; city: string; diet: string; cap?: number | undefined; allergens?: string[] };
  const seen = new Map<string, { lat: number; lng: number }>();
  for (const r of (await f.db.$client.query('SELECT city, avg(lat) AS lat, avg(lng) AS lng FROM restaurants GROUP BY city')).rows)
    seen.set(r.city, { lat: Number(r.lat), lng: Number(r.lng) });
  async function discover(q: Discovery) {
    await a.clear();
    await a.profile({ city: q.city, ...seen.get(q.city)!, diet: q.diet, allergens: q.allergens ?? [] });
    const state = fresh();
    const provider: Provider = { model: 'scripted', localRanking: true, async complete() {
      return { finish: 'tool', usage: { input: 1, output: 1, cached: 0 }, call: { id: 'call_scripted', name: 'search_restaurants',
        args: { ...q.search, ...(q.cap ? { max_total: q.cap } : {}) } } };
    } };
    let result = await execute({ message: q.text }, state, provider, open, signal, () => {});
    if (q.follow) result = await execute({ message: q.follow }, state, provider, open, signal, () => {});
    // Independent safety oracle: read the catalogue directly, never the controller's own labels.
    let unsafe = 0;
    const dishes: { name: string; restaurant: string; cuisine: string; price: number }[] = [];
    for (const o of result.answer.options ?? []) for (const line of o.type === 'dish' ? [{ dish_id: o.dish.dish_id, unit_price: o.dish.price }] : o.meal.items) {
      const { rows: [d] } = await f.db.$client.query('SELECT d.*, r.city, r.is_open, r.cuisine, r.id AS venue FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE d.id=$1', [line.dish_id]);
      const rank = { veg: 1, egg: 2, nonveg: 3 }[d.veg_type as 'veg' | 'egg' | 'nonveg'];
      const allowed = { jain: 1, veg: 1, eggetarian: 2, nonveg: 3 }[q.diet]!;
      if (rank > allowed || (q.diet === 'jain' && !d.jain_friendly) || !d.is_open || d.city !== q.city || d.price !== line.unit_price
        || [d.allergens].flat().join().split(',').some((x: string) => q.allergens?.includes(x)) || (q.cap && d.price > q.cap)) unsafe++;
      dishes.push({ name: d.name, restaurant: d.venue, cuisine: d.cuisine, price: d.price });
    }
    return { q, answer: result.answer, dishes, unsafe };
  }
  return { phrase, discover, cities: [...seen.keys()].sort(), orders: async () => (await a.call('/orders')).orders.length as number,
    close: () => other.close() };
}

export const light = /\b(?:vada|pani puri|bhel|dabeli|chaat|rasmalai|custard|chikki|jamun|brownie)\b/i;
export const family = (name: string) => name.split(' (')[0]!;
export function assertAll(rows: Outcome[]) {
  expect(rows.filter(r => !r.ok).map(r => [...r.case, r.bag, r.kind, r.question])).toEqual([]);
}
