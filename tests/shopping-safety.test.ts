// Release-hold findings: a message may change the bag only when it is an instruction, read in full.
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { read } from '../src/genie/commands.ts';
import { fresh, type Option } from '../src/genie/contracts.ts';
import type { Cart } from '../src/genie/mcp.ts';
import { ProviderFailure } from '../src/genie/provider.ts';
import { shop } from './shop.ts';

const names = ['Masala Dosa', 'Lemon Rice', 'Idli Sambar'];
const state = fresh();
state.options = names.map((name, i): Option => ({ type: 'dish',
  restaurant: { restaurant_id: 'R001', name: 'Kitchen', cuisine: 'Any', city: 'Bengaluru', rating: 4, is_open: true },
  dish: { dish_id: 'D000' + (i + 1), name, price: 100, rating: 4, veg_type: 'veg', jain_friendly: true, allergens: [],
    spice_level: 1, prep_minutes: 10, eta_minutes: 20 + i, eligible: true, reasons: [], warnings: [] } }));
const bag = { items: names.slice(0, 2).map((name, i) => ({ dish_id: 'D000' + (i + 1), name, quantity: 3, unit_price: 100, subtotal: 300 })),
  restaurant: { restaurant_id: 'R001', name: 'Kitchen' } } as unknown as Cart;
state.cart = bag;
state.lastEdited = 'D0001';
const reading = (text: string) => read(text, state, bag);
const action = (text: string) => { const r = reading(text); return r && 'action' in r ? r : null; };

test.each(['Would I need to clear my bag?', 'Can I remove the first item?', 'Would I need to clear my bag', 'Can I clear my bag?',
  'Could I remove the first item', 'May I add the second one?', 'Will I need to remove the first item?', 'Do I need to clear my bag?',
  'Can we add the first and second?', 'Would you pick the second one?', 'Will you need to clear my bag?', 'Can I get rid of the first item?',
  'I could add the second one', 'I may remove the first item', 'I would add the second one', 'We can clear the bag', 'Clear my bag?',
  'Remove the first item?', 'I want the second one?', 'Can I remove the first item? Thanks', 'is the second one in my bag',
  'the second one is in my bag', 'Can I make it two?'])(
  'a question or hypothetical changes nothing: %s', text => { expect(action(text)).toBeNull(); });

test.each([['Can you add the second one?', { action: 'add', dish_id: 'D0002', quantity: 1 }],
  ['Could you please remove the first item?', { action: 'remove', dish_id: 'D0001' }], ['Will you clear my bag?', { action: 'clear' }],
  ['Would you add the second one please?', { action: 'add', dish_id: 'D0002' }], ['Could I get the third one please', { action: 'add', dish_id: 'D0003' }],
  ['Can I have two of the second?', { action: 'add', dish_id: 'D0002', quantity: 2 }], ["I'd like to remove the first item", { action: 'remove', dish_id: 'D0001' }],
  ["I'll take the second one", { action: 'add', dish_id: 'D0002' }], ['Add the second one please?', { action: 'add', dish_id: 'D0002' }],
  ['is wale ko do kar do', { action: 'set', dish_id: 'D0001', quantity: 2 }]])(
  'a polite request is still an instruction: %s', (text, expected) => { expect(action(text)).toMatchObject(expected); });

test.each(['Add the first one मत करो', 'Clear my bag मत करो', 'पहला मत add the first one', 'add the first one না', 'add the first one 不要',
  'add the first one ❌', '🚫 clear my bag', 'add the first one * 2', 'add ~2 of the first one', 'add 2% of the first one', 'add the first one x-2', 'donʼt add the first one'])(
  'text the parser cannot read is never dropped: %s', text => { expect(reading(text)).toBeUndefined(); });

test.each(['Add -2 of the first one', 'Add −2 of the first one', 'Add - 2 of the first one', 'Add -two of the first one', 'make it -1', 'remove -1 of the first item',
  'add 1.5 of the first one', 'add .5 of the first one', 'add 1/2 of the first one', 'add 1-2 of the first one'])(
  'a sign, fraction or range is not a quantity: %s', text => { expect(action(text)).toBeNull(); expect(reading(text)).toBeDefined(); });

test.each(['Add 0 of both', 'Add zero of the first two', 'Add 4 of the first two', 'Add 2 of both', 'Add 0 of all', 'add one more of both',
  'add two of the first and second', 'add the first and second, two plates', 'add the first and second x2', 'add one of the first and second',
  'add the first two plates', 'add the last two', 'add 0 of the first', 'add 0 of the first and 1 of the second', 'remove the last two', 'add 3 of all'])(
  'an invalid or shared quantity is asked about, never guessed: %s', text => {
    // "Both" needs exactly two cards; use them so that only the quantity is in doubt.
    const two = { ...state, options: state.options.slice(0, 2), cart: null };
    for (const r of [reading(text), read(text, two, null)]) expect(r && 'ask' in r && ['quantity', 'selection'].includes(r.ask.question!), text).toBe(true);
  });

