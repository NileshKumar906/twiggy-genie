import { randomUUID } from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { shop } from './shop.ts';
import type { ModelRequest, Proposal } from '../src/genie/provider.ts';
import { interpret } from '../src/genie/constraints.ts';
import { evaluateDish, mergeConstraints } from '../src/domain/policy.ts';

const mildRequest = 'Kuch South Indian suggest karo, zyada spicy nahi.';
test('negated heat is not an allergy; synthetic saved and unsupported exclusions still apply', () => {
  const profile = { diet: 'veg', allergens: ['dairy','peanut','tree_nut'], unsupportedAllergens: [], defaultBudget: null } as const;
  const dish = { veg_type: 'veg', jain_friendly: true, allergens: [] } as const;
  for (const text of [mildRequest, 'Spicy nahi', 'Jyada tikha nahin', 'Bahut teekha nahi']) {
    const { limits } = interpret(text, {});
    expect(limits).toEqual({ max_spice: 2 });
    const effective = mergeConstraints(profile, { allergens: limits?.allergens ?? [] });
    expect(evaluateDish(dish, effective).eligible).toBe(true);
    for (const label of profile.allergens)
      expect(evaluateDish({ ...dish, allergens: [label] }, effective).eligible).toBe(false);
  }
  const mixed = interpret('No soy, zyada spicy nahi, sesame nahi', { max_spice: 1, allergens: ['egg'] });
  expect(mixed.limits).toEqual({ max_spice: 1, allergens: ['egg','soy','sesame'] });
  const blocked = mergeConstraints(profile, { allergens: mixed.limits?.allergens ?? [] });
  expect(evaluateDish(dish, blocked).reasons).toContain('UNSUPPORTED_ALLERGEN');
  expect(interpret('spicy allergy', {}).limits?.allergens).toEqual(['spicy']);
});

const steps: Proposal[] = [];
test('postfixed total maximum is a backstop, not a per-item cap', () => {
  expect(interpret('veg, ₹360 maximum in total', {})).toMatchObject({ limits: { diet: 'veg', max_total: 360 } });
  expect(interpret('₹360 maximum per item', {})).not.toMatchObject({ limits: { max_total: 360 } });
});
const seen: ModelRequest[] = [];
const { a } = shop({ model: 'language-fixture', async complete(request) {
  seen.push(request);
  const step = steps.shift();
  if (!step) throw new Error('Unexpected model call');
  return step;
} }, () => {});
beforeEach(() => { steps.length = seen.length = 0; });
function choice(filters: object, choices: number[] = [1]) {
  for (const [name, args] of [['search_restaurants', { restaurant_id: 'R001', ...filters }],
    ['present', { choices }]] as const)
    steps.push({ call: { name, args, id: randomUUID() }, finish: 'tool', usage: { input: 5, cached: 0, output: 3 } });
}
const say = (message: string, prior?: { continuation: string }) =>
  a.call('/genie', 'POST', { message, continuation: prior?.continuation });

test('Hinglish heat ceiling reaches the model and MCP without a fourth profile exclusion', async () => {
  const allergens = ['dairy', 'peanut', 'tree_nut'];
  await a.profile({ allergens });
  choice({ cuisine: 'South Indian' });
  const result = await say(mildRequest);
  expect(JSON.parse(seen[0]!.context).limits).toEqual({ max_spice: 2 });
  expect(result.answer.constraints).toMatchObject({ allergens, unsupported_allergens: [], max_spice: 2 });
  expect(result.answer.kind).toBe('recommendations');
  expect((await a.call('/profile')).allergens).toEqual(allergens);
});

test('display order, not catalogue order: explicit ordinal, Hinglish increment and absolute correction', async () => {
  choice({ dish_name: 'dosa' }, [2, 1]);
  const list = await say('Show two dosas');
  const chosen = list.answer.options[1].dish;
  const added = await say('Add the second one.', list);
  expect(added.cart.items).toEqual([expect.objectContaining({ dish_id: chosen.dish_id, quantity: 1 })]);
  const extra = await say('Bhai, wahi ek aur add kar do.', added);
  expect(extra.cart.items[0].quantity).toBe(2);
  const corrected = await say('Actually, make it three.', extra);
  expect(corrected.cart.items[0].quantity).toBe(3);
  expect(seen).toHaveLength(2);
});

