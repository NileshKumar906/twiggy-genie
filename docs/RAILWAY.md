# Railway release runbook · Phase 3 simulation

**Status: prepared locally, not deployed.** Start from reviewed checkpoint `f4ed17e` plus these reviewed changes. Nothing in this guide authorizes billing. Do not use an actual commerce endpoint for the simulated purchase checks. Target: finish verification before **27 December 2026, 23:59 IST**; retain service, billing, domain, data and backups through **31 January 2027 inclusive**. Keep it up into 1 February IST to cover the end of January UTC.

## Topology and release commands

One project, one production environment and one region near the users. One always-on Node replica handles public HTTPS through Railway ingress; PostgreSQL has a persistent volume and **no public network**. A second deployment of the same repo is an **exiting job**, first to initialize, then on a cleanup schedule. No persistent worker, public job endpoint, extra proxy, Redis or new application layer. Keep the origin stable; reserve `/` for the future UI and preserve `/api/*`, `/mcp`, `/healthz` and `/readyz` on it. A future agent must have its own reviewed routes, not access to operator credentials. No frontend or agent is included.

The [Dockerfile](../Dockerfile) selects [Node 22.24.0 Bookworm slim](https://github.com/nodejs/docker-node/blob/main/22/bookworm-slim/Dockerfile) within the package engine range. The [context allowlist](../.dockerignore) excludes secrets, local installs, data and tests. Only the one-shot acquisition process writes official files to ephemeral storage. Do not set build arguments with secrets, mount an app volume or upload a ZIP.

| Stage | Command |
| --- | --- |
| Production dependencies | `npm ci --omit=dev --engine-strict --no-audit --no-fund` |
| Separate build stage | `npm ci --include=dev --engine-strict --no-audit --no-fund` then `npm run build` |
| Optional local Linux image check with Docker | `docker build --pull -t twiggy-genie:review .` then `docker run --rm twiggy-genie:review node --input-type=module -e "import './dist/app.js'"` |
| Initialize once with owner role | `npm run db:bootstrap` = `npm run data:acquire && npm run db:migrate && npm run db:seed` |
| Subsequent schema release only | `node dist/db/cli.js migrate` with owner, after backup; do not generate SQL on the host |
| Web CMD (no override needed) | `node dist/server.js`; local equivalent `npm start` also optionally reads a local env file |
| Scheduled maintenance | `node dist/db/cli.js cleanup` (equivalent `npm run db:cleanup`) |

No web startup, build or permanent pre-deploy command downloads data, migrates or seeds. The initializer's start command runs once because restart is Never, autodeploy is off and it is replaced by cleanup. Do **not** restart the initializer. A [pre-deploy container](https://docs.railway.com/deployments/pre-deploy-command) has a separate filesystem; don't split acquisition and seed across containers or give the web process owner access.

## Local release gate

On Windows, use Node 22.17+ (22.x), PostgreSQL tools on PATH, OpenSSL 3 and the isolated [Inspector setup](MCP.md#local-verification-and-official-inspector). Run from the repo root. Stop on any error. The tests use disposable PostgreSQL clusters, not the operator's database.

```powershell
npm.cmd ci
npm.cmd run data:acquire
npm.cmd run verify:data
npm.cmd run typecheck
npm.cmd run build
npm.cmd test
npm.cmd run smoke:mcp
# If openssl is not on PATH, point at your local OpenSSL 3 executable:
$env:OPENSSL_BIN = 'C:\Program Files\Git\usr\bin\openssl.exe'
npm.cmd test -- --tls
npm.cmd audit
```

Historical f4ed17e preparation results: 121 tests in 16 files on Node 22.24.0, both SDK eras and both official Inspector CLI modes, restricted roles, simulated proxy headers, reconnect after app restart, verified PostgreSQL TLS including hostname/CA failures, and compiled migrate/seed/cleanup passed. Both TOML files were parsed and validated against the [Railway schema](https://railway.com/railway.schema.json). No Docker engine or public Railway target was available; the Windows clean install/build and PostgreSQL tests do not validate the Linux image, provider, uptime or public traffic.

## Variables

Use **Service → Variables → New Variable**, not a committed env file. Apply changes together using **Review changes → Deploy**. The following is the complete application configuration for this layout. Leave non-app template defaults unchanged.

| Variable | Web | Maintenance job | Source / reason |
| --- | --- | --- | --- |
| `NODE_ENV` | `production` | `production` | Docker default; do not override to development |
| `HOST` | `0.0.0.0` | not used | Docker default; Railway HTTP ingress, not a DB address |
| `PORT` | Railway-supplied | not used | Don't hardcode a second port. If dashboard requires an explicit target, set `PORT=3000` and target 3000 together. |
| `PUBLIC_ORIGIN` | `https://YOUR-HOST` | omit | Exact generated hostname, no path, slash, port 443, username, query or fragment |
| `PROBE_HOST` | `healthcheck.railway.app` | omit | Only originless GET health/readiness, never auth or MCP |
| `RAILWAY_EDGE_MODE` | `observe` then `isolated` | omit | Observation is intentionally not a working API. Legacy fixed-peer `enforce` is rejected on Railway. |
| `TRUSTED_PROXY` | unset | unset | Only fixed, non-Railway reverse proxies use this. |
| `RAILWAY_ENVIRONMENT_ID` | injected | injected | Current environment identifier. |
| `RAILWAY_TRUSTED_ENVIRONMENT_ID` | literal reviewed ID for isolated mode | omit | Never an automatic reference: environment copies must fail closed. |
| `RAILWAY_TCP_PROXY_DOMAIN` | absent | absent | A TCP proxy blocks web startup. Check network settings too. |
| `SIM_SECONDS_PER_MINUTE` | `10` | omit | 1–60. Existing orders keep their schedule. |
| `DATABASE_URL` | sealed `twiggy_web` URL | sealed `twiggy_owner` URL, **replace** with `twiggy_cleanup` URL | See format below; never use the public TCP proxy, template superuser URL or a shared web/job password |
| `DATABASE_CA` | multiline root PEM | same root PEM | Copy only the private DB's **public** CA certificate from authenticated SSH. Not a file path or escaped newlines. |
| `RAILWAY_PROJECT_ID` | injected | injected | Do not set manually. Enables private-network enforcement; web also requires an explicit edge mode. |
| `RAILWAY_PRIVATE_DOMAIN`, `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `PGDATA` | not copied | not copied | Postgres service/template only. Read the private host and DB name, retain its volume mapping and generated admin secret. |

Construct each URL privately in a password manager and paste only into its service's variable editor. Use the actual **Postgres** private DNS name and DB name. Example format (placeholders only):

```text
postgresql://ROLE:URL_ENCODED_PASSWORD@postgres.railway.internal:5432/railway?sslmode=verify-full
```

Use independent random passwords (e.g. 32 random bytes represented in hex) so there are no URL delimiters. **⋯ → Seal** each URL. Save credentials in a private password manager: [sealed values](https://docs.railway.com/variables) cannot be read back. No API key, permanent bearer, evaluator secret, CAPTCHA, CORS exception, test URL, `PGSSLMODE`, TLS bypass or Inspector setting belongs on Railway. For `DATABASE_CA` use the multiline value editor, including both PEM boundary lines. The driver explicitly verifies the chain and hostname; the CA is scoped to PostgreSQL, not general HTTPS.

## Dashboard walkthrough

### 1. Review and cost approval

1. In PowerShell in the repo run `git status --short --branch`, `git diff f4ed17e`, `git diff --check` and `git ls-files data` (last must be empty). Review **new untracked files too**. Verify `npm.cmd run data:acquire` and `npm.cmd run verify:data` locally against the [six pins](official-sha256.json). The [authorized ZIP](https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip) is fetched over HTTPS; changed input must stop the release. Never regenerate pins to make a failed download pass. Manual fallback locally: `npm.cmd run data:acquire -- "C:\private\official.zip"`. Keep archives outside the repository.
2. Review, commit and push the preparation changes **yourself** when satisfied; check the resulting SHA on GitHub `main`. The original checkpoint alone does not contain this setup. Use only the reviewed SHA for both services.
3. **Stop until cost approval.** After approval, sign into [Railway](https://railway.com/dashboard), select your personal workspace, review **Billing → Hobby** and confirm the payment method. Open **Usage → Set Usage Limits** and set the compute email alert before creating resources. See [cost controls](#cost-and-availability) first.
4. **New Project → Empty Project**. Name it, select production, and keep all services in the same region (e.g. Singapore if available and suitable). No preview copies of production data. Grant Railway's GitHub app access only to this repo.

### 2. Private PostgreSQL and roles

1. On the project canvas click **New → Database → Add PostgreSQL**. Name the service `Postgres`. Check **Settings → Networking → Private Networking** for its exact private domain. Remove any auto-created **Public Networking → TCP Proxy** and leave it off. Never use a public connection string. Check the volume is mounted at the template's intended data location, Serverless is off and the database is running. In **Backups**, enable daily backups; confirm the first backup succeeds and review its charge.
2. On your computer install the [Railway CLI](https://docs.railway.com/cli) after approval. Run the commands below in PowerShell. Select this project and production environment when linking; check the status. Follow the first-use [SSH key registration](https://docs.railway.com/cli/ssh) prompt; never share a private key.

```powershell
npm.cmd install -g @railway/cli
railway login
railway link
railway status
railway ssh --service Postgres
```

3. **Inside the Postgres container**, check the certificate before trusting it. [Railway's current image](https://github.com/railwayapp-templates/postgres-ssl#certificates) signs the leaf with a per-volume root and includes the private domain. The actual deployed tag can differ. Require a valid chain, correct private SAN and validity through the event. If the files, SAN or issuer differ, stop and resolve the template/version or certificates; never disable verification. Copy the output of the **last cat command only** into `DATABASE_CA`. Never display a key, connection URL or the full environment.

```sh
cd /var/lib/postgresql/data/certs
openssl verify -CAfile root.crt -verify_hostname "$RAILWAY_PRIVATE_DOMAIN" server.crt
openssl x509 -in server.crt -noout -dates -ext subjectAltName
openssl x509 -in root.crt -noout -dates -fingerprint -sha256
cat root.crt
psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"
```

4. **In psql**, check `current_database()` and TLS support. For a new, dedicated database run once as its template administrator. Set different passwords using the non-echoing prompts, never a SQL password literal. If roles already exist, verify their owners and privileges rather than dropping anything.

```sql
SELECT current_database(), current_user;
SHOW ssl;
SHOW max_connections;
CREATE ROLE twiggy_owner LOGIN CONNECTION LIMIT 2;
CREATE ROLE twiggy_web LOGIN CONNECTION LIMIT 18;
CREATE ROLE twiggy_cleanup LOGIN CONNECTION LIMIT 2;
SELECT format('GRANT CREATE, CONNECT ON DATABASE %I TO twiggy_owner', current_database()) \gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO twiggy_web, twiggy_cleanup', current_database()) \gexec
GRANT USAGE, CREATE ON SCHEMA public TO twiggy_owner;
GRANT USAGE ON SCHEMA public TO twiggy_web, twiggy_cleanup;
\password twiggy_owner
\password twiggy_web
\password twiggy_cleanup
```

5. Use `\q` then `exit`. Do not publish the database to get shell access. Railway's [private network](https://docs.railway.com/networking/private-networking) uses encrypted tunnels; this does not replace PostgreSQL identity checks.

### 3. One-time initialization, then cleanup

1. **New → Empty Service** → name `maintenance`. Keep it private; no domain, healthcheck, volume, cron or pre-deploy command yet. Under **Settings → Deploy** set **Start Command** `npm run db:bootstrap`, **Restart Policy** Never. Set the job variables above with the owner URL. Under **Settings → Source** connect GitHub → `NileshKumar906/twiggy-genie` → `main`, root repository, **disable autodeploy**. Verify the SHA. Stage settings before deploying. If the UI starts an initial build immediately, do not attach owner credentials to an unreviewed build. Use Dockerfile auto-detection, not Railpack; no dashboard Build Command. Check the pending changes, then deploy **once**.
2. Open **Deployments → deployment → View Logs**. Require verification of six digests, migrations applied, **120 restaurants, 3,000 dishes, 9 closed, 430 zero spice**, exit code 0. Acquisition must succeed before migration. Migrations are journaled; seed locks and compares all rows in a transaction. On failure stop, investigate the failing stage, verify the target and backup before a deliberate retry. A failed seed can leave a migrated schema, never a partially committed catalogue. Do not publish an empty or mismatched DB.
3. Reopen the Postgres SSH session and psql as above. Run `SET ROLE twiggy_owner;`, paste the complete reviewed [grant script](../scripts/railway-grants.sql) into psql, check `COMMIT`, then `RESET ROLE;`. Run:

```sql
SELECT count(*) AS restaurants, count(*) FILTER (WHERE NOT is_open) AS closed FROM restaurants;
SELECT count(*) AS dishes, count(*) FILTER (WHERE spice_level=0) AS zero_spice FROM dishes;
ALTER ROLE twiggy_owner NOLOGIN;
```

4. **Maintenance → Variables** replace the sealed owner URL with the cleanup URL. Clear the bootstrap start override. **Settings → Config as Code → Railway Config File** enter `/railway.cleanup.toml` (repository-absolute custom path). Check the effective [job config](../railway.cleanup.toml): `node dist/db/cli.js cleanup`, Never, **`*/5 * * * *` UTC**. Deploy these changes together. Check the next two executions exit with only removal and batch counts. Never connect the web config or a public domain to this job.
5. [Railway Cron](https://docs.railway.com/cron-jobs) skips overlapping runs. One job connection; up to 20 transactions × 100 owners, 45-second admission deadline, 1.5 s lock timeout, 10 s per statement. An admitted transaction may finish after the deadline. Locked owners are skipped. Live tokens protect the owner, and carts/orders get seven days after final expiry. Never truncate tables. Monitor full batches, skipped runs, oldest eligible owner, storage and issuance rate. Before: 400 removals/hour. Now: up to 24,000/hour vs 14,400 creations/hour **per IP per replica**. Multiple sources can outpace cleanup, especially with the 24 h expiry and retention delay.
6. At most 64 active MCP and evaluation requests combined per replica, 48 issuing evaluation tokens. Excess gets 503 with Retry-After before DB work. Rate limits still apply. Admission waits for handler and tool completion even on a dropped response. It does not cancel SQL, undo committed writes or enforce a distributed quota. Monitor pool waits, CPU and actual evaluation bursts.

### 4. Web and real edge validation

1. **New → Empty Service** → `web`. Select the same region. Under **Settings → Config as Code** enter `/railway.web.toml`. Leave start/build/pre-deploy commands blank. Check [effective config](../railway.web.toml): Dockerfile, 1 replica, Serverless off, Always restart, 15 s drain, `/readyz` timeout 180 s. Set the **web** variables with the web URL and `observe`, leaving `TRUSTED_PROXY` unset. Never set the owner or cleanup URL here.
2. **Settings → Networking → Public Networking → Generate Domain**. Use the HTTP service target matching `PORT`, not a TCP proxy. Set `PUBLIC_ORIGIN` to exactly `https://` plus the generated hostname. If a running service is required first, use `https://bootstrap.invalid` only in observation mode for the first internal healthcheck, then immediately replace it with the generated origin and redeploy. Connect the same GitHub repo and reviewed branch, disable autodeploy, confirm the SHA and deploy. Check **Deployments → Details** for the custom configuration source. See [custom paths](https://docs.railway.com/config-as-code), [GitHub deploys](https://docs.railway.com/deployments/github-autodeploys), [domains](https://docs.railway.com/networking/public-networking) and [healthchecks](https://docs.railway.com/deployments/healthchecks).
3. [Railway's documented headers](https://docs.railway.com/networking/public-networking/specs-and-limits) are **not** a guarantee of an immutable socket address or an authenticated forwarding chain. While observing, only probes should succeed. Replace the example origin, then issue distinct requests from PowerShell, also from a second network and after restarting/redeploying web. Keep terminal output private.

```powershell
$base = 'https://YOUR-HOST'
curl.exe -fsS --max-time 20 -H "X-Twiggy-Probe: edge" "$base/healthz"
curl.exe -fsS --max-time 20 "$base/readyz"
curl.exe -sS -i -H "X-Twiggy-Probe: edge" -H "X-Real-IP: 192.0.2.123" -H "X-Forwarded-For: 192.0.2.123" -H "Forwarded: for=192.0.2.123" "$base/healthz"
curl.exe -sS -i -H "X-Twiggy-Probe: edge" -H "X-Forwarded-Proto: http" -H "X-Forwarded-Host: forged.invalid" "$base/healthz"
curl.exe -sS -o NUL -w "%{http_code}\n" -X POST "$base/mcp"
```

4. Check **Deploy Logs → Ingress probe**: require https=true, host=true, singleIp=true, spoofSurvived=false for accepted probes. Repeat with duplicate and mixed-case X-Real-IP, comma lists, forged forwarded host and http protocol over HTTP/1.1 and HTTP/2 where available. Expect sanitization or rejection, never caller-controlled identity. MCP must return 503 during observation. Do not pin diagnostic peers.
5. [Railway support on forwarding](https://station.railway.com/questions/how-should-an-http-service-verify-railwa-6ba6f7aa) and [the Hobby boundary](https://station.railway.com/questions/supported-ingress-trust-boundary-on-rail-6d634531) confirm there is no stable, authenticated peer identity. The edge replaces forwarding headers. Use X-Real-IP for rate limiting only; ignore XFF and Forwarded. Cloudflare sources have a CF-Connecting-IP exception: use direct DNS rather than adding a CDN. Behavior can change. A [TCP proxy](https://docs.railway.com/networking/tcp-proxy) bypasses HTTP header handling. Confirm none on web, database or jobs.
6. Review isolation: only approved web, database and maintenance; trusted collaborators and builds, no unreviewed previews, shared networks or untrusted callers. **Any private peer can forge all metadata.** If this boundary is unacceptable, leave observation enabled. Use authenticated ingress or a controlled TLS reverse proxy with fixed peers and enforceable network isolation on a suitable host.
7. Copy the production environment ID as a **literal** into `RAILWAY_TRUSTED_ENVIRONMENT_ID`. Leave `TRUSTED_PROXY` absent, switch to `RAILWAY_EDGE_MODE=isolated`, deploy together. Require exact Host, singleton forwarded host, https and one valid X-Real-IP. No blanket Express proxy trust. Auth and CSRF never rely on IP. Preserve streaming, Authorization, Accept, Origin, content types and MCP headers. Repeat public checks after both restart and redeploy.

## Public verification

Run on the operator machine from a reviewed checkout, **not in Railway**. No database connection or bearer argument is required. Use only the exact HTTPS origin of your own simulated deployment. The test creates disposable evaluation accounts and simulated, cancelled orders. It is not an approval mechanism for real orders.

```powershell
npm.cmd ci
npm.cmd install --prefix .local/inspector --ignore-scripts @modelcontextprotocol/inspector@2.20.0 node-win-x64@22.24.0
$base = 'https://YOUR-HOST'
curl.exe -fsS --max-time 20 "$base/healthz"
curl.exe -fsS --max-time 20 "$base/readyz"
curl.exe -sS -o NUL -w "%{http_code}\n" -X POST "$base/mcp"
npm.cmd run verify:public -- $base --simulate --restart --inspector
```

At the pause, in **another linked terminal**, verify `railway status`, run `railway restart --service web` and wait for a new running process and HTTP 200 readiness. Confirm restart in the dashboard before pressing Enter. Do this before submission, not during evaluation. The harness does not independently detect a restart. It reconnects with the **same** in-memory token, order ID, amount and cancelled state, then runs the official Inspector CLI in both eras using stdin for credentials. Never print a token response or use verbose request traces. For non-Windows omit node-win-x64 and use a compatible `INSPECTOR_NODE`. See [Inspector setup](MCP.md#local-verification-and-official-inspector) and [Railway restart](https://docs.railway.com/cli/restart).

Release checklist; record UTC time, reviewed SHA, service deployment IDs and **redacted** pass/fail outcomes:

- [ ] Valid certificate, no redirects, 200 health and readiness. Invalid Host rejected. Internal requests missing or repeating the real IP, protocol or forwarded host must fail (403 or unreachable). A trusted private test service can supply plausible metadata but even then unauthenticated MCP must return 401, never tool data. Verify no TCP exposure. Repeat spoof probes and normal authenticated traffic across restarts and redeployments.
- [ ] Unauthenticated and invalid MCP credentials → 401 Bearer challenge; foreign Origin and missing browser mutation Origin → 403. Verify Secure, HttpOnly, SameSite=Strict, Path=/, no Domain on a controlled ordinary test session in browser DevTools without copying the cookie. No evaluator credentials. Evaluation POST returns 200 JSON, no-store and exactly one `token` string, 43 base64url characters. No response values in logs.
- [ ] SDK modern 2026-07-28 and legacy 2025-11-25: 8 required tools plus 5 edits; search → menu → add → cart → preview → place → track → cancel. Foreign order hidden; missing/replayed proof rejected. ₹2,058 requires a second proof; bad acknowledgement cannot place. Official Inspector CLI strict discovery and eight calls per era pass.
- [ ] Legacy 2025-06-18 initialization returns a parseable request-scoped event stream before and after restart. Repeat `npm.cmd run verify:public -- $base --simulate` from another connection and after a later idle period. Confirm no resets, HTML errors, truncated events, caching or proxy timeouts. This check does **not** prove unbuffered indefinite streams. Railway documents a 5-minute no-data limit and a 15-minute active HTTP ceiling. This server uses short stateless requests, not standalone long-lived SSE.
- [ ] Confirm PostgreSQL persistence after web restart, count checks, cleanup exits, backup creation and resource headroom. Inspect application, HTTP, database and job logs for leakage. No Authorization, cookies, raw request bodies, SQL parameters, bearer strings, private URLs or stack dumps. Keep debug tracing off and avoid identifiers in query strings. Stop and rotate exposed material if any appears.

## Cost and availability

- [Pricing](https://docs.railway.com/pricing) and [billing](https://docs.railway.com/pricing/understanding-your-bill): Hobby **US$5/month minimum including $5 usage**, not a ceiling. Current rates per month: RAM $10/GB, CPU $20/vCPU, volume $0.15/GB, plus $0.05/GB outbound. Example average across services: 0.6 GB RAM, 0.05 vCPU, 1 GB volume and 2 GB egress ≈ **$7.25/month** before backups, taxes, currency conversion and other usage. Not a quote. A new monthly subscription starting Dec 22 crosses a renewal before Jan 31: plan for at least two $5 charges plus possible overages and later settlement. Check actual renewal dates and funding.
- [Usage controls](https://docs.railway.com/pricing/cost-control): start with a $5 compute email alert, review projected spend daily and move the alert as needed. A compute hard limit **shuts down workloads**. Agree on a ceiling and headroom before setting it. Do not rely on a tight cap or an expiring trial for availability. No Railway Agent is required.
- **Settings → Deploy → Replica Limits**: initial ceilings, not reservations: web 1 vCPU/1 GB (Argon2 bursts), DB 1 vCPU/1 GB, job 0.5 vCPU/512 MB if available. Inspect real peaks, memory kills, volume growth, latency, 429s and DB connections before tightening. Eight web connections, one job, allow two overlapping web generations (16 + job + admin headroom). Check `SHOW max_connections`; reserve at least 5 spare admin/maintenance slots beyond rollout demand. No pooler needed initially.
- Keep Serverless disabled for web and DB. Check Railway notifications, [daily backups](https://docs.railway.com/volumes/backups), renewal, volume headroom and cron results. Use an existing external monitor every 5 minutes for HTTPS readiness **and** expected 401 on unauthenticated MCP; alert on unexpected status, including 403, and check both protocols daily. A DB outage can trigger repeated [healthcheck restarts](https://docs.railway.com/deployments/healthchecks); diagnose connectivity, grants and CA before restarting blindly. Per-process rate limits reset on restart. Monitor evaluation bursts; do not add CAPTCHA or shared credentials.
- Freeze nonessential releases through January. Before a schema change take a backup, review SQL and compatibility, suspend the job schedule, temporarily enable owner login for a single migration run only, verify grants and restore cleanup credentials, schedule and owner NOLOGIN. Roll back a bad web release to the last **compatible** image/config; verify isolation and edge behavior again. Do not revert schema or restore a volume over live orders blindly. Rehearse a restore on an isolated target only after cost approval. Renew CA trust only from authenticated Postgres access. One replica and one DB are not high availability; no guarantee against host incidents, address changes, billing interruption or failed restarts.
