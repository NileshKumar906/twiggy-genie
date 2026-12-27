import { isDeepStrictEqual } from 'node:util';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { z } from 'zod';
import * as wire from '../mcp/schemas.ts';

// This is the entire dispatch surface, even if a later server advertises more tools.
const contracts = {
  view_cart: [wire.empty, wire.cart],
  search_restaurants: [wire.searchQuery, wire.results],
  get_menu: [wire.menuInput, wire.menu],
  add_to_cart: [wire.add, wire.cart],
  update_cart_item: [wire.set, wire.cart],
  remove_from_cart: [wire.remove, wire.cart],
  swap_cart_item: [wire.swap, wire.cart],
  clear_cart: [wire.clear, wire.cart],
  update_order_constraints: [wire.revision, wire.cart],
} as const;
const checkoutContracts = {
  preview_order: [wire.empty, wire.preview], place_order: [wire.place, wire.placement],
  track_order: [wire.orderId.partial(), wire.tracking], cancel_order: [wire.orderId, wire.tracking],
} as const;
export type Tool = keyof typeof contracts;
export type Cart = z.infer<typeof wire.cart>;
export type Search = z.infer<typeof wire.results>;
export type Limits = z.infer<typeof wire.constraints>;
type Definitions = typeof contracts & typeof checkoutContracts;
type Output<K extends keyof Definitions> = z.output<Definitions[K][1]>;
const refusal = z.object({ code: z.enum(['PROFILE_REQUIRED', 'NOT_FOUND', 'CART_CONFLICT', 'CART_CHANGED',
  'INVALID_CONSTRAINT', 'DIET_CONFLICT', 'UNSUPPORTED_ALLERGEN', 'ALLERGEN_CONFLICT',
  'RESTAURANT_CLOSED', 'OUT_OF_DELIVERY_AREA', 'QUANTITY_INVALID', 'ITEM_LIMIT',
  'ORDER_LIMIT', 'ETA_LIMIT', 'SPICE_LIMIT', 'CART_EMPTY', 'CHECKOUT_CHANGED', 'CONFIRMATION_EXPIRED',
  'CONFIRMATION_REVOKED', 'CONFIRMATION_USED', 'ALREADY_CANCELLED', 'CANCELLATION_CLOSED']) });

export class CommerceFailure extends Error {
  constructor(code: z.infer<typeof refusal>['code'] | 'MCP_AUTH' | 'MCP_UNAVAILABLE' | 'MCP_CONTRACT') {
    super(code);
  }
}

interface Channel<T extends keyof Definitions> {
  call<K extends T>(name: K, input: z.input<Definitions[K][0]>): Promise<Output<K>>;
  close(): Promise<void>;
}
export type Commerce = Channel<Tool>;
export type OrderChannel = Channel<keyof typeof checkoutContracts>;

// The caller supplies only the validated application origin or the actual local listener port.
export function endpoint(origin: URL | undefined, port: number | undefined) {
  if (origin?.protocol === 'https:') return new URL('/mcp', origin.origin);
  if (origin || !port) throw new CommerceFailure('MCP_CONTRACT');
  return new URL('http://127.0.0.1:' + port + '/mcp');
}

export async function connectCommerce(url: URL, bearer: string, signal: AbortSignal,
  era: 'modern' | 'legacy' = 'modern'): Promise<Commerce> {
  return connectChannel(url, bearer, signal, era, contracts);
}

export function connectOrders(url: URL, bearer: string, signal: AbortSignal): Promise<OrderChannel> {
  return connectChannel(url, bearer, signal, 'modern', checkoutContracts);
}

async function connectChannel(url: URL, bearer: string, signal: AbortSignal, era: 'modern' | 'legacy',
  allowed: typeof contracts | typeof checkoutContracts): Promise<Channel<keyof Definitions>> {
  const expected = Object.entries(allowed).map(([name, [input, output]]) => ({
    name, input: z.toJSONSchema(input, { io: 'input' }), output: z.toJSONSchema(output),
  }));
  const client = new Client({ name: 'twiggy-controller', version: '1.0.0' }, {
    versionNegotiation: { mode: era === 'modern' ? { pin: '2026-07-28' } : 'legacy' },
  });
  let unauthorized = false;
  const transport = new StreamableHTTPClientTransport(url, {
    reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 1000,
      maxReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1 },
    fetch: async (target, init) => {
      if (unauthorized || String(target) !== url.href) throw new CommerceFailure('MCP_CONTRACT');
      const headers = new Headers(init?.headers);
      headers.set('authorization', 'Bearer ' + bearer);
      const signals = [signal, AbortSignal.timeout(5000)];
      if (init?.signal) signals.push(init.signal);
      const response = await fetch(url, { ...init, headers, redirect: 'error', credentials: 'omit',
        signal: AbortSignal.any(signals) });
      if (response.status === 401) unauthorized = true;
      return response;
    },
  });
  const options = { signal, timeout: 5500 };
  const failure = () => new CommerceFailure(unauthorized ? 'MCP_AUTH' : 'MCP_UNAVAILABLE');
  try {
    signal.throwIfAborted();
    await client.connect(transport, options);
    const { tools } = await client.listTools({}, options);
    if (client.getProtocolEra() !== era || new Set(tools.map(t => t.name)).size !== tools.length)
      throw new CommerceFailure('MCP_CONTRACT');
    for (const spec of expected) {
      const actual = tools.find(t => t.name === spec.name);
      if (!actual || !isDeepStrictEqual(actual.inputSchema, spec.input)
        || !isDeepStrictEqual(actual.outputSchema, spec.output)) throw new CommerceFailure('MCP_CONTRACT');
    }
  } catch (e) {
    await client.close();
    throw e instanceof CommerceFailure ? e : failure();
  }
  return {
    close: () => client.close(),
    async call<K extends keyof Definitions>(name: K, input: z.input<Definitions[K][0]>) {
      signal.throwIfAborted();
      if (!Object.hasOwn(allowed, name)) throw new CommerceFailure('MCP_CONTRACT');
      const [request, response] = (allowed as Partial<Definitions>)[name]!;
      const args = request.safeParse(input);
      if (!args.success) throw new CommerceFailure('MCP_CONTRACT');
      const result = await client.callTool({ name, arguments: args.data }, options)
        .catch(() => { throw failure(); });
      if (result.isError) {
        const known = refusal.safeParse(result.structuredContent);
        throw known.success ? new CommerceFailure(known.data.code) : failure();
      }
      const checked = response.safeParse(result.structuredContent);
      if (!checked.success) throw new CommerceFailure('MCP_CONTRACT');
      return checked.data as Output<K>;
    },
  };
}
