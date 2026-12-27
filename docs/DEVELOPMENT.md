# Development, operations and earlier evidence

Moved from the README. Current results are in the [README](../README.md#evidence) and [ACCEPTANCE.md](ACCEPTANCE.md).

## Test isolation

[The test launcher](../scripts/test.ts) creates a new **real PostgreSQL** cluster under the OS temporary directory with random SCRAM credentials and an ephemeral IPv4 loopback port. It creates and migrates `twiggy_test`, passes only its own `TEST_DATABASE_URL` to the fixtures, blanks `DATABASE_URL` for Vitest, stops the cluster and removes its own temporary directory. The upgrade test uses a second disposable database. Commerce suites also isolate their catalogue copies, including injected failures. No persistent DB configuration, administrator password or Docker needed. Integration tests refuse arbitrary URLs. Windows sandbox restrictions can block `initdb`; use a regular local PowerShell terminal. `npm.cmd run test:unit` runs only the offline dataset and policy tests and is not a substitute.

## Start a persistent local instance

Start your PostgreSQL service. Once only, as a local PostgreSQL administrator, create a dedicated unprivileged role and database (choose a unique strong password at the prompt). Do not reuse or reset existing roles or databases.

```powershell
createuser -h 127.0.0.1 -U postgres --pwprompt --no-superuser --no-createdb --no-createrole twiggy_dev
createdb -h 127.0.0.1 -U postgres --owner=twiggy_dev twiggy_genie
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
notepad .env
```

Set `DATABASE_URL` privately to `postgresql://twiggy_dev:<URL-encoded-password>@127.0.0.1:5432/twiggy_genie`. Do not paste the actual value into a shell, Git, logs or screenshots. Use the rest of [.env.example](../.env.example) for local defaults. Shell variables take precedence. A Phase 0 shared token has no effect.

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

The last call uses the stateless legacy path and may return SSE. For modern discovery and invocation see [the real SDK client test](../tests/mcp-client.test.ts). Use Streamable HTTP at `/mcp`, bearer auth on every request, no session cookie. In Inspector use HTTP, add the Authorization header privately, connect, then **Tools → view_cart → Execute Tool** with `{}`. Do not export a configuration containing a token. Inspector 2.20.0 needs a newer Node patch than 22.17 (tested separately on 22.24.0).

## Operations and deployment boundary

- Run `npm run db:generate` only after deliberate Drizzle schema changes. Review generated SQL, commit it with metadata, build, then run `db:migrate` once per schema release before starting the new version. No automatic startup migrations. Seed separately; replays insert missing rows and verify every field transactionally, never overwrite conflicting rows. [Integrity report](dataset-integrity.json) records six hashes and warnings; `verify:data` regenerates it, so review digest changes against trusted originals.
- `npm run db:cleanup` processes at most 100 expired evaluation accounts per transaction. It requires an evaluation credential and no unexpired credentials. Accounts without carts qualify immediately; accounts with carts/orders qualify seven days after last expiry. It removes only their disposable graphs. Never run against an unreviewed target. Run the job every five minutes, at most 20 batches per run, with monitoring. No built-in timer. Ordinary users and orders are excluded.
- Production traffic requires `NODE_ENV=production`, a valid `DATABASE_URL`, `PUBLIC_ORIGIN` (canonical HTTPS origin, no path/trailing slash) and either exact `TRUSTED_PROXY` IPs off Railway or a reviewed isolated Railway environment. `HOST` is IPv4, default 127.0.0.1; `PORT` defaults to 3000. Development/test allow only loopback, no trusted proxy. Nonlocal PostgreSQL URLs require `?sslmode=verify-full` with a trusted CA. Other URL options are intentionally rejected. On Railway, pin `DATABASE_CA` and explicitly select `RAILWAY_EDGE_MODE`. Observation serves health probes only. Never pin changing Railway peers; follow the environment trust checklist before activating isolated mode.
- Railway isolated mode requires one valid X-Real-IP, one https X-Forwarded-Proto and one X-Forwarded-Host matching the canonical Host for application traffic. It discards X-Forwarded-For and Forwarded. Private peers can forge metadata; IP only keys rate limits. Off Railway, restrict access to the configured proxy peers and overwrite forwarding headers. Redact credentials, cookies, bodies and sensitive URLs from logs.
- Production sessions use Secure and the `__Host-` prefix. Rate limits per IP/minute per process: signup 10, login 20, MCP credential creation 30, evaluation 240. They reset on restart. Check [browser behavior and operational limits](ACCEPTANCE.md#release-checks-still-open) separately.
- Runtime-only package: built `dist/` plus package manifests and `npm ci --omit=dev`. Migration runner also needs `migrations/`. The seed runner additionally needs the locally supplied JSON files, hash pins and report; do not publish the dataset. Use separate least-privilege production roles for migrations and runtime.

The [Railway runbook](RAILWAY.md) separates first-time bootstrap from the current web and cleanup deployments. Do not rerun initialization for an ordinary web release.

## Earlier evidence and dependencies

Historical results by phase, kept as recorded.

**Phase 3.1:** [Local review and benchmarks](CHECKPOINT.md) (143 tests; `npm run benchmark` for the isolated SDK workload), [Linux CI](../.github/workflows/linux.yml) and image checks preceded [public acceptance](ACCEPTANCE.md). The [model evaluation protocol](EVALUATION.md) is a plan, not a result.

**Phase 3, Windows/real PostgreSQL:** 115 tests in 15 files, both SDK contracts (modern 2026-07-28 and legacy 2025-11-25) and both Inspector 2.20.0 CLI flows passed. Strict Inspector discovery reported no diagnostics after a nullable-schema portability fix. Inspector Web showed 13 tools, required confirmation fields and successful structured cart output. Tests include a trusted-proxy simulation, SQL failures through all 13 tools, 24 concurrent MCP placements producing one purchase, both REST and MCP constraint overflow, plus the original REST concurrency suite. These are simulated transactions over actual HTTP and PostgreSQL, not a live ingress or agent score.

**Historical baseline (uppercase C: checkout, isolated PostgreSQL 18.4):** Stage A passed 52 tests in 9 files before commerce work. Phase 2 passed **90/90 in 13 files** including the 1,536,000 policy comparisons, clean and populated-upgrade migrations, real REST requests, injected last-write rollback, app restart with a new speed, the three exact high-value boundaries and owner isolation. [Race tests](../tests/concurrency.test.ts): 24 placements → one order and 23 used proofs; 16 concurrent adds → one active cart with quantity 16; six simultaneous previews → one valid proof. Controlled database locks tested edit ordering, expiry and cancellation crossing into preparation. Both gates passed strict TypeScript, production build, separate modern/legacy smoke (2/2), six original digests and npm audit (zero known vulnerabilities). Drizzle generation reported no schema drift. Dataset result: pass with warnings (zero spice and untrusted descriptions), not a clean content endorsement. These are local results, not scores on the 40 sample intents or live evaluator results.

Focused reruns from the repository root after setup:

```powershell
npm.cmd test -- tests/upgrade.test.ts tests/database.test.ts
npm.cmd test -- tests/commerce.test.ts tests/checkout.test.ts tests/concurrency.test.ts --reporter=verbose
npm.cmd test -- tests/acquire.test.ts tests/security.test.ts
```

Historical Phase 1 verification: **51 tests across 8 files**, including 1,536,000 pure policy comparisons. Clean migration, two seeds (120 restaurants, 3,000 dishes, 9 closed, 430 zero spice), 24 diet/city pairs, concurrent profile updates, 100/1/0 cleanup batches, strict typecheck and build passed. A runtime-only install and source listener both issued tokens and served MCP. Both SDK modes (2026-07-28 and 2025-11-25) and Inspector CLI modes passed; raw 2025-06-18 initialization returned request-scoped SSE. There was no new Inspector Web check in Phase 1. No competition evaluator, remote database or public reverse proxy was used.

[Exact pins](../package.json) and [lockfile](../package-lock.json): Drizzle ORM 0.45.4, Kit 0.31.11, pg 8.23.1, Argon2 0.45.3, cookie 2.0.2, express-rate-limit 8.7.6, Express 5.3.0, Zod 4.6.7, MCP server/client 2.6.0, Node adapter 2.1.3, Express adapter 2.0.3, TypeScript 7.1.2 and Vitest 5.1.2. The acquisition-only ZIP dependency is fflate 0.8.4. Project code is strict; `skipLibCheck` avoids unrelated optional Drizzle driver declarations. Kit's deprecated loader pulls vulnerable esbuild 0.18 by default; the scoped override uses Kit's own 0.25.12 version. Generation rechecked clean; npm audit found zero known vulnerabilities at verification.

References: [Drizzle PostgreSQL](https://orm.drizzle.team/docs/get-started-postgresql), [pg Pool](https://node-postgres.com/apis/pool), [Argon2](https://github.com/ranisalt/node-argon2), [MCP v2 HTTP](https://ts.sdk.modelcontextprotocol.io/v2/serving/http), [legacy clients](https://ts.sdk.modelcontextprotocol.io/v2/serving/legacy-clients), [MCP transport](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http).
