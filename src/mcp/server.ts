import type { McpRequestContext } from '@modelcontextprotocol/server';
import type { z } from 'zod';
import type { Db } from '../db/client.ts';
import { mutateCart, viewCart } from '../domain/cart.ts';
import { placeOrder, previewOrder } from '../domain/checkout.ts';
import { readOrders } from '../domain/orders.ts';
import { menu, search } from '../domain/search.ts';
import { DomainError } from '../domain/errors.ts';
import { toolServer } from './safely.ts';
import * as schema from './schemas.ts';

type Cart = Awaited<ReturnType<typeof viewCart>>;
type Menu = Awaited<ReturnType<typeof menu>>;
function restaurant({ id, name, city, cuisine, rating, is_open }: Menu['restaurant']) {
  return { restaurant_id: id, name, city, cuisine, rating, is_open };
}
function dish({ id, etaMinutes, name, price, rating, veg_type, jain_friendly, allergens, spice_level,
  prep_minutes, eligible, reasons, warnings }: Menu['dishes'][number]) {
  return { dish_id: id, eta_minutes: etaMinutes, name, price, rating, veg_type, jain_friendly, allergens,
    spice_level, prep_minutes, eligible, reasons, warnings };
}
function limits(r: Cart['constraints']) {
  return { diet: r.diet, allergens: r.allergens, max_price: r.itemLimit, max_total: r.orderLimit,
    max_eta_minutes: r.maxEta, min_spice: r.minSpice, max_spice: r.maxSpice };
}
function effective(r: Cart['effective']) {
  return { ...limits(r), diet: r.diet, allergens: r.allergens, unsupported_allergens: r.unsupportedAllergens,
    default_budget: r.defaultBudget };
}
function item(i: { dishId: string; name: string | null; quantity: number; unitPrice: number; subtotal: number }) {
  return { dish_id: i.dishId, name: i.name, quantity: i.quantity, unit_price: i.unitPrice, subtotal: i.subtotal };
}
function cart(c: Omit<Cart, 'revision'> & { revision?: string }) {
  return { restaurant: c.restaurant && restaurant(c.restaurant), items: c.items.map(item), empty: !c.items.length,
    cart_revision: c.revision, cart_version: c.version, subtotal: c.total, total: c.total, eta_minutes: c.etaMinutes,
    constraints: limits(c.constraints), effective: effective(c.effective), warnings: c.warnings,
    reasons: c.reasons, additional_confirmation: c.additionalConfirmation };
}

// A disconnected HTTP stream can finish before the SDK's tool callback settles.
// This object is created locally per request, never read from client arguments.
export class ToolWork {
  private pending = new Set<Promise<unknown>>();
  private closed = false;

  run(fn: () => Promise<unknown>) {
    if (this.closed) throw new Error('Transport closed');
    const task = fn();
    this.pending.add(task);
    return task;
  }

  async finish() {
    this.closed = true;
    await Promise.allSettled(this.pending);
  }
}

