import { z } from 'zod';
import * as wire from '../mcp/schemas.ts';
import type { Cart, Limits, Tool } from './mcp.ts';
import type { failureDiagnostic, Proposal } from './provider.ts';

export const sensitive = /(?:bearer\s+|(?:sk-|gsk_)[\w-]{8,}|[\w-]{43,}|\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b|\S+@\S+\.\w+)/i;
const text = z.string().trim().min(1).max(1000).refine(s => !sensitive.test(s));
const quantity = z.int().min(1).max(99);
export const edit = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('meal'), index: z.int().min(0).max(2) }),
  z.strictObject({ action: z.literal('add'), dish_id: wire.dishId, quantity }),
  z.strictObject({ action: z.literal('set'), dish_id: wire.dishId, quantity }),
  z.strictObject({ action: z.literal('remove'), dish_id: wire.dishId }),
]);
export const turn = z.union([
  z.strictObject({ browse: wire.query.omit({ limit: true, include_closed: true })
    .refine(q => !(q.exact_dish && !q.dish_name) && !(q.meal && q.dish_name)
      && !q.meal?.some(s => s.exact_dish && !s.dish_name) && !sensitive.test(JSON.stringify(q))),
    continuation: z.uuid().optional() }),
  z.strictObject({ message: text, continuation: z.uuid().optional() }),
  z.strictObject({ edit, continuation: z.uuid() }),
]);
export type Turn = z.infer<typeof turn>;

export const questions = {
  preference: 'What dish or cuisine would you like, or what budget should I use?',
  quantity: 'Which dish and how many would you like?',
  budget: 'Is the budget per item or for the whole meal?',
  allergy: 'Which allergens should I exclude? I can check catalogue labels only.',
  profile: 'I can’t change your saved profile. These restrictions apply only to this conversation and selected cart items. What would you like to see?',
  selection: 'Which dish and how many? For example, “add two of the first” or “remove the second item”.',
  intent: 'Do you want to add these to the cart or just see options? Say “add two of the first” to select a dish.',
  exclusion: 'Which ingredient or diet should I exclude? I can check catalogue labels only, not ingredients.',
  limit: 'What is the new total budget in rupees? Saved or active cart limits still apply.',
  replacement: 'Which cart item should I replace? Say “replace the first item with a cheaper vegetarian option”.',
  change: 'Which preference can change? I’ll keep your dietary and allergy restrictions.',
  cart: 'The cart, profile or price changed. Please review the current items before asking for another edit.',
  checkout: 'Use the checkout or order controls to review and approve. Chat cannot place or cancel an order.',
  unsupported: 'I can help with catalogue searches and cart edits. What would you like to find?',
};
export const question = z.enum(Object.keys(questions) as [keyof typeof questions, ...(keyof typeof questions)[]]);
export type Question = keyof typeof questions;
const restaurant = wire.menu.shape.restaurant;
const option = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('dish'), restaurant, dish: wire.menu.shape.dishes.element,
    differs: z.enum(['dish', 'restaurant', 'cuisine']).optional() }),
  z.strictObject({ type: z.literal('meal'), restaurant, meal: wire.results.shape.combinations.unwrap().element,
    differs: z.literal('dish').optional() }),
]);
export type Option = z.infer<typeof option>;
export const answer = z.strictObject({
  kind: z.enum(['recommendations', 'alternatives', 'no_match', 'clarification', 'cart', 'error']),
  message: z.string().max(2000), question: question.optional(),
  options: z.array(option).max(3).optional(),
  constraints: wire.cart.shape.effective.optional(),
  excluded: wire.results.shape.excluded.optional(), retained: wire.results.shape.retained.optional(),
  closed: wire.results.shape.unavailable.optional(), mealStatus: wire.results.shape.meal_status,
  error: z.strictObject({ code: z.string().regex(/^[A-Z_]+$/), recoverable: z.boolean() }).optional(),
});
export type Answer = z.infer<typeof answer>;
export function clarify(reason: Question): Answer {
  return { kind: 'clarification', question: reason, message: questions[reason] };
}
export const progress = z.strictObject({
  action: z.enum(['inspect_cart', 'search', 'check_menu', 'apply_limits', 'add', 'set', 'remove', 'swap', 'clear']),
  status: z.enum(['started', 'completed', 'failed']), count: z.int().nonnegative().optional(),
});
export const reply = z.strictObject({
  continuation: z.uuid(), answer, cart: wire.cart.nullable(),
  progress: z.array(progress).max(24), checkout: z.strictObject({ state: z.enum(['empty', 'review', 'blocked', 'unknown']) }),
  assistance: z.enum(['model', 'deterministic', 'catalogue', 'unavailable', 'quota_exhausted']),
});

export type Conversation = {
  history: { user: string; assistant: string }[];
  limits: Limits;
  lastQuery?: z.infer<typeof wire.query>;
  retained?: string[];
  pending?: Question;
  options: Option[];
  previous?: Option;
  replaceFrom?: string;
  cart: Cart | null;
  lastEdited?: string;
};
export function fresh(): Conversation { return { history: [], limits: {}, options: [], cart: null }; }

export type Metrics = {
  failure?: ReturnType<typeof failureDiagnostic>;
  preferenceGuard?: boolean;
  // Field names of unsupported model guesses the controller removed. Never the values.
  relaxed?: string[];
  // Layout fixes applied to a malformed proposal, and a redundant model question answered from known facts.
  repairs?: string[];
  overruled?: Question;
  // What was finally searched: field names and slot quantities only.
  executed?: { fields: string[]; quantities: number[] };
  inferenceMs?: number; decisions?: number; dispatched?: number; reservedTokens?: number; fallback?: boolean;
  model: string; calls: { name: Tool; ms: number; ok: boolean }[];
  proposals: string[]; valid: number; usage: Proposal['usage']; costUsd: number | null;
  outcome: Answer['kind']; code?: string; elapsedMs: number; recovered: boolean;
};
