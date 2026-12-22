import type { restaurants } from '../db/schema.ts';

// Explicit allowlist, not a denylist of known prompt injection phrases.
export function projectRestaurant(row: typeof restaurants.$inferSelect) {
  const { id, name, city, cuisine, rating, is_open, price_band } = row;
  return { id, name, city, cuisine, rating, is_open, price_band, summary: cuisine + ' in ' + city };
}
