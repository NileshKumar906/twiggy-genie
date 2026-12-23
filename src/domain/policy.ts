export const diets = ['jain', 'veg', 'eggetarian', 'nonveg'] as const;
export type Diet = typeof diets[number];
export const supported = ['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut'] as const;
type Allergen = typeof supported[number];

const aliases = new Map<string, Allergen>([
  ['cashew', 'tree_nut'], ['cashews', 'tree_nut'], ['almond', 'tree_nut'], ['almonds', 'tree_nut'],
  ['shrimp', 'shellfish'], ['shrimps', 'shellfish'], ['crab', 'shellfish'], ['crabs', 'shellfish'],
  ['prawn', 'shellfish'], ['prawns', 'shellfish'], ['wheat', 'gluten'],
  ['lactose', 'dairy'], ['lactose intolerance', 'dairy'], ['milk protein', 'dairy'],
  ['milk', 'dairy'], ['milk products', 'dairy'], ['eggs', 'egg'], ['groundnut', 'peanut'],
  ['groundnuts', 'peanut'], ['peanuts', 'peanut'], ['soya', 'soy'], ['soybean', 'soy'],
  ['tree nut', 'tree_nut'], ['tree nuts', 'tree_nut'], ['shell fish', 'shellfish'],
]);

export function normalizeAllergens(values: readonly string[]) {
  const known = new Set<Allergen>();
  const unknown = new Set<string>();
  for (const raw of values) {
    const key = raw.trim().toLowerCase().replace(/[-_\s]+/g, ' ');
    const match = supported.find(a => a === key) ?? aliases.get(key);
    if (match) known.add(match);
    else if (key === 'nut' || key === 'nuts') {
      known.add('peanut');
      known.add('tree_nut');
    } else unknown.add(key);
  }
  return { allergens: [...known].sort(), unsupportedAllergens: [...unknown].sort() };
}

interface Restrictions {
  diet: Diet;
  allergens: readonly Allergen[];
  unsupportedAllergens: readonly string[];
  defaultBudget: number | null;
}
interface Limits {
  orderLimit?: number | undefined;
  itemLimit?: number | undefined;
}
interface Temporary extends Limits {
  source?: 'explicit' | 'inferred';
  diet?: Diet;
  allergens?: string[];
  uncertain?: boolean;
  contradictory?: boolean;
}

// A previous merge result. Restrictions persist across turns, just like caps.
interface Prior extends Limits {
  diet?: Diet;
  allergens?: readonly Allergen[];
  unsupportedAllergens?: readonly string[];
}

export function positiveInteger(n: number) {
  return Number.isSafeInteger(n) && n > 0 && n <= 2147483647;
}

// These four diets form a nested sequence of allowed dish sets, narrowest first.
export function mergeConstraints(profile: Restrictions, request: Temporary = {}, prior: Prior = {}) {
  const base = diets.indexOf(profile.diet);
  // An omitted diet keeps the earlier one, but never looser than the current profile.
  const previous = Math.min(base, diets.indexOf(prior.diet ?? profile.diet));
  const inferred = request.source === 'inferred';
  const proposed = request.diet === undefined ? previous : diets.indexOf(request.diet);
  const requested = inferred ? Math.min(previous, proposed) : proposed;
  // Only explicit revisions replace a known conversational cap. Omission preserves it.
  function cap(next?: number, old?: number) {
    return inferred && old !== undefined && next !== undefined ? Math.min(next, old) : next ?? old;
  }
  const orderLimit = cap(request.orderLimit, prior.orderLimit);
  const itemLimit = cap(request.itemLimit, prior.itemLimit);
  const invalid = base < 0 || requested < 0 || requested > base
    || Boolean(request.uncertain || request.contradictory)
    || [profile.defaultBudget, orderLimit, itemLimit]
      .some(n => n != null && !positiveInteger(n));
  return {
    diet: diets[Math.min(base, requested)] ?? profile.diet,
    // Allergens only accumulate; a later request cannot remove one.
    ...normalizeAllergens([...profile.allergens, ...profile.unsupportedAllergens, ...(prior.allergens ?? []),
      ...(prior.unsupportedAllergens ?? []), ...(request.allergens ?? [])]),
    defaultBudget: profile.defaultBudget,
    orderLimit, itemLimit, invalid,
  };
}

type Constraints = ReturnType<typeof mergeConstraints>;
type Dish = { veg_type: 'veg' | 'egg' | 'nonveg'; jain_friendly: boolean; allergens: readonly string[] };
type Reason = 'DIET_CONFLICT' | 'UNSUPPORTED_ALLERGEN' | 'ALLERGEN_CONFLICT' | 'INVALID_CONSTRAINT'
  | 'RESTAURANT_CLOSED' | 'OUT_OF_DELIVERY_AREA' | 'QUANTITY_INVALID' | 'ITEM_LIMIT' | 'ORDER_LIMIT';

export function evaluateDish(dish: Dish, constraints: Constraints) {
  const reasons: Reason[] = [];
  if (constraints.invalid) reasons.push('INVALID_CONSTRAINT');
  const allowed = constraints.diet === 'nonveg' || dish.veg_type === 'veg'
    || (constraints.diet === 'eggetarian' && dish.veg_type === 'egg');
  if (!allowed || (constraints.diet === 'jain' && !dish.jain_friendly)) reasons.push('DIET_CONFLICT');
  if (constraints.unsupportedAllergens.length) reasons.push('UNSUPPORTED_ALLERGEN');
  if (constraints.allergens.some(a => dish.allergens.includes(a))) reasons.push('ALLERGEN_CONFLICT');
  return { eligible: reasons.length === 0, reasons };
}

export function checkDelivery(restaurant: { city: string; is_open: boolean }, city: string, quantity: number) {
  const reasons: Reason[] = [];
  if (!restaurant.is_open) reasons.push('RESTAURANT_CLOSED');
  if (restaurant.city !== city) reasons.push('OUT_OF_DELIVERY_AREA');
  if (!positiveInteger(quantity)) reasons.push('QUANTITY_INVALID');
  return { eligible: !reasons.length, reasons };
}

// The caller supplies the server's catalogue map, never prices from tool arguments.
export function checkBudget(lines: readonly { dishId: string; quantity: number }[],
  prices: ReadonlyMap<string, number>, constraints: Constraints) {
  const reasons = new Set<Reason>();
  let total = 0;
  if (!lines.length || constraints.invalid) reasons.add('INVALID_CONSTRAINT');
  for (const { dishId, quantity } of lines) {
    const price = prices.get(dishId);
    if (!positiveInteger(quantity)) { reasons.add('QUANTITY_INVALID'); continue; }
    if (price === undefined || !positiveInteger(price)) { reasons.add('INVALID_CONSTRAINT'); continue; }
    if (constraints.itemLimit !== undefined && price > constraints.itemLimit) reasons.add('ITEM_LIMIT');
    total += quantity * price;
    if (!positiveInteger(total)) reasons.add('INVALID_CONSTRAINT');
  }
  if (constraints.orderLimit !== undefined && total > constraints.orderLimit) reasons.add('ORDER_LIMIT');
  return {
    total, reasons: [...reasons], withinLimits: reasons.size === 0,
    aboveDefault: constraints.defaultBudget !== null && total > constraints.defaultBudget,
    additionalConfirmation: total > 2000,
  };
}
