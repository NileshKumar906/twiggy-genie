import { z } from 'zod';
import { diets, normalizeAllergens, positiveInteger } from './policy.ts';

// Approximate city centres, not verified delivery coordinates.
const centres = {
  Bengaluru: [12.9716, 77.5946], Mumbai: [19.076, 72.8777], Delhi: [28.6139, 77.209],
  Hyderabad: [17.385, 78.4867], Chennai: [13.0827, 80.2707], Pune: [18.5204, 73.8567],
} as const;
type City = keyof typeof centres;
const cities = new Map<string, City>([
  ['bangalore', 'Bengaluru'], ['new delhi', 'Delhi'], ['bombay', 'Mumbai'], ['madras', 'Chennai'],
]);
for (const city of Object.keys(centres) as City[]) cities.set(city.toLowerCase(), city);

const fields = {
  city: z.string().trim().max(64).transform(s => cities.get(s.toLowerCase().replace(/\s+/g, ' ')))
    .pipe(z.enum(Object.keys(centres) as City[])),
  diet: z.enum(diets),
  allergens: z.array(z.string().trim().min(1).max(80).regex(/^[^\x00-\x1f]+$/)).max(32),
};
const budget = z.number().refine(positiveInteger);
export const evaluationInput = z.strictObject({ ...fields, budget: budget.optional() }).transform(input => {
  const [lat, lng] = centres[input.city];
  return { city: input.city, diet: input.diet, defaultBudget: input.budget ?? null,
    address: null, lat, lng, ...normalizeAllergens(input.allergens) };
});

export const profileInput = z.strictObject({
  ...fields, address: z.string().trim().min(1).max(500).regex(/^[^\x00]+$/),
  lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180),
  defaultBudget: budget.nullable(),
}).transform(input => ({ ...input, ...normalizeAllergens(input.allergens) }));
