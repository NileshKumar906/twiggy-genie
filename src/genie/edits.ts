import { isDeepStrictEqual } from 'node:util';
import type { z } from 'zod';
import { clarify, type Answer, type Conversation, type Turn, type edit, type Option } from './contracts.ts';
import { CommerceFailure, type Cart, type Commerce } from './mcp.ts';

type Edit = (z.infer<typeof edit> & { previous?: boolean }) | { action: 'swap'; dish_id: string; quantity: number; from: string }
  | { action: 'suggest'; from?: string | undefined } | { action: 'spicy' };
const numbers = new Map(['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']
  .map((word, i) => [word, i + 1] as const));
const number = (s: string) => numbers.get(s) ?? Number(s);
const ordinal = (s: string) => ['first', 'second', 'third'].indexOf(s);

function selection(option?: Option) {
  return option?.type === 'dish' ? option.dish.dish_id : undefined;
}

// Only whole user utterances can authorize edits. Never parse a model or tool string here.
export function command(input: Turn, state: Conversation): Edit | 'ambiguous' | 'intent' | undefined {
  if ('edit' in input) return input.edit;
  if ('browse' in input) return;
  const text = input.message.toLowerCase().replaceAll('’', "'").replace(/[.!]$/, '').replace(/\s+/g, ' ')
    .replace(/^(?:please|actually|bhai),? /, '')
    .replace(/^i(?:'ll| will) take /, 'add ').replace(/ please$/, '')
    .replace(/^(?:yeh|ye|isko) add kar do$/, 'add it')
    .replace(/^([a-z ]+) add kar do$/, 'add $1').replace(/^([a-z ]+) hata do$/, 'remove $1')
    .replace(/^add wahi ek aur$/, 'wahi ek aur add kar do');
  const cart = state.cart?.items ?? [];
  const unique = state.options.length === 1 ? selection(state.options[0]) : undefined;
  if (/^give me (?:[1-9]\d?|one|two|three|four|five|six|seven|eight|nine) of (?:those|these)$/.test(text))
    return 'intent';
  if (/^add (?:the )?previous recommendation(?:,? not this one)?$/.test(text)) {
    const dish_id = selection(state.previous);
    return dish_id ? { action: 'add', dish_id, quantity: 1, previous: true } : 'ambiguous';
  }
  const meal = /^add (?:the )?(?:(first|second|third|this|that) )?(?:meal|combo|combination|meal combination)$/.exec(text);
  if (meal) {
    const index = ordinal(meal[1] ?? '');
    const i = index >= 0 ? index : state.options.length === 1 ? 0 : -1;
    return state.options[i]?.type === 'meal' ? { action: 'meal', index: i } : 'ambiguous';
  }
  const add = /^add (?:(one|two|three|four|five|six|seven|eight|nine|[1-9]\d?) (?:of )?)?(?:the )?(first|second|third|it|this|that|those|these|d\d{4})(?: one| option| (?:displayed )?dish)?(?: to (?:my )?cart)?$/.exec(text);
  if (add) {
    const target = add[2]!;
    const index = ordinal(target);
    const chosen = index >= 0 ? index : state.options.length === 1 && /^(it|this|that)$/.test(target) ? 0 : -1;
    if (!add[1] && state.options[chosen]?.type === 'meal') return { action: 'meal', index: chosen };
    const dish_id = target.startsWith('d') ? target.toUpperCase() : index >= 0 ? selection(state.options[index]) : unique;
    if (!dish_id || (!add[1] && /^(those|these)$/.test(target))) return 'ambiguous';
    return { action: 'add', quantity: number(add[1] ?? 'one'), dish_id };
  }
  const remove = /^remove (?:the )?(d\d{4}|first|second|third|spicy|that|it)(?: item| dish| one)?(?: from (?:my )?cart)?$/.exec(text);
  if (remove) {
    const target = remove[1]!;
    if (target === 'spicy') return { action: 'spicy' };
    const dish_id = target.startsWith('d') ? target.toUpperCase() :
      ordinal(target) >= 0 ? cart[ordinal(target)]?.dish_id : state.lastEdited;
    return dish_id ? { action: 'remove', dish_id } : 'ambiguous';
  }
  const named = /^(add|remove) (?:the )?([a-z][a-z ()-]*?)(?: (?:to|from) (?:my )?cart)?$/.exec(text);
  if (named && !/\b(?:or|and|not|except|without|never|don't|two|three)\b/.test(named[2]!)) {
    const candidates = named[1] === 'remove' ? cart : state.options.flatMap(o => o.type === 'dish' ? [o.dish] : []);
    const normalize = (s: string) => s.toLowerCase().replace(/[^a-z]+/g, ' ').trim();
    const name = normalize(named[2]!);
    const exact = candidates.filter(c => normalize(c.name ?? '') === name);
    const hits = exact.length ? exact : candidates.filter(c => (' '+normalize(c.name ?? '')+' ').includes(' '+name+' '));
    if (hits.length === 1) return named[1] === 'remove' ? { action: 'remove', dish_id: hits[0]!.dish_id }
      : { action: 'add', dish_id: hits[0]!.dish_id, quantity: 1 };
    if (hits.length || state.options.length || cart.length) return 'ambiguous';
  }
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
  const set = /^(?:make it|set (d\d{4}) to) ([1-9]\d?|0|one|two|three|four|five|six|seven|eight|nine|zero)$/.exec(text);
  if (set || /^(?:one more|(?:wahi )?ek aur add kar do)$/.test(text)) {
    const dish_id = set?.[1]?.toUpperCase() ?? state.lastEdited;
    if (!dish_id) return 'ambiguous';
    if (!set) return { action: 'add', dish_id, quantity: 1 };
    const quantity = set[2] === 'zero' ? 0 : number(set[2]!);
    return quantity ? { action: 'set', dish_id, quantity } : { action: 'remove', dish_id };
  }
  return;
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
  if (!state.cart) return clarify('selection');
  if (!isDeepStrictEqual(cart, state.cart)) return clarify('cart');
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
  const displayed = choices.flatMap(o => !o ? [] : o.type === 'dish'
    ? [{ dish_id: o.dish.dish_id, unit_price: o.dish.price, restaurant_id: o.restaurant.restaurant_id }]
    : o.meal.items.map(i => ({ ...i, restaurant_id: o.restaurant.restaurant_id }))).find(i => i.dish_id === dish_id);
  if (change.action === 'add') {
    if (!displayed && !(existing && state.lastEdited === dish_id)) return clarify('selection');
  } else if (change.action !== 'swap' && !existing) return clarify('selection');

  const limits = state.options.length ? { ...state.limits } : {};
  if (change.action === 'set' && existing && change.quantity > existing.quantity &&
    state.lastEdited !== dish_id && Object.keys(state.limits).length) return clarify('selection');
  if (change.action === 'add' || change.action === 'swap') {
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
      restaurant_id: displayed?.restaurant_id, ...limits, ...check })
    : await call('update_cart_item', { dish_id, quantity: change.quantity, ...check });
  observe(result);
  const expected = change.action === 'remove' ? undefined : change.quantity
    + (change.action === 'add' ? existing?.quantity ?? 0 : 0);
  const line = result.items.find(i => i.dish_id === dish_id);
  if (line?.quantity !== expected || result.cart_version !== cart.cart_version + 1
    || (change.action === 'swap' && result.items.some(i => i.dish_id === change.from)))
    throw new CommerceFailure('MCP_CONTRACT');
  if (change.action !== 'remove') state.lastEdited = dish_id;
  else delete state.lastEdited;
  const name = line?.name ?? existing?.name ?? 'Dish';
  return { kind: 'cart', message: (expected ? name + ' is now ×' + expected + '.' : name + ' removed.')
    + ' Cart total: ₹' + result.total + '.'
    + (result.warnings.length ? ' Above your saved budget; review before checkout.' : '')
    + (!result.empty && result.reasons.length ? ' The cart still has blockers.' : '') };
}
