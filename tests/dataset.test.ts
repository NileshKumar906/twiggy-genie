import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { verifyDataset } from '../scripts/dataset.ts';

function read(file: string) {
  return readFileSync(new URL('../data/' + file, import.meta.url), 'utf8');
}

const data = {
  restaurants: JSON.parse(read('restaurants.json')) as unknown[],
  dishes: JSON.parse(read('dishes.json')) as Record<string, unknown>[],
  intents: JSON.parse(read('intents.json')) as unknown[],
  restaurantCsv: read('restaurants.csv'),
  dishCsv: read('dishes.csv'),
};

test('v1 verifies with a warning rather than silently changing zero spice levels', () => {
  const report = verifyDataset(data);
  expect(report.status).toBe('pass_with_warnings');
  expect(report.verified.spice).toEqual({ min: 0, max: 5, zeroCount: 430 });
  expect(report.verified.descriptionMatches.flatMap(m => m.restaurantIds)).toHaveLength(8);
});

test.each([
  { price: 0 }, { prep_minutes: -1 }, { spice_level: 6 },
  { veg_type: 'unknown' }, { allergens: ['unknown'] },
])('rejects malformed dish fields before CSV comparison: %j', fields => {
  const dishes = [{ ...data.dishes[0], ...fields }, ...data.dishes.slice(1)];
  expect(() => verifyDataset({ ...data, dishes })).toThrow(/"dishes"/);
});

test('reports duplicate IDs and broken references separately from CSV drift', () => {
  const duplicate = [data.restaurants[1], ...data.restaurants.slice(1)];
  expect(() => verifyDataset({ ...data, restaurants: duplicate })).toThrow('duplicate ID');
  const dishes = [{ ...data.dishes[0], restaurant_id: 'R999' }, ...data.dishes.slice(1)];
  expect(() => verifyDataset({ ...data, dishes })).toThrow('Unknown restaurant');
  const dishCsv = data.dishCsv.replace('D0001,', 'D9999,');
  expect(() => verifyDataset({ ...data, dishCsv })).toThrow('CSV mismatch');
});
