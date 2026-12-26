import { words } from '../domain/terms.ts';
import { content } from './constraints.ts';
import type { Question } from './contracts.ts';
import type { Limits } from './mcp.ts';

type Slot = { dish_name?: string | undefined; exact_dish?: boolean | undefined; quantity: number };
type Dishes = { dish_name?: string | undefined; exact_dish?: boolean | undefined; meal?: Slot[] | undefined };
export type Repair = 'dropped_exact_flag' | 'removed_duplicate_dish' | 'kept_specific_dish' | 'moved_dish_to_slot' | 'cuisine_as_dish';

// The JSON schema cannot tell a model that dish_name and meal exclude each other. Fix only layouts with one
// possible meaning. Undefined means the dishes conflict: reject, never guess which one the user wanted.
export function repair<T extends Dishes>(proposal: T): { query: T; repairs: Repair[] } | undefined {
  const query = { ...proposal };
  const repairs = new Set<Repair>();
  if (query.exact_dish && !query.dish_name) repairs.add('dropped_exact_flag');
  if (!query.dish_name) delete query.exact_dish;
  if (query.meal) query.meal = query.meal.map(slot => {
    if (slot.dish_name) return slot;
    if (slot.exact_dish) repairs.add('dropped_exact_flag');
    return { quantity: slot.quantity };
  });
  if (query.meal && query.dish_name) {
    const [first, second] = query.meal;
    const name = words(query.dish_name).split(' ');
    const covers = (longer: string[], shorter: string[]) => shorter.every(word => longer.includes(word));
    const dish = { dish_name: query.dish_name, ...(query.exact_dish ? { exact_dish: true } : {}) };
    if (query.meal.some(slot => slot.dish_name && words(slot.dish_name) === name.join(' '))) {
      repairs.add('removed_duplicate_dish');
    } else if (!first!.dish_name && (!second || (!second.dish_name && second.quantity === first!.quantity))) {
      // Two bare slots of equal quantity are interchangeable; unequal ones are not.
      query.meal = [{ ...dish, quantity: first!.quantity }, ...(second ? [second] : [])];
      repairs.add('moved_dish_to_slot');
    } else if (!second && first!.dish_name) {
      const inner = words(first!.dish_name).split(' ');
      if (covers(name, inner)) query.meal = [{ ...dish, quantity: first!.quantity }];
      else if (!covers(inner, name)) return;
      repairs.add('kept_specific_dish');
    } else return;
    delete query.dish_name;
    delete query.exact_dish;
  }
  return { query, repairs: [...repairs] };
}

const symptom = /\b(?:allerg\w*|intoleran\w*|sensitiv\w*|react\w*|hives|itch\w*|swell\w*|rash\w*|sick|ill|unwell|vomit\w*|safe|medical|doctor|pregnan\w*|diabet\w*)\b/i;
const torn = /\b(?:not sure|unsure|undecided|can(?:not|'t| not) decide|confused|torn|whether|either|or|ya|versus|vs|help me (?:choose|decide|pick))\b/i;
const count = /\b(?:\d+|two|three|four|five|six|seven|eight|nine|ten|couple|double|dozen|both)\b/i;
export const negated = (message: string) =>
  /\b(?:no|not|never|cannot|can't|don't|won't|without|avoid|except|skip|hate|dislike|nahi|nahin|mat|bina)\b/i.test(message.replaceAll('\u2019', "'"));

// The controller already asks about unnamed allergies, per-person budgets and conflicting diets before the model
// runs. A model question on the same topic is redundant only when nothing in the message supports asking it.
export function needless(reason: Question, message: string, limits: Limits) {
  const text = message.replaceAll('\u2019', "'");
  if (symptom.test(text) || torn.test(text)) return false;
  if (!Object.keys(limits).length && !content(message, limits).length) return false;
  // Never answer a question by losing a stated quantity. Numbers already read as limits are not quantities.
  const known = new Set(Object.values(limits).map(String));
  if (text.match(new RegExp(count, 'gi'))?.some(word => !known.has(word))) return false;
  if (reason === 'budget' || reason === 'limit') return !/\d|budget|price|cost|spend|rupee|₹|\brs\b/i.test(text);
  return reason === 'allergy' || reason === 'preference';
}
