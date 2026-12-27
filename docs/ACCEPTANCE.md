# Production acceptance

## Current release · 27 December 2026

**Deployed: the web app, MCP server and AI chat are live** on revision `65e124dd8d87144bf7b97f5107496230acd0604b`, at [web-production-e4e22d9d.up.railway.app](https://web-production-e4e22d9d.up.railway.app). It adds natural bag edits in chat and meal-aware ranking. No migration, dependency, setting or infrastructure change. `clear_cart` gains an optional `expected_revision` and `search_restaurants` an optional `recommendation_context`; the 13 tools are otherwise unchanged and older calls still work.

| Check, scripted model on the merged code | Result |
|---|---|
| Regression suite | 424 of 424 in 40 files |
| Messages that must not change the bag | 99 checks for questions, unreadable text, signs, unclear quantities and outdated lists, including requests that must still work. 69 failed on the first merged candidate, `0c72f0b`, which was held back; all pass now |
| Official samples | 40 of 40; 17 planned orders placed and tracked. Tests the controller, not the model |
| Shopping phrases, unseen set, first run | 38 of 45; previous release 15 of 45 |
| Shopping phrases, all sets, after refinement | 212 of 214; previous release 117 of 214. A development result |
| Frozen searches in six cities (114) | Every hard limit held. In 69 lunch and dinner searches the first suggestion is a main dish in 69, previously 49; desserts appear in 0, previously 17 |
| Spoken positions | "First", "second" and "third" match the displayed cards for six kinds of list |
| Browser journeys, TLS, typecheck, build, dependency audit | Pass |

### Checked after deployment

| Area | Result |
|---|---|
| Revision | The live commit is the approved one. All 19 Linux CI steps passed on it, on the second attempt. The first attempt failed with four errors in one test file, `tests/operations.test.ts`, which deliberately cuts database connections. The likely cause is a test timing race. The same commit was rerun with no change to code or tests |
| Website, health and readiness | 200; scripts and styles match a local build of the same commit |
| Access control | Signed-out profile, chat, stream and checkout refused; MCP refuses a missing or fake token; other sites refused |
| MCP | 13 tools, with definitions identical to the tested candidate. A meal search returned three different eligible dishes, and `clear_cart` refused an outdated revision |
| Catalogue | All 120 menus and 3,000 dishes match the official files |
| Settings | Variables, AI settings and sealed secrets unchanged. The database and cleanup services were not redeployed |
| Logs and cleanup | No errors in the application log after startup. The scheduled cleanup ran normally |

These checks placed no orders and used no AI. The previous release is available for rollback without a database change; a rollback has not been exercised on production.

### Live AI check on this release

An AI-driven browser test signed in with the evaluator account (vegetarian; dairy, shellfish and tree nuts excluded). It sent two AI messages with no retries, then used ordinary shopping phrases that need no AI. This is one conversation, not a measure of accuracy.

| Step | Result |
|---|---|
| "Recommend a good vegetarian dinner under ₹350." | 3 different dishes from 3 restaurants, all within ₹350. Shown after 1.436 seconds |
| "Actually, make it under ₹420 and keep it mild." | The limit changed to ₹420, the mild limit (2 of 5) was applied, and the diet and allergen exclusions stayed. Shown after 1.349 seconds. Two of the three dishes were snacks or street food: the dinner preference was lost |
| "I want the second one." | The second dish on screen was added, quantity one, without AI |
| "Can I remove the first item?" | Treated as a question. The bag did not change |
| "Make it one." | **Asked which item was meant; no quantity was changed.** A quantity change by chat has therefore not been shown live on this release |
| Review order | The preview showed the item, total and limits, then was closed without approval |
| "Clear my bag." | The bag and its temporary limits were cleared without AI |

No unauthorized bag change or safety violation was observed, and no order was placed.

**What the server log confirms:** exactly two AI requests, neither failed; one bag addition; no bag change attempted for the two questions; and one clear. The review was requested twice, and both requests match the size of a plain preview, with no approval. The log does not record message text, dish names or what appeared on screen. Those, and the response times, come from the browser report.

**AI capacity** after the test was estimated from earlier records and server logs at about 41 of 100 daily requests. The production quota records were not read directly.

**Known gaps:** a follow-up such as "make it mild" loses the lunch or dinner preference, "make it one" can ask which item even when the bag holds only one, "snack" as a search word finds nothing, and questions about displayed dishes are not answered.

## Previous release · revision `2355945` · 27 December 2026

The results in this section were measured on revision `23559455bc98c0a6e51204a6f5fa5f7694e5b216`, which was live earlier the same day.

**Confirmed: the budget correction worked with the live model on this release.** The two-message conversation that failed on the previous release was repeated once, with the results [below](#live-ai-check-of-the-budget-correction). This is one conversation. **The 40 official samples have not been rerun with the live model**, so 24 of 40 remains the last full result.

### Checked after deployment

| Area | Result |
|---|---|
| Revision | The live commit is the approved one. All 19 Linux CI steps had passed on it first |
| Website | Loads in Chrome at desktop and mobile sizes with no page errors. Its scripts and styles match a local build of the same commit |
| Health and readiness | 200 |
| Access control | Profile, chat, streaming and checkout refuse signed-out requests (401). MCP refuses a missing or fake token (401). Requests from another site are refused (403) |
| MCP | Connects with an evaluator token and lists the same 13 tools with unchanged definitions |
| Catalogue | All 120 menus and 3,000 dishes read through MCP: names and prices match the official files, and nothing changed with the release |
| Settings | Variables, AI model and mode, allowed account and sealed secrets unchanged. The database and cleanup services were not redeployed |
| Logs | No server errors. One startup probe ran before the app was listening; the next passed |
| Cleanup | The scheduled job ran normally after the release |

These checks placed no orders and used no AI. The AI quota history was not read directly: the web app's database role cannot delete those records, and the quota code did not change. The previous release is available for rollback without a database change; a rollback has not been exercised on production.

### Live AI check of the budget correction

An AI-driven browser test used the evaluator account (vegetarian; dairy, shellfish and tree nuts excluded) and sent two AI messages, with no retries. The server log agrees on the two AI requests, the accepted and refused bag edits, and the emptied bag.

| Step | Result |
|---|---|
| "Recommend a good vegetarian dinner under ₹350." | 3 catalogue dishes within ₹350. Shown after 3.3 seconds |
| "Actually, make it under ₹420 and keep it mild." | The limit changed to ₹420, and the mild spice limit (2 of 5) was applied and shown. Shown after 1.5 seconds |
| Saved restrictions | Vegetarian and all three allergen exclusions stayed in force |
| Remaining budget | Correct: ₹328 left beside each ₹92 dish |
| Bag limit | Four items (₹368) accepted; five (₹460) refused |
| Mobile controls | All nine measured touch targets are at least 44 × 44 px |

The bag was emptied afterwards and no order was placed. Times were measured in the browser.

### What changed

- **Budget amendments.** Testing on the live site showed that after "under ₹350", the message "Actually, make it under ₹420 and keep it mild" kept ₹350. The parser treated the new amount as an extra ceiling, so the tighter limit won. It now recognizes explicit English and Hinglish changes to a named limit, keeps every other restriction, and checks that the bag has not changed in the meantime. A saved profile budget is still a warning, not an order cap.
- **Interface.** Result chips show the spice and per-item limits. Mobile touch targets are larger. Tracking explains when an order can be cancelled; the cancellation window itself is unchanged.
- **Failure diagnostics.** When an AI request fails, the server log records the failing stage, the provider's HTTP status and a category from a fixed list. It never records prompts, provider messages, user details or credentials.

**Local tests of the correction:** with a scripted model and a real MCP server and database, a stale ₹350 proposal could not undo the ₹420 change. Four ₹92 items (₹368) checked out and five (₹460) were refused. Lowering a limit below the bag's total blocked checkout and cancelled its earlier review.

### Still open

| Item | Status |
|---|---|
| Availability through 31 January 2027 | **Not confirmed.** The hosting trial ends before that date |
| Official samples with the live model | 24 of 40 before the later fixes; not run again since. [Results](PHASE6.md) |
| Ordering on the current release | The order preview was checked live. No completed checkout: approval, tracking and cancellation were checked live on revision `575ac72` and in automated tests, not repeated live since |
| Live AI on the current release | [One conversation](#live-ai-check-on-this-release) passed, with two AI requests. A quantity change by chat was not shown live |
| Access from a second network | MCP ordering and AI chat not yet checked |
| Monitoring and load | No external monitoring; no load test of the hosted service |
| Appearance | Dropdown arrows in the preferences and browse forms are slightly misaligned |

## Full acceptance · revision `575ac72` · 27 December 2026

These checks ran earlier the same day on an earlier release, `575ac721717a1314a9c68136a452b54560d01985`. The ordering checks were not repeated live on later ones.

| Area | Checked on the live service | Result |
|---|---|---|
| Database upgrade | Existing data compared before and after, schema, permissions, restricted roles | Migrations 0004 and 0005 applied once; existing data unchanged; owner login locked |
| Web app | A scripted Chrome session: sign-up, preferences, browsing, bag edits, approval, tracking, cancellation, sign-out and sign-in | 10 of 10 checks passed |
| Restrictions | Diet and peanut conflicts, a ₹150 cap, an impossible cap | Refused or limited correctly |
| Approval | Declined, invented and replayed approvals; an order above ₹2,000 | No extra orders; second approval required |
| MCP | Both protocol versions: token, discovery, ordering, replay, isolation, streaming, cancellation | Passed |
| AI chat | One live request from the evaluator account | 3 recommendations; each matched the live menu, the ₹300 limit, diet, spice and allergy settings; 1,327 tokens recorded |
| AI access | An account outside the allowed list | No AI, no quota used, browsing worked |
| Secrets | Public files and web logs searched for the AI key | Not found; the key is sealed in Railway |

All four simulated orders from these checks were cancelled. AI capacity is capped at 100 requests and 200,000 tokens in any 24 hours, and there is no paid fallback.

**Backup and recovery.** An encrypted backup was taken before the upgrade and restored on an isolated local database. Tables, catalogue, migration history, ownership and permissions matched. There is no automatic backup schedule and no copy off the operator's computer.

### Live browser conversation on that release

An AI-driven browser test sent two AI messages from the evaluator account.

| Step | Result |
|---|---|
| "Recommend a good vegetarian dinner under ₹350." | Passed: 3 catalogue dishes within the limit |
| "Actually, make it under ₹420 and keep it mild." | **Failed:** the spice limit was applied, but the budget stayed at ₹350. This is the bug corrected in the current release |
| Add a recommended dish, change its quantity, review | Passed. Four items (₹368) were refused only because of the old ₹350 limit |
| Approval and tracking | Passed: one simulated order, approved by a person and tracked to "out for delivery" |
| Cancellation | Not tested: the kitchen had already started preparing the order |

The two replies took 1.6 and 1.1 seconds, measured at the hosting edge.

One other AI request that day failed with "AI assistance is unavailable". Its cause is unknown, because that release did not log it; the current one does.

---

## Earlier record · Phase 3.1 backend · 25 December 2026

Kept as written on that date. It describes an earlier release, so statements about what is next or not yet verified may be out of date.

**Accepted for simulated backend integration.** The deployed commerce path worked through public HTTPS, including a real web restart. Phase 4 can start against this contract. This is not final release sign-off, proof of continuous availability, or acceptance of a model or human approval flow.

- Reviewed backend: `fec288f4a53972c9c9a529d55de9b7ba6d580143`. Railway environment and deployment identifiers are kept in the operator's private release notes.
- [Public origin](https://web-production-e4e22d9d.up.railway.app) · [Streamable HTTP endpoint](https://web-production-e4e22d9d.up.railway.app/mcp) · [Effective dashboard settings](RAILWAY.md#production-settings).
- Evidence: operator-supplied Railway status and log observations, PostgreSQL queries, network probes and December 25 harness output, checked against the linked source. Not a fresh live run or independent build attestation. Exact UTC run times and a deployment-to-commit trace were not supplied.
- Earlier results for the reviewed backend: 143 automated tests, hosted [Linux verification](../.github/workflows/linux.yml) and [production image checks](../scripts/container-smoke.sh) passed. Both reported installation-time npm audits found zero vulnerabilities. These are historical results, not current audit or uptime claims. [Local measurements](CHECKPOINT.md) are separate.

**Local closure checks (December 25).** The reviewed SHA matched HEAD and local origin/main. Local checks matched all six dataset pins, the four catalogue counts, the 13 tool names against registrations and contract lists, and the eight walkthrough inputs against their schemas. Gitleaks 8.30.1 reported no findings in four locally reachable commits or the contents of 93 proposed files. No data files under `data/` or ignored files were tracked. This is not a remote publication review.

## What passed

**Database.** Private, volume-backed PostgreSQL 18.7 was online. SSL enabled; TLS 1.3 connection established. OpenSSL verified the chain and `postgres.railway.internal` hostname. Database URLs were sealed; services received the verified public root CA. All [six SHA-256 pins](official-sha256.json) matched, migrations succeeded and counts were 120 restaurants (9 closed), 3,000 dishes (430 zero spice). Readiness checks the two totals, not the digests or subsets.

The [grant transaction](../scripts/railway-grants.sql) committed. Connection limits: `twiggy_owner` 2 (login disabled after initialization), `twiggy_web` 18, `twiggy_cleanup` 2. None has superuser, database creation or role creation privileges. Maintenance returned `{ removed: 0, batches: 1 }`; later scheduled executions completed. This proves job execution, not production deletion.

**Ingress.** In observation mode **15/15** passed: 7 initial, 2 after restart, 2 after redeployment and 4 independent runner probes. The local network reached sin1 over HTTP/1.1; GitHub-hosted Ubuntu reached iad1 over HTTP/2. The temporary verification branch was deleted locally and remotely, never merged. Cases included normal HTTPS, spoofed IPs, forged protocol/host, duplicate, mixed-case and comma-list headers. Accepted probes logged `https=true`, `host=true`, `singleIp=true`, `spoofSurvived=false`. The last flag tests a specific spoof marker, not every possible address.

After switching to **isolated** mode, health and readiness returned 200, unauthenticated MCP returned 401 with a Bearer challenge, and three public spoof attempts returned 401. An invalid raw Host got Railway 404 “Application not found”, not an application 403. Private TCP requests from the existing Postgres container returned 403 for missing forwarding headers, malformed headers and duplicate IPs; plausible headers without a bearer reached 401 (4/4 expected).

**Trust limit:** Railway does not cryptographically identify the ingress peer. Private peers can forge forwarding metadata. Keep the environment isolated and reviewed. The [application](../src/app.ts) uses the edge IP for rate limiting only, never authentication or authorization. Probe success is not proof of API access.

**Live MCP.** System Node 22.17.0; official Inspector CLI 2.20.0 on separate Node 22.24.0. The operator ran this [verification command](../scripts/verify-public.ts) against the simulation:

```powershell
npm.cmd run verify:public -- https://web-production-e4e22d9d.up.railway.app --simulate --restart --inspector
```

| Stage | Evidence and scope |
|---|---|
| [HTTP contract](../scripts/deployment-contract.ts) | HTTPS health/readiness JSON (200, redirects rejected by these probes); missing and invalid bearer → 401 challenge; missing Origin on logout and foreign Origin on evaluation issuance → 403. Evaluation issuance → 200 JSON, no-store, sole key `token`, 43 base64url characters. |
| [SDK](../scripts/mcp-contract.ts) | Modern 2026-07-28 and legacy 2025-11-25 discovered all 13 tools. Both ran search → menu → add → view → preview → place → track → cancel. Used proof rejected with `CONFIRMATION_USED`; foreign tracking returned `NOT_FOUND`. Replay assertion checks the code, not the recovered ID. |
| Modern high-value case | Missing proof rejected. Six D0001 (₹2,058): challenge issued, wrong acknowledgement returned the same challenge, correct reply placed the order, then cancelled. Scripted approvals only. |
| Restart and SSE | Dashboard logs confirmed VM restart, startup and successful healthcheck during the pause; readiness was 200 before resuming. Same bearer reconnected via modern SDK and retrieved the same cancelled order ID and total. Legacy 2025-06-18 initialize returned a parseable request-scoped SSE event without session ID before and after. No DB restart or restore was tested. |
| [Inspector CLI](../scripts/inspector-client.ts) | After restart, both eras passed strict discovery with no diagnostics and all eight calls above using fresh evaluation identities. The five extra edits were discovered, not executed by this production harness. No hosted Inspector Web result. |

## Release checks still open

As of 25 December. See [the current list](#still-open) for what remains.

No demonstrated critical backend defect blocks Phase 4. **High** items gate the indicated release decision; **medium** items need operational evidence, not a runtime rewrite. A missing result is not a failed test.

| Severity / status | Decision and evidence needed |
|---|---|
| High · partially verified | **External acceptance:** the independent runner tested ingress only, not authenticated MCP. Run the [authenticated simulation](RAILWAY.md#public-verification) with Inspector from a second network, after idle, and after an authorized isolated-mode redeployment. Record each separately, including spoof checks after restart/redeploy. Observation redeploy and authenticated restart are not interchangeable. |
| High · not yet verified | **Availability through January:** confirm trial expiry, credits, limits, alerts, monitoring and recovery after exhausted retries. Inability to cover the required window blocks an availability commitment. [Operational checks](RAILWAY.md#cost-and-availability); no spending authorized. |
| High · not yet verified | **Recovery:** verify successful backups, retention and access; rehearse an isolated restore, checking roles, counts, readiness and representative state before relying on recovery. Never overwrite live data. |
| High · partially verified | **Publication and logs:** local checks do not clear remote history, CI logs/artifacts or provider logs. Before publication review all intended refs, secrets, data rights, deployment metadata and workflow outputs; inspect web, HTTP, DB and job logs for sensitive data. Stop and rotate any exposed credentials. Keep the repository private pending review and approval. |
| High · not yet verified | **Ordinary browser release:** with a controlled ordinary login check `__Host-twiggy` (Secure, HttpOnly, SameSite=Strict, Path=/, no Domain), authenticated `/api/auth/me`, logout and rejection afterward. Record flags/status only. [Local proxy tests](../tests/security.test.ts) and public Origin checks are not browser evidence. |
| Medium · partially verified | **Retention:** observe naturally eligible evaluation records before/after scheduled cleanup using aggregate counts, including the seven-day post-expiry delay for carts. Check active and ordinary owners remain, oldest eligible age and backlog trend. [Restricted-role deletion](../tests/railway.test.ts) and [batch tests](../tests/evaluation.test.ts) are local only. |
| Medium · partially verified | **Ingress coverage:** verify no public TCP paths and review private peers, collaborators and builds. The four private cases did not establish individual missing/duplicate tests for every forwarding field. Check each IP, protocol and host omission/duplicate separately (403 or unreachable); plausible metadata alone must still yield 401 on MCP. |
| Medium · partially verified | **Capacity:** check DB connection headroom, CPU, memory, volume growth, cron skips, 429/503 rates and checkout tail under representative load. Local concurrency tests do not size the host. |
| Deferred · Phase 4 | **Streaming beyond initialize:** the harness reads a completed response; no evidence of progressive flush, cache behavior, idle survival or disconnect recovery for chat. Test those on the actual agent stream before release. Standalone indefinite SSE is not the current MCP contract. |

For repeats retain UTC time, reviewed SHA, deployment ID, mode, network and sanitized outcomes only. See the [runbook](RAILWAY.md) and [Phase 4 plan](PHASE4.md).
