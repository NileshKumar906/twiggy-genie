# Twiggy Genie · Phase 5.1 (local)

[Competition readiness, coverage matrix and operator guide](docs/PHASE5-1.md)

**The hosted service remains Phase 3.1**, accepted on 25 December 2026 for simulated commerce over public HTTPS. This checkout adds a same-origin React storefront, opt-in Groq Free interpretation and model-independent checkout. The storefront is not deployed. The [browser streaming guide](docs/PHASE4.md#5-progressive-browser-turns-and-frontend-integration) covers authenticated progress, cancellation and the typed client. See the [five-case live development result](docs/GENIE-EVAL.md#instrumented-groq-free-retest--before-4d), not an availability or generalization guarantee.

[Production evidence and open release checks](docs/ACCEPTANCE.md) · [Railway runbook](docs/RAILWAY.md) · [Architecture](ARCHITECTURE.md) · [AI use](AI_USAGE.md) · [Genie walkthrough](docs/PHASE4.md)

## Try Genie locally

**[Frontend walkthrough and browser verification](docs/FRONTEND.md)** · With dependencies, verified data and PostgreSQL tools installed, run `npm.cmd run demo`. Open the printed loopback URL, create a synthetic ordinary account and select **Browse food**. This disposable demo uses no inference and no persistent database. Press Enter to stop. Run `npm.cmd run test:browser` with Chrome for controlled progressive discovery, failure recovery and complete simulated ordering. The evaluator bearer flow below is for MCP clients, not browser sign-in.

After the setup below, `npm.cmd run eval:genie` runs six **scripted** development probes through the real SDK, HTTP server and throwaway PostgreSQL. No API key or paid calls. Run `npm.cmd test -- tests/genie` for the controller, provider fixtures, authenticated web path and safety cases. [Evidence, smoke gate and held-outs](docs/GENIE-EVAL.md).

For the 10-case rehearsal including multi-turn edits use `npm.cmd run eval:genie -- --diagnostic`. It is offline with respect to inference. Existing local databases need [0004](migrations/0004_delegated_session.sql) then [0005](migrations/0005_genie_trust.sql) before starting this version; build and run `npm.cmd run db:migrate` against the intended local database. The isolated launcher migrates automatically.

**Inference is off by default.** No paid routing. Filters, explicit cart edits and checkout work without a model. Run `npm.cmd run eval:genie -- --extended` for 12 scripted groups. For Free verification, private Windows setup, synthetic-only smoke, capacity estimates and separate data approvals see [evaluation](docs/GENIE-EVAL.md#free-only-operator-guide). Use only authorized synthetic accounts and inputs. The API cannot certify a billing plan.

With a logged-in ordinary session, saved profile, matching Origin and JSON content type, POST **/api/genie**:

1. Without inference: `{"browse":{"restaurant_id":"R001","dish_name":"Mysore Masala Dosa","exact_dish":true}}`. With authorized model access: `{"message":"Show Mysore Masala Dosa at Chaat Hub 1"}`. Render the plain-text `answer.message`, structured `answer.options` and current `cart`. Treat all strings as text, never HTML, Markdown or instructions.
2. When the user chooses the first dish: `{"continuation":"<latest UUID>","message":"Add the first one."}`. A UI can also send a structured add/set/remove with the selected ID. No need to type IDs.
3. Use the **new** continuation for “Actually, make it three.” (absolute), “Bhai, wahi ek aur add kar do.” (increment), “remove the first item”, or a new search. A cheaper vegetarian replacement is a suggestion until a separate “replace with the first”. Only explicit single-line commands or structured edits can change the cart. Review limits, warnings and blockers. No placement or cancellation here.

For a **separate** POST to **/api/genie/orders**, start with `{"action":"preview"}`. Render the complete summary before allowing an explicit approve action. Use the returned opaque reference, never a chat message. [Checkout states, second approval, status and cancellation](docs/PHASE4.md#4-trusted-checkout). Simulated orders persist. No proof, challenge or credential belongs in the UI or model.

Omit continuation to start fresh; persisted cart limits remain. A stale, cross-session or lost continuation returns 409; inspect the cart in a fresh conversation. Never replay a lost increment. A 200 response can contain a typed `answer.kind=error`; check the result, not just HTTP status. See [contract and recovery](docs/PHASE4.md).

## Evaluator quick start

Production simulation: [https://web-production-e4e22d9d.up.railway.app](https://web-production-e4e22d9d.up.railway.app). Use the same origin for issuance and tools. Calls create real account and order records for simulated purchases; use synthetic profiles only. [Tool contracts and Inspector setup](docs/MCP.md).

1. POST `/api/eval/token` with Content-Type application/json and `{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}`. Response: `{"token":"<opaque bearer>"}`. Keep it private. Each call creates a fresh isolated account.
2. In Inspector or another MCP client select **Streamable HTTP**, URL `https://web-production-e4e22d9d.up.railway.app/mcp` (local: `http://127.0.0.1:3000/mcp`). Set `Authorization: Bearer <token>` for every request. Connect → Tools. Discovery lists eight required tools plus five cart-edit tools.
3. Call `search_restaurants` with `{"dish_name":"Mysore Masala Dosa","restaurant_id":"R001"}`, `get_menu` with `{"restaurant_id":"R001"}` and `add_to_cart` with `{"dish_id":"D0001","quantity":1}`. Then `view_cart` and `preview_order` with empty objects.
4. Show the returned summary. **Wait for explicit approval** before `place_order` with `{"confirmation_id":"<preview UUID>"}`. Above ₹2,000, ask again and pass the challenge as `acknowledgement` on the same proof. Track with `track_order` (latest by default). Use `cancel_order` with `order_id` only if requested, before PREPARING.

For an automated isolated simulation, run `npm.cmd run smoke:mcp` after setup. It never uses a persistent application database. An earlier local Inspector Web check returned structured results for search and cart inspection; the final 13-tool list showed no schema portability warnings.

## Verify without a persistent database

Acquire the [official ZIP](https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip) once. The acquisition script checks all six files against [fixed pins](docs/official-sha256.json) before adding missing files; mismatches stop setup. No runtime download. Never redistribute without permission.

Tested on Windows, Node 22.17.0, npm 10.9.2/11.6.2, Git 2.47.0.windows.1 and PostgreSQL 18.4. Use Node 22.17+ within 22.x. Put PostgreSQL's `bin` directory on PATH. Run as a normal OS user. On other shells use `npm` instead of `npm.cmd`. The acquisition command places six official files directly under `data/` as originally received; these inputs are ignored by Git.

```powershell
node --version
initdb --version
pg_ctl --version
npm.cmd ci
npm.cmd run data:acquire # alternatively: npm.cmd run data:acquire -- C:\Downloads\twiggy_genie_v1.zip
npm.cmd run verify:data
npm.cmd run typecheck
npm.cmd run build
npm.cmd test
npm.cmd run smoke:mcp
npm.cmd audit
```

[The test launcher](scripts/test.ts) creates a new **real PostgreSQL** cluster under the OS temporary directory with random SCRAM credentials and an ephemeral IPv4 loopback port. It creates and migrates `twiggy_test`, passes only its own `TEST_DATABASE_URL` to the fixtures, blanks `DATABASE_URL` for Vitest, stops the cluster and removes its own temporary directory. The upgrade test uses a second disposable database. Commerce suites also isolate their catalogue copies, including injected failures. No persistent DB configuration, administrator password or Docker needed. Integration tests refuse arbitrary URLs. Windows sandbox restrictions can block `initdb`; use a regular local PowerShell terminal. `npm.cmd run test:unit` runs only the offline dataset and policy tests and is not a substitute.

## Start a persistent local instance

Start your PostgreSQL service. Once only, as a local PostgreSQL administrator, create a dedicated unprivileged role and database (choose a unique strong password at the prompt). Do not reuse or reset existing roles or databases.

```powershell
createuser -h 127.0.0.1 -U postgres --pwprompt --no-superuser --no-createdb --no-createrole twiggy_dev
createdb -h 127.0.0.1 -U postgres --owner=twiggy_dev twiggy_genie
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
notepad .env
```

Set `DATABASE_URL` privately to `postgresql://twiggy_dev:<URL-encoded-password>@127.0.0.1:5432/twiggy_genie`. Do not paste the actual value into a shell, Git, logs or screenshots. Use the rest of [.env.example](.env.example) for local defaults. Shell variables take precedence. A Phase 0 shared token has no effect.

```powershell
npm.cmd run build
npm.cmd run db:migrate
npm.cmd run db:seed
npm.cmd start
```

Alternatively use `npm.cmd run dev` for source watching. Stop with Ctrl+C. The development and verification scripts use Node's experimental type stripping on 22.17; compiled commands do not. In a second terminal:

```powershell
$base = 'http://127.0.0.1:3000'
Invoke-RestMethod "$base/healthz"
Invoke-RestMethod "$base/readyz"
$inputJson = '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
$issued = Invoke-RestMethod "$base/api/eval/token" -Method Post -ContentType 'application/json' -Body $inputJson
$headers = @{ Authorization = 'Bearer ' + $issued.token; Accept = 'application/json, text/event-stream'; 'MCP-Protocol-Version' = '2025-11-25' }
$result = Invoke-WebRequest "$base/mcp" -UseBasicParsing -Method Post -ContentType 'application/json' -Headers $headers -Body '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
$result.Content
Remove-Variable issued,headers
```

The last call uses the stateless legacy path and may return SSE. For modern discovery and invocation see [the real SDK client test](tests/mcp-client.test.ts). Use Streamable HTTP at `/mcp`, bearer auth on every request, no session cookie. In Inspector use HTTP, add the Authorization header privately, connect, then **Tools → view_cart → Execute Tool** with `{}`. Do not export a configuration containing a token. Inspector 2.20.0 needs a newer Node patch than 22.17 (tested separately on 22.24.0).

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

Profile `defaultBudget` may be null. Evaluation accepts only `diet`, `allergens`, `city` and optional `budget`; omitted means no default. Budgets are positive integer rupees. Supported diets: veg, jain, eggetarian, nonveg. Supported cities: Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune; aliases Bangalore, Bombay, New Delhi and Madras. Evaluation addresses stay null; [approximate city centres](src/domain/profile.ts) are not user-provided destinations. No MCP profile mutation is exposed.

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

## Operations and deployment boundary

- Run `npm run db:generate` only after deliberate Drizzle schema changes. Review generated SQL, commit it with metadata, build, then run `db:migrate` once per schema release before starting the new version. No automatic startup migrations. Seed separately; replays insert missing rows and verify every field transactionally, never overwrite conflicting rows. [Integrity report](docs/dataset-integrity.json) records six hashes and warnings; `verify:data` regenerates it, so review digest changes against trusted originals.
- `npm run db:cleanup` processes at most 100 expired evaluation accounts per transaction. It requires an evaluation credential and no unexpired credentials. Accounts without carts qualify immediately; accounts with carts/orders qualify seven days after last expiry. It removes only their disposable graphs. Never run against an unreviewed target. Run the job every five minutes, at most 20 batches per run, with monitoring. No built-in timer. Ordinary users and orders are excluded.
- Production traffic requires `NODE_ENV=production`, a valid `DATABASE_URL`, `PUBLIC_ORIGIN` (canonical HTTPS origin, no path/trailing slash) and either exact `TRUSTED_PROXY` IPs off Railway or a reviewed isolated Railway environment. `HOST` is IPv4, default 127.0.0.1; `PORT` defaults to 3000. Development/test allow only loopback, no trusted proxy. Nonlocal PostgreSQL URLs require `?sslmode=verify-full` with a trusted CA. Other URL options are intentionally rejected. On Railway, pin `DATABASE_CA` and explicitly select `RAILWAY_EDGE_MODE`. Observation serves health probes only. Never pin changing Railway peers; follow the environment trust checklist before activating isolated mode.
- Railway isolated mode requires one valid X-Real-IP, one https X-Forwarded-Proto and one X-Forwarded-Host matching the canonical Host for application traffic. It discards X-Forwarded-For and Forwarded. Private peers can forge metadata; IP only keys rate limits. Off Railway, restrict access to the configured proxy peers and overwrite forwarding headers. Redact credentials, cookies, bodies and sensitive URLs from logs.
- Production sessions use Secure and the `__Host-` prefix. Rate limits per IP/minute per process: signup 10, login 20, MCP credential creation 30, evaluation 240. They reset on restart. Check [browser behavior and operational limits](docs/ACCEPTANCE.md#release-checks-still-open) separately.
- Runtime-only package: built `dist/` plus package manifests and `npm ci --omit=dev`. Migration runner also needs `migrations/`. The seed runner additionally needs the locally supplied JSON files, hash pins and report; do not publish the dataset. Use separate least-privilege production roles for migrations and runtime.

The [Railway runbook](docs/RAILWAY.md) separates first-time bootstrap from the current web and cleanup deployments. Do not rerun initialization for an ordinary web release.

## Evidence and dependencies

**Phase 3.1:** [Local review and benchmarks](docs/CHECKPOINT.md) (143 tests; `npm run benchmark` for the isolated SDK workload), [Linux CI](.github/workflows/linux.yml) and image checks preceded [public acceptance](docs/ACCEPTANCE.md). The [model evaluation protocol](docs/EVALUATION.md) is a plan, not a result.

**Phase 3, Windows/real PostgreSQL:** 115 tests in 15 files, both SDK contracts (modern 2026-07-28 and legacy 2025-11-25) and both Inspector 2.20.0 CLI flows passed. Strict Inspector discovery reported no diagnostics after a nullable-schema portability fix. Inspector Web showed 13 tools, required confirmation fields and successful structured cart output. Tests include a trusted-proxy simulation, SQL failures through all 13 tools, 24 concurrent MCP placements producing one purchase, both REST and MCP constraint overflow, plus the original REST concurrency suite. These are simulated transactions over actual HTTP and PostgreSQL, not a live ingress or agent score.

**Historical baseline (uppercase C: checkout, isolated PostgreSQL 18.4):** Stage A passed 52 tests in 9 files before commerce work. Phase 2 passed **90/90 in 13 files** including the 1,536,000 policy comparisons, clean and populated-upgrade migrations, real REST requests, injected last-write rollback, app restart with a new speed, the three exact high-value boundaries and owner isolation. [Race tests](tests/concurrency.test.ts): 24 placements → one order and 23 used proofs; 16 concurrent adds → one active cart with quantity 16; six simultaneous previews → one valid proof. Controlled database locks tested edit ordering, expiry and cancellation crossing into preparation. Both gates passed strict TypeScript, production build, separate modern/legacy smoke (2/2), six original digests and npm audit (zero known vulnerabilities). Drizzle generation reported no schema drift. Dataset result: pass with warnings (zero spice and untrusted descriptions), not a clean content endorsement. These are local results, not scores on the 40 sample intents or live evaluator results.

Focused reruns from the repository root after setup:

```powershell
npm.cmd test -- tests/upgrade.test.ts tests/database.test.ts
npm.cmd test -- tests/commerce.test.ts tests/checkout.test.ts tests/concurrency.test.ts --reporter=verbose
npm.cmd test -- tests/acquire.test.ts tests/security.test.ts
```

Historical Phase 1 verification: **51 tests across 8 files**, including 1,536,000 pure policy comparisons. Clean migration, two seeds (120 restaurants, 3,000 dishes, 9 closed, 430 zero spice), 24 diet/city pairs, concurrent profile updates, 100/1/0 cleanup batches, strict typecheck and build passed. A runtime-only install and source listener both issued tokens and served MCP. Both SDK modes (2026-07-28 and 2025-11-25) and Inspector CLI modes passed; raw 2025-06-18 initialization returned request-scoped SSE. There was no new Inspector Web check in Phase 1. No competition evaluator, remote database or public reverse proxy was used.

[Exact pins](package.json) and [lockfile](package-lock.json): Drizzle ORM 0.45.4, Kit 0.31.11, pg 8.23.1, Argon2 0.45.3, cookie 2.0.2, express-rate-limit 8.7.6, Express 5.3.0, Zod 4.6.7, MCP server/client 2.6.0, Node adapter 2.1.3, Express adapter 2.0.3, TypeScript 7.1.2 and Vitest 5.1.2. The acquisition-only ZIP dependency is fflate 0.8.4. Project code is strict; `skipLibCheck` avoids unrelated optional Drizzle driver declarations. Kit's deprecated loader pulls vulnerable esbuild 0.18 by default; the scoped override uses Kit's own 0.25.12 version. Generation rechecked clean; npm audit found zero known vulnerabilities at verification.

References: [Drizzle PostgreSQL](https://orm.drizzle.team/docs/get-started-postgresql), [pg Pool](https://node-postgres.com/apis/pool), [Argon2](https://github.com/ranisalt/node-argon2), [MCP v2 HTTP](https://ts.sdk.modelcontextprotocol.io/v2/serving/http), [legacy clients](https://ts.sdk.modelcontextprotocol.io/v2/serving/legacy-clients), [MCP transport](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http).
