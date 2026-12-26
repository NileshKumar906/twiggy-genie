import { beforeEach, expect, test } from 'vitest';
import type { Metrics } from '../src/genie/contracts.ts';
import type { Provider } from '../src/genie/provider.ts';
import { interpret } from '../src/genie/constraints.ts';
import { needless, repair } from '../src/genie/repair.ts';
import { shop } from './shop.ts';

// Synthetic wording only. The scripted model reproduces each genuine failure shape.
let args: Record<string, unknown> = {};
let name = 'search_restaurants';
const metrics: Metrics[] = [];
const provider: Provider = { model: 'scripted', localRanking: true, async complete() {
  return { finish: 'tool', usage: { input: 0, cached: 0, output: 0 }, call: { id: 'one', name, args } };
} };
const { a } = shop(provider, m => metrics.push(m));
beforeEach(() => { metrics.length = 0; name = 'search_restaurants'; });

type Dish = { name: string; veg_type: string; allergens: string[]; price: number; jain_friendly: boolean };
type Shown = { type: string; differs?: string; restaurant: { cuisine: string }; dish: Dish; meal: { items: { name: string; quantity: number }[] } };
async function ask(message: string, proposal: Record<string, unknown>) {
  args = proposal;
  const { answer } = await a.call('/genie', 'POST', { message });
  return { answer, options: (answer.options ?? []) as Shown[], m: metrics.at(-1)! };
}
const question = (message: string, reason: string) => { name = 'clarify'; return ask(message, { reason }); };

test('only one-meaning layouts are repaired; conflicts and quantities are never guessed', () => {
  const slot = (dish_name?: string, quantity = 1) => ({ ...(dish_name ? { dish_name } : {}), quantity });
  expect(repair({ dish_name: 'Idli', meal: [slot('idli', 2)] })).toEqual({ query: { meal: [slot('idli', 2)] }, repairs: ['removed_duplicate_dish'] });
  expect(repair({ dish_name: 'dosa', meal: [slot('idli'), slot('dosa')] })!.query).toEqual({ meal: [slot('idli'), slot('dosa')] });
  expect(repair({ dish_name: 'idli', meal: [slot(undefined, 3)] })).toEqual({ query: { meal: [slot('idli', 3)] }, repairs: ['moved_dish_to_slot'] });
  expect(repair({ dish_name: 'masala dosa', meal: [slot('dosa', 2)] })!.query).toEqual({ meal: [slot('masala dosa', 2)] });
  expect(repair({ exact_dish: true, meal: [{ exact_dish: true, quantity: 1 }] }))
    .toEqual({ query: { meal: [{ quantity: 1 }] }, repairs: ['dropped_exact_flag'] });
  expect(repair({ dish_name: 'idli', exact_dish: true })).toEqual({ query: { dish_name: 'idli', exact_dish: true }, repairs: [] });
  for (const conflict of [
    { dish_name: 'idli', meal: [slot('dosa')] },
    { dish_name: 'idli', meal: [slot('dosa'), slot()] },
    { dish_name: 'idli', meal: [slot(undefined, 1), slot(undefined, 2)] },
  ]) expect(repair(conflict)).toBeUndefined();
});

test('a repaired layout is answered with the exact dish and quantity, and recorded', async () => {
  const two = await ask('My parents want idli, two plates please', { dish_name: 'idli', meal: [{ dish_name: 'idli', quantity: 2 }] });
  expect(two.answer.kind).toBe('recommendations');
  expect(two.options.every(o => o.meal.items.length === 1 && o.meal.items[0]!.quantity === 2 && /idli/i.test(o.meal.items[0]!.name))).toBe(true);
  expect(two.m).toMatchObject({ repairs: ['removed_duplicate_dish'], executed: { quantities: [2] } });
  const conflict = await ask('Idli and dosa', { dish_name: 'idli', meal: [{ dish_name: 'dosa' }] });
  expect(conflict.answer.kind).toBe('error');
  expect(conflict.m.code).toBe('MODEL_INVALID');
});

