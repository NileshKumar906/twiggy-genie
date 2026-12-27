# Production acceptance

## Release candidate · local only

This candidate has **not** been deployed. The previous production acceptance below remains the baseline. The independent browser review reproduced a stale ₹350 total after an explicit change to ₹420 with mild spice. The parser treated the new amount as an additional ceiling, so the tighter limit won. The correction recognizes scoped English and Hinglish amendments, keeps other restrictions, and revalidates an observed bag against its revision. A saved profile budget is still a warning, not an order cap.

Local verification: 284/284 tests in 37 files, typecheck, production build and Chrome acceptance. With deterministic model fixtures and real local MCP/PostgreSQL, a stale ₹350 proposal could not undo the ₹420 amendment. Four ₹92 items (₹368) checked out; five (₹460) were refused. Lowering a cap below an existing bag blocked checkout and revoked its earlier preview. A concurrent bag change required review. Desktop and mobile layouts showed the amended cap, mild chip and ₹328 left for a ₹92 suggestion. Browse arrows and touch targets were adjusted. Tracking explains cancellation before and after preparation; the eligibility window is unchanged.

The reported 27–30 second browser waits were not server response times: the two measured server requests took 1.599 and 1.104 seconds. Measure streaming completion at the final `done` event; closing the reader afterward is not itself a failure. The cause of the separate 13:23 IST AI failure remains unknown.

For future failures, the server's structured `genie` event retains the existing model error code and adds `failure.stage`, provider HTTP `status` when available and an allowlisted HTTP `category` (otherwise `other`). An HTTP 200 can still fail response validation. No prompts, provider messages, bodies, user identifiers, catalogue values or credentials belong in these diagnostics. No automatic inference retry. The diagnostics are not returned to the browser.

After a separately approved web deployment, verify readiness and repeat the two-turn journey with authorized live AI access. No migration, seed, configuration change or maintenance deployment is required for this diff.

## Current release · 27 December 2026

**Accepted: the complete web app, MCP server and AI chat are live** on revision `575ac721717a1314a9c68136a452b54560d01985`, at [web-production-e4e22d9d.up.railway.app](https://web-production-e4e22d9d.up.railway.app). This is not a guarantee of availability or of model accuracy.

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

### Still open

| Item | Status |
|---|---|
| Availability through 31 January 2027 | **Not confirmed.** The hosting trial ends before that date |
| Live conversation on production | One request tested. Follow-up turns and ordering from an AI suggestion have been tested only locally |
| Official samples with the live model | 24 of 40 before the last fixes; not run again since. [Results](PHASE6.md) |
| Access from a second network | MCP ordering and AI chat not yet checked |
| Monitoring and load | No external monitoring; no load test of the hosted service |

---

## Earlier record · Phase 3.1 backend · 25 December 2026

Kept as written on that date. It describes the previous release, so statements about what is next or not yet verified may be out of date.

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
