import { recommend } from './recommend.ts';
import { meal, selectMeals } from './meals.ts';
import { baseName, dishMatcher, words } from './terms.ts';
import { eq, sql } from 'drizzle-orm';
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
  if (spice_level < (rules.minSpice ?? 0) || spice_level > (rules.maxSpice ?? 5)) reasons.push('SPICE_LIMIT');
  return { id, name, price, rating, veg_type, jain_friendly, allergens, spice_level, prep_minutes,
    etaMinutes, eligible: !reasons.length, reasons,
    warnings: profile.defaultBudget !== null && price > profile.defaultBudget ? ['ABOVE_DEFAULT_BUDGET'] : [] };
}

export const restaurantId = z.string().regex(/^R\d{3}$/);
const term = z.string().trim().min(1).max(120).transform(value => value.toLowerCase());
const filters = z.strictObject({
  meal: meal.optional(), restaurantId: restaurantId.optional(), restaurantName: term.optional(), dishName: term.optional(),
  restaurantContains: term.optional(), includeClosed: z.boolean().default(false), exactDish: z.boolean().default(false),
  cuisine: term.optional(), minRating: z.number().min(0).max(5).optional(),
  recommendationContext: z.enum(['meal', 'variety']).optional(),
  constraints: restrictions.default({}), limit: z.int().min(1).max(100).default(20),
  sort: z.enum(['recommended', 'rating', 'price', 'eta']).default('recommended'),
});


export type Hit = { restaurant: ReturnType<typeof projectRestaurant>; dish: ReturnType<typeof describe> };
type Candidate = Hit & { relevance: number };

function ranked<T extends Candidate>(hits: T[], query: z.infer<typeof filters>) {
  const byRecommendation = query.sort === 'recommended';
  const quality = (h: Candidate) => h.restaurant.rating + h.dish.rating
    - h.dish.etaMinutes / 100 - h.dish.price / 2000;
  hits.sort((a, b) => (query.sort === 'price' ? a.dish.price - b.dish.price
    : query.sort === 'eta' ? a.dish.etaMinutes - b.dish.etaMinutes
    : byRecommendation ? a.relevance - b.relevance || quality(b) - quality(a) : 0)
    || b.restaurant.rating - a.restaurant.rating || b.dish.rating - a.dish.rating
    || a.dish.id.localeCompare(b.dish.id, 'en'));
  if (!byRecommendation) return hits;
  if (query.recommendationContext) {
    return recommend(hits, h => ({ venue: h.restaurant.id, names: [h.dish.name], relevance: h.relevance }),
      query.dishName ? 'variety' : query.recommendationContext);
  }
  if (query.restaurantId || query.restaurantName) return hits;
  // Never demote a literal query match below a weaker one. Backfill rather than discarding results.
  const seen = new Set<string>();
  const counts = new Map<string, number>();
  const tiers = hits.map(hit => {
    const id = hit.restaurant.id;
    const key = id + ':' + baseName(hit.dish.name);
    const count = counts.get(id) ?? 0;
    const tier = seen.has(key) ? 2 : count >= 2 ? 1 : 0;
    seen.add(key);
    if (!tier) counts.set(id, count + 1);
    return { hit, tier };
  });
  return tiers.sort((a, b) => a.hit.relevance - b.hit.relevance || a.tier - b.tier).map(t => t.hit);
}

export async function search(db: Db, userId: string, input: unknown) {
  const query = filters.parse(input);
  if ((query.exactDish && !query.dishName) || (query.meal && (query.dishName || query.meal.some(slot => slot.exact_dish && !slot.dish_name)))) {
    throw new DomainError('INVALID_CONSTRAINT');
  }
  const relevance = dishMatcher(query.dishName, query.exactDish);
  const cuisine = query.cuisine && words(query.cuisine);
  const contains = query.restaurantContains && words(query.restaurantContains);
  return db.transaction(async tx => {
    const { profile, limits } = await context(tx, userId);
    const rules = effective(profile, mergeLimits(profile, limits, query.constraints, 'search'));
    const retained = (['diet', 'orderLimit', 'itemLimit', 'maxEta', 'minSpice', 'maxSpice'] as const)
      .filter(key => query.constraints[key] !== undefined && query.constraints[key] !== rules[key]);
    // One row per restaurant avoids decoding the same restaurant (including raw text) 25 times.
    // v1 dish columns use the same snake_case keys as PostgreSQL. Never expose raw rows.
    const menus = await tx.select({ restaurant: restaurants, items: sql<Pair['dish'][]>`json_agg(${dishes})` })
      .from(restaurants).innerJoin(dishes, eq(dishes.restaurant_id, restaurants.id))
      .where(eq(restaurants.city, profile.city)).groupBy(restaurants.id);
    const excluded: Record<string, number> = {};
    const count = (reason: string) => { excluded[reason] = (excluded[reason] ?? 0) + 1; };
    const direct: Candidate[] = [];
    const options: (Candidate & { differs: 'dish' | 'cuisine' | 'restaurant' })[] = [];
    const cuisines = new Set<string>();
    const closed = new Map<string, ReturnType<typeof projectRestaurant>>();
    for (const {restaurant: r, items} of menus) for (const source of items) {
      const restaurantMismatch = (query.restaurantId && r.id !== query.restaurantId)
        || (query.restaurantContains && (!contains || !words(r.name).includes(contains)))
        || (query.restaurantName && r.name.toLowerCase() !== query.restaurantName);
      const cuisineMismatch = query.cuisine && words(r.cuisine) !== cuisine;
      const score = relevance(source.name);
      const mismatch = restaurantMismatch ? 'RESTAURANT_MISMATCH' : cuisineMismatch ? 'CUISINE_MISMATCH'
        : score === 2 ? 'DISH_MISMATCH' : undefined;
      if (mismatch) count(mismatch);
      if (query.minRating !== undefined && r.rating < query.minRating) {
        if (!mismatch) count('RATING_LIMIT');
        continue;
      }
      const dish = describe({restaurant:r,dish:source}, profile, rules);
      if (!dish.eligible) {
        if (mismatch) continue;
        dish.reasons.forEach(count);
        if (query.includeClosed && dish.reasons.length === 1 && dish.reasons[0] === 'RESTAURANT_CLOSED') {
          closed.set(r.id, projectRestaurant(r));
        }
        continue;
      }
      cuisines.add(r.cuisine);
      const hit = { restaurant: projectRestaurant(r), dish, relevance: score };
      if (!mismatch) direct.push(hit);
      else if ([restaurantMismatch, cuisineMismatch, score === 2].filter(Boolean).length === 1) {
        options.push({ ...hit, differs: restaurantMismatch ? 'restaurant' : cuisineMismatch ? 'cuisine' : 'dish' });
      }
    }
    const selection = query.meal ? selectMeals(direct, query.meal, rules.orderLimit, query.sort, query.limit,
      query.recommendationContext === 'meal') : undefined;
    const matches = query.meal ? [] : ranked(direct, query);
    const page = matches.slice(0, query.limit);
    const best = new Map<string, Hit>();
    for (const hit of page) if (!best.has(hit.restaurant.id)) best.set(hit.restaurant.id, hit);
    const alternatives = query.meal || matches.length ? [] : ranked(options, query).slice(0, 3);
    return { ...selection, matches: page, totalMatches: matches.length, excluded, effective: rules, retained, alternatives,
      availableCuisines: matches.length ? [] : [...cuisines].sort(),
      restaurants: [...best.values()].map(hit => hit.restaurant),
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
