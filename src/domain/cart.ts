import { createHash } from 'node:crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db, Tx } from '../db/client.ts';
import { carts, cartItems, dishes, restaurants } from '../db/schema.ts';
import { projectRestaurant } from './catalogue.ts';
import { amount, context, effective, restrictions, revokePreviews, mergeLimits, type Context } from './context.ts';
import { DomainError, type Failure } from './errors.ts';
import { checkBudget, positiveInteger } from './policy.ts';
import { describe, restaurantId } from './search.ts';

const dishId = z.string().regex(/^D\d{4}$/);
const line = { dishId, restaurantId: restaurantId.optional(), quantity: amount, constraints: restrictions.optional() };
const commands = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('add'), ...line, companion: z.strictObject({ dishId, quantity: amount, price: amount }).optional() }),
  z.strictObject({ action: z.literal('set'), ...line }),
  z.strictObject({ action: z.literal('swap'), from: dishId, ...line }),
  z.strictObject({ action: z.literal('replace'), ...line }),
  z.strictObject({ action: z.literal('remove'), dishId }),
  z.strictObject({ action: z.literal('clear') }),
  z.strictObject({ action: z.literal('restrict'), constraints: restrictions }),
  z.strictObject({ action: z.literal('revise'), constraints: restrictions,
    reset: z.array(z.enum(['diet', 'itemLimit', 'orderLimit', 'maxEta', 'minSpice', 'maxSpice'])).max(6).optional() }),
]);
type Action = z.infer<typeof commands>['action'];

async function quantities(tx: Tx, { cart }: Context) {
  const rows = cart ? await tx.select().from(cartItems).where(eq(cartItems.cartId, cart.id))
    .orderBy(cartItems.dishId).for('update') : [];
  return new Map(rows.map(row => [row.dishId, row.quantity]));
}

// Read and mutation paths share this evaluator. A blocked cart can still be inspected or abandoned.
async function assess(tx: Tx, { profile, limits }: Context, restaurant: string | null, lines: Map<string, number>) {
  const rules = effective(profile, limits);
  const reasons = new Set<Failure>();
  if (!lines.size) return { restaurant: null, items: [], etaMinutes: 0, total: 0, warnings: [],
    additionalConfirmation: false, reasons: ['CART_EMPTY'] as Failure[], constraints: limits, effective: rules };
  if (!restaurant) throw new DomainError('CART_CONFLICT');
  const [source] = await tx.select().from(restaurants).where(eq(restaurants.id, restaurant)).for('share');
  if (!source) throw new DomainError('NOT_FOUND');
  const menu = await tx.select().from(dishes).where(inArray(dishes.id, [...lines.keys()])).orderBy(dishes.id).for('share');
  if (menu.length !== lines.size) throw new DomainError('NOT_FOUND');
  const items = menu.map(dish => {
    if (dish.restaurant_id !== source.id) throw new DomainError('CART_CONFLICT');
    const info = describe({ dish, restaurant: source }, profile, rules);
    info.reasons.forEach(reason => reasons.add(reason));
    const quantity = lines.get(dish.id)!;
    return { dishId: dish.id, name: dish.name, quantity, unitPrice: dish.price, subtotal: quantity * dish.price,
      veg_type: dish.veg_type, jain_friendly: dish.jain_friendly, allergens: dish.allergens,
      reasons: info.reasons, spice_level: dish.spice_level, prep_minutes: dish.prep_minutes, etaMinutes: info.etaMinutes };
  });
  const budget = checkBudget(items, new Map(menu.map(d => [d.id, d.price])), rules);
  budget.reasons.forEach(reason => reasons.add(reason));
  return { restaurant: projectRestaurant(source), items, etaMinutes: Math.max(...items.map(i => i.etaMinutes)),
    total: budget.total, additionalConfirmation: budget.additionalConfirmation,
    warnings: budget.aboveDefault ? ['ABOVE_DEFAULT_BUDGET'] : [], reasons: [...reasons],
    constraints: limits, effective: rules };
}

export async function inspectCart(tx: Tx, state: Context) {
  const { cart } = state;
  return { cartId: cart?.id ?? null, version: cart?.version ?? 0,
    ...await assess(tx, state, cart?.restaurantId ?? null, await quantities(tx, state)) };
}

// A version alone repeats after clear/recreate. This is an observation, not a credential.
function revision({ profile, cart }: Context) {
  return createHash('sha256').update([profile.userId, profile.version, cart?.id, cart?.version].join(':')).digest('hex');
}

export function viewCart(db: Db, userId: string) {
  return db.transaction(async tx => {
    const state = await context(tx, userId);
    return { ...await inspectCart(tx, state), revision: revision(state) };
  });
}

