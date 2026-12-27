# HTTP API reference

Moved unchanged from the README. MCP tools are documented separately in [MCP.md](MCP.md). Local examples use `http://127.0.0.1:3000`; the hosted origin is in the [evaluator guide](EVALUATOR.md).

## Genie chat API

With a logged-in ordinary session, saved profile, matching Origin and JSON content type, POST **/api/genie**:

1. Without inference: `{"browse":{"restaurant_id":"R001","dish_name":"Mysore Masala Dosa","exact_dish":true}}`. With authorized model access: `{"message":"Show Mysore Masala Dosa at Chaat Hub 1"}`. Render the plain-text `answer.message`, structured `answer.options` and current `cart`. Treat all strings as text, never HTML, Markdown or instructions.
2. When the user chooses the first dish: `{"continuation":"<latest UUID>","message":"Add the first one."}`. A UI can also send a structured add/set/remove with the selected ID. No need to type IDs.
3. Use the **new** continuation for “Actually, make it three.” (absolute), “Bhai, wahi ek aur add kar do.” (increment), “remove the first item”, or a new search. A cheaper vegetarian replacement is a suggestion until a separate “replace with the first”. Only explicit single-line commands or structured edits can change the cart. Review limits, warnings and blockers. No placement or cancellation here.

For a **separate** POST to **/api/genie/orders**, start with `{"action":"preview"}`. Render the complete summary before allowing an explicit approve action. Use the returned opaque reference, never a chat message. [Checkout states, second approval, status and cancellation](PHASE4.md#4-trusted-checkout). Simulated orders persist. No proof, challenge or credential belongs in the UI or model.

Omit continuation to start fresh; persisted cart limits remain. A stale, cross-session or lost continuation returns 409; inspect the cart in a fresh conversation. Never replay a lost increment. A 200 response can contain a typed `answer.kind=error`; check the result, not just HTTP status. See [contract and recovery](PHASE4.md).

## HTTP contract

Use JSON. Identity comes from validated server-side tokens, never request IDs. Supply an exact matching `Origin` header (e.g. `http://127.0.0.1:3000`) for **every web mutation** including signup/login. Browser cookies are HttpOnly, SameSite=Strict and host-only. REST JSON limit: 8 KiB; MCP: 64 KiB.

| Method and route | Behavior |
| --- | --- |
| GET /healthz, GET /readyz | Liveness without DB; readiness checks core tables and, with an edge mode configured, requires 120 restaurants and 3,000 dishes. Failure returns 503. Not an integrity or authentication check. |
| POST /api/auth/signup, /api/auth/login | `email` (trimmed, lowercased) and `password` (12–128 characters). Return id and email; set a 24-hour session. Duplicate signup 409, bad login 401. |
| GET /api/auth/me, POST /api/auth/logout | Current identity; revoke this session and clear the cookie (204). Other sessions and external credentials remain independent. |
| GET /api/profile, PUT /api/profile | Own profile only. Initially 404 for ordinary users. PUT is a full replacement; first write is version 1. See below. |
| POST /api/mcp/tokens | Web session, empty object. Returns 201 with `id`, `token` (shown once), `expiresAt`. Save the id to revoke. Valid 30 days. |
| DELETE /api/mcp/tokens/:id | Web session; only own external MCP tokens. Returns 204 or 404. |
| POST /api/eval/token | Public; each successful request creates a new user, profile and 24-hour credential in one transaction. Response contains **only** `{"token":"<opaque bearer>"}`. No login, shared secret or CAPTCHA. |
| /mcp | Accepts valid external MCP and evaluation bearer tokens only. Invalid/expired/revoked credentials return 401 with a Bearer challenge. 13 typed commerce tools. |

**Profile PUT example** (send the full allergen declaration including any previously unsupported values):

```json
{"diet":"eggetarian","allergens":["milk","sesame"],"city":"Bengaluru","address":"12 Example Road","lat":12.97,"lng":77.59,"defaultBudget":500}
```

Profile `defaultBudget` may be null. Evaluation accepts only `diet`, `allergens`, `city` and optional `budget`; omitted means no default. Budgets are positive integer rupees. Supported diets: veg, jain, eggetarian, nonveg. Supported cities: Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune; aliases Bangalore, Bombay, New Delhi and Madras. Evaluation addresses stay null; [approximate city centres](../src/domain/profile.ts) are not user-provided destinations. No MCP profile mutation is exposed.

**Safety:** unknown allergens remain visible and block automatic ordering. Generic nuts cover peanut and tree nut. Only the seven supplied allergen labels are checked; no ingredient or cross-contamination guarantees. Default budgets warn, explicit unit/order caps bind, and totals strictly above ₹2,000 need additional confirmation. The server rechecks these rules at mutation, preview and placement.

## Commerce API

All paths below are under `/api`. Sign up or log in, retain the session cookie and PUT the profile first. Web POST/PUT/PATCH/DELETE require the exact Origin (including POST search). MCP and evaluation bearer tokens are **not** web sessions. Strict JSON; never send user IDs, prices or totals. Identifiers for cart lines come from the catalogue, not names. Responses are 200 unless noted.

| Method and path | Body / result |
| --- | --- |
| POST /search | Filters below, or an empty object. Returns eligible `matches` (restaurant + dish), ranked unique `restaurants`, `totalMatches`, `excluded` counts, `effective` rules and optional closed listings in `unavailable`. |
| GET /restaurants/:id/menu | Safe restaurant and all dishes including unavailable ones with `eligible`, `reasons`, exact prices, labels, prep and ETA. |
| GET /cart | Own active cart or cartId null. Includes version, limits, effective rules, lines, total, warnings and blocking reasons. |
| POST /cart/items | Add a line or **increment** its quantity. |
| PUT /cart/items | Same line shape; **set** an existing quantity. |
| DELETE /cart/items/:dishId | Remove that line. Removing the last line retains temporary limits. |
| POST /cart/swap | Line plus `from` (old dish ID); atomic substitution with absolute quantity, not a merge into another existing line. |
| PUT /cart | Explicitly replace all lines with the supplied line, including restaurant change; limits survive. |
| DELETE /cart | Abandon current cart and temporary context; never changes the profile. |
| POST /cart/constraints | Body with a `constraints` object. Persist additional limits even with no items or when checkout becomes blocked. |
| PATCH /cart/constraints | Explicit revision of named caps/diet only. Optional top-level `reset` lists temporary camelCase fields to remove alongside `constraints`. Omission preserves limits; allergens remain additive. |
| POST /orders/preview | Empty object; summary, `confirmation_id` and `expiresAt`. Supersedes earlier previews; no order created. |
| POST /orders | `confirmation_id` and, only after challenge, `acknowledgement`. Returns 201 with order ID, PLACED, time, total, ETA and warnings, or a 409 challenge. |
| GET /orders, GET /orders/latest | Latest 25 purchases newest first, or most recent purchase. |
| GET /orders/:id | Timeline, original item snapshots and destination, total, ETA, simulated minutes left and cancellation eligibility. |
| POST /orders/:id/cancel | Empty object; only PLACED or ACCEPTED. Returns updated tracking view. |

**Filters.** `restaurantId`, `restaurantName` (case-insensitive exact), `restaurantContains` (normalized substring), `dishName` (normalized whole words), `exactDish` (full literal label), `cuisine` (normalized label), `meal` (one or two slots, same slot keys as MCP), `minRating` (restaurant), `includeClosed` (separate otherwise-matching unavailable restaurants), `limit` (1–100, default 20), `sort` (recommended by default, rating, price or eta), `constraints`. Cheapest/fastest first when requested; tie-break by restaurant rating then dish rating descending, then dish ID. Exclusions count candidate dishes, not unique restaurants; safety reasons can overlap. Alternatives are separate; inspect the differing facet and ask before choosing one. No implicit fallback.

**Constraints.** Optional `diet`, `allergens`, `itemLimit`, `orderLimit`, `maxEta` (minutes), `minSpice`, `maxSpice` (0–5). Search filters are request-only. Persist conversation limits independently via POST constraints before edits; a failed line mutation rolls back its inline limits too. A single restaurant per cart is a product choice. Quantities and INR amounts are positive integers through 2,147,483,647, including the total. Total = sum of price × quantity; no fees, taxes or discounts. `ABOVE_DEFAULT_BUDGET` is a warning, not a hard refusal. Genie must later obtain user approval before exceeding it.

### Example exchange

Use the profile above with `diet` set to veg, no allergens and the Bengaluru reference coordinates 12.9716, 77.5946. The following are separate requests (response excerpts; angle-bracket values are placeholders).

```http
POST /api/search
{"restaurantName":"Chaat Hub 1","cuisine":"South Indian","dishName":"dosa","constraints":{"itemLimit":350}}

POST /api/cart/items
{"restaurantId":"R001","dishId":"D0001","quantity":1,"constraints":{"orderLimit":700}}

POST /api/orders/preview
{}

200
{"confirmation_id":"<preview UUID>","expiresAt":"<UTC timestamp>","total":343,"etaMinutes":36,"additionalConfirmation":false,"warnings":[]}

POST /api/orders
{"confirmation_id":"<preview UUID>"}

201
{"orderId":"<order UUID>","status":"PLACED","total":343,"etaMinutes":36}
```

A different cart with six of that dish and no hard cap totals ₹2,058. Review its preview and submit its ID. Even an attempted early acknowledgement cannot skip the first challenge:

```http
409
{"code":"RECONFIRMATION_REQUIRED","total":2058,"challenge":"<challenge UUID>","confirmation_id":"<preview UUID>","expiresAt":"<same UTC timestamp>"}

POST /api/orders
{"confirmation_id":"<preview UUID>","acknowledgement":"<challenge UUID>"}
```

Proofs expire after five minutes. ₹1,999 and ₹2,000 require no extra step; ₹2,001 does. The challenge enforces protocol sequencing, not actual human participation. Never auto-acknowledge for a user. After a lost placement response reconcile first and retry only the **same** authorized proof; a 409 `CONFIRMATION_USED` means track the returned `order_id`, never reorder automatically. After a lost additive edit response, read the cart first. Malformed bodies/IDs: 400; missing session: 401; wrong origin: 403; absent or foreign ID: 404. Example 409: `{"code":"CART_CONFLICT","message":"Check dish and restaurant IDs. To switch restaurants, ask before replacing the cart (add_to_cart with replace_cart=true or REST PUT /cart)."}`. Dietary/allergen and explicit limit refusals are 422. Unexpected failures return 503, without SQL or credentials.

### Delivery and simulation

Great-circle distance × 1.3, 25 km/h, travel rounded up to a minute, plus the slowest prep time assuming parallel preparation. No traffic, driver location or hidden delays. `SIM_SECONDS_PER_MINUTE` (1–60, default 10) is fixed per order. A 36-minute estimate takes 360 elapsed seconds by default. PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED at 0/10/20/65/100% of duration. CANCELLED is terminal. Tracking calculates progress from persisted timestamps without a worker; API minutes are simulated, timestamps are real UTC.
