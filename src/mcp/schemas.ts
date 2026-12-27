import { z } from 'zod';
import { orderStatus } from '../db/schema.ts';
import { amount as quantity, restrictions } from '../domain/context.ts';
import { meal } from '../domain/meals.ts';
import { restaurantId } from '../domain/search.ts';

export const empty = z.strictObject({});
export const dishId = z.string().regex(/^D\d{4}$/);
const rupees = quantity.describe('Integer Indian rupees (INR).');
const spice = z.int().min(0).max(5);
const rating = z.number().min(0).max(5);
const strings = z.array(z.string());
const minutes = z.int().nonnegative();
const instant = z.iso.datetime();
const term = z.string().trim().min(1).max(120);

const limits = {
  diet: restrictions.shape.diet.describe('Search intersects with saved and active restrictions. Edits only tighten unless explicitly revised.'),
  allergens: restrictions.shape.allergens.describe('Additional exclusions; unknown allergens block ordering.'),
  max_price: rupees.optional().describe('Inclusive unit price cap in INR.'),
  max_total: rupees.optional().describe('Inclusive whole-order cap in INR.'),
  max_eta_minutes: quantity.optional(), min_spice: spice.optional(), max_spice: spice.optional(),
};
export const constraints = z.strictObject(limits);
export const wireLimit = { diet: 'diet', orderLimit: 'max_total', itemLimit: 'max_price',
  maxEta: 'max_eta_minutes', minSpice: 'min_spice', maxSpice: 'max_spice' } as const;
const cartRevision = z.string().regex(/^[a-f0-9]{64}$/);
const expected_revision = cartRevision.optional().describe('Apply only to this view_cart revision; refresh on CART_CHANGED.');
export const revision = constraints.extend({
  expected_revision,
  revise: z.boolean().optional().describe('True only with explicit authorization to revise named temporary restrictions.'),
  reset: z.array(z.enum(wireLimit)).min(1).max(6).optional().describe('With revise=true only: remove named temporary caps or diet.'),
});
export function toLimits(args: z.infer<typeof constraints>) {
  return { diet: args.diet, allergens: args.allergens, itemLimit: args.max_price, orderLimit: args.max_total,
    maxEta: args.max_eta_minutes, minSpice: args.min_spice, maxSpice: args.max_spice };
}
export const query = z.strictObject({
  meal: meal.optional().describe('One or two slots for a new single-restaurant meal. Put dish_name inside slots, use quantity for repeats. Two slots require distinct base dishes. Default cheapest total.'),
  restaurant_id: restaurantId.optional(), restaurant_name: term.optional().describe('Exact name, case insensitive.'),
  restaurant_contains: term.optional(), dish_name: term.optional().describe('All whole words, common food variants and plurals. exact_dish requires the literal full name.'),
  exact_dish: z.boolean().optional(), cuisine: term.optional(), min_rating: rating.optional(),
  include_closed: z.boolean().optional().describe('List otherwise matching closed restaurants separately.'),
  sort: z.enum(['recommended', 'rating', 'price', 'eta']).optional(), limit: z.int().min(1).max(20).default(8), ...limits,
});
// Keep this opt-in presentation hint out of model proposals and manual browse input.
export const searchQuery = query.extend({
  recommendation_context: z.enum(['meal', 'variety']).optional()
    .describe('Diversify recommended results; meal favors mains. Explicit price, rating and ETA orders take precedence.'),
});
export const menuInput = z.strictObject({ restaurant_id: restaurantId, eligible_only: z.boolean().default(false) });
const line = { dish_id: dishId, restaurant_id: restaurantId.optional(), quantity, expected_revision,
  expected_unit_price: rupees.optional().describe('Refuse a changed catalogue price; never sets the price.') };
export const add = z.strictObject({ ...line, quantity: quantity.default(1), ...limits,
  companion: z.strictObject({ dishId, quantity, price: rupees }).optional().describe('Second line of one approved meal, price checked atomically. Not with replace_cart.'),
  replace_cart: z.boolean().optional().describe('Only with explicit approval: atomically replace ALL lines, retaining limits.') });
