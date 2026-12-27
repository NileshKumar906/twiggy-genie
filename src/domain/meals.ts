import { z } from 'zod';
import { recommend } from './recommend.ts';
import { amount } from './context.ts';
import { positiveInteger } from './policy.ts';
import type { Hit } from './search.ts';
import { baseName, dishMatcher } from './terms.ts';

export const meal = z
  .array(
    z.strictObject({
      dish_name: z.string().trim().min(1).max(120).optional(),
      exact_dish: z.boolean().optional(),
      quantity: amount.default(1),
    }),
  )
  .min(1)
  .max(2);

type Line = { dish_id: string; name: string; quantity: number; unit_price: number; subtotal: number };
type Option = { restaurant_id: string; items: Line[]; total: number; eta_minutes: number; rating: number };

// v1 bound: 20 menus × 25² pairs before pruning. Never combine across menus or infer portions.
export function selectMeals(
  eligible: Hit[],
  slots: z.infer<typeof meal>,
  cap: number | undefined,
  sort: 'recommended' | 'price' | 'eta' | 'rating',
  limit: number,
  mealContext = false,
) {
  const menus = new Map<string, Hit[]>();
  for (const hit of eligible) {
    const id = hit.restaurant.id;
    if (!menus.has(id)) menus.set(id, []);
    menus.get(id)!.push(hit);
  }
  const predicates = slots.map((s) => dishMatcher(s.dish_name, s.exact_dish));
  const options = new Map<string, Option>();
  let overBudget = false;
  for (const [restaurant_id, menu] of menus) {
    const choices = predicates.map((match) => menu.filter((h) => match(h.dish.name) !== 2));
    for (const first of choices[0]!)
      for (const second of choices[1] ?? [undefined]) {
        if (second && baseName(first.dish.name) === baseName(second.dish.name)) continue;
        const hits = second ? [first, second] : [first];
        const items = hits.map(({ dish }, i) => {
          const quantity = slots[i]!.quantity;
          return {
            dish_id: dish.id,
            name: dish.name,
            quantity,
            unit_price: dish.price,
            subtotal: dish.price * quantity,
          };
        });
        const total = items.reduce((sum, line) => sum + line.subtotal, 0);
        if (!positiveInteger(total) || (cap !== undefined && total > cap)) {
          overBudget = true;
          continue;
        }
        const key = items
          .map((i) => i.dish_id + ':' + i.quantity)
          .sort()
          .join(',');
        if (!options.has(key))
          options.set(key, {
            restaurant_id,
            items,
            total,
            eta_minutes: Math.max(...hits.map((h) => h.dish.etaMinutes)),
            rating: hits.reduce((sum, h) => sum + h.dish.rating, 0) / hits.length,
          });
      }
  }
  // Keep Genie's implicit dinner rating tie-breaker, but consider all valid pairs before paging.
  const contextual = mealContext && sort === 'recommended' && slots.every(slot => !slot.dish_name);
  const ranked = [...options.entries()].sort(
    ([ka, a], [kb, b]) =>
      (sort === 'eta' ? a.eta_minutes - b.eta_minutes : sort === 'rating' || contextual ? b.rating - a.rating : 0) ||
      a.total - b.total ||
      a.eta_minutes - b.eta_minutes ||
      b.rating - a.rating ||
      ka.localeCompare(kb, 'en'),
  );
  const ordered = contextual ? recommend(ranked, ([, option]) => ({
    venue: option.restaurant_id, names: option.items.map(i => i.name),
  }), 'combination') : ranked;
  return {
    combinations: ordered.slice(0, Math.min(5, limit)).map(([, o]) => o),
    mealStatus: ranked.length ? 'FOUND' : overBudget ? 'TOTAL_LIMIT' : 'NO_ELIGIBLE_COMBINATION',
  };
}
