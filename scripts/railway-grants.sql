-- Run once as twiggy_owner after the first migration and verified seed.
-- This file has no passwords and creates no logins.
BEGIN;
GRANT SELECT, INSERT, UPDATE ON genie_approvals, groq_reservations TO twiggy_web;
GRANT SELECT (id, created_at), DELETE ON genie_approvals TO twiggy_cleanup;
GRANT SELECT, DELETE ON groq_reservations TO twiggy_cleanup;
GRANT SELECT ON users, profiles, tokens, restaurants, dishes, carts, cart_items,
  confirmations, orders, order_items TO twiggy_web;
GRANT INSERT ON users, profiles, tokens, carts, cart_items, confirmations, orders, order_items TO twiggy_web;
GRANT UPDATE ON profiles, tokens, carts, confirmations, orders TO twiggy_web;
GRANT DELETE ON cart_items TO twiggy_web;
-- FOR UPDATE / FOR SHARE require UPDATE on at least one column of each locked table.
GRANT UPDATE (id) ON users, restaurants, dishes TO twiggy_web;
GRANT UPDATE (quantity) ON cart_items TO twiggy_web;

GRANT SELECT (id, kind, created_at), UPDATE (id) ON users TO twiggy_cleanup;
GRANT SELECT (user_id, purpose, expires_at) ON tokens TO twiggy_cleanup;
GRANT SELECT (id, user_id) ON carts, orders TO twiggy_cleanup;
GRANT SELECT (cart_id) ON cart_items TO twiggy_cleanup;
GRANT SELECT (order_id) ON order_items TO twiggy_cleanup;
GRANT SELECT (user_id) ON confirmations TO twiggy_cleanup;
GRANT DELETE ON users, carts, cart_items, confirmations, orders, order_items TO twiggy_cleanup;
COMMIT;
