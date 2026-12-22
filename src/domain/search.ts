import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.ts';
import { dishes, restaurants } from '../db/schema.ts';
import { projectRestaurant } from './catalogue.ts';
import { context, effective, restrictions, mergeLimits, type Profile } from './context.ts';
import { DomainError, type Failure } from './errors.ts';
import { estimateMinutes } from './eta.ts';
import { checkDelivery, evaluateDish } from './policy.ts';

type Pair = { dish: typeof dishes.$inferSelect; restaurant: typeof restaurants.$inferSelect };
export function describe({ restaurant, dish }: Pair, profile: Profile, rules: ReturnType<typeof effective>) {
  const { id, name, price, rating, veg_type, jain_friendly, allergens, spice_level, prep_minutes } = dish;
  const etaMinutes = estimateMinutes(profile, restaurant, prep_minutes);
  const reasons: Failure[] = [...checkDelivery(restaurant, profile.city, 1).reasons, ...evaluateDish(dish, rules).reasons];
  if (rules.itemLimit !== undefined && price > rules.itemLimit) reasons.push('ITEM_LIMIT');
  if (rules.orderLimit !== undefined && price > rules.orderLimit) reasons.push('ORDER_LIMIT');
  if (rules.maxEta !== undefined && etaMinutes > rules.maxEta) reasons.push('ETA_LIMIT');
  if (rules.maxSpice !== undefined && spice_level > rules.maxSpice) reasons.push('SPICE_LIMIT');
  return { id, name, price, rating, veg_type, jain_friendly, allergens, spice_level, prep_minutes,
    etaMinutes, eligible: !reasons.length, reasons,
    warnings: profile.defaultBudget !== null && price > profile.defaultBudget ? ['ABOVE_DEFAULT_BUDGET'] : [] };
}

export const restaurantId = z.string().regex(/^R\d{3}$/);
const term = z.string().trim().min(1).max(120).transform(value => value.toLowerCase());
const filters = z.strictObject({
  restaurantId: restaurantId.optional(), restaurantName: term.optional(), dishName: term.optional(),
  restaurantContains: term.optional(), includeClosed: z.boolean().default(false), exactDish: z.boolean().default(false),
  cuisine: term.optional(), minRating: z.number().min(0).max(5).optional(),
  constraints: restrictions.default({}), limit: z.int().min(1).max(100).default(20),
  sort: z.enum(['rating', 'price', 'eta']).default('rating'),
});

export async function search(db: Db, userId: string, input: unknown) {
  const query = filters.parse(input);
  return db.transaction(async tx => {
    const { profile, limits } = await context(tx, userId);
    const rules = effective(profile, mergeLimits(profile, limits, query.constraints));
    // One city is ~500 dishes in v1. Inspect all candidates before limiting so exclusions are meaningful.
    const rows = await tx.select({ dish: dishes, restaurant: restaurants }).from(restaurants)
      .innerJoin(dishes, eq(dishes.restaurant_id, restaurants.id)).where(eq(restaurants.city, profile.city));
    const excluded: Record<string, number> = {};
    const count = (reason: string) => { excluded[reason] = (excluded[reason] ?? 0) + 1; };
    const matches = [];
    const closed = new Map<string, ReturnType<typeof projectRestaurant>>();
    for (const row of rows) {
      const r = row.restaurant;
      if ((query.restaurantId && r.id !== query.restaurantId)
        || (query.restaurantContains && !r.name.toLowerCase().includes(query.restaurantContains))
        || (query.restaurantName && r.name.toLowerCase() !== query.restaurantName)) {
        count('RESTAURANT_MISMATCH'); continue;
      }
      if (query.cuisine && r.cuisine.toLowerCase() !== query.cuisine) { count('CUISINE_MISMATCH'); continue; }
      const name = row.dish.name.toLowerCase();
      if (query.dishName && (query.exactDish ? name !== query.dishName : !name.includes(query.dishName))) {
        count('DISH_MISMATCH'); continue;
      }
      if (query.minRating !== undefined && r.rating < query.minRating) { count('RATING_LIMIT'); continue; }
      const dish = describe(row, profile, rules);
      if (!dish.eligible) {
        dish.reasons.forEach(count);
        if (query.includeClosed && dish.reasons.length === 1 && dish.reasons[0] === 'RESTAURANT_CLOSED') {
          closed.set(r.id, projectRestaurant(r));
        }
        continue;
      }
      matches.push({ restaurant: projectRestaurant(r), dish });
    }
    matches.sort((a, b) => (query.sort === 'price' ? a.dish.price - b.dish.price
      : query.sort === 'eta' ? a.dish.etaMinutes - b.dish.etaMinutes : 0)
      || b.restaurant.rating - a.restaurant.rating || b.dish.rating - a.dish.rating
      || a.dish.id.localeCompare(b.dish.id, 'en'));
    // First hit per restaurant is its best eligible dish for this sort, before the dish page is cut.
    const ranked = new Map<string, typeof matches[number]>();
    for (const hit of matches) if (!ranked.has(hit.restaurant.id)) ranked.set(hit.restaurant.id, hit);
    return { matches: matches.slice(0, query.limit), totalMatches: matches.length, excluded, effective: rules,
      restaurants: [...ranked.values()].slice(0, query.limit).map(hit => hit.restaurant),
      unavailable: [...closed.values()].sort((a, b) => a.id.localeCompare(b.id, 'en')).slice(0, query.limit) };
  });
}

export async function menu(db: Db, userId: string, id: string) {
  restaurantId.parse(id);
  return db.transaction(async tx => {
    const { profile, limits } = await context(tx, userId);
    const [restaurant] = await tx.select().from(restaurants).where(eq(restaurants.id, id)).for('share');
    if (!restaurant) throw new DomainError('NOT_FOUND');
    const rows = await tx.select().from(dishes).where(eq(dishes.restaurant_id, id)).orderBy(dishes.id);
    const rules = effective(profile, limits);
    return { restaurant: projectRestaurant(restaurant), effective: rules,
      dishes: rows.map(dish => describe({ restaurant, dish }, profile, rules)) };
  });
}