test.each([['Add the first two', 'D0002', 1, 1], ['Add two of the first and one of the second.', 'D0002', 2, 1], ['add the first and two of the second', 'D0002', 1, 2],
  ['add two masala dosas and a lemon rice', 'D0002', 2, 1]])('a clear pair keeps its quantities: %s', (text, also, one, two) => {
  expect(action(text)).toMatchObject({ action: 'add', dish_id: 'D0001', quantity: one, also: { dish_id: also, quantity: two } });
});

test.each([['Make it one.', 1], ['make it one please', 1], ['make it 1', 1], ['change it to one', 1], ['set D0001 to one', 1], ['set the first to one', 1],
  ['make the first one one', 1], ['make the first one two', 2], ['make this one two', 2], ['isko ek kar do', 1], ['make it two', 2]])(
  'an absolute quantity is set: %s', (text, quantity) => {
    expect(action(text)).toEqual({ action: 'set', dish_id: 'D0001', quantity, spoken: true });
  });
test.each(['change this one', 'make the second one', 'update that one'])('"one" as a noun is not a quantity: %s', text => { expect(action(text)).toBeNull(); });

test('no accepted phrase survives a foreign-script word or a hypothetical frame', () => {
  let checked = 0;
  for (const file of ['cases', 'holdout', 'supplement', 'unseen'])
    for (const [group, rows] of Object.entries(JSON.parse(readFileSync(new URL('./shopping-' + file + '.json', import.meta.url), 'utf8')) as Record<string, [string, string][]>))
      if (group !== 'about') for (const [, text] of rows) {
        if (!action(text)) continue;
        checked++;
        for (const changed of [text + ' मत करो', 'मत ' + text, text + ' ❌', 'Would I need to ' + text, 'Do I ' + text + '?', 'Can we ' + text + '?']) {
          // "Can we get the lemon rice?" is an ordinary order.
          if (/^Can we (?:get|have)\b/i.test(changed)) continue;
          expect(action(changed), changed).toBeNull();
        }
      }
  expect(checked).toBeGreaterThan(80);
});

let args: Record<string, unknown> | null = {};
const { a, f } = shop({ model: 'scripted', localRanking: true, async complete() {
  if (!args) throw new ProviderFailure('MODEL_UNAVAILABLE');
  return { finish: 'tool', usage: { input: 1, output: 1, cached: 0 }, call: { id: 'call', name: 'search_restaurants', args } };
} }, () => {});
const say = (message: string, before?: { continuation: string }) => a.call('/genie', 'POST', { message, continuation: before?.continuation });
const dosas = { restaurant_id: 'R001', dish_name: 'dosa' };
const lines = (turn: { cart: { items: { dish_id: string; quantity: number }[] } }) => turn.cart.items.map(i => [i.dish_id, i.quantity]);

test.each([['unavailable model', null], ['invalid proposal', { max_total: 'cheap' }], ['no match', { restaurant_id: 'R001', dish_name: 'pizza', max_total: 1 }]])(
  'a replacement search that fails retires the old list: %s', async (_, next) => {
    args = dosas;
    const list = await say('show dosas');
    args = next as typeof args;
    const failed = await say('show pizza instead', list);
    expect(failed.answer.options).toBeUndefined();
    const picked = await say('add the first one', failed);
    expect(picked.cart.empty).toBe(true);
    expect(picked.answer.message).toContain('no list on screen');
  });

test.each(['show my bag', "don't add the second one", 'pay now', 'remove it', 'add 0 of the first'])(
  'a bag changed elsewhere retires the old list, whatever is said next: %s', async text => {
    args = dosas;
    const list = await say('show dosas');
    await a.add({ dishId: 'D0005' });
    const seen = await say(text, list);
    const picked = await say('add the first one', seen);
    expect(lines(picked)).toEqual([['D0005', 1]]);
    expect(picked.answer.kind).toBe('clarification');
  });

test('questions through chat leave the bag, its revision and an open approval untouched; "make it one" sets one', async () => {
  await f.restart('3');
  args = dosas;
  const added = await say('add two of the first', await say('show dosas'));
  const { confirmation_id } = await a.preview();
  let turn = added;
  for (const text of ['Would I need to clear my bag?', 'Can I remove the first item?', 'Add -2 of the first one', 'Add 0 of both', 'Add 4 of the first two']) {
    turn = await say(text, turn);
    expect(turn.cart.cart_revision, text).toBe(added.cart.cart_revision);
    expect(turn.assistance, text).toBe('deterministic');
  }
  const again = await say('add one of the first', turn);
  expect(lines(again)[0]![1]).toBe(3);
  await a.place(confirmation_id, 409);
  const one = await say('Make it one.', again);
  expect(lines(one)).toEqual([[lines(added)[0]![0], 1]]);
  expect((await a.call('/orders')).orders).toHaveLength(0);
});
