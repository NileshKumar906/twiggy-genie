import type { McpRequestContext } from '@modelcontextprotocol/server';
import type { z } from 'zod';
import type { Db } from '../db/client.ts';
import { mutateCart, viewCart } from '../domain/cart.ts';
import { placeOrder, previewOrder } from '../domain/checkout.ts';
import { readOrders } from '../domain/orders.ts';
import { menu, search } from '../domain/search.ts';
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
    max_eta_minutes: r.maxEta, max_spice: r.maxSpice };
}
function effective(r: Cart['effective']) {
  return { ...limits(r), diet: r.diet, allergens: r.allergens, unsupported_allergens: r.unsupportedAllergens,
    default_budget: r.defaultBudget };
}
function item(i: { dishId: string; name: string | null; quantity: number; unitPrice: number; subtotal: number }) {
  return { dish_id: i.dishId, name: i.name, quantity: i.quantity, unit_price: i.unitPrice, subtotal: i.subtotal };
}
function cart(c: Cart) {
  return { restaurant: c.restaurant && restaurant(c.restaurant), items: c.items.map(item), empty: !c.items.length,
    cart_version: c.version, subtotal: c.total, total: c.total, eta_minutes: c.etaMinutes,
    constraints: limits(c.constraints), effective: effective(c.effective), warnings: c.warnings,
    reasons: c.reasons, additional_confirmation: c.additionalConfirmation };
}

export function buildServer({ authInfo }: McpRequestContext, db: Db, secondsPerMinute: number) {
  if (!authInfo?.clientId) throw new Error('Missing authenticated caller');
  const user = authInfo.clientId;
  const edit = async (action: Parameters<typeof mutateCart>[2], body: object) =>
    cart(await mutateCart(db, user, action, body));
  async function order(kind: 'track' | 'cancel', id?: string) {
    const o = await readOrders(db, user, id ? { kind, id } : { kind: 'latest' });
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
        const data = outputSchema.parse(await run(inputSchema.parse(raw)));
        return { structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }] };
      });
    }

    tool('search_restaurants', 'Find eligible dishes in your saved city. Prices in INR. Search limits are temporary; persist hard limits with update_order_constraints. Use dish_id to add.',
      schema.query, schema.results, 'read', async q => {
        const r = await search(db, user, { restaurantId: q.restaurant_id, restaurantName: q.restaurant_name,
          restaurantContains: q.restaurant_contains, dishName: q.dish_name, exactDish: q.exact_dish,
          cuisine: q.cuisine, minRating: q.min_rating, includeClosed: q.include_closed, limit: q.limit,
          sort: q.sort, constraints: schema.toLimits(q) });
        const matches = r.matches.map(m => ({ restaurant_id: m.restaurant.id, ...dish(m.dish) }));
        return { matches, total_matches: r.totalMatches, restaurants: r.restaurants.map(restaurant),
          unavailable: r.unavailable.map(restaurant), excluded: r.excluded, effective: effective(r.effective),
          message: matches.length ? 'Use get_menu or add_to_cart with exact IDs.'
            : 'No eligible match. Inspect excluded counts; broaden names only with permission, keeping hard limits.' };
      });
    tool('get_menu', 'Show all dishes at a restaurant, including unavailable items and reasons. eligible_only omits blocked dishes. Prices in INR.',
      schema.menuInput, schema.menu, 'read', async q => {
        const r = await menu(db, user, q.restaurant_id);
        return { restaurant: restaurant(r.restaurant), effective: effective(r.effective),
          dishes: r.dishes.filter(d => !q.eligible_only || d.eligible).map(dish) };
      });
    tool('add_to_cart', 'Increment quantity (default 1). After timeout view_cart before retry. Limits persist on success. To switch restaurants ask before using replace_cart=true.',
      schema.add, schema.cart, 'replace', q => edit(q.replace_cart ? 'replace' : 'add', {
        dishId: q.dish_id, restaurantId: q.restaurant_id, quantity: q.quantity, constraints: schema.toLimits(q),
      }));
    tool('view_cart', 'Inspect your current items, INR total, effective limits, warnings and blocking reasons without changing anything.',
      schema.empty, schema.cart, 'read', () => viewCart(db, user).then(cart));
    tool('preview_order', 'Revalidate cart and create a five-minute confirmation_id, replacing prior previews. Show the summary and wait for explicit approval. Does not order.',
      schema.empty, schema.preview, 'replace', async () => {
        const p = await previewOrder(db, user);
        return { ...cart(p), confirmation_id: p.confirmation_id, expires_at: p.expiresAt.toISOString(),
          destination: p.destination, message: 'Show items, total INR, warnings, destination and ETA. Wait for explicit approval before place_order.' };
      });
    tool('place_order', 'Only after approval of preview_order. Above INR 2000, RECONFIRMATION_REQUIRED means ask again, then resend same confirmation_id with challenge as acknowledgement. If response lost, track_order.',
      schema.place, schema.placement, 'replace', async q => {
        const o = await placeOrder(db, user, q, secondsPerMinute);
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
      schema.set, schema.cart, 'replace', q => edit('set', { dishId: q.dish_id, restaurantId: q.restaurant_id, quantity: q.quantity }));
    tool('remove_from_cart', 'Remove one entire line; retain the other items and temporary limits.',
      schema.remove, schema.cart, 'repeatable', q => edit('remove', { dishId: q.dish_id }));
    tool('swap_cart_item', 'Atomically replace from_dish_id with dish_id at the same restaurant. Set the desired final quantity. Failure keeps the original.',
      schema.swap, schema.cart, 'replace', q => edit('swap', { from: q.from_dish_id, dishId: q.dish_id,
        restaurantId: q.restaurant_id, quantity: q.quantity }));
    tool('clear_cart', 'Only after explicit approval, abandon the whole cart and temporary limits. Saved profile restrictions remain.',
      schema.clear, schema.cart, 'repeatable', () => edit('clear', {}));
    tool('update_order_constraints', 'Persist tighter limits before editing, even on an empty cart. Omitted limits persist, allergens accumulate. Never relax saved restrictions.',
      schema.constraints, schema.cart, 'write', q => edit('restrict', { constraints: schema.toLimits(q) }));
  });
}
