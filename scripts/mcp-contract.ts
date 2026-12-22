// Black-box sandbox client. No application imports, DB access or natural-language scoring.
import assert from 'node:assert/strict';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

export const required = ['search_restaurants', 'get_menu', 'add_to_cart', 'view_cart', 'preview_order',
  'place_order', 'track_order', 'cancel_order'];
export const edits = ['update_cart_item', 'remove_from_cart', 'swap_cart_item', 'clear_cart', 'update_order_constraints'];

export async function evaluation(base: string, profile: object = {}) {
  const response = await fetch(new URL('/api/eval/token', base), { method: 'POST', redirect: 'error',
    signal: AbortSignal.timeout(20000),
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500, ...profile }) });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /^application\/json\b/);
  assert.match(response.headers.get('cache-control') ?? '', /no-store/);
  const body = await response.json();
  assert.deepEqual(Object.keys(body), ['token']);
  assert.equal(typeof body.token, 'string');
  assert(/^[\w-]{43}$/.test(body.token));
  return 'Bearer ' + body.token;
}

export async function connectClient(base: string, authorization: string, era: 'modern' | 'legacy' = 'modern') {
  const client = new Client({ name: 'twiggy-contract', version: '1.0.0' }, {
    versionNegotiation: { mode: era === 'modern' ? { pin: '2026-07-28' } : 'legacy' },
  });
  const transport = new StreamableHTTPClientTransport(new URL('/mcp', base), {
    requestInit: { headers: { authorization }, redirect: 'error' },
  });
  try {
    await client.connect(transport);
    assert.equal(client.getProtocolEra(), era);
    assert.equal(client.getNegotiatedProtocolVersion(), era === 'modern' ? '2026-07-28' : '2025-11-25');
    return { client, transport };
  } catch (error) { await client.close(); throw error; }
}

type Data = Record<string, unknown>;
type Call = (name: string, args?: Data) => Promise<Data>;
export function sdkCall(client: Client): Call {
  return async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    if (r.isError || !r.structuredContent) throw new Error('Expected successful structured result: ' + name);
    const first = r.content[0];
    assert(first?.type === 'text');
    const data: Data = JSON.parse(first.text);
    assert.deepEqual(data, r.structuredContent);
    return data;
  };
}

export function discover(tools: { name: string; description?: string | undefined; outputSchema?: unknown; inputSchema: unknown }[]) {
  assert.deepEqual(tools.map(t => t.name).sort(), [...required, ...edits].sort());
  for (const t of tools) assert(t.description && t.inputSchema && t.outputSchema);
}

export async function prepare(call: Call) {
  const search = await call('search_restaurants', { sort: 'price', max_price: 500, limit: 3 });
  assert(Array.isArray(search.matches) && search.matches.length > 0);
  const hit = search.matches[0];
  assert(hit.eligible && hit.price <= 500);
  const menu = await call('get_menu', { restaurant_id: hit.restaurant_id });
  assert(Array.isArray(menu.dishes) && menu.dishes.some(d => d.dish_id === hit.dish_id && d.eligible));
  const added = await call('add_to_cart', { dish_id: hit.dish_id, quantity: 1 });
  const cart = await call('view_cart');
  assert.deepEqual(added, cart);
  assert.equal(cart.total, hit.price);
  const preview = await call('preview_order');
  assert.equal(preview.total, cart.total);
  assert.equal(preview.additional_confirmation, false);
  assert(typeof preview.confirmation_id === 'string' && typeof preview.expires_at === 'string');
  return preview.confirmation_id;
}

// Only for disposable simulated purchases authorized by this test, not an agent approval policy.
export async function finish(call: Call, confirmation_id: string) {
  const order = await call('place_order', { confirmation_id });
  assert.equal(order.status, 'PLACED');
  assert(typeof order.order_id === 'string' && Array.isArray(order.items) && order.items.length === 1);
  const key = { order_id: order.order_id };
  const tracked = await call('track_order', key);
  assert.deepEqual(tracked.items, order.items);
  assert.equal(tracked.total, order.total);
  assert.equal(tracked.can_cancel, true);
  const cancelled = await call('cancel_order', key);
  assert.equal(cancelled.status, 'CANCELLED');
  return order.order_id;
}
