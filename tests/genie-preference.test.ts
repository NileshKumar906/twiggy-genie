import { expect, test } from 'vitest';
import { shop } from './shop.ts';

let filters: Record<string, unknown> = {};
const { a } = shop({ model: 'fixture', localRanking: true, async complete() {
  return { finish: 'tool', usage: { input: 5, cached: 0, output: 3 },
    call: { name: 'search_restaurants', args: filters, id: 'search' } };
} }, () => {});
const say = (message: string, prior?: { continuation: string }) =>
  a.call('/genie', 'POST', { message, continuation: prior?.continuation });

test('explicit indecision overrides a directionless proposal, but not an actionable conversation', async () => {
  for (const message of ["I don't know what I want.", 'Help me decide what to eat.',
    'I am not sure whether I want snacks or dinner.', 'Hmm, maybe something to eat? Not sure what.']) {
    filters = { sort: 'recommended' };
    const reply = await say(message);
    expect(reply.answer.question).toBe('preference');
    expect(reply.assistance).toBe('deterministic');
    expect(reply.progress.some((e: { action: string }) => e.action === 'search')).toBe(false);
  }
  filters = { dish_name: 'dosa' };
  const prior = await say('Show me dosa');
  filters = { dish_name: 'dosa', sort: 'rating' };
  expect((await say('Help me decide what to eat.', prior)).answer.kind).toBe('recommendations');
});

test('broad discovery remains actionable, price ranking survives and a model zero floor does not become a cart limit', async () => {
  for (const message of ['Show me some popular food nearby.', 'Recommend something vegetarian.',
    'Anything South Indian will do.', 'Surprise me with something affordable.', 'Show me what is available.']) {
    filters = { cuisine: 'South Indian', min_spice: 0, sort: 'price' };
    const reply = await say(message);
    expect(reply.answer.kind).toBe('recommendations');
    expect(reply.answer.constraints.min_spice).toBeUndefined();
    const prices = reply.answer.options.map((o: { dish: { price: number } }) => o.dish.price);
    // An unrequested model price sort is a guess; an affordable request is not.
    if (/affordable/.test(message)) expect(prices).toEqual([...prices].sort((x, y) => x - y));
  }
});