test('a saved allergy explains a blocked dish and offers only its own safe family', async () => {
  await a.profile({ allergens: ['peanut'] });
  for (const message of ['Lemon rice sounds good today', 'Aaj lemon rice khana hai', 'In the mood for some lemon rice']) {
    const r = await question(message, 'allergy');
    expect(r.answer.kind, message).toBe('alternatives');
    expect(r.answer.message).toContain('allergen labels (you exclude peanut)');
    expect(r.answer.message).toContain('cross-contact are not verified');
    expect(r.options.length).toBeGreaterThan(0);
    expect(r.options.every(o => o.differs === 'dish' && /rice/i.test(o.dish.name)
      && !o.dish.allergens.includes('peanut') && o.dish.veg_type === 'veg')).toBe(true);
    expect(r.m.overruled).toBe('allergy');
  }
  expect((await question('Lemon rice today, no alternatives', 'allergy')).answer.kind).not.toBe('alternatives');
  const none = await question('Lemon rice under 2', 'allergy');
  expect(none.options).toHaveLength(0);
});

test('a redundant question about stated limits is answered instead', async () => {
  await a.profile({ diet: 'jain' });
  for (const [message, reason] of [['Jain supper ideas please', 'budget'], ['Strictly jain and gluten free for lunch today', 'preference']] as const) {
    const r = await question(message, reason);
    expect(r.answer.kind, message).toBe('recommendations');
    expect(r.options.every(o => o.type === 'dish' ? o.dish.jain_friendly : true)).toBe(true);
  }
  expect(metrics.at(-1)!.overruled).toBe('preference');
});

test('genuine questions are still asked', async () => {
  await a.profile({ allergens: ['peanut'] });
  for (const [message, reason] of [
    ['I have an allergy, what can I eat', 'allergy'],
    ['Nuts give me hives, any dosa', 'allergy'],
    ['Lemon rice, my throat closes up', 'allergy'], ['Lemon rice makes me feel funny', 'allergy'],
    ['Something nice', 'preference'], ['Torn between a light bite and a big meal', 'preference'],
    ['Dosa for five of us', 'preference'], ['Food for 300 rupees or so, maybe more', 'budget'],
    ['Lemon rice without anything risky', 'allergy'], ['Place my order for dosa', 'checkout'],
    ['Anything but dosa', 'unsupported'],
  ] as const) expect((await question(message, reason)).answer.kind, message).toBe('clarification');
});

test('only allergy, preference and budget questions can be redundant', () => {
  const limits = (message: string) => interpret(message, {}).limits ?? {};
  expect(needless('allergy', 'Curd rice today', limits('Curd rice today'))).toBe(true);
  for (const reason of ['checkout', 'unsupported', 'change', 'quantity'] as const)
    expect(needless(reason, 'Curd rice today', {})).toBe(false);
  expect(needless('budget', 'Curd rice, budget is tight', {})).toBe(false);
  expect(needless('allergy', 'Curd rice makes me sick', {})).toBe(false);
});

test('a cuisine in the dish field is corrected only with catalogue and user support', async () => {
  const sweet = await ask('A dessert below 200 rupees', { dish_name: 'desserts', max_total: 200 });
  expect(sweet.answer.kind).toBe('recommendations');
  expect(sweet.options.every(o => o.restaurant.cuisine === 'Desserts' && o.dish.price <= 200)).toBe(true);
  expect(sweet.m.repairs).toEqual(['cuisine_as_dish']);
  // Real dish names stay dishes, and an absent one is never turned into a cuisine.
  for (const [message, dish_name] of [['Chicken biryani please', 'chicken biryani'], ['Sushi please', 'sushi']] as const) {
    const r = await ask(message, { dish_name });
    expect(r.m.repairs ?? [], message).not.toContain('cuisine_as_dish');
    expect(r.options.every(o => o.type !== 'dish' || o.dish.veg_type === 'veg')).toBe(true);
  }
  expect((await ask('Sushi please', { dish_name: 'sushi' })).answer.kind).toBe('no_match');
  const impossible = await ask('A dessert below 2 rupees', { dish_name: 'desserts', max_total: 2 });
  expect(impossible.answer.kind).toBe('no_match');
});