export const set = z.strictObject(line);
export const swap = z.strictObject({ ...line, from_dish_id: dishId });
export const remove = z.strictObject({ dish_id: dishId, expected_revision });
export const clear = z.strictObject({ confirm_clear: z.literal(true), expected_revision });
export const place = z.strictObject({ confirmation_id: z.uuid(),
  acknowledgement: z.uuid().optional().describe('Only after explicit second approval: challenge from RECONFIRMATION_REQUIRED.') });
export const orderId = z.strictObject({ order_id: z.uuid() });

const restaurant = z.strictObject({ restaurant_id: restaurantId, name: z.string(), cuisine: z.string(),
  city: z.string(), rating, is_open: z.boolean() });
const dish = z.strictObject({ dish_id: dishId, name: z.string(), price: rupees, rating,
  veg_type: z.enum(['veg', 'egg', 'nonveg']), jain_friendly: z.boolean(), allergens: strings,
  spice_level: spice, prep_minutes: minutes, eta_minutes: minutes, eligible: z.boolean(), reasons: strings, warnings: strings });
const effective = constraints.extend({ diet: restrictions.shape.diet.unwrap(), allergens: strings,
  unsupported_allergens: strings, default_budget: rupees.nullable() });
const item = z.strictObject({ dish_id: dishId, name: z.string().min(1).nullable(), quantity, unit_price: rupees, subtotal: rupees });
export const results = z.strictObject({
  combinations: z.array(z.strictObject({ restaurant_id: restaurantId, items: z.array(item).max(2),
    total: rupees, eta_minutes: minutes, rating })).max(5).optional(),
  meal_status: z.enum(['FOUND','TOTAL_LIMIT','NO_ELIGIBLE_COMBINATION']).optional(),
  restaurants: z.array(restaurant.extend({ supporting_dish_id: dishId })).max(20),
  retained: strings, available_cuisines: strings, alternatives: z.array(dish.extend({ restaurant, differs: z.enum(['dish', 'restaurant', 'cuisine']) })).max(3),
  matches: z.array(dish.extend({ restaurant_id: restaurantId })).max(20),
  unavailable: z.array(restaurant).max(20), total_matches: z.int().nonnegative(),
  excluded: z.record(z.string(), z.int().nonnegative()), effective, message: z.string(),
});
export const menu = z.strictObject({ restaurant, dishes: z.array(dish).max(25), effective });
// A present name/address is nonempty. This also emits portable anyOf branches rather than a type array.
const nullableText = z.string().min(1).nullable();

const items = z.array(item).max(25);
export const cart = z.strictObject({ restaurant: restaurant.nullable(), items, empty: z.boolean(),
  cart_revision: cartRevision.optional(), cart_version: z.int().nonnegative(), subtotal: z.int().nonnegative(), total: z.int().nonnegative(),
  eta_minutes: minutes, constraints, effective, warnings: strings, reasons: strings, additional_confirmation: z.boolean() });
export const preview = cart.extend({ confirmation_id: z.uuid(), expires_at: instant, message: z.string(),
  destination: z.strictObject({ city: z.string(), address: nullableText, lat: z.number(), lng: z.number(),
    reference: z.enum(['CITY_CENTRE', 'SAVED_ADDRESS']) }) });
// One object root for clients that cannot advertise a top-level union. Validate both variants before sending.
const outcome = { total: rupees, message: z.string() };
export const placed = z.strictObject({ ...outcome, code: z.literal('PLACED'), order_id: z.uuid(),
  status: z.literal('PLACED'), items, eta_minutes: minutes, created_at: instant, warnings: strings });
export const challenge = z.strictObject({ ...outcome, code: z.literal('RECONFIRMATION_REQUIRED'),
  confirmation_id: z.uuid(), challenge: z.uuid(), expires_at: instant });
export const placement = z.strictObject({ ...placed.partial().shape, ...challenge.partial().shape,
  ...outcome, code: z.enum(['PLACED', 'RECONFIRMATION_REQUIRED']) });
const status = z.enum(orderStatus.enumValues);
export const tracking = z.strictObject({ order_id: z.uuid(), status, items, total: rupees, eta_minutes: minutes,
  remaining_minutes: minutes, can_cancel: z.boolean(), seconds_per_minute: quantity,
  timeline: z.array(z.strictObject({ status, at: instant })).max(5) });
