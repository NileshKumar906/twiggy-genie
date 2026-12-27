import { isDeepStrictEqual } from 'node:util';
import type { z } from 'zod';
import { clarify, type Answer, type Conversation, type Turn, type edit, type Option } from './contracts.ts';
import { read, type Line } from './commands.ts';
import { CommerceFailure, type Cart, type Commerce } from './mcp.ts';

type Edit = (z.infer<typeof edit> & { previous?: boolean; also?: Line | undefined; owned?: boolean; spoken?: boolean })
  | { action: 'clear' } | { action: 'swap'; dish_id: string; quantity: number; from: string }
  | { action: 'suggest'; from?: string | undefined } | { action: 'spicy' };
const ordinal = (s: string) => ['first', 'second', 'third'].indexOf(s);

function selection(option?: Option) {
  return option?.type === 'dish' ? option.dish.dish_id : undefined;
}

// Only whole user utterances can authorize edits. Never parse a model or tool string here.
export function command(input: Turn, state: Conversation, current?: Cart | null): Edit | { ask: Answer } | 'ambiguous' | undefined {
  if ('edit' in input) return input.edit;
  if ('browse' in input) return;
  const text = input.message.toLowerCase().replaceAll('’', "'").replace(/[.!]$/, '').replace(/\s+/g, ' ')
    .replace(/^(?:please|actually|bhai),? /, '')
    .replace(/ please$/, '');
  const cart = state.cart?.items ?? [];
  if (/^add (?:the )?previous recommendation(?:,? not this one)?$/.test(text)) {
    const dish_id = selection(state.previous);
    return dish_id ? { action: 'add', dish_id, quantity: 1, previous: true } : 'ambiguous';
  }
  if (/^remove (?:the )?spicy(?: item| dish| one)?(?: from (?:my )?cart)?$/.test(text)) return { action: 'spicy' };
  const suggest = /^replace (?:the )?(that|it|first|second|third)(?: item| dish| one)? with (?:a )?cheaper (?:veg|vegetarian) option$/.exec(text);
  if (suggest) {
    const index = ordinal(suggest[1]!);
    return { action: 'suggest', from: index >= 0 ? cart[index]?.dish_id : state.lastEdited ?? (cart.length === 1 ? cart[0]?.dish_id : undefined) };
  }
  const swap = /^(?:replace|swap)(?: it| that)? with (?:the )?(first|second|third)(?: one| option)?$/.exec(text);
  if (swap) {
    const dish_id = selection(state.options[ordinal(swap[1]!)]);
    const line = cart.find(i => i.dish_id === state.replaceFrom);
    return dish_id && line ? { action: 'swap', dish_id, quantity: line.quantity, from: line.dish_id } : 'ambiguous';
  }
  return read(input.message, state, state.cart ?? current ?? null);
}

function guard(cart: Cart) {
  if (!cart.cart_revision) throw new CommerceFailure('MCP_CONTRACT');
  return { expected_revision: cart.cart_revision };
}

async function replacements(call: Commerce['call'], state: Conversation, cart: Cart, from?: string): Promise<Answer> {
  const line = cart.items.find(i => i.dish_id === from);
  if (!line || !cart.restaurant || line.unit_price < 2) return clarify('replacement');
  const r = await call('search_restaurants', { ...state.limits, restaurant_id: cart.restaurant.restaurant_id,
    diet: state.limits.diet === 'jain' ? 'jain' : 'veg', sort: 'price',
    max_price: Math.min(state.limits.max_price ?? Infinity, line.unit_price - 1), limit: 20 });
  const options: Option[] = [];
  for (const { restaurant_id, ...dish } of r.matches) {
    const projected = cart.total - line.subtotal + line.quantity * dish.price;
    if (dish.eligible && dish.veg_type === 'veg' && dish.price < line.unit_price
      && projected <= (r.effective.max_total ?? Infinity)
      && restaurant_id === cart.restaurant.restaurant_id && !cart.items.some(i => i.dish_id === dish.dish_id))
      options.push({ type: 'dish', dish, restaurant: cart.restaurant });
    if (options.length === 3) break;
  }
  if (!options.length) return { kind: 'no_match', message: 'No cheaper vegetarian replacement found at this restaurant. Your cart is unchanged.' };
  state.replaceFrom = line.dish_id;
  return { kind: 'recommendations', options, constraints: r.effective,
    message: 'Cheaper vegetarian options per unit. Nothing changed. Say “replace with the first” to keep the same quantity.' };
}

