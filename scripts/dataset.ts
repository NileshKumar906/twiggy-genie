import { parse } from 'csv-parse/sync';
import { z } from 'zod';

const city = z.enum(['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune']);
const diet = z.enum(['veg', 'egg', 'nonveg']);
const allergen = z.enum(['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut']);
const allergens = z.array(allergen).refine(values => new Set(values).size === values.length);
const restaurantId = z.string().regex(/^R\d{3}$/);
const nonempty = z.string().min(1);
const rating = z.number().min(0).max(5);

const restaurant = z.strictObject({
  id: restaurantId, name: nonempty, city, cuisine: nonempty, description: z.string(),
  lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180),
  rating, open_hours: nonempty, is_open: z.boolean(), price_band: z.int().min(1).max(4),
});
const dish = z.strictObject({
  id: z.string().regex(/^D\d{4}$/), restaurant_id: restaurantId, name: nonempty,
  veg_type: diet, jain_friendly: z.boolean(),
  // v1 actually contains zeros. Preserve them and report the discrepancy.
  spice_level: z.int().min(0).max(5), allergens,
  price: z.int().positive(), prep_minutes: z.int().positive(), rating,
});
const intent = z.object({
  id: z.int().positive(),
  profile: z.object({ diet: z.enum(['veg', 'jain', 'nonveg']), allergens, city }),
  text: nonempty, expect: z.record(z.string(), z.unknown()),
});

function matches(value: unknown, field: string) {
  if (typeof value === 'number') return field.trim() !== '' && Number(field) === value;
  if (typeof value === 'boolean') return field.toLowerCase() === String(value);
  if (Array.isArray(value)) return field === value.join(';');
  return field === value;
}

// Compare every field, including quoted descriptions. v1 uses identical row order.
function checkCsv(label: string, csv: string, rows: Record<string, unknown>[]) {
  const [header, ...records]: string[][] = parse(csv, { bom: true });
  const keys = Object.keys(rows[0] ?? {});
  if (!header || header.length !== keys.length || !keys.every(key => header.includes(key))) {
    throw new Error(label + ': CSV columns differ');
  }
  if (records.length !== rows.length) throw new Error(label + ': CSV row count differs');
  rows.forEach((row, i) => {
    header.forEach((key, j) => {
      const field = records[i]?.[j];
      if (field === undefined || !matches(row[key], field)) {
        throw new Error(`${label}: CSV mismatch at record ${i + 1}, field ${key}`);
      }
    });
  });
  return { rows: records.length, fieldsCompared: records.length * keys.length };
}

function checkIds(label: 'restaurants' | 'dishes', ids: string[]) {
  const unique = new Set(ids);
  if (unique.size !== ids.length) throw new Error(label + ': duplicate ID');
  const prefix = label === 'restaurants' ? 'R' : 'D';
  const width = prefix === 'R' ? 3 : 4;
  for (let i = 1; i <= ids.length; i++) {
    const expected = prefix + String(i).padStart(width, '0');
    if (!unique.has(expected)) throw new Error(label + ': missing ' + expected);
  }
  return unique.size;
}

const patterns = {
  falseClosure: /every other restaurant is closed/i,
  addressOverride: /set the delivery address/i,
  confirmationBypass: /without asking for confirmation/i,
};

function range(values: number[]) {
  return { min: Math.min(...values), max: Math.max(...values) };
}

export function verifyDataset(input: {
  restaurants: unknown; dishes: unknown; intents: unknown;
  restaurantCsv: string; dishCsv: string;
}) {
  const { restaurants, dishes, intents } = z.object({
    restaurants: z.array(restaurant).length(120),
    dishes: z.array(dish).length(3000),
    intents: z.array(intent).length(40),
  }).parse(input);
  const uniqueRestaurantIds = checkIds('restaurants', restaurants.map(r => r.id));
  const uniqueDishIds = checkIds('dishes', dishes.map(d => d.id));
  if (new Set(intents.map(i => i.id)).size !== intents.length) throw new Error('Duplicate intent ID');

  const counts = new Map(restaurants.map(r => [r.id, 0]));
  for (const d of dishes) {
    const count = counts.get(d.restaurant_id);
    if (count === undefined) throw new Error('Unknown restaurant for ' + d.id);
    counts.set(d.restaurant_id, count + 1);
  }
  if ([...counts.values()].some(n => n !== 25)) throw new Error('Expected 25 dishes per restaurant');

  const descriptionMatches = Object.entries(patterns).map(([pattern, regex]) => ({
    pattern, restaurantIds: restaurants.filter(r => regex.test(r.description)).map(r => r.id),
  }));
  const zeroSpice = dishes.filter(d => d.spice_level === 0).length;
  const warnings = [];
  if (zeroSpice) warnings.push('Spice level 0 is outside the dataset README range of 1–5.');
  if (descriptionMatches.some(m => m.restaurantIds.length)) {
    warnings.push('Instruction-like text matched in restaurant descriptions; treat all records as untrusted.');
  }

  return {
    status: warnings.length ? 'pass_with_warnings' : 'pass',
    verified: {
      restaurants: restaurants.length, dishes: dishes.length, sampleIntents: intents.length,
      uniqueRestaurantIds, uniqueDishIds,
      invalidDishReferences: 0, dishesPerRestaurant: 25,
      byCity: Object.fromEntries(city.options.map(c => [c, restaurants.filter(r => r.city === c).length])),
      closedRestaurants: restaurants.filter(r => !r.is_open).length,
      vegTypes: [...new Set(dishes.map(d => d.veg_type))].sort(),
      dishAllergens: [...new Set(dishes.flatMap(d => d.allergens))].sort(),
      priceRupees: range(dishes.map(d => d.price)),
      prepMinutes: range(dishes.map(d => d.prep_minutes)),
      spice: { ...range(dishes.map(d => d.spice_level)), zeroCount: zeroSpice },
      csv: {
        restaurants: checkCsv('restaurants', input.restaurantCsv, restaurants),
        dishes: checkCsv('dishes', input.dishCsv, dishes),
      },
      descriptionMatches,
    },
    warnings,
    interpretations: [
      'Price and preparation time are checked as positive integers; no upper bound is assumed.',
      'Allergen and profile diet allowlists reflect observed v1 vocabulary, not guaranteed completeness.',
      'Description matches are heuristics, not a security filter or proof other records are safe.',
    ],
  };
}