export function mutateCart(db: Db, userId: string, action: Action, input: unknown,
  guard?: { expected_revision?: string | undefined; expected_unit_price?: number | undefined }) {
  const body = z.record(z.string(), z.unknown()).parse(input);
  if (Object.hasOwn(body, 'action')) throw new DomainError('INVALID_CONSTRAINT');
  const command = commands.parse({ ...body, action });
  return db.transaction(async tx => {
    const state = await context(tx, userId);
    const { cart, profile } = state;
    if (guard?.expected_revision !== undefined && guard.expected_revision !== revision(state))
      throw new DomainError('CART_CHANGED');
    if (command.action === 'clear') {
      if (cart) {
        await tx.update(carts).set({ version: cart.version + 1, closedAt: sql`clock_timestamp()` }).where(eq(carts.id, cart.id));
        await revokePreviews(tx, userId);
      }
      const cleared = { profile, cart: undefined, limits: {} };
      return { ...await inspectCart(tx, cleared), revision: revision(cleared) };
    }

    const lines = await quantities(tx, state);
    const repair = command.action === 'swap' || (command.action === 'set' && command.quantity < (lines.get(command.dishId) ?? 0));
    const original = repair ? new Map(lines) : undefined;
    const previous = state.limits;
    let restaurant = cart?.restaurantId ?? null;
    if ('constraints' in command && command.constraints) {
      const next = command.constraints;
      if (command.action === 'revise' && command.reset) {
        state.limits = { ...state.limits };
        for (const key of command.reset) {
          if (next[key] !== undefined) throw new DomainError('INVALID_CONSTRAINT');
          delete state.limits[key];
        }
      }
      state.limits = mergeLimits(profile, state.limits, next, command.action === 'revise' ? 'revise' : 'tighten');
    }
    if (command.action === 'remove') {
      if (!lines.delete(command.dishId)) throw new DomainError('NOT_FOUND');
      if (!lines.size) restaurant = null;
    } else if ('quantity' in command) {
      // MCP clients can identify a globally unique dish alone. assess() rechecks the association under locks.
      const target = command.restaurantId ?? (await tx.select({ id: dishes.restaurant_id }).from(dishes)
        .where(eq(dishes.id, command.dishId)))[0]?.id;
      if (!target) throw new DomainError('NOT_FOUND');
      if (command.action === 'replace') lines.clear();
      else if (restaurant && restaurant !== target) throw new DomainError('CART_CONFLICT');
      if (command.action === 'swap') {
        if (!lines.delete(command.from)) throw new DomainError('NOT_FOUND');
        if (lines.has(command.dishId)) throw new DomainError('CART_CONFLICT');
      }
      if (command.action === 'set' && !lines.has(command.dishId)) throw new DomainError('NOT_FOUND');
      restaurant = target;
      const quantity = command.quantity + (command.action === 'add' ? lines.get(command.dishId) ?? 0 : 0);
      if (!positiveInteger(quantity)) throw new DomainError('QUANTITY_INVALID');
      lines.set(command.dishId, quantity);
    }
    const second = command.action === 'add' ? command.companion : undefined;
    if (second && command.action === 'add') {
      const n = (lines.get(second.dishId) ?? 0) + second.quantity;
      if (second.dishId === command.dishId || !positiveInteger(n)) throw new DomainError('INVALID_CONSTRAINT');
      lines.set(second.dishId, n);
    }
    const result = await assess(tx, state, restaurant, lines);
    if (second && result.items.find(i => i.dishId === second.dishId)?.unitPrice !== second.price)
      throw new DomainError('CART_CHANGED');
    if (guard?.expected_unit_price !== undefined && 'quantity' in command &&
      result.items.find(i => i.dishId === command.dishId)?.unitPrice !== guard.expected_unit_price)
      throw new DomainError('CART_CHANGED');
    // Save independent constraints even if they now block checkout. Never install an unsafe new item.
    if ('quantity' in command && result.reasons[0]) {
      if (!original) throw new DomainError(result.reasons[0]);
      const before = await assess(tx, { ...state, limits: previous }, cart?.restaurantId ?? null, original);
      const worseLine = result.items.some(item => {
        const old = before.items.find(line => line.dishId === item.dishId);
        if (command.action === 'swap' && item.dishId === command.dishId) return item.reasons.length > 0;
        return item.reasons.some(reason => !old?.reasons.includes(reason));
      });
      const worseBudget = result.reasons.includes('ORDER_LIMIT') && (result.total - (state.limits.orderLimit ?? Infinity)
        > Math.max(0, before.total - (previous.orderLimit ?? Infinity)));
      if (worseLine || worseBudget || result.reasons.some(reason => !before.reasons.includes(reason))
        || result.reasons.includes('INVALID_CONSTRAINT')) throw new DomainError(result.reasons[0]);
    }
    const values = { restaurantId: restaurant, constraints: state.limits, version: (cart?.version ?? 0) + 1 };
    const [saved] = cart ? await tx.update(carts).set(values).where(eq(carts.id, cart.id)).returning()
      : await tx.insert(carts).values({ ...values, userId }).returning();
    if (!saved) throw new Error('Cart not persisted');
    if ('dishId' in command) {
      // At most one small menu. Replace the already validated set as one atomic edit.
      await tx.delete(cartItems).where(eq(cartItems.cartId, saved.id));
      if (lines.size) await tx.insert(cartItems).values([...lines].map(([dishId, quantity]) => ({
        cartId: saved.id, dishId, quantity,
      })));
    }
    await revokePreviews(tx, userId);
    return { cartId: saved.id, version: saved.version, revision: revision({ ...state, cart: saved }), ...result };
  });
}