export async function applyEdit(call: Commerce['call'], state: Conversation, cart: Cart,
  change: Edit, observe: (cart: Cart) => void): Promise<Answer> {
  // An absolute, spoken instruction needs no earlier list. Anything relative or numbered does.
  if (!state.cart && !(change.action === 'clear' || 'spoken' in change)) return clarify('selection');
  if (state.cart && !isDeepStrictEqual(cart, state.cart)) return clarify('cart');
  if (change.action === 'clear') {
    const count = cart.items.length;
    const result = await call('clear_cart', { confirm_clear: true, ...guard(cart) });
    observe(result);
    if (!result.empty) throw new CommerceFailure('MCP_CONTRACT');
    delete state.lastEdited;
    return { kind: 'cart', message: 'Your bag is empty now. Removed ' + count + (count === 1 ? ' item' : ' items')
      + ' and the bag’s temporary limits. Your saved preferences still apply.' };
  }
  if (change.action === 'meal') {
    const option = state.options[change.index];
    if (option?.type !== 'meal') return clarify('selection');
    const [first, second] = option.meal.items;
    if (!first || option.meal.items.length > 2) return clarify('selection');
    const limits = { ...state.limits };
    for (const key of state.retained ?? []) delete limits[key as keyof typeof limits];
    const result = await call('add_to_cart', { ...guard(cart), ...limits, restaurant_id: option.restaurant.restaurant_id,
      dish_id: first.dish_id, quantity: first.quantity, expected_unit_price: first.unit_price,
      ...(second ? { companion: { dishId: second.dish_id, price: second.unit_price, quantity: second.quantity } } : {}) });
    observe(result);
    if (result.cart_version !== cart.cart_version + 1 || option.meal.items.some(i =>
      result.items.find(l => l.dish_id === i.dish_id)?.quantity !== i.quantity + (cart.items.find(l => l.dish_id === i.dish_id)?.quantity ?? 0)))
      throw new CommerceFailure('MCP_CONTRACT');
    delete state.lastEdited;
    return { kind: 'cart', message: 'Meal added together. Bag total: ₹' + result.total + '.' };
  }
  if (change.action === 'suggest') return replacements(call, state, cart, change.from);
  if (change.action === 'spicy') {
    if (!cart.restaurant) return clarify('selection');
    const menu = await call('get_menu', { restaurant_id: cart.restaurant.restaurant_id });
    const spicy = cart.items.filter(i => menu.dishes.some(d => d.dish_id === i.dish_id && d.spice_level >= 3));
    if (spicy.length !== 1) return clarify('selection');
    change = { action: 'remove', dish_id: spicy[0]!.dish_id };
  }
  const { dish_id } = change;
  const existing = cart.items.find(item => item.dish_id === dish_id);
  const choices = change.action === 'add' && change.previous ? [state.previous] : state.options;
  const shown = choices.flatMap(o => !o ? [] : o.type === 'dish'
    ? [{ dish_id: o.dish.dish_id, unit_price: o.dish.price, restaurant_id: o.restaurant.restaurant_id }]
    : o.meal.items.map(i => ({ ...i, restaurant_id: o.restaurant.restaurant_id })));
  const displayed = shown.find(i => i.dish_id === dish_id);
  const also = change.action === 'add' ? change.also : undefined;
  const second = also && shown.find(i => i.dish_id === also.dish_id);
  if (also && !second) return clarify('selection');
  if (change.action === 'add') {
    if (!displayed && !(existing && (state.lastEdited === dish_id || change.owned))) return clarify('selection');
  } else if (change.action !== 'swap' && !existing) return clarify('selection');

  const limits = state.options.length ? { ...state.limits } : {};
  const spoken = 'spoken' in change && change.spoken;
  const raising = change.action === 'set' && existing && change.quantity > existing.quantity && state.lastEdited !== dish_id;
  if (raising && !spoken && Object.keys(state.limits).length) return clarify('selection');
  if (change.action === 'add' || change.action === 'swap' || raising) {
    for (const key of state.retained ?? []) delete limits[key as keyof typeof limits];
    if (Object.keys(limits).length) {
      cart = await call('update_order_constraints', { ...limits, ...guard(cart) });
      observe(cart);
    }
  }
  const check = { ...guard(cart), expected_unit_price: displayed?.unit_price ?? existing?.unit_price };
  const result = change.action === 'remove' ? await call('remove_from_cart', { dish_id, ...guard(cart) })
    : change.action === 'swap' ? await call('swap_cart_item', { ...check, from_dish_id: change.from,
      dish_id, restaurant_id: displayed?.restaurant_id, quantity: change.quantity })
    : change.action === 'add' ? await call('add_to_cart', { dish_id, quantity: change.quantity,
      restaurant_id: displayed?.restaurant_id, ...limits, ...check,
      ...(also && second ? { companion: { dishId: also.dish_id, price: second.unit_price, quantity: also.quantity } } : {}) })
    : await call('update_cart_item', { dish_id, quantity: change.quantity, ...check });
  observe(result);
  const expected = change.action === 'remove' ? undefined : change.quantity
    + (change.action === 'add' ? existing?.quantity ?? 0 : 0);
  const line = result.items.find(i => i.dish_id === dish_id);
  const partner = also && result.items.find(i => i.dish_id === also.dish_id);
  if (also && partner?.quantity !== also.quantity + (cart.items.find(i => i.dish_id === also.dish_id)?.quantity ?? 0))
    throw new CommerceFailure('MCP_CONTRACT');
  if (line?.quantity !== expected || result.cart_version !== cart.cart_version + 1
    || (change.action === 'swap' && result.items.some(i => i.dish_id === change.from)))
    throw new CommerceFailure('MCP_CONTRACT');
  // After a pair, "one more" has two possible meanings.
  if (change.action !== 'remove' && !also) state.lastEdited = dish_id;
  else delete state.lastEdited;
  const name = line?.name ?? existing?.name ?? 'Dish';
  return { kind: 'cart', message: (partner ? 'Added together: ' + name + ' (now ×' + expected + ') and ' + partner.name + ' (now ×' + partner.quantity + ').'
    : expected ? name + ' is now ×' + expected + '.' : name + ' removed.')
    + ' Cart total: ₹' + result.total + '.'
    + (result.warnings.length ? ' Above your saved budget; review before checkout.' : '')
    + (!result.empty && result.reasons.length ? ' The cart still has blockers.' : '') };
}
