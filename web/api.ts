import type { GenieReply, GenieTurn, CheckoutReply } from '../src/genie/browser.ts';
export type Cart = NonNullable<GenieReply['cart']>;
export type Option = NonNullable<GenieReply['answer']['options']>[number];
export type Browse = Extract<GenieTurn, { browse: unknown }>['browse'];
export type Order = Extract<CheckoutReply, { order: unknown }>['order'];
export type Profile = {
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: Cart['effective']['diet'];
  allergens: string[];
  unsupportedAllergens: string[];
  defaultBudget: number | null;
};
export type Menu = {
  restaurant: { name: string };
  dishes: { id: string; name: string; price: number; eligible: boolean; reasons: string[] }[];
};
export type Past = {
  orderId: string;
  status: string;
  createdAt: string;
  total: number;
  items: { name: string; quantity: number }[];
};
export const diets = {
  veg: 'Vegetarian',
  nonveg: 'No diet restriction',
  jain: 'Jain',
  eggetarian: 'Vegetarian + eggs',
};
export const cities: Record<string, [number, number]> = {
  Bengaluru: [12.9716, 77.5946],
  Mumbai: [19.076, 72.8777],
  Delhi: [28.6139, 77.209],
  Hyderabad: [17.385, 78.4867],
  Chennai: [13.0827, 80.2707],
  Pune: [18.5204, 73.8567],
};
export const money = (n: number) => '₹' + n.toLocaleString('en-IN');
export const label = (key: string) => key.replaceAll('_', ' ').toLowerCase();
export const notes: Record<string, string> = {
  CART_CHANGED: 'The cart changed. Check it before making another edit.',
  INVALID_CREDENTIALS: 'Check your email and password.',
  EMAIL_UNAVAILABLE: 'This email is already in use. Try signing in.',
  INVALID_REQUEST: 'Check the details and try again.',
  ORDER_LIMIT: 'This would exceed your order limit.',
  CART_CONFLICT: 'Your bag can hold items from one restaurant at a time.',
  ALLERGEN_CONFLICT: 'An excluded allergen is listed.',
  UNSUPPORTED_ALLERGEN: 'Some exclusions cannot be verified.',
  ABOVE_DEFAULT_BUDGET: 'Above your saved budget',
  DIET_CONFLICT: 'Outside your dietary preferences',
  SESSION_EXPIRED: 'Please sign in again.',
  RATE_LIMITED: 'Too many requests. Please wait a minute.',
  NOT_FOUND: 'This is no longer available.',
  GENIE_BUSY: 'Another request is still in progress.',
  CONFIRMATION_EXPIRED: 'This review expired. Review your bag again.',
  CONFIRMATION_REVOKED: 'Your bag or delivery details changed. Review again.',
  CHECKOUT_CHANGED: 'Order details changed. Please review again.',
  CANCELLATION_CLOSED: 'It is too late to cancel.',
  GENIE_HTTP_429: 'Please wait before sending another request.',
  GENIE_HTTP_409: 'Your selection expired or was already sent. Check your bag.',
  GENIE_HTTP_400: 'Please use a short food request without private information.',
};
export function explain(e: unknown) {
  return (
    (e instanceof Error && notes[e.message]) ||
    'Could not verify the result. Check your connection and refresh.'
  );
}
export async function api<T>(
  path: string,
  body?: unknown,
  method = body === undefined ? 'GET' : 'POST',
  signal?: AbortSignal,
  revision?: string,
): Promise<T> {
  const res = await fetch('/api' + path, {
    method,
    credentials: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
    signal: signal ?? AbortSignal.timeout(30000),
    ...(body === undefined
      ? {}
      : {
          headers: {
            'Content-Type': 'application/json',
            ...(revision ? { 'X-Cart-Revision': revision } : {}),
          },
          body: JSON.stringify(body),
        }),
  });
  if (res.status === 401 && (!path.startsWith('/auth/') || path === '/auth/logout'))
    window.dispatchEvent(new Event('expired'));
  if (res.status === 204) return undefined as T;
  const data = await res.json();
  if (!res.ok) throw new Error(data.code || data.error || 'UNAVAILABLE');
  return data as T;
}
