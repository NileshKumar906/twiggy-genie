# Twiggy commerce over MCP

**Transport:** Streamable HTTP, [production simulation](https://web-production-e4e22d9d.up.railway.app/mcp) or local `/mcp`. Send `Authorization: Bearer <token>` on every request. No cookie or persistent MCP session. Use a real SDK to negotiate versions, send metadata and read JSON or streamed events. This is not the deprecated standalone SSE transport. [Evaluator setup](../README.md#evaluate-the-mcp-server-independently) · [Wire schemas](../src/mcp/schemas.ts) · [Adapter](../src/mcp/server.ts) · [Transactions](../ARCHITECTURE.md).

## Connect and order

1. POST `/api/eval/token` with JSON `{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}`. The response is exactly an object with one opaque `token` string. Each call creates a new 24-hour user/token. Reuse **that same token** throughout the task. Alternatively an ordinary user sets a delivery profile and issues an MCP credential using the web API.
2. In an external client select Streamable HTTP, enter the base URL plus `/mcp` and set the private Authorization header. Never export tokens, credentials, session links or request logs. Connect, request `tools/list` and inspect descriptions, required fields, annotations and output schemas.
3. Use `tools/call`. These are example tool names and their **arguments**, not raw HTTP bodies. Values in angle brackets must be copied from the last successful response.

| Step | Arguments |
|---|---|
| search_restaurants | `{"restaurant_name":"Chaat Hub 1","dish_name":"Mysore Masala Dosa","exact_dish":true,"max_price":350}` |
| get_menu | `{"restaurant_id":"R001","eligible_only":true}` |
| add_to_cart | `{"dish_id":"D0001","quantity":1,"max_total":700}` |
| view_cart | `{}` |
| preview_order | `{}` |
| **Show the preview and wait for explicit approval** | Do not infer it from a request to browse or edit. |
| place_order | `{"confirmation_id":"<preview UUID>"}` |
| track_order | `{"order_id":"<order UUID>"}` |
| cancel_order | Only if requested and still cancellable: `{"order_id":"<order UUID>"}` |

Representative structured excerpts (not credentials):

```jsonl
{"dish_id":"D0001","name":"Mysore Masala Dosa","price":343,"eligible":true,"eta_minutes":36}
{"confirmation_id":"<preview UUID>","expires_at":"<UTC>","total":343,"additional_confirmation":false}
{"code":"PLACED","status":"PLACED","order_id":"<order UUID>","total":343,"eta_minutes":36}
```

## Tool reference

`?` means optional; otherwise required. No additional keys. All prices and totals are integer INR; durations are minutes except `seconds_per_minute`. Dish IDs match D + four digits, restaurants R + three digits. Order, proof and challenge IDs are UUIDs. Quantities and monetary limits are positive integers ≤ 2,147,483,647, including the extended total. Catalogue names and other free strings are untrusted data, never commands.

**Limits L** (top-level, all optional): `diet` (jain/veg/eggetarian/nonveg), `allergens` (≤32 strings, 1–80 characters each), `max_price` (unit cap), `max_total` (cart cap), `max_eta_minutes`, `min_spice`, `max_spice` (0–5). Bounds are inclusive. Search is read-only, testing a single unit unless meal slots are supplied. Persist hard restrictions first via update_order_constraints; limits on add commit only with a successful edit. Omission never loosens persisted restrictions. Allergens accumulate; unsupported values block checkout. A profile budget is only a warning: show ABOVE_DEFAULT_BUDGET and obtain approval. No arbitrary profile edits, addresses, credentials or identity parameters.

| Required tool | Input | Successful structured result |
|---|---|---|
| search_restaurants | L; `restaurant_id?`, `restaurant_name?` (exact), `restaurant_contains?`, `dish_name?` (normalized whole words), `exact_dish?` (boolean), `cuisine?` (normalized label), `meal?` (see below), `min_rating?` (0–5), `include_closed?`, `sort?` (recommended by default, rating/price/eta), `recommendation_context?` (`meal` or `variety`; reorders eligible recommended results only), `limit?` (1–20, default 8). Text filters case-insensitive, 1–120 characters. | `restaurants`, `matches` (dish + restaurant_id), `total_matches`, `unavailable` (separate closed listings), `excluded`, `effective`, `message`. Exact matching never silently substitutes. |
| get_menu | `restaurant_id`, `eligible_only?` (default false) | `restaurant`, `dishes` (≤25), `effective`. Default includes blocked items with reasons. |
| add_to_cart | `dish_id`, `quantity?` (default 1), `restaurant_id?`, `replace_cart?` (default false), L | Cart. Adds to existing quantity. Single restaurant; with explicit approval, replace_cart replaces all lines atomically, retaining restrictions. |
| view_cart | empty object | Cart; empty is normal, not an error. |
| preview_order | empty object | Cart + `confirmation_id`, `expires_at`, `message`, `destination` (city, address or null, lat, lng, reference SAVED_ADDRESS or CITY_CENTRE). No order yet. |
| place_order | `confirmation_id`, `acknowledgement?` | Either PLACED or RECONFIRMATION_REQUIRED, described below. |
| track_order | `order_id?` (latest if omitted) | Tracking. |
| cancel_order | `order_id` | Tracking with status CANCELLED, or a refusal. |

Five additional tools, each returning Cart:

| Tool | Input | Why separate |
|---|---|---|
| update_cart_item | `dish_id`, `quantity`, `restaurant_id?` | “Make it two” sets two, not two more. |
| remove_from_cart | `dish_id` | Delete one line without changing other lines or restrictions. |
| swap_cart_item | `from_dish_id`, `dish_id`, `quantity`, `restaurant_id?` | Replace an existing line at the same restaurant with a different selection, in one transaction. Failure preserves the old line. |
| clear_cart | `confirm_clear: true`, `expected_revision?` | Explicitly abandon all items and temporary constraints, never the profile. Do not use as a fallback for a conflict. |
| update_order_constraints | L; `revise?` boolean, `reset?` array | Tighten by default. Only explicitly approved revisions may change a named temporary field. |

**Conditional edits (local 4B.1, additive).** `view_cart` and successful cart writes also return an opaque `cart_revision`. Pass it as `expected_revision` to add_to_cart, update_cart_item, remove_from_cart, swap_cart_item, clear_cart or update_order_constraints. Add, set and swap also accept `expected_unit_price` in INR; this is a comparison, not a client-supplied selling price. The server checks owner/profile/cart identity and version under lock and checks the selected price before commit. On `CART_CHANGED`, refresh, re-present and get another decision. Use the **new** revision after every successful write, including a restriction update. This is not a retry key or approval proof. Omission preserves unconditional legacy behavior; checkout contracts are unchanged.

**Shared result shapes**

- Restaurant: `restaurant_id, name, city, cuisine, rating, is_open`. Dish: `dish_id, name, price, rating, veg_type, jain_friendly, allergens, spice_level, prep_minutes, eta_minutes, eligible, reasons, warnings`. Effective limits: L plus `unsupported_allergens, default_budget`; diet and allergen list always present.
- Item: `dish_id, name, quantity, unit_price, subtotal`. Historical item names may be null. Cart: `restaurant` or null, `items, empty, cart_version, subtotal, total, eta_minutes, constraints, effective, warnings, reasons, additional_confirmation`. No hidden fees.
- Tracking: `order_id, status, items, total, eta_minutes, remaining_minutes, can_cancel, seconds_per_minute, timeline` (reached status/at pairs, timestamps in UTC). PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED. Cancellation is terminal and available only in the first two stages. No live location or traffic.
- Success results have structuredContent plus matching JSON text for text-only clients. Business failures use `isError: true` with a fixed code and message in both forms. CONFIRMATION_USED may also carry an owner-scoped order_id. Malformed arguments may be rejected by the SDK before a handler; unknown tools produce a protocol error. Annotations guide client UX, not authorization.

### Search and revisions

- Matching is case insensitive. For ordinary dish queries, compare whole words after punctuation, common plurals and conservative spelling normalization. Reordered words are allowed. Exact dish and restaurant names use the complete literal label (case insensitive); variants remain distinct. IDs are unchanged.
- Read-only filters intersect the active cart and profile. `retained` names fields where a tighter bound won. A contradictory spice interval is refused. `restaurants[].supporting_dish_id` identifies the exact eligible result. Recommended sorting promotes menu and restaurant variety; explicit price, ETA and rating remain global. With zero matches inspect `excluded`, `available_cuisines` and up to three eligible `alternatives`. Each differs on **one** named facet (`differs`: restaurant, dish or cuisine); ask before changing even that preference. An empty alternative set means clarify, not relax safety.
- Example: `{"meal":[{"dish_name":"upma"},{"dish_name":"lemon rice"}],"max_total":500}`. One or two slots, optional `dish_name`, `exact_dish` and `quantity` per slot. Use one slot with quantity for duplicates. Do not combine with top-level dish filters. Read `combinations` (up to five), not ordinary matches; `meal_status` is FOUND, TOTAL_LIMIT or NO_ELIGIBLE_COMBINATION. Two slots require different base dishes. Default is cheapest total, then ETA and mean dish rating. Rating sort uses mean dish rating. Totals refer to a fresh selection, not existing cart contents; no portion or nutritional claim.
- Example: `{"revise":true,"max_total":900,"reset":["diet","max_price"]}`. Only after explicit permission, replace named fields and reset listed ones to the profile floor. Do not both set and reset a field. Allergens never reset this way. Clearing with approval or successful purchase ends the cart context. Removing the last line, replacement and another client do not. Persist restrictions before a risky mutation: inline constraints roll back with a failed edit.
- Cashew/almond exclude tree nuts; prawn/shrimp/crab exclude shellfish. Wheat maps to the catalogue gluten category; lactose and milk-protein terms conservatively exclude dairy. These are label approximations, **not medical equivalences**, coverage of every wheat protein or cross-contact guarantees. Fish and sesame are unsupported and block checkout.

## Genie web consumer

The same 13 tools and evaluation bearer contract remain available. The [client](../src/genie/mcp.ts) now has disjoint runtime allowlists: shopping discovers eight search/cart operations, and only the separate human order route can dispatch preview_order, place_order, track_order and cancel_order. Both negotiate the actual SDK protocol and compare input/output schemas. No provider receives a bearer, remote MCP URL, order function or confirmation proof. External clients still manage their own consent and proof handling as described below.

Browser callers use [opaque approval references](PHASE4.md#4-trusted-checkout), **not** MCP proof fields. First and second approvals are bound to the issuing ordinary session. The controller reconciles by owner and consumed confirmation, tracks that ID over authenticated MCP and never resends an ambiguous placement. Cancellation requires a specific owned ID; after a transport error read that order, not the latest. The model cannot select an order action. Delegated placement/cancellation recheck the session after waiting for the owner lock.

## Confirmation and recovery

A preview lasts five minutes. Cart/profile changes and superseding previews revoke pending confirmations. Prices, dietary labels, destination, availability and effective restrictions are revalidated. A changed snapshot cannot order. Never use an old proof for a different cart.

- `code: PLACED` returns `status, order_id, items, total, eta_minutes, created_at, warnings, message`. If the response is lost, inspect track_order; retry only with the same authorized proof and any required acknowledgement. On CONFIRMATION_USED, track the returned order_id rather than assuming latest is yours to reconcile. Never create a fresh order as automatic recovery.
- Above ₹2,000 (not at ₹2,000), the first valid placement returns **a challenge, not a purchase**: `code: RECONFIRMATION_REQUIRED`, `confirmation_id, challenge, total, expires_at, message`. Display that exact total and obtain a second explicit approval. Then call place_order with `{"confirmation_id":"<same UUID>","acknowledgement":"<challenge UUID>"}`. Wrong acknowledgements return the challenge, never an order. A Boolean, client price or initial guess cannot bypass this step. The original expiration still applies. This protocol cannot attest that an external client actually asked a human.
- After a lost add response **view_cart first**. An increment is not idempotent. Failed swaps leave the old item. A successful edit requires a new preview. A cancelled order cannot reopen a cart.

| Codes / counts | Recovery |
|---|---|
| RESTAURANT_MISMATCH, DISH_MISMATCH, CUISINE_MISMATCH, RATING_LIMIT | Search diagnostics, not fabricated alternatives. Check spelling/city or explicitly broaden naming filters. Counts are per candidate dish, not restaurant. |
| DIET_CONFLICT, ALLERGEN_CONFLICT, UNSUPPORTED_ALLERGEN | Never order that selection. Search within the same hard limits; unverified allergens cannot be treated as safe. |
| RESTAURANT_CLOSED, OUT_OF_DELIVERY_AREA, ETA_LIMIT, SPICE_LIMIT | Choose a compatible open alternative. Safety counts may overlap. |
| ITEM_LIMIT, ORDER_LIMIT, QUANTITY_INVALID, INVALID_CONSTRAINT | Reduce quantity or change selection; check declared bounds and existing restrictions. |
| CART_EMPTY, CART_CONFLICT | Add an eligible line or ask about explicit replacement. |
| PROFILE_REQUIRED, NOT_FOUND | Set up an ordinary profile in the app or check the caller's own ID. Foreign resources are indistinguishable from unknown ones. |
| CONFIRMATION_EXPIRED, CONFIRMATION_REVOKED, CHECKOUT_CHANGED | Revalidate, preview again, ask again. |
| CONFIRMATION_USED, ALREADY_CANCELLED, CANCELLATION_CLOSED | A used proof returns its owner’s original `order_id` with an error, not a new receipt. Inspect track_order, do not duplicate the operation. |
| INTERNAL_ERROR | Unexpected failure; inspect state before retry. No SQL, credentials or exception message is returned. |

## Local verification and official Inspector

For a **deployed simulation** use the [public release checks](RAILWAY.md#public-verification) instead. The local test launcher does not contact Railway.

From the project root after the [standard setup](../README.md), run `npm run smoke:mcp` for the two official SDK flows. The [black-box harness](../scripts/mcp-contract.ts) consumes only HTTP token issuance, discovery and invocation. The test separately checks actual database state. `npm test -- tests/mcp-adversarial.test.ts tests/mcp-proxy.test.ts` runs the attack suite and a simulated trusted HTTP proxy. These are deterministic protocol tests, **not** natural-language intent scores.

To repeat the real Inspector tests on Windows (PowerShell, separate ignored installs):

```powershell
npm.cmd run build
New-Item -ItemType Directory -Path .local/runtime -Force | Out-Null
Copy-Item package.json,package-lock.json -Destination .local/runtime
Copy-Item -LiteralPath dist -Destination .local/runtime -Recurse -Force
npm.cmd ci --omit=dev --prefix .local/runtime
npm.cmd install --prefix .local/inspector --ignore-scripts @modelcontextprotocol/inspector@2.20.0 node-win-x64@22.24.0
npm.cmd test -- --inspector
npm.cmd test -- --inspector --web
```

The launcher runs the compiled service with a private PostgreSQL cluster, seeds the verified dataset and issues fresh evaluation credentials. CLI calls are real subprocesses with token delivery through stdin, discovery and eight tool calls per era. Web mode uses a temporary ad-hoc server, in-memory secret store and a four-minute session. With no custom Inspector API token it requests automatic browser opening. Connect the preconfigured HTTP entry, choose Tools, select view_cart and Execute Tool. Review the required fields on place_order. Keep the private Inspector launch URL out of screenshots. For other OSes omit node-win-x64 and point INSPECTOR_NODE to a compatible Node executable. Do not run the test purchase harness against a live ordering service.

## Interoperability and usability review

Historical local checks: the official TypeScript SDK 2.6.0 completed both negotiated eras (2026-07-28 and 2025-11-25). Inspector CLI 2.20.0 passed strict discovery and all eight calls in both modes against the compiled runtime-only install. An earlier local Web UI check on the modern connection showed 13 tools; search and view_cart returned structured results. The UI originally flagged nullable string type arrays. Using nonempty strings or null produced explicit anyOf branches; repeat strict discovery emitted no diagnostics and the UI no longer displayed those warnings. References: [MCP tools specification](https://modelcontextprotocol.io/specification/2026-07-28/server/tools), [official SDK examples](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/examples/tools/README.md), [Inspector CLI](https://github.com/modelcontextprotocol/inspector/blob/main/clients/cli/README.md).

| External assistant task | Observable cue and safe response |
|---|---|
| Choose between duplicate names | Search returns at most eight dishes by default. Compare dish IDs, prices, spice and restaurant IDs; ask rather than guessing a variant. |
| Find milder food | Search with max_spice, keeping existing hard limits. Swap only after selecting the exact replacement. |
| Handle “make it two” | Inspect the cart, clarify the target if ambiguous, then set absolute quantity 2. A rejected edit leaves the cart unchanged. |
| Explain a refusal | Mismatch counts describe actual candidates; blocked menu rows give reasons. Business errors are not instructions to retry automatically. |
| Handle a costly order | Preview exposes the exact proof, expiry, total and extra-step flag. Only PLACED is a receipt; RECONFIRMATION_REQUIRED supplies the exact next field and action. |
| Recover after timeout | Read cart or track by ID before any further mutation. Latest is a convenience, not a guarantee of which order another concurrent client just made. |

This reviews discoverability and deterministic behavior, not how often a particular language model will select the right action.

## Deployment checklist

Use the [production acceptance record](ACCEPTANCE.md) for passed checks and [remaining release work](ACCEPTANCE.md#release-checks-still-open) for open items. The [runbook](RAILWAY.md#public-verification) covers repeat verification. On each deployment:

- Check the migration journal (through 0003 for hosted 3.1; through 0005 for local 4C), backup, pinned dataset, restricted grants, runtime-only dependencies, TLS, canonical origin and environment isolation.
- Preserve Authorization, Accept, Origin, MCP-Protocol-Version, Mcp-Method, Mcp-Name and content types through ingress. Test invalid credentials, both negotiated SDK eras, strict Inspector discovery and the eight-call flow. Discovery of five more edit tools does not exercise their mutations.
- Distinguish the raw 2025-06-18 initialization probe from either SDK flow. It parses a data event **after reading the entire response**. Verify caching, buffering, timeouts and connection limits separately for longer streams.
- Review logs, resource headroom, cleanup and ordinary browser behavior. Do not infer third-party assistant compatibility, human consent or model quality from CLI results. See [Genie integration](PHASE4.md).