export function buildServer({ authInfo }: McpRequestContext, db: Db, secondsPerMinute: number) {
  if (!authInfo?.clientId) throw new Error('Missing authenticated caller');
  const user = authInfo.clientId;
  const parent = typeof authInfo.extra?.parent === 'string' ? authInfo.extra.parent : undefined;
  const tracker = authInfo.extra?.work;
  if (!(tracker instanceof ToolWork)) throw new Error('Missing tool work tracker');
  const work = tracker;
  const edit = async (action: Parameters<typeof mutateCart>[2], body: object, guard?: Parameters<typeof mutateCart>[4]) =>
    cart(await mutateCart(db, user, action, body, guard));
  async function order(kind: 'track' | 'cancel', id?: string) {
    const o = await readOrders(db, user, id ? { kind, id } : { kind: 'latest' }, parent);
    if ('orders' in o) throw new Error('Expected one order');
    return { order_id: o.orderId, status: o.status, items: o.items.map(item), total: o.total,
      eta_minutes: o.etaMinutes, remaining_minutes: o.remainingMinutes, seconds_per_minute: o.secondsPerMinute,
      can_cancel: o.canCancel, timeline: o.timeline.map(t => ({ status: t.status, at: t.at.toISOString() })) };
  }
  return toolServer({ name: 'twiggy-genie', version: '0.0.1' }, register => {
    function tool<I extends z.ZodObject, O extends z.ZodObject>(name: string, description: string,
      inputSchema: I, outputSchema: O, mode: 'read' | 'write' | 'replace' | 'repeatable',
      run: (input: z.infer<I>) => Promise<unknown>) {
      register(name, { description, inputSchema, outputSchema, annotations: {
        readOnlyHint: mode === 'read', destructiveHint: mode === 'replace' || mode === 'repeatable',
        idempotentHint: mode === 'read' || mode === 'repeatable', openWorldHint: false,
      } }, async raw => {
        // Keep projection and validation inside the sanitizing boundary, before SDK serialization.
        const data = outputSchema.parse(await work.run(() => run(inputSchema.parse(raw))));
        return { structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }] };
      });
    }

    tool('search_restaurants', 'Find eligible dishes in your saved city (INR). For up to two distinct dishes or multiples use meal slots and max_total. Search only intersects restrictions. Ask before alternatives; persist limits with update_order_constraints before adding.',
      schema.searchQuery, schema.results, 'read', async q => {
        const r = await search(db, user, { meal: q.meal, restaurantId: q.restaurant_id, restaurantName: q.restaurant_name,
          restaurantContains: q.restaurant_contains, dishName: q.dish_name, exactDish: q.exact_dish,
          cuisine: q.cuisine, minRating: q.min_rating, includeClosed: q.include_closed, limit: q.limit,
          sort: q.sort, recommendationContext: q.recommendation_context, constraints: schema.toLimits(q) });
        const matches = r.matches.map(m => ({ restaurant_id: m.restaurant.id, ...dish(m.dish) }));
        return { combinations: r.combinations, meal_status: r.mealStatus, matches, total_matches: r.totalMatches, restaurants: r.restaurants.map(shop => ({
            ...restaurant(shop), supporting_dish_id: matches.find(hit => hit.restaurant_id === shop.id)!.dish_id,
          })),
          retained: r.retained.map(key => schema.wireLimit[key]), available_cuisines: r.availableCuisines,
          alternatives: r.alternatives.map(h => ({ ...dish(h.dish), restaurant: restaurant(h.restaurant), differs: h.differs })),
          unavailable: r.unavailable.map(restaurant), excluded: r.excluded, effective: effective(r.effective),
          message: r.mealStatus ? (r.combinations?.length
            ? 'New meal options only, not cart additions. Confirm exact items and quantities; rating is mean dish rating.'
            : 'No eligible combination. Check quantities, restaurant, exclusions and total. Do not relax hard limits.')
            : matches.length ? 'Use get_menu or add_to_cart with exact IDs.'
            : 'No eligible match. Check excluded counts and effective limits. Alternatives differ as marked; ask before selecting one.' };
      });
    tool('get_menu', 'Show all dishes at a restaurant, including unavailable items and reasons. eligible_only omits blocked dishes. Prices in INR.',
      schema.menuInput, schema.menu, 'read', async q => {
        const r = await menu(db, user, q.restaurant_id);
        return { restaurant: restaurant(r.restaurant), effective: effective(r.effective),
          dishes: r.dishes.filter(d => !q.eligible_only || d.eligible).map(dish) };
      });
    tool('add_to_cart', 'Increment quantity (default 1). After timeout view_cart before retry. Limits persist on success. To switch restaurants ask before using replace_cart=true.',
      schema.add, schema.cart, 'replace', q => {
        if (q.companion && q.replace_cart) throw new DomainError('INVALID_CONSTRAINT');
        return edit(q.replace_cart ? 'replace' : 'add', {
          dishId: q.dish_id, restaurantId: q.restaurant_id, quantity: q.quantity,
          constraints: schema.toLimits(q), ...(q.companion ? { companion: q.companion } : {}),
        }, q);
      });
    tool('view_cart', 'Inspect your current items, INR total, effective limits, warnings and blocking reasons without changing anything.',
      schema.empty, schema.cart, 'read', () => viewCart(db, user).then(cart));
    tool('preview_order', 'Revalidate cart and create a five-minute confirmation_id, replacing prior previews. Show the summary and wait for explicit approval. Does not order.',
      schema.empty, schema.preview, 'replace', async () => {
        const p = await previewOrder(db, user);
        return { ...cart(p), confirmation_id: p.confirmation_id, expires_at: p.expiresAt.toISOString(),
          destination: p.destination, message: 'Show items, total INR, warnings, destination and ETA. Wait for explicit approval before place_order.' };
      });
    tool('place_order', 'Only after approval of preview_order. Above INR 2000, RECONFIRMATION_REQUIRED means ask again, then resend same confirmation_id with challenge as acknowledgement. If response lost, reconcile with track_order. CONFIRMATION_USED returns the original order_id.',
      schema.place, schema.placement, 'replace', async q => {
        const o = await placeOrder(db, user, q, secondsPerMinute, parent);
        if ('challenge' in o) return schema.challenge.parse({ code: o.code, total: o.total, challenge: o.challenge,
          confirmation_id: o.confirmation_id, expires_at: o.expiresAt.toISOString(),
          message: 'Not ordered. Ask the user to approve this total again. Only then repeat place_order with this confirmation_id and challenge as acknowledgement.' });
        return schema.placed.parse({ code: 'PLACED', order_id: o.orderId, status: o.status, total: o.total,
          items: o.items.map(item), eta_minutes: o.etaMinutes, created_at: o.createdAt.toISOString(),
          warnings: o.warnings, message: 'Order placed. Use track_order with order_id.' });
      });
    tool('track_order', 'Track a specific order, or omit order_id for the latest. Remaining time is simulated minutes.',
      schema.orderId.partial(), schema.tracking, 'read', q => order('track', q.order_id));
    tool('cancel_order', 'Cancel the specified order only with user authorization during PLACED or ACCEPTED. Check track_order if refused.',
      schema.orderId, schema.tracking, 'repeatable', q => order('cancel', q.order_id));
    tool('update_cart_item', 'Set the absolute quantity of an existing dish, not an increment. Use remove_from_cart for zero.',
      schema.set, schema.cart, 'replace', q => edit('set', { dishId: q.dish_id, restaurantId: q.restaurant_id, quantity: q.quantity }, q));
    tool('remove_from_cart', 'Remove one entire line; retain the other items and temporary limits.',
      schema.remove, schema.cart, 'repeatable', q => edit('remove', { dishId: q.dish_id }, q));
    tool('swap_cart_item', 'Atomically replace from_dish_id with dish_id at the same restaurant. Set the desired final quantity. Failure keeps the original.',
      schema.swap, schema.cart, 'replace', q => edit('swap', { from: q.from_dish_id, dishId: q.dish_id,
        restaurantId: q.restaurant_id, quantity: q.quantity }, q));
    tool('clear_cart', 'Only after explicit approval, abandon the whole cart and temporary limits. Saved profile restrictions remain.',
      schema.clear, schema.cart, 'repeatable', q => edit('clear', {}, q));
    tool('update_order_constraints', 'Persist hard restrictions BEFORE an edit, even on an empty cart. Default tighten only; revise=true with explicit user approval replaces named fields. reset lists fields to restore to profile. Allergens only accumulate.',
      schema.revision, schema.cart, 'write', q => {
        if (q.reset && !q.revise) throw new DomainError('INVALID_CONSTRAINT');
        const reset = Object.keys(schema.wireLimit).filter(key =>
          q.reset?.includes(schema.wireLimit[key as keyof typeof schema.wireLimit]));
        return edit(q.revise ? 'revise' : 'restrict', { constraints: schema.toLimits(q), ...(q.reset ? { reset } : {}) }, q);
      });
  });
}
