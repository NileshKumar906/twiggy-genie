import { expect, test } from 'vitest';
import { interpret } from '../src/genie/constraints.ts';
import { shop } from './shop.ts';

const contexts: { limits: object; filters: object }[] = [];
let proposal: Record<string, unknown>;
const { a } = shop({
  model: 'amendment-fixture', localRanking: true,
  async complete(request) {
    contexts.push(JSON.parse(request.context));
    return { call: { name: 'search_restaurants', args: proposal, id: 'fixture' },
      finish: 'tool', usage: { input: 5, cached: 0, output: 3 } };
  },
}, () => {});
const say = (message: string, prior?: { continuation: string }) =>
  a.call('/genie', 'POST', { message, continuation: prior?.continuation });

const dinner = 'Recommend a good vegetarian dinner under ₹350.';
const refine = 'Actually, make it under ₹420 and keep it mild.';
const paniPuri = { restaurant_id: 'R109', dish_name: 'Pani Puri', max_total: 350 };

test('compound amendment overrides stale model total, then binds recommendations, bag and checkout', async () => {
  await a.profile({ allergens: ['dairy'] });
  proposal = paniPuri;
  const first = await say(dinner);
  expect(first.answer.constraints.max_total).toBe(350);
  const updated = await say(refine, first);
  expect(updated.answer.constraints).toMatchObject({ max_total: 420, max_spice: 2, diet: 'veg', allergens: ['dairy'] });
  expect(contexts.at(-1)?.limits).toMatchObject({ max_total: 420, max_spice: 2 });
  expect(contexts.at(-1)?.filters).toMatchObject({ max_total: 420 });
  expect(updated.answer.options[0].dish.price).toBe(92);
  const added = await say('Add the first one', updated);
  const four = await say('Make it four', added);
  expect(four.cart).toMatchObject({ total: 368, effective: { max_total: 420, max_spice: 2 } });
  const five = await say('Make it five', four);
  expect(five.answer.error.code).toBe('ORDER_LIMIT');
  expect(five.cart.total).toBe(368);
  const preview = await a.preview();
  expect(preview.total).toBe(368);
  expect(await a.place(preview.confirmation_id)).toMatchObject({ status: 'PLACED', total: 368 });
});

test('only an explicit, scoped amendment replaces a cap; other restrictions survive', () => {
  const prior = { max_total: 350, allergens: ['soy'], diet: 'veg' as const };
  for (const text of ['Actually under 420 is fine', 'Please increase my budget to Rs. 420',
    'Ab budget ₹420 kar do aur mirch kam rakho', 'Ab 420 ke andar rakho aur kam teekha']) {
    expect(interpret(text, prior).limits, text).toMatchObject({ ...prior, max_total: 420 });
  }
  const both = { ...prior, max_price: 150 };
  expect(interpret('Make it under 180 per item and mild', both).limits)
    .toEqual({ ...both, max_price: 180, max_spice: 2 });
  expect(interpret('Reduce the total budget to 300 and avoid dairy', both).limits)
    .toEqual({ ...both, max_total: 300, allergens: ['soy', 'dairy'] });
  for (const text of ['Actually under 500 or 600', 'Make it under 500 per person', 'Raise budget to 200',
    'Actually under 450.50', 'Actually under 420 if possible', 'Set total budget to 500 each']) {
    expect(interpret(text, prior), text).toHaveProperty('question');
  }
  expect(interpret(refine, both)).toMatchObject({ question: 'budget', limits: both });
  expect(interpret('Do not raise my budget to 600', prior).limits?.max_total).toBe(350);
});

test('a model cannot raise the cap; a bag amendment rechecks existing lines before checkout', async () => {
  proposal = paniPuri;
  const first = await say(dinner);
  proposal = { ...paniPuri, max_total: 800 };
  const retry = await say('Show more choices', first);
  expect(retry.answer.constraints.max_total).toBe(350);
  const added = await say('Add the first one', retry);
  const raised = await say(refine, added);
  expect(raised.cart.constraints).toMatchObject({ max_total: 420, max_spice: 2 });
  const four = await say('Make it four', raised);
  expect(four.cart.total).toBe(368);
  const preview = await a.preview();
  const lowered = await say('Ab budget 300 kar do aur kam teekha', four);
  expect(lowered.cart).toMatchObject({ total: 368, constraints: { max_total: 300, max_spice: 2 } });
  expect(lowered.cart.reasons).toContain('ORDER_LIMIT');
  expect((await a.place(preview.confirmation_id, 409)).code).toBe('CONFIRMATION_REVOKED');
  expect((await a.preview(422)).code).toBe('ORDER_LIMIT');
  expect((await a.call('/profile')).defaultBudget).toBe(500);
});

test('per-item amendment cannot replace the total even when the model swaps scopes', async () => {
  proposal = { ...paniPuri, max_price: 100 };
  const list = await say('Show dinner under ₹350, max ₹100 each');
  const unclear = await say(refine, list);
  expect(unclear.answer.question).toBe('budget');
  proposal = { ...paniPuri, max_total: 125, max_price: 100 };
  const scoped = await say('Make it under ₹125 per item', unclear);
  expect(scoped.answer.constraints).toMatchObject({ max_price: 125, max_total: 350, max_spice: 2 });
  const bag = await say('Add the first one', scoped);
  const revised = await say('Set the total budget to ₹420', bag);
  expect(revised.cart.constraints).toMatchObject({ max_price: 125, max_total: 420 });
  const blocked = await say('Lower the per-item budget to ₹80', revised);
  expect(blocked.cart.constraints).toMatchObject({ max_price: 80, max_total: 420 });
  expect(blocked.cart.reasons).toContain('ITEM_LIMIT');
});

test('compound amendment cannot revise a bag changed by another client', async () => {
  proposal = paniPuri;
  const list = await say(dinner);
  const added = await say('Add the first one', list);
  await a.add({ restaurantId: 'R109', dishId: added.cart.items[0].dish_id });
  const conflict = await say(refine, added);
  expect(conflict.answer.question).toBe('cart');
  expect(conflict.cart).toMatchObject({ total: 184, constraints: { max_total: 350 } });
  expect(conflict.cart.constraints.max_spice).toBeUndefined();
});
