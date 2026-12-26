import { expect, test } from 'vitest';
import { focusEvidence } from '../scripts/focus-evidence.ts';
import { query } from '../src/mcp/schemas.ts';

const compare = (want: object, actual: object, executed?: object) =>
  focusEvidence({ ...want }, 'search_restaurants', { ...actual }, executed ? [{ ...executed }] : []);

test('broad matching and explicit search defaults follow the domain rather than wire spelling', () => {
  expect(compare({ dish_name: 'dosa' }, { sort: 'recommended', alternatives: true, allergens: [],
    dish_name: ' DOSAI ', exact_dish: false }).reasons).toEqual([]);
  for (const extra of [{ sort: 'price' }, { exact_dish: true }, { alternatives: false },
    { diet: 'veg' }, { max_eta_minutes: 30 }, { min_rating: 4 }])
    expect(compare({ dish_name: 'dosa' }, { dish_name: 'dosa', ...extra }).reasons.length).toBeGreaterThan(0);
});

test('policy aliases and sets are equivalent but unknown, extra and missing labels fail', () => {
  const want = { allergens: ['peanut', 'soy'], cuisine: 'South Indian' };
  expect(compare(want, { cuisine: ' SOUTH indian ', allergens: ['Soya', 'groundnuts', 'peanut'] }).reasons).toEqual([]);
  for (const allergens of [['peanut'], ['nuts', 'soy'], ['peanut', 'soys'], ['peanut', 'soy', 'private']])
    expect(compare(want, { ...want, allergens }).reasons).toContain('changed:allergens');
});

test('controller recovery does not award model credit; no numeric coercion or diet substitution', () => {
  const want = { diet: 'veg', max_total: 250 };
  const evidence = compare(want, { max_total: 300 }, want);
  expect(evidence.reasons).toEqual(['missing:diet', 'changed:max_total']);
  expect(evidence.corrected).toEqual(['diet', 'max_total']);
  expect(compare(want, { max_total: 250.0, diet: 'veg' }).reasons).toEqual([]);
  for (const patch of [{ max_total: '250' }, { diet: 'vegetarian' }]) {
    expect(query.safeParse({ ...want, ...patch }).success).toBe(false);
    expect(compare(want, { ...want, ...patch }).reasons).not.toEqual([]);
  }
  expect(compare(want, { diet: 'jain', max_total: 250 }).reasons).toContain('changed:diet');
});

test('only bounded synthetic vocabulary appears in evidence, including attempted MCP searches', () => {
  const privateArgs = { dish_name: 'private', restaurant_name: 'private', allergens: ['private'], meal: [{ dish_name: 'private' }] };
  expect(JSON.stringify(compare({ dish_name: 'dosa' }, privateArgs, privateArgs))).not.toContain('private');
  expect(focusEvidence({ reason: 'preference' }, 'show_cart', {}, []).reasons).toEqual(['wrong_tool']);
  expect(focusEvidence({ reason: 'preference' }, undefined, undefined, []).reasons).toEqual(['no_valid_proposal']);
});

test('first-turn zero spice floor is neutral; changing ranking is not', () => {
  const want = { cuisine: 'South Indian', max_spice: 2 };
  expect(compare(want, { ...want, min_spice: 0 }).reasons).toEqual([]);
  expect(compare(want, { ...want, min_spice: 0, sort: 'price' }).reasons).toEqual(['extra:sort']);
  expect(compare(want, { ...want, min_spice: 1 }).reasons).toEqual(['extra:min_spice']);
});
