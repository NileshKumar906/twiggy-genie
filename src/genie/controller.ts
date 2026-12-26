import { amendment } from './constraints.ts';
import { performance } from 'node:perf_hooks';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { clarify, progress, type Answer, type Conversation, type Metrics, type Turn } from './contracts.ts';
import { applyEdit, command } from './edits.ts';
import { CommerceFailure, type Commerce, type Cart, type Tool } from './mcp.ts';
import { estimateUsd, ProviderFailure, type Provider } from './provider.ts';
import { browse } from './shopping.ts';

type Event = z.infer<typeof progress>;
const actions: Record<Tool, Event['action']> = {
  view_cart: 'inspect_cart', search_restaurants: 'search', get_menu: 'check_menu', swap_cart_item: 'swap',
  update_order_constraints: 'apply_limits', add_to_cart: 'add', update_cart_item: 'set', remove_from_cart: 'remove',
};
const writes = new Set<Tool>(['update_order_constraints', 'add_to_cart', 'update_cart_item', 'remove_from_cart', 'swap_cart_item']);
const guidance: Record<string, string> = {
  PROFILE_REQUIRED: 'Save a delivery profile first.',
  ORDER_LIMIT: 'The edit would exceed the order cap. Try a smaller quantity or a cheaper dish.',
  CART_CONFLICT: 'Check the dish and cart restaurant. I cannot replace your cart.',
  ALLERGEN_CONFLICT: 'The catalogue allergen labels conflict with your restrictions.',
  UNSUPPORTED_ALLERGEN: 'The catalogue cannot verify all your exclusions.',
  DIET_CONFLICT: 'That dish conflicts with your dietary restrictions.',
  INVALID_CONSTRAINT: 'Check your limits. I cannot loosen saved or active restrictions.',
  MODEL_INVALID: 'I couldn’t validate the response. Please rephrase your request.',
  MODEL_TIMEOUT: 'The assistant timed out. Please try again.',
  MODEL_RATE_LIMIT: 'Free AI capacity is temporarily unavailable. Use catalogue filters or your cart, or try later.',
  MODEL_UNAVAILABLE: 'AI assistance is unavailable. Use catalogue filters or your cart instead.',
  MODEL_LIMIT: 'AI could not finish this request. Try a shorter search or use catalogue filters.',
  MODEL_BUDGET: 'The demo inference allowance is exhausted. No further model requests were sent.',
  MCP_AUTH: 'The shopping session is unavailable. Please sign in again.',
  UNCERTAIN: 'The edit could not be confirmed. Review the latest cart before making another change.',
};

