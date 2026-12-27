import { combine, interpret } from './constraints.ts';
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
  view_cart: 'inspect_cart', search_restaurants: 'search', get_menu: 'check_menu', swap_cart_item: 'swap', clear_cart: 'clear',
  update_order_constraints: 'apply_limits', add_to_cart: 'add', update_cart_item: 'set', remove_from_cart: 'remove',
};
const writes = new Set<Tool>(['update_order_constraints', 'add_to_cart', 'update_cart_item', 'remove_from_cart', 'swap_cart_item', 'clear_cart']);
const showsCart = /^(?:(?:please )?(?:show|view|open|see|check)(?: me)? (?:my |the )?(?:cart|bag|basket)|what(?:'|’)?s in my (?:cart|bag|basket)|(?:mera |meri )?(?:cart|bag) dikhao?)[.!?]*$/i;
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
  const shows = 'message' in input && showsCart.test(input.message.trim());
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
  let edit: ReturnType<typeof command>;
  const priorLimits = state.limits;
  let moved = false;
  try {
    cart = await call('view_cart', {});
    moved = !!state.cart && !isDeepStrictEqual(cart, state.cart);
    edit = command(input, state, cart);
    if (shows)
      answer = { kind: 'cart', message: cart.empty ? 'Your cart is empty.' : 'Current cart: ₹' + cart.total + '.' };
    else if (edit === 'ambiguous') answer = clarify('quantity');
    // Never number a bag that has since changed: the reply would act on a different list.
    else if (edit && 'ask' in edit) answer = moved && edit.ask.question !== 'checkout' ? clarify('cart') : edit.ask;
    else if (edit) answer = await applyEdit(call, state, cart, edit, c => { cart = c; });
    else if ('message' in input || 'browse' in input) {
      metrics.fallback = 'browse' in input;
      const message = 'message' in input ? input.message : '';
      const declared = interpret(message, state.limits, metrics.fallback ? undefined : state.pending, cart.constraints);
      const key = 'question' in declared ? undefined : declared.correction;
      if (key && state.cart && !isDeepStrictEqual(cart, state.cart)) answer = clarify('cart');
      else if (key && declared.limits && (!cart.empty || cart.constraints[key] !== undefined)) {
        // Only the named cap can be revised. All other restrictions can only tighten.
        const limits = combine({ ...cart.constraints, [key]: declared.limits[key] }, declared.limits);
        if (!state.cart || !cart.cart_revision) answer = clarify('cart');
        else if (!limits) answer = clarify('change');
        else {
          cart = await call('update_order_constraints', { ...limits, revise: true, expected_revision: cart.cart_revision });
          state.limits = limits;
          if (state.lastQuery) Object.assign(state.lastQuery, limits);
          const scope = key === 'max_total' ? 'Bag' : 'Per-item';
          answer = { kind: 'cart', message: scope + ' cap updated to ₹' + limits[key] + '. Items unchanged.' +
            (cart.reasons.length ? ' Review the bag restrictions before checkout.' : '') };
        }
      } else {
        delete state.lastEdited;
        answer = await browse(provider, call, state, cart, message, signal, metrics, declared,
          'browse' in input ? input.browse : undefined);
      }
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
        + (code !== 'UNCERTAIN' && typeof edit === 'object' && 'action' in edit && (edit.action === 'add' || edit.action === 'meal')
          ? edit.action === 'meal' || ('also' in edit && edit.also) ? ' None of those dishes were added.' : ' Nothing was added.' : '')
        + (changedLimits ? ' The new cart limits were saved.' : '') };
  } finally { await client?.close().catch(() => {}); }
  // Retain one unambiguous previous suggestion only across adjacent equivalent searches.
  if (answer.options && !edit && state.options.length === 1 && state.options[0]?.type === 'dish'
    && isDeepStrictEqual(cart, state.cart) && isDeepStrictEqual(state.limits, priorLimits) && !state.replaceFrom)
    state.previous = state.options[0];
  else delete state.previous;
  if (typeof edit !== 'object' || !('action' in edit) || edit.action !== 'suggest' || !answer.options) delete state.replaceFrom;
  // Keep only the displayed, price-bound set after a confirmed add.
  // The list on screen stays selectable after an edit, a refusal or a question about it. Prices and rules are
  // checked again on every add. A search that was tried, even without success, a bag changed elsewhere or an unknown
  // outcome drops it, so an old position can never be applied to a newer bag.
  const replaced = typeof edit === 'object' && 'action' in edit && (edit.action === 'swap' || edit.action === 'suggest');
  const searched = metrics.calls.some(c => c.name === 'search_restaurants' || c.name === 'get_menu');
  const settled = !moved && (answer.kind === 'cart'
    || (['selection', 'quantity', 'intent', 'checkout'].includes(answer.question ?? '') && (typeof edit === 'object' || !searched))
    || (answer.kind === 'error' && typeof edit === 'object' && cart !== null && answer.error?.code !== 'UNCERTAIN'));
  if (answer.options || replaced || !settled) state.options = answer.options ?? [];
  state.cart = cart;
  if (answer.retained) state.retained = answer.retained;
  if (answer.question) state.pending = answer.question;
  else delete state.pending;
  if (answer.kind !== 'cart') delete state.lastEdited;
  if ('message' in input && metrics.decisions && !answer.error)
    state.history = [...state.history, { user: input.message, assistant: answer.message }].slice(-4);
  metrics.outcome = answer.kind;
  if (answer.error) metrics.code = answer.error.code;
  if (metrics.code?.startsWith('MODEL_')) metrics.failure ??= { stage: 'controller' };
  metrics.elapsedMs = Math.round(performance.now() - start);
  if (metrics.usage.input) metrics.costUsd = estimateUsd(provider.model, metrics.usage);
  return { answer, cart, metrics };
}
