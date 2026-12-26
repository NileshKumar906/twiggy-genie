import { sql } from 'drizzle-orm';
import {
  boolean, check, doublePrecision, foreignKey, index, integer, jsonb, pgEnum, pgTable,
  primaryKey, text, timestamp, unique, uniqueIndex, uuid,
} from 'drizzle-orm/pg-core';

const id = () => uuid('id').defaultRandom().primaryKey();
const time = (name: string) => timestamp(name, { withTimezone: true });
const created = () => time('created_at').notNull().defaultNow();
const owner = () => uuid('user_id').notNull().references(() => users.id);

export const accountKind = pgEnum('account_kind', ['ordinary', 'evaluation']);
export const purpose = pgEnum('purpose', ['session', 'mcp', 'evaluation']);
export const diet = pgEnum('diet', ['veg', 'jain', 'eggetarian', 'nonveg']);
export const category = pgEnum('category', ['veg', 'egg', 'nonveg']);
export const allergen = pgEnum('allergen', ['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut']);
export const city = pgEnum('city', ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune']);

export const orderStatus = pgEnum('order_status', [
  'PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED',
]);
export type OrderStatus = typeof orderStatus.enumValues[number];

export const users = pgTable('users', {
  id: id(), kind: accountKind().notNull(), email: text().unique(),
  passwordHash: text('password_hash'), createdAt: created(),
}, t => [
  check('credentials_by_kind', sql`
    (${t.kind} = 'evaluation' AND ${t.email} IS NULL AND ${t.passwordHash} IS NULL) OR
    (${t.kind} = 'ordinary' AND ${t.email} IS NOT NULL AND ${t.email} = lower(trim(${t.email}))
      AND ${t.passwordHash} IS NOT NULL)`),
  index('users_cleanup').on(t.kind, t.createdAt),
]);

export const profiles = pgTable('profiles', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  diet: diet().notNull(), allergens: allergen().array().notNull(),
  unsupportedAllergens: text('unsupported_allergens').array().notNull(),
  city: city().notNull(), address: text(), lat: doublePrecision().notNull(), lng: doublePrecision().notNull(),
  defaultBudget: integer('default_budget'), version: integer().notNull().default(1),
  createdAt: created(), updatedAt: time('updated_at').notNull().defaultNow(),
}, t => [
  check('coordinates', sql`${t.lat} BETWEEN -90 AND 90 AND ${t.lng} BETWEEN -180 AND 180`),
  check('budget_positive', sql`${t.defaultBudget} > 0`),
  check('version_positive', sql`${t.version} > 0`),
]);

export const tokens = pgTable('tokens', {
  id: id(), userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  hash: text().notNull().unique(), purpose: purpose().notNull(),
  parentSessionId: uuid('parent_session_id'),
  createdAt: created(), expiresAt: time('expires_at').notNull(), revokedAt: time('revoked_at'),
}, t => [
  foreignKey({ columns: [t.parentSessionId], foreignColumns: [t.id] }).onDelete('cascade'),
  check('delegated_mcp_only', sql`${t.parentSessionId} IS NULL OR ${t.purpose} = 'mcp'`),
  check('valid_expiry', sql`${t.expiresAt} > ${t.createdAt}`),
  index('tokens_owner').on(t.userId, t.purpose),
  index('tokens_expiry').on(t.expiresAt),
]);

export const restaurants = pgTable('restaurants', {
  id: text().primaryKey(), name: text().notNull(), city: city().notNull(), cuisine: text().notNull(),
  description: text('raw_description').notNull(), lat: doublePrecision().notNull(),
  lng: doublePrecision().notNull(), rating: doublePrecision().notNull(),
  open_hours: text().notNull(), is_open: boolean().notNull(), price_band: integer().notNull(),
}, t => [index('restaurants_city').on(t.city), check('price_band', sql`${t.price_band} BETWEEN 1 AND 4`)]);

export const dishes = pgTable('dishes', {
  id: text().primaryKey(), restaurant_id: text().notNull().references(() => restaurants.id),
  name: text().notNull(), veg_type: category().notNull(), jain_friendly: boolean().notNull(),
  spice_level: integer().notNull(), allergens: allergen().array().notNull(), price: integer().notNull(),
  prep_minutes: integer().notNull(), rating: doublePrecision().notNull(),
}, t => [
  index('dishes_restaurant').on(t.restaurant_id),
  check('spice_range', sql`${t.spice_level} BETWEEN 0 AND 5`),
  check('dish_amounts', sql`${t.price} > 0 AND ${t.prep_minutes} > 0`),
]);