export async function execute(input: Turn, state: Conversation, provider: Provider,
  open: () => Promise<Commerce>, signal: AbortSignal, emit: (event: Event) => void) {
  const start = performance.now();
  const metrics: Metrics = { model: provider.model, calls: [], proposals: [], valid: 0,
    usage: { input: 0, output: 0, cached: 0 }, costUsd: null, elapsedMs: 0, outcome: 'error', recovered: false };
  let client: Commerce | undefined;
  let cart: Cart | null = null;
  let writing = false;
  let changedLimits = false;
  const call: Commerce['call'] = async (name, args) => {
    signal.throwIfAborted();
    if (metrics.calls.length >= 9) throw new CommerceFailure('MCP_CONTRACT');
    client ??= await open();
    signal.throwIfAborted();
    const action = actions[name];
    emit({ action, status: 'started' });
    const t = performance.now();
    let ok = false;
    if (writes.has(name)) writing = true;
    try {
      const result = await client.call(name, args);
      const count = 'matches' in result ? result.combinations?.length ?? result.total_matches
        : 'dishes' in result ? result.dishes.length : result.items.length;
      ok = true;
      if (name === 'update_order_constraints') changedLimits = true;
      emit({ action, status: 'completed', count });
      return result;
    } catch (error) {
      emit({ action, status: 'failed' });
      throw error;
    } finally { metrics.calls.push({ name, ms: Math.round(performance.now() - t), ok }); }
  };
  let answer: Answer;
  const edit = command(input, state);
  const priorLimits = state.limits;
  try {
    cart = await call('view_cart', {});
    const amend = 'message' in input && amendment(input.message);
    if (amend && state.cart && !isDeepStrictEqual(cart, state.cart)) answer = clarify('cart');
    else if (amend && Number(amend[1]) && cart.constraints.max_total !== undefined) {
      if (!state.cart || !isDeepStrictEqual(cart, state.cart) || !cart.cart_revision) answer = clarify('cart');
      else if (/actually[, ]+under/i.test('message' in input ? input.message : '') && cart.constraints.max_price) answer = clarify('budget');
      else {
        const max_total = Number(amend[1]);
        cart = await call('update_order_constraints', { revise: true, max_total, expected_revision: cart.cart_revision });
        state.limits.max_total = max_total;
        answer = { kind: 'cart', message: 'Bag cap updated to ₹' + max_total + '. Items unchanged.' +
          (cart.reasons.includes('ORDER_LIMIT') ? ' Reduce quantities before checkout.' : '') };
      }
    } else if ('message' in input && /^show (?:my |the )?cart[.!?]?$/i.test(input.message))
      answer = { kind: 'cart', message: cart.empty ? 'Your cart is empty.' : 'Current cart: ₹' + cart.total + '.' };
    else if (edit === 'ambiguous') answer = clarify('quantity');
    else if (edit === 'intent') answer = clarify('intent');
    else if (edit) answer = await applyEdit(call, state, cart, edit, c => { cart = c; });
    else if ('message' in input || 'browse' in input) {
      delete state.lastEdited;
      metrics.fallback = 'browse' in input;
      answer = await browse(provider, call, state, cart, 'message' in input ? input.message : '', signal, metrics,
        'browse' in input ? input.browse : undefined);
      if (metrics.fallback) answer.message = 'Catalogue filters only (no AI). ' + answer.message;
    } else throw new CommerceFailure('MCP_CONTRACT');
  } catch (e) {
    let code = e instanceof CommerceFailure || e instanceof ProviderFailure ? e.message :
      e instanceof z.ZodError ? 'MODEL_INVALID' : 'MCP_UNAVAILABLE';
    if (writing && (code.startsWith('MCP_') || signal.aborted)) {
      // Never replay. Even when the quantity matches we cannot attribute it to this request.
      cart = null;
      if (!signal.aborted && code !== 'MCP_AUTH') {
        await client?.close().catch(() => {});
        client = undefined;
        try {
          cart = await call('view_cart', {});
          metrics.recovered = true;
        } catch { /* Unknown until the next turn's mandatory read. */ }
      }
      code = 'UNCERTAIN';
    }
    if (code === 'CART_CHANGED') {
      cart = await call('view_cart', {}).catch(() => null);
      answer = clarify('cart');
      if (changedLimits) answer.message += ' The new cart limits were saved.';
    } else answer = { kind: 'error', error: { code, recoverable: true },
      message: (guidance[code] ?? 'I couldn’t complete this request. Please review the cart and try again.')
        + (changedLimits ? ' The new cart limits were saved.' : '') };
  } finally { await client?.close().catch(() => {}); }
  // Retain one unambiguous previous suggestion only across adjacent equivalent searches.
  if (answer.options && !edit && state.options.length === 1 && state.options[0]?.type === 'dish'
    && isDeepStrictEqual(cart, state.cart) && isDeepStrictEqual(state.limits, priorLimits) && !state.replaceFrom)
    state.previous = state.options[0];
  else delete state.previous;
  if (typeof edit !== 'object' || edit.action !== 'suggest' || !answer.options) delete state.replaceFrom;
  // Keep only the displayed, price-bound set after a confirmed add.
  const selected = typeof edit === 'object' && (edit.action === 'add' || edit.action === 'meal') && answer.kind === 'cart';
  if (!selected && !(answer.question === 'intent' && isDeepStrictEqual(cart, state.cart))) state.options = answer.options ?? [];
  state.cart = cart;
  if (answer.retained) state.retained = answer.retained;
  if (answer.question) state.pending = answer.question;
  else delete state.pending;
  if (answer.kind !== 'cart') delete state.lastEdited;
  if ('message' in input && metrics.decisions && !answer.error)
    state.history = [...state.history, { user: input.message, assistant: answer.message }].slice(-4);
  metrics.outcome = answer.kind;
  if (answer.error) metrics.code = answer.error.code;
  metrics.elapsedMs = Math.round(performance.now() - start);
  if (metrics.usage.input) metrics.costUsd = estimateUsd(provider.model, metrics.usage);
  return { answer, cart, metrics };
}
