# Architecture

Describes the release live since 27 December 2026. [What was verified in production](docs/ACCEPTANCE.md).

## Same-origin client

Express serves the built React entry at GET / and public files only under /assets, behind the existing host/origin checks. No wildcard HTML rewrite. The root document restricts resources, forms and connections to self and denies framing. The browser uses ordinary session cookies, never MCP bearer tokens. [Frontend integration](docs/FRONTEND.md) maps components, commands and failure states.

The workspace owns transient chat and selection state. The server owns availability, constraints, prices, eligibility, cart revisions and order state. Displayed meal choices remain available across successful explicit line adds, with an explicit Add meal action for atomic paired writes. See [Phase 5.1](docs/PHASE5-1.md). Optional X-Cart-Revision on REST cart edits forwards the existing revision guard for UI clear. Checkout is a separate dialog and command channel; no approval reference enters chat. PostgreSQL-backed status recovery never replays a lost approval.

Railway runs one public Express replica with an eight-connection PostgreSQL pool. A separate private scheduled process uses one connection, performs bounded cleanup and exits. The agent is a module of the same Express service, not a separate worker. AI use is limited to accounts the operator allows. HTTP transport state is not user state. See [API contracts](docs/API.md) and [deployed settings](docs/RAILWAY.md#production-settings).

## Relational model

```mermaid
erDiagram
  USERS ||--o| PROFILES : owns
  USERS ||--o{ TOKENS : authenticates
  RESTAURANTS ||--o{ DISHES : lists
  USERS ||--o{ CARTS : owns
  CARTS ||--o{ CART_ITEMS : contains
  DISHES ||--o{ CART_ITEMS : identifies
  CARTS ||--o{ CONFIRMATIONS : previews
  CONFIRMATIONS ||--o| ORDERS : authorizes
  ORDERS ||--o{ ORDER_ITEMS : snapshots
  DISHES ||--o{ ORDER_ITEMS : identifies
```

[Schema](src/db/schema.ts) → [versioned migrations](migrations/). Ordinary users have a unique normalized email and password hash. Evaluation accounts have neither. Profiles are optional for ordinary users; the evaluation route creates one atomically. Credential hashes are unique. Only credentials and profiles cascade on user deletion. A partial unique index allows one open cart per user. Composite foreign keys preserve ownership from cart through confirmation to order. A confirmation can back at most one order, and so can a cart. Confirmations store the snapshot and total the user was shown. Orders also reference their cart, status, destination and ETA. Each item key is unique within its parent; quantities and prices are positive integers. Order items freeze dish ID, quantity, unit price and display name (name may be null for upgraded historical rows).

**Serialization rule:** use one Drizzle transaction at PostgreSQL READ COMMITTED. Lock the authenticated users row FOR UPDATE **before** reading dependent state, even for first-cart creation. No application writer can race past that point for the same user; different users need not acquire each other’s locks. [Profile PUT](src/auth/routes.ts) does the same, preserves normalized no-ops and increments version/revokes proofs on meaningful changes.

Within that gate, cart operations lock the profile and open cart, then inspect lines in dish-ID order and lock the restaurant and dishes (FOR SHARE, dishes sorted by ID). Placement locks the owned confirmation after the cart and before re-inspecting lines. Preview revokes prior proofs after inspection. Shared catalogue locks exclude price, label and availability writes until commit. Reads that can affect checkout are on the same transaction object; no pool query, model call, browser round trip or network service occurs between validation and commit. Order reads/cancellation also take the user lock before order locks. Cleanup skips busy users. The unique indexes and ownership FKs are independent backstops, not replacements for synchronization.

## Request walkthrough

1. [Startup](src/server.ts) validates [configuration](src/config/env.ts), creates a lazy [pool](src/db/client.ts) (8 connections, 3 s connection timeout, 10 s statement timeout) and binds HTTP. On shutdown stop accepting requests, force-close remaining HTTP connections after five seconds, then close MCP and the pool. This timer is distinct from Railway’s 15-second drain setting.
2. [Express](src/app.ts) checks Host and any Origin, exposes liveness/readiness, and checks HTTPS forwarding on production application routes. Probes precede that check. Readiness queries core schema and, in edge modes, requires the expected restaurant and dish counts. Web mutations require matching Origin even for login. No credentialed cross-origin access. Validation errors are generic; database errors are not serialized. [Failure logs](src/log.ts) contain only the route or tool, error class and code.
3. [Authentication](src/auth/routes.ts) hashes passwords using Argon2id (32 MiB, three passes, one lane, random salt). Login checks only ordinary accounts; missing accounts use a dummy hash. Signup duplicate responses disclose registration status, a documented usability tradeoff. There is no identity input field.
4. [Credential service](src/auth/tokens.ts) generates 32 random bytes and stores only a SHA-256 digest, owner, purpose and lifecycle timestamps. High-entropy opaque tokens need exact lookup, unlike human passwords. Authentication joins the account and checks purpose, kind, expiry and revocation per request. Web sessions cannot authenticate to MCP, nor can bearers become sessions. Revocation affects subsequent requests, not already running operations.
5. [MCP](src/mcp/server.ts) receives the validated identity via the official Node adapter's auth context. No acting user comes from tool arguments. A fresh server per request preserves the Phase 0 modern and stateless legacy paths. The [central registrar](src/mcp/safely.ts) guards every handler. It translates fixed domain errors, rebuilds SDK URL elicitation and missing-capability signals, and masks other exceptions. The diagnostic tool was removed. The 13 commerce tools share the same domain code as REST.
6. [Catalogue seeding](src/db/maintenance.ts) reads the supplied JSON and compares hashes to the reviewed immutable pins. A transaction locks catalogue writers, inserts missing records in dependency order, and compares all stored rows and fields before commit. No inferred ingredients or cuisine corrections. Raw description is stored in `raw_description`. [Agent projection](src/domain/catalogue.ts) selects explicit fields, creates a neutral summary and never copies raw descriptions. Names, cuisine and other strings remain untrusted data; never embed them as instructions.

## Deterministic policy

[Policy](src/domain/policy.ts) takes typed data, no I/O. Diet sets are nested: Jain (veg **and** Jain-friendly) ⊆ veg ⊆ eggetarian (veg or egg) ⊆ nonveg. Tightening is allowed; attempted relaxation, contradictions and uncertainty mark constraints invalid. User and temporary allergens are unioned. Supported values are dairy, egg, gluten, peanut, shellfish, soy and tree_nut. Unknowns block automatic ordering even when dish metadata is empty. This checks dataset labels only, not real-world safety. City matching and open status are separate from dietary eligibility.

Use integer rupees from a trusted catalogue map. A profile default is a warning threshold. Explicit order and unit limits are hard, inclusive caps. Pass the previous merge result to preserve caps, temporary diet and temporary allergens across turns. Explicit revisions can replace a cap or the temporary diet, never beyond the profile; allergens only accumulate. [Ordering context](src/domain/context.ts) persists only explicit temporary fields on the cart and derives effective limits from the current profile on each request. Above ₹2,000 requires an additional confirmation. No single budget check or eligible-dish result authorizes an order.

Migration 0002 renames existing enum labels in place and inserts ACCEPTED. Canonical lifecycle: PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED; CANCELLED is separate and requires a cancellation timestamp. Explicit temporary diet and budget changes differ from omissions; inferred constraints can only tighten.

## Commerce data flow

```mermaid
flowchart LR
  HTTP[REST + session + Origin] --> Services[Domain services]
  MCP[Bearer + typed MCP adapter] --> Services
  Services --> Context[User lock + saved profile + cart limits]
  Context --> Safety[Eligibility, amounts, ETA]
  Safety --> PG[(PostgreSQL)]
  Services --> Progress[Order schedule + DB clock]
  Progress --> PG
```

- [Routes](src/commerce.ts) choose the operation, not the identity or prices. Business refusals have [fixed codes and messages](src/domain/errors.ts); invalid shapes return 400, absent or foreign resources 404, state conflicts 409, safety refusals 422. Unexpected HTTP failures return a generic 503. The SDK registrar converts unexpected exceptions to INTERNAL_ERROR; logs allow only static context, selected exception types and operational codes. Protocol data for SDK capability/URL signals must itself be safe for clients.
- [Search and menus](src/domain/search.ts) use the saved city for search and annotate cross-city menus. Inspect all 500 dish/restaurant pairs in that city before ranking. Name, cuisine, dish and minimum rating count the first query mismatch; after that a dish may contribute multiple safety reasons. Only eligible dishes enter ranking. The grouped query decodes 20 menus. Each restaurant on the page has a visible eligible hit. Recommended mode prioritizes literal matches, then restaurant rating + dish rating − ETA/100 − price/2000, promoting two distinct base dishes per restaurant before backfill. Genie adds an optional `recommendation_context`: [ranking](src/domain/recommend.ts) then orders already eligible dishes by literal relevance, main dishes before snacks and desserts (lunch or dinner only), unseen dish, unseen restaurant, then the original quality order. The meal tiers are a short list of catalogue dish names, not a nutrition or portion claim. Explicit price, rating and ETA sorts bypass diversity. Optional closed listings are separate, never substitutes. Menus and ordinary search evaluate one unit, not a promise that adding it to an existing cart will work.
- [ETA](src/domain/eta.ts): Haversine great-circle km (mean radius 6,371 km), times 1.3 for road distance. Travel minutes = ceiling(road km × 60 / 25); add integer prep minutes. One restaurant prepares lines and quantities in parallel, so the cart uses the slowest prep. Same function and saved coordinates everywhere. Static catalogue availability is `is_open`, not an inference from prose, name, hours or time zone. No traffic or driver tracking.
- [Cart](src/domain/cart.ts): one active cart per user, one restaurant by product choice. Build a proposed quantity map, check IDs, association, city, availability, eligibility and arithmetic, then replace lines within the transaction. Money is integer INR; totals fit positive PostgreSQL int4. No fees, taxes or discounts. Version increments on edits and closure. Failed edits roll back. Removing unsafe lines, abandoning a cart and independently tightening constraints remain possible even when remaining items cannot be ordered. Checkout always rejects blocked/empty carts.
- **State scope:** saved profile is the floor. Search-only filters never persist. For multi-turn hard limits use the standalone restriction operation before attempting an edit; it can create an empty context and retains restrictions even if they make the cart ineligible. Inline constraints commit with successful item changes only. Omitted values persist; normal edits only tighten; explicit web or MCP revision changes named diet/caps and still unions allergens. Removing the last item or replacing all items preserves limits. Abandoning or purchasing ends this context, never the profile. No server can enforce an uncommunicated preference. Genie keeps extracted limits separate from changes the user authorizes, and asks when a request is ambiguous.

- **Meal selection:** Enumerate one/two-slot choices over already eligible dishes within one menu. Require different base dishes, authoritative quantities and prices, slowest preparation plus travel. No cart writes. Totals describe a new selection, not an incremental cart delta.
- **Repair:** removal remains possible. Reductions and swaps can leave existing violations only without introducing a new per-line blocker or worsening excess spend. Swap targets must be eligible. Writes, proof revocation and replacement remain atomic.
- **Conversation scope:** one user owns one active cart across clients. Future conversations should explicitly adopt it or ask to abandon it before starting another. Re-read on handoff, serialize edits per user and bind approvals to the current preview. Never silently reset a cart. Profile updates revoke previews and restrictions are recomputed on access.
- **Ingress:** in Railway isolated mode startup checks a literal environment ID match and rejects fixed proxy configuration or a declared TCP proxy. Application requests require canonical Host, matching forwarded host, HTTPS protocol and a valid real IP, with singleton forwarding fields. X-Real-IP keys rate limits, not identity or permissions. X-Forwarded-For and Forwarded are discarded. The ID guards against accidental environment copies; it does not authenticate the peer. Private peers can forge metadata. [Observed scope](docs/ACCEPTANCE.md#what-passed).
- **Admission:** at most 64 combined MCP and evaluation requests per process, including up to 48 evaluation issuances. Overflow returns 503 with Retry-After: 2. Admission covers response close and handler completion, including outstanding MCP tool work. A disconnect is not transaction cancellation. These are not distributed limits.

## Checkout and recovery

An owner-scoped consumed proof returns a conflict with the original order ID, not a fresh placement. Query by both owner and confirmation. Foreign proofs stay indistinguishable from unknown IDs. Reconcile ambiguous mutations with authoritative state.

```mermaid
stateDiagram-v2
  [*] --> Pending: preview
  Pending --> Challenged: first placement above INR 2000
  Pending --> Consumed: valid placement up to INR 2000
  Challenged --> Consumed: same proof and challenge
  Pending --> Invalid: edit, supersession or timeout
  Challenged --> Invalid: edit, supersession or timeout
  Consumed --> [*]: exactly one order
```

[Preview and placement](src/domain/checkout.ts) share locked cart assessment. A five-minute random UUID proof stores the shown user/cart/profile versions and IDs, explicit and effective limits, restaurant, sorted lines (including safety labels, prices and quantities), destination, totals, warnings, ETA, high-value requirement and expiry. The snapshot is insert-only in application code; challenge/revocation/consumption are separate fields. New previews revoke predecessors. Normalize to JSON values then compare with deep strict equality, not bytes of unordered JSONB keys. This trusts the database, not an unsigned client summary; it is not tamper protection against a database administrator.

Only the owner can use a proof. Check database `clock_timestamp()` **after** lock waits, not transaction-start `now()`. Repeat the expiry predicate in the challenge/consumption write. An absent or wrong acknowledgement returns a committed challenge, never a partial order; supplying a guess on the first attempt cannot skip issuance. A valid placement inserts the order and immutable item snapshots, conditionally consumes the proof, then closes the cart. Any failure rolls back all four. The challenge belongs to that confirmation row and cannot extend its expiry or authorize another snapshot. It proves a second protocol step, **not** human consent. The web UI displays the actual summary, waits for an explicit approval and requests a second one when challenged. External MCP clients must do the same.

An HTTP timeout is not a rollback. Reconcile first. Retry placement only with the same authorized proof (and acknowledgement if challenged); CONFIRMATION_USED means track the returned owner-scoped order ID, **not** preview and buy again. Duplicate adds are additive; inspect the cart before retrying. A superseded preview cannot be restored. Cancelled orders never reopen carts or confirmations.

## Durable simulator and retention

[Orders](src/domain/orders.ts) store creation time, ETA minutes, and seconds per simulated minute (default 10; 60 is real time). Stage boundaries are 0%, 10%, 20%, 65%, 100% of that duration, respectively. The timeline contains reached stages; remaining minutes are simulated minutes rounded up. The stored status is a monotone floor refreshed on tracking/history, not a background clock. A fresh process reconstructs progress from those persisted values. Cancellation samples database time after locks, accepts only PLACED/ACCEPTED, and freezes the timeline at CANCELLED. That decision is serialized with competing requests. No background worker or order event stream; the browser polls while an order is open.

[Maintenance](src/db/maintenance.ts) selects at most 100 evaluation users with an evaluation token and no unexpired tokens. Accounts with carts (including purchased carts) wait seven days past last expiry. Under locked evaluation IDs it deletes order items → orders → confirmations → cart items → carts → evaluation users, with profile/token cascades, in one transaction. There is no ordinary-account history purge. The scheduled command admits up to 20 batches within 45 seconds; an admitted transaction may finish later. See [production retention evidence and gaps](docs/ACCEPTANCE.md#release-checks-still-open).

## MCP boundary

The official Streamable HTTP adapter creates a server for the authenticated request. It binds the user ID, shared DB pool and simulator speed in a closure. No identity or price can be provided as a tool argument. The [public Zod contracts](src/mcp/schemas.ts) describe strict snake_case inputs and allowlisted responses. [Handlers](src/mcp/server.ts) map fields and serialize UTC times, with the same JSON as structured content and text. Output parsing happens inside the error boundary. Protocol validation, business refusals and unexpected failures are distinct. Destructive annotations include replacement-capable add and preview supersession. Tracking is read-only from the client's perspective; it can advance the stored monotone status floor.

The globally unique dish ID is sufficient on MCP. When restaurant ID is omitted, cart mutation resolves it inside the same transaction, then verifies association again under shared locks. REST still requires the restaurant ID. Placement returns the purchased lines from the validated transaction, not a later latest-order lookup. A challenge is a normal typed intermediate result, not an error or a receipt; validate the two variants separately behind one object-root output schema. [MCP reference](docs/MCP.md) documents error recovery, units, examples and ad-hoc Inspector verification.

[Black-box contract](scripts/mcp-contract.ts) uses only evaluation HTTP, tools/list and tools/call. The [SDK test](tests/mcp-client.test.ts) independently checks stored proof, order, lines and cart. [Adversarial transport tests](tests/mcp-adversarial.test.ts) deliberately change only isolated database copies. [Proxy test](tests/mcp-proxy.test.ts) forwards real HTTP streams locally; it does not verify actual TLS or provider buffering.

## Trusted agent boundary

```mermaid
flowchart LR
  Web[Session + Origin] --> Turn[Turn admission and continuation]
  Turn --> Controller
  Controller -->|bounded projection| Model[Groq Free - opt in]
  Model -->|untrusted function proposal| Controller
  Controller -->|validated action| Client[Official MCP client]
  Client -->|per-turn bearer| Endpoint[/mcp/]
  Endpoint --> Commerce[Existing domain transactions]
  Controller -->|typed facts and progress| Web
  Web -->|explicit event| Approval[Durable approval controller]
  Approval -->|separate order channel| Endpoint
  Controller -->|reserve before inference| Ledger[Postgres organization quota]
```

[Authentication](src/auth/tokens.ts) locks and rechecks an ordinary session before issuing a 40-second standard MCP bearer for that owner. The token is never sent to the provider or browser. Logout drops local context and aborts active work. Revocation is attempted before the response and on exceptional exit; process death leaves only the short expiry. Normal external tokens are independent. No transaction or database connection spans inference or a loopback HTTP call.

[Routes](src/genie/routes.ts) admit one active turn per owner; a single-use session continuation references bounded memory. [Controller](src/genie/controller.ts) reads the cart on entry, separates [browsing](src/genie/shopping.ts) from [explicit edits](src/genie/edits.ts), which are [read](src/genie/commands.ts) from a closed vocabulary, then emits a validated [reply](src/genie/contracts.ts). [Transport](src/genie/mcp.ts) compares discovered schemas to shared wire contracts. Production takes the public HTTPS route through the real edge, never a private request with synthetic proxy headers. Shopping never falls back to SQL or REST for commerce. Order and quota coordination use narrowly scoped SQL, not another pricing or lifecycle implementation.

[Migration 0004](migrations/0004_delegated_session.sql) links a delegated lease to its session. Bearer authentication rechecks the parent, and issuance rotates spent rows with a new digest. Existing external tokens have no parent. [Cart transactions](src/domain/cart.ts) compare optional MCP revisions under the owner lock and the selected unit price under catalogue locks. Genie requires these guards; legacy clients can omit them. The separate constraint and line transactions are not a single atomic batch.

**Reading bag edits.** The parser classifies every word of a message: verb, position, number, pronoun, or a word from a displayed or bagged dish name. One unknown word means the message is not an edit, and it continues to search. This trades reach for safety: unusual slang costs an AI request, but an instruction is never half-applied. Positions count the cards on screen when adding and bag lines when changing or removing. Two dishes are added in one transaction; different restaurants, a third dish or an unclear reference produce a question and no change. Checkout words never place an order. A question ("can I remove it?"), an unreadable character, a sign or fraction, or a quantity that could belong to several dishes also changes nothing. The list on screen stops being selectable once another search is tried or the bag changes elsewhere.

The [walkthrough](docs/PHASE4.md) covers limits, recovery and trade-offs. Browser progress is live. Shopping threads are held in memory by the single server, so a restart ends open conversations but not bags or orders. Sample intents are evaluation inputs, never branching rules.

## Phase 4D: one turn, two response formats

The original JSON endpoint and authenticated POST /api/genie/stream share admission, delegated identity, [controller](src/genie/controller.ts), mandatory cart read, read/write guardrails and validated final reply. The [writer](src/genie/stream.ts) sends real operation transitions; the [browser helper](src/genie/browser.ts) reads a single bounded fetch stream. No token deltas, speculative tool calls, debug payloads or checkout capabilities. Provider decisions are validated as complete objects. The [frontend guide](docs/PHASE4.md#5-progressive-browser-turns-and-frontend-integration) documents framing, states and recovery.

One owner can have one active turn in this process. Stream deduplication is owner-scoped and bounded; continuation consumption is session-scoped and precedes delegation. Disconnect, logout and shutdown interrupt the local request. Do not infer rollback from transport failure: a dispatched mutation can commit. Never automatically replay; inspect the authoritative cart. The trusted order endpoint remains a separate, non-streaming approval boundary. No database migration or second server is required. Replica coordination is not implemented; the service runs one replica.

## Phase 4C boundaries

- [Settings](src/genie/settings.ts) restrict inference to preapproved demo UUIDs. [Groq](src/genie/groq.ts) receives one interpretation request; ranking and amounts come from MCP. The previous paid adapter is isolated from web and CLI routing. [Quota](src/genie/quota.ts) serializes admission and settlement with transaction-scoped advisory locks on one shared PostgreSQL database. No credential, message or customer identifier in the ledger. Deny if capacity cannot be established; unknown outcomes retain their estimate. See [accounting](docs/GENIE-EVAL.md#capacity-and-data).
- The [order controller](src/genie/checkout.ts) has no provider parameter. A dedicated MCP capability set validates preview, placement, tracking and cancellation; the shopping channel still rejects these tools. Only the server joins an opaque handle to the exact commerce confirmation and issuing session. The two claim timestamps serialize competing tabs and workers. No open SQL transaction during HTTP. The existing owner lock, snapshot comparison, catalogue locks and unique cart/proof keys remain decisive. Delegated placement and cancellation recheck the parent session under a shared lock after obtaining the owner lock. Revocation that wins that race stops the write; logout cannot undo a committed action.
- The [migration](migrations/0005_genie_trust.sql) stores references rather than another copy of the destination, challenge or review. Proof consumption links to exactly one order. A failed response is reconciled by that link plus an authenticated track, never a latest-order guess. A crash after claiming but before dispatch can sacrifice a purchase opportunity: poll, inspect, then review again; no automatic resubmission. Existing REST and external MCP consumers keep their own explicit consent obligations. Web authentication plus an opaque event is not evidence that a human actually read the UI.