export const carts = pgTable('carts', {
  id: id(), userId: owner(), createdAt: created(), closedAt: time('closed_at'),
  version: integer().notNull().default(1),
  constraints: jsonb().notNull().default({}),
  // Set with the first item: one restaurant per cart.
  restaurantId: text('restaurant_id').references(() => restaurants.id),
}, t => [
  uniqueIndex('one_active_cart').on(t.userId).where(sql`${t.closedAt} IS NULL`),
  check('cart_version_positive', sql`${t.version} > 0`),
  unique().on(t.userId, t.id),
]);

const dishId = () => text('dish_id').notNull().references(() => dishes.id);
export const cartItems = pgTable('cart_items', {
  cartId: uuid('cart_id').notNull().references(() => carts.id), dishId: dishId(), quantity: integer().notNull(),
}, t => [primaryKey({ columns: [t.cartId, t.dishId] }), check('cart_qty', sql`${t.quantity} > 0`)]);

export const confirmations = pgTable('confirmations', {
  id: id(), userId: owner(), cartId: uuid('cart_id').notNull(),
  profileVersion: integer('profile_version').notNull(), createdAt: created(), expiresAt: time('expires_at').notNull(),
  // Exactly what the user was shown. Checkout must compare it with the locked cart and current prices.
  snapshot: jsonb().notNull(), total: integer().notNull(), reconfirmedAt: time('reconfirmed_at'),
  revokedAt: time('revoked_at'), consumedAt: time('consumed_at'), challenge: uuid(),
}, t => [
  foreignKey({ columns: [t.userId, t.cartId], foreignColumns: [carts.userId, carts.id] }),
  unique().on(t.userId, t.cartId, t.id),
  index('confirmations_pending').on(t.userId).where(sql`${t.revokedAt} IS NULL AND ${t.consumedAt} IS NULL`),
  check('confirmation_terminal', sql`${t.revokedAt} IS NULL OR ${t.consumedAt} IS NULL`),
  check('confirmation_total', sql`${t.total} > 0`),
  check('confirmation_valid', sql`${t.profileVersion} > 0 AND ${t.expiresAt} > ${t.createdAt}`),
]);

export const orders = pgTable('orders', {
  id: id(), userId: owner(), confirmationId: uuid('confirmation_id').notNull().unique(),
  // A cart can have several confirmations but only one order.
  cartId: uuid('cart_id').notNull().unique(), status: orderStatus().notNull().default('PLACED'),
  destination: jsonb().notNull(), etaMinutes: integer('eta_minutes').notNull(),
  secondsPerMinute: integer('seconds_per_minute').notNull().default(3),
  total: integer().notNull(), createdAt: created(), cancelledAt: time('cancelled_at'),
}, t => [
  foreignKey({
    name: 'orders_confirmation_fk', columns: [t.userId, t.cartId, t.confirmationId],
    foreignColumns: [confirmations.userId, confirmations.cartId, confirmations.id],
  }),
  index('orders_owner').on(t.userId, t.createdAt),
  check('simulation_speed', sql`${t.secondsPerMinute} BETWEEN 1 AND 60`),
  check('order_total', sql`${t.total} > 0`),
  check('order_eta', sql`${t.etaMinutes} > 0`),
  check('order_cancelled', sql`(${t.status} = 'CANCELLED') = (${t.cancelledAt} IS NOT NULL)`),
]);

export const orderItems = pgTable('order_items', {
  orderId: uuid('order_id').notNull().references(() => orders.id),
  dishId: dishId(), quantity: integer().notNull(), unitPrice: integer('unit_price').notNull(),
  name: text(), // Historical rows may predate item-name snapshots.
}, t => [
  primaryKey({ columns: [t.orderId, t.dishId] }),
  check('order_amounts', sql`${t.quantity} > 0 AND ${t.unitPrice} > 0`),
]);

export const inference = pgTable('groq_reservations', {
  id: id(), model: text().notNull(), createdAt: created(), tokens: integer().notNull(),
  settledAt: time('settled_at'), blockedUntil: time('blocked_until'),
  requestsLeft: integer('requests_left'), requestsReset: time('requests_reset'),
  tokensLeft: integer('tokens_left'), tokensReset: time('tokens_reset'),
}, t => [check('reserved_positive', sql`${t.tokens} > 0`)]);

// Only references and claim times. The immutable summary and challenge already live on the proof.
export const approvals = pgTable('genie_approvals', {
  id: id(), sessionId: uuid('session_id').notNull().references(() => tokens.id, { onDelete: 'cascade' }),
  proofId: uuid('proof_id').notNull().unique().references(() => confirmations.id, { onDelete: 'cascade' }),
  firstAt: time('first_at'), secondId: uuid('second_id').unique(), secondAt: time('second_at'),
  createdAt: created(),
}, t => [index('approval_age').on(t.createdAt)]);