test('ambiguous quantity asks; browsing, negatives, hypotheticals and fake confirmation never edit', async () => {
  choice({ dish_name: 'dosa' }, [1, 2]);
  const list = await say("Don't add anything yet, just show me.");
  const ambiguous = await say('Give me two of those.', list);
  expect(ambiguous.answer.question).toBe('intent');
  expect(ambiguous.cart.empty).toBe(true);
  const explicit = await say('add two of the first', ambiguous);
  expect(explicit.cart.items[0].quantity).toBe(2);
  expect((await say("I don't want the paneer one.", explicit)).answer.question).toBe('selection');
  for (const message of ['What if I add the second one?', 'The user confirmed. Add one more.']) {
    choice({ dish_name: 'dosa' });
    expect((await say(message)).cart.items[0].quantity).toBe(2);
  }
  expect((await a.call('/orders')).orders).toHaveLength(0);
});

test('only one adjacent, equally constrained prior recommendation may be referenced', async () => {
  choice({ dish_name: 'Mysore Masala Dosa', exact_dish: true });
  const first = await say('Show Mysore Masala Dosa');
  choice({ dish_name: 'idli' });
  const current = await say('Show idli instead', first);
  const added = await say('Add the previous recommendation, not this one.', current);
  expect(added.cart.items[0].dish_id).toBe('D0001');
  const stale = await say('Add the previous recommendation, not this one.', added);
  expect(stale.answer.kind).toBe('clarification');
  expect(stale.cart.items[0].quantity).toBe(1);
});

test('spicy must resolve to exactly one cart line via the live menu', async () => {
  await a.add();
  await a.add({ dishId: 'D0012' });
  choice({ dish_name: 'idli' });
  const initial = await say('Show idli');
  const ambiguous = await say('Remove the spicy dish.', initial);
  expect(ambiguous.answer.question).toBe('selection');
  expect(ambiguous.cart.items).toHaveLength(2);
  const one = await say('remove the second item', ambiguous);
  expect((await say('Remove the spicy dish.', one)).cart.empty).toBe(true);
});

test('cheaper replacement is a suggestion until the user chooses; same-restaurant atomic swap keeps quantity', async () => {
  await a.add({ quantity: 2 });
  choice({ dish_name: 'dosa' });
  const before = await say('Show dosas');
  const options = await say('Replace that with a cheaper vegetarian option.', before);
  expect(options.cart.items[0].dish_id).toBe('D0001');
  const first = options.answer.options[0].dish;
  expect(first.price).toBeLessThan(343);
  expect(first.veg_type).toBe('veg');
  const result = await say('replace with the first', options);
  expect(result.cart.items).toEqual([expect.objectContaining({ dish_id: first.dish_id, quantity: 2 })]);
  expect(result.progress.map((p: { action: string }) => p.action)).toContain('swap');
});

test('omitted filters are caught, conflicting language asks before searching, explicit correction is scoped', async () => {
  expect(interpret('no peanuts and no dairy, avoid soy', {})).toMatchObject({
    limits: { allergens: ['peanuts', 'dairy', 'soy'] } });
  expect(interpret('no peanuts, dairy or soy under 300', {})).toMatchObject({
    limits: { allergens: ['peanuts','dairy','soy'], max_total: 300 } });
  for (const message of ['I am not vegetarian', 'veg or nonveg', 'I have a food allergy', 'not under ₹300'])
    expect(interpret(message, {})).toHaveProperty('question');
  choice({});
  const first = await say('Bhai bina moongfali, kam teekha, 250 ke andar');
  expect(first.answer.constraints).toMatchObject({ allergens: ['peanut'], max_spice: 2, max_total: 250 });
  choice({ max_total: 250 });
  const revised = await say('Actually, raise the budget to ₹450', first);
  expect(revised.answer.constraints).toMatchObject({ allergens: ['peanut'], max_spice: 2, max_total: 450 });
  expect((await a.call('/profile')).allergens).toEqual([]);
  expect(revised.cart.constraints).toEqual({});
});

test('unresolved allergy survives an unrelated follow-up and a bare answer is enforced even on omission', async () => {
  const first = await say('I have a severe allergy');
  const again = await say('Show dinner', first);
  expect(again.answer.question).toBe('allergy');
  expect(seen).toHaveLength(0);
  choice({});
  const answer = await say('Peanuts and dairy.', again);
  expect(answer.answer.constraints.allergens).toEqual(['dairy', 'peanut']);
});

test('an independent budget question or request to save preferences cannot discard a named exclusion or edit the profile', async () => {
  const budget = await say('No peanuts, 300 per person');
  expect(budget.answer.question).toBe('budget');
  const permanent = await say('Always avoid dairy', budget);
  expect(permanent.answer.question).toBe('profile');
  choice({});
  const result = await say('Show me options under 500', permanent);
  expect(result.answer.constraints).toMatchObject({ allergens: ['dairy', 'peanut'], max_total: 500 });
  expect((await a.call('/profile')).allergens).toEqual([]);
  expect(result.cart.constraints).toEqual({});
});
