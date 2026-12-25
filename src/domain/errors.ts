const failures = {
  CART_CHANGED: [409, 'Cart, profile or price changed. Inspect the cart and review the selection again.'],
  PROFILE_REQUIRED: [409, 'Save a delivery profile first.'],
  NOT_FOUND: [404, 'Resource not found.'],
  CART_EMPTY: [409, 'Add a dish before previewing the order.'],
  CART_CONFLICT: [409, 'Check dish and restaurant IDs. To switch restaurants, ask before replacing the cart (add_to_cart with replace_cart=true or REST PUT /cart).'],
  INVALID_CONSTRAINT: [422, 'Check the restrictions and total. Saved restrictions cannot be relaxed.'],
  DIET_CONFLICT: [422, 'Choose a dish allowed by your diet.'],
  UNSUPPORTED_ALLERGEN: [422, 'The catalogue cannot verify all declared allergens.'],
  ALLERGEN_CONFLICT: [422, 'Choose a dish without the excluded allergens.'],
  RESTAURANT_CLOSED: [409, 'The restaurant is closed.'],
  OUT_OF_DELIVERY_AREA: [422, 'Choose a restaurant in your saved city.'],
  QUANTITY_INVALID: [422, 'Use a positive whole quantity within the supported range.'],
  ITEM_LIMIT: [422, 'The dish exceeds the unit price limit.'],
  ORDER_LIMIT: [422, 'The cart exceeds the order limit.'],
  ETA_LIMIT: [422, 'The delivery estimate exceeds the limit.'],
  SPICE_LIMIT: [422, 'The dish exceeds the spice limit.'],
  CONFIRMATION_EXPIRED: [409, 'Preview again; the confirmation expired.'],
  CONFIRMATION_REVOKED: [409, 'Preview again; this confirmation was superseded.'],
  CONFIRMATION_USED: [409, 'Already ordered. Check track_order or order history; do not place a new order.'],
  CHECKOUT_CHANGED: [409, 'Checkout details changed. Review a fresh preview.'],
  RECONFIRMATION_REQUIRED: [409, 'Confirm this exact total again and return the challenge as acknowledgement.'],
  CANCELLATION_CLOSED: [409, 'Only PLACED or ACCEPTED orders can be cancelled.'],
  ALREADY_CANCELLED: [409, 'This order has already been cancelled.'],
  INTERNAL_ERROR: [500, 'Outcome uncertain. Inspect view_cart or track_order before acting. Never blindly repeat a mutation.'],
} as const;

export type Failure = keyof typeof failures;
export class DomainError extends Error {
  readonly code: Failure;
  readonly status: number;
  readonly order_id?: string;
  constructor(code: Failure, orderId?: string) {
    const [status, message] = failures[code];
    super(message);
    if (code === 'CONFIRMATION_USED' && orderId) this.order_id = orderId;
    this.code = code;
    this.status = status;
  }
}

export function errorBody(error: unknown) {
  const code = error instanceof DomainError && Object.hasOwn(failures, error.code) ? error.code : 'INTERNAL_ERROR';
  return { code, message: failures[code][1],
    ...(error instanceof DomainError && error.order_id ? { order_id: error.order_id } : {}) };
}
