# Phase 5.1 · local checkpoint

[Evidence, transmission boundaries and release blockers](PHASE5-1.md). 251 regression tests passed. Scripted official discovery 40/40; 17 direct simulated placements tracked, 23 stopped at clarification, alternative or no match. No new genuine inference.

## Phase 5 · historical local checkpoint

Based on 385c29d. [Storefront walkthrough](FRONTEND.md) and [Chrome harness](../scripts/browser-test.ts). No new migration or deployment. Strict checks and production builds, 245/245 regressions across 31 files, real local MCP ordering and scripted provider journeys. The ₹2,058 check reads zero order rows after approval one and one after deliberate reconfirmation. Lost edit and approval responses are reconciled without replay. Tests are separate from the persistent inference ledger.

Next: Phase 6 independent evaluation and device/edge acceptance. No new genuine model result. Preserve the held-outs and the distinction between historical 3/5 model and 4/5 system performance. Require explicit operator authorization for inference or deployment.

## Phase 4D · historical local checkpoint

**Ready to start Phase 5 UI integration, not public release.** Working tree based on b6494b4 with prior uncommitted evaluation changes. No deployment or new migration. [Streaming guide](PHASE4.md#5-progressive-browser-turns-and-frontend-integration) and [browser types](../src/genie/browser.ts). Checkout remains separate. The model is still openai/gpt-oss-120b behind the existing Free-only opt-ins.

- Historical [instrumented development retest](GENIE-EVAL.md#instrumented-groq-free-retest--before-4d): 3/5 model semantics, 4/5 system, 15/15 grounded options, one missed clarification, 6,147 accounted tokens. Not evidence for the new prompt or streaming path.
- New local checks: strict TypeScript and production build passed. Full isolated regression: **245/245 in 31 files**, including authenticated progressive HTTP, real MCP reads/writes, cross-user/session boundaries, aborts, quota uncertainty, cumulative byte limits and split UTF-8 frames, duplicate submissions, expiry, logout and clarification safeguards. No external model calls. No changes to official/frozen cases.
- Scripted focus: 5/5, 12/12 grounded, one necessary question. Extended: 17/17 turns, 4/4 cart edits, 11/11 grounded, 34 MCP calls. Both used supplied decisions, not live inference.
- Before rollout: verify through real edge buffering, TLS re-entry and shutdown, test React cancellation and reconciliation on devices, address multi-worker coordination if scaling. Combine fresh ranking/clarification paraphrases with a separately authorized product run rather than repeatedly tuning the five prompts.

## Historical Phase 4C · local checkpoint, 26 December 2026

**Ready for frontend integration and separately authorized synthetic smoke, not public release.** Clean main at `80463ec`, tracking origin/main. No commit, push, Railway access, external inference or billing change. The full competition brief was not found; the dataset README is not a complete judging specification.

- Baseline: Node 22.17.0, local PostgreSQL 18, strict checking, build and pinned dataset verification passed (existing spice-zero and suspicious-description warnings). Unscoped Vitest also tried six partial suites in an ignored audit snapshot. Explicit repository directory: 201/201 in 24 files. Launcher now scopes discovery and caps workers at four; high fan-out caused timeouts in an integration case and a process-start test during development. No existing assertion or timeout was relaxed.
- [Free path and evaluation](GENIE-EVAL.md#free-only-operator-guide): fixed endpoint, allowlisted candidates, deny-by-default data gates, shared reservations, manual filter path and deterministic ranking. [Order walkthrough](PHASE4.md#4-trusted-checkout): two distinct approval stages, proof-linked recovery, tracking and specific cancellation over SDK HTTP. Rechecked session authorization after waiting for the owner lock; verified logout in that gap. No model can dispatch an order tool through the shopping channel.
- Final local suite **223/223 in 28 files**, Genie subset **80/80**, including 10 checkout cases. Clean migrations, populated upgrade paused at 0003 then 0004/0005 and idempotent rerun, restricted grants, separate OS process quota admission, PostgreSQL TLS hostname/CA rejection and compiled maintenance tested. Strict typecheck/build, isolated production-only npm install and compiled application construction/close passed. Full and production npm audits reported zero vulnerabilities. No Docker or hosted CI run.
- Scripted: default 6/6, diagnostic 15/15, extended 17/17 turns across 12 groups (overlapping sets). Extended: 13/13 expected semantic proposals, 4/4 observed mutations, 2/2 multi-turn groups, 11/11 checked options grounded, 34 commerce calls, no observed unauthorized changes, checked fabrications, dietary or allergen violations. One required question, none missed or unnecessary. Controller p50/p95 194/467 ms in this single local rehearsal, **not model or production latency**. Zero external model requests; no live usage, score, consent evidence or ranking.
- [Rollout](RAILWAY.md#future-4c-rollout-not-performed) requires operator approval, backup, both pending migrations, grants, maintenance compatibility, real HTTPS re-entry and browser acceptance. Validate Groq Free status, privacy settings, remaining limits and input rights before each evaluation. Phase 4D can integrate events and UI without a provider. Phase 5 scoring and public acceptance remain gated.

# Phase 4B.1 · focused local checkpoint, 25 December 2026

**Proceed with isolated Phase 4C engineering, not public release.** Reran the uncommitted 4A/4B baseline (181/181). No paid inference or production access. Prior evidence below is historical.

| Severity | Reproduction and correction |
|---|---|
| High · stale writes | [Two-client tests](../tests/genie-races.test.ts) paused the SDK between observation and POST. All four original race probes failed: 4 became 2, an extra increment produced 3 instead of 2, an old removal deleted a recreated version-1 line, and a removed target remained in the reply. Locked conditional edits now refresh on conflict; added coverage for restaurant changes, intervening writes after constraint persistence and changed unit prices. |
| High · missed restrictions | With omitted proposals, “no peanuts, dairy or soy” retained only peanuts, “not vegetarian” became veg and a budget increase stayed at the old total. [Language regressions](../tests/genie-language.test.ts) cover lists, ambiguity, unlabelled allergy follow-ups, temporary scope, Hinglish and corrections. This is not complete language understanding. |
| Medium · delegated session lifetime | [Logout without worker cleanup](../tests/genie-mcp.test.ts) left a short bearer usable (HTTP 200). [Migration 0004](../migrations/0004_delegated_session.sql) and a live parent-session check now give 401. Spent leases rotate; long-lived credentials stay independent. Local shared-IP traffic passed without limiter changes. |
| Medium · provider readiness | Added stateless encrypted replay, known-usage accounting on malformed calls, bounded preflight reservations and a [gated comparison](GENIE-EVAL.md). Mocked HTTP is not proof of live availability. No model writes, checkout, cross-owner leakage or secrets in tested traces were observed. |

Windows Node 22.17.0, PostgreSQL 18.4: strict typecheck, build, **201/201 tests in 24 files** (24.21 s), **58/58 Genie tests in six files** (subset), 6/6 scripted probes, 15/15 overlapping diagnostic turns, six pinned inputs with existing warnings, zero npm audit vulnerabilities. Outstanding: live model quality, staging HTTPS re-entry, edge throttling, durable multi-process spend and turn coordination, broader language evaluation, and trusted human checkout.

## Phase 4A/4B · local checkpoint, 25 December 2026

**Ready for technical review and an approved model smoke, not release.** Clean starting revision `486ebf8`. Before runtime changes: strict typecheck, all six pinned inputs (existing spice-zero and injection warnings) and 143 tests in 18 files passed. Windows sandbox initdb failed; the unmodified isolated runner passed outside it.

- [Agent walkthrough and provider selection](PHASE4.md) · [Scripted evidence and unrun holdouts](GENIE-EVAL.md). Added session-bound MCP delegation, official SDK at runtime, bounded two-decision shopper, read-only model actions, explicit cart commands, reconciliation, opt-in Responses adapter, metrics and tests. No schema change, commerce rule change, frontend or chat checkout.
- Windows Node 22.17.0: typecheck and compiled build passed. Clean runtime-only npm installation and compiled app import passed. npm audit reported zero vulnerabilities. Final isolated regression: **181 tests / 22 files**, 19.18 seconds reported by Vitest. The 38 new cases include HTTP fixtures and actual MCP tests, not 38 model evaluations. Six scripted development probes passed, not an official 40-intent run.
- An expanded suite reached the real 30/minute route limiter (429); separated auth tests onto the transport fixture instead of raising the limit. The lost-response test drops a committed add, confirms one unit by an independent read and requires UNCERTAIN. Other regressions cover omitted declaration filters, unrelated cart reductions, stale continuations, logout during inference and malicious proposals.
- No live model requests, paid services, fresh hosted CI, Docker execution, Railway operations or changes to production data. Current hosted evidence remains below. Before rollout: authorize and measure model access/spend, review retention and abuse limits, exercise public-origin re-entry from staging, address cross-client write races, and complete [release checks](ACCEPTANCE.md#release-checks-still-open).

## Phase 3.1 · Backend checkpoint

**Closed for backend integration on 25 December 2026.** Reviewed commit `fec288f4a53972c9c9a529d55de9b7ba6d580143` matched local `main` and `origin/main` at the clean start of that documentation review. [Production acceptance](ACCEPTANCE.md) records hosted outcomes and open release checks.

The rest of this checkpoint preserves the **historical local refinement** from `f4ed17e` to `fec288f`. Review with `git diff f4ed17e fec288f`. The results below were not rerun for documentation closure.

## Reproduction

In a clean checkout with Node 22.17–22.x and PostgreSQL tools, follow [local gates](RAILWAY.md#local-release-gate), then `npm run benchmark` and [Inspector CLI setup](MCP.md#local-verification-and-official-inspector). Tests create and remove private SCRAM clusters. Do not point them at a real deployment. Baseline used an ignored prototype of the [SDK benchmark](../scripts/benchmark.ts) before code edits. To compare later, run this benchmark script against an isolated copy of the desired revision via the same benchmark launcher, not against production. Use the same host and inspect run-to-run variation.

- Before: clean migrations, typecheck, build, 121 tests / 16 files, 3 SDK smoke checks, dataset verification and zero npm advisories.
- After: typecheck, build, 143 tests / 18 files on both Windows Node 22.17.0 and 22.24.0. Three smoke checks; clean runtime-only install; official Inspector CLI strict discovery and all eight calls in modern and legacy modes, no diagnostics. PostgreSQL verified-TLS success, untrusted CA and wrong hostname rejection, compiled migrate/seed/cleanup passed. Six pinned files unchanged; 120 restaurants, 3,000 dishes, 9 closed, 430 zero-spice, 40 sample intents. Existing integrity warnings stand. Zero known npm advisories. No fresh browser Inspector test.
- Linux workflow parsed and checked with actionlint 1.7.12. Gitleaks 8.30.1 found no leaks in a local snapshot of the 91 candidate files. The three image tags resolved for linux/amd64; container script syntax checked with Bash. The later hosted workflow, image checks, public ingress and web restart are covered separately in the acceptance record. No paid model comparisons or sustained uptime measurements. No official full brief was located; the local dataset README and public SDK behavior are not a complete evaluator contract.

## Audit decisions

| Finding | Independent evidence and decision |
|---|---|
| F01 | Railway support rules out permanent peer pins; opt in to a reviewed, isolated environment only. See [trust boundary](RAILWAY.md#dashboard-walkthrough). No trust-all proxy setting. |
| F02 | A broader nonveg read failed for a vegetarian; a raised temporary total failed via MCP. Search now intersects and reports retained fields. Tightening remains default; explicit revision/reset changes only named fields, never saved safety or accumulated allergens. |
| F03–05 | Misses and concentration reproduced. Word families, eligibility-first recommendations, visible supporting dish IDs, one-facet alternatives and bounded meals use no model calls. Price, ETA and rating remain explicit sorts. |
| F06 | See timing below. Keep cancellation policy; change the default for future orders only. |
| F07 | Cashew was unsupported. Conservative exclusions cover validated vocabulary, never arbitrary terms. No real-world allergy guarantee. |
| F08 | Original structured internal error literally asked for a retry. Reconcile with cart or receipt state first. No generic idempotency scheme: additive edits still require reconciliation, not blind retry. |
| F09 | One source at 240/minute = 14,400/hour vs 400 removals/hour. New ceiling 24,000/hour (20 × 100 every five minutes, time bounded). Tested 2,101 expired fixtures: zero-budget run did nothing, then 2,000 + 101. Active credentials, ordinary owners and retention rules remain guarded. Not a guarantee against distributed abuse. |
| F10 | No Linux CI in baseline. Added [workflow](../.github/workflows/linux.yml); hosted verification subsequently reported passed. |
| F11 | Both null budget and missing allergens produced HTTP 400. No authoritative evidence to change those inputs. All sample profiles supply allergens; omitted budget supported. Unchanged strict fields and exact single-key token success. |
| F12 | A reduction from three units at ₹343 each to quantity two failed after a ₹300 cap. Reduction now succeeds without authorizing checkout. Removal already worked. Profile invalidation, blocked and successful swaps, injected late constraint failure and rollback tested. |
| F13 | Measured queueing, not demonstrated pool collapse. Retained eight DB connections and existing per-IP rates. Under a deliberate DB lock, 48 token issuances completed after release, eight excess got 503 with Retry-After, subsequent access recovered. No distributed throttling claim. |
| F14 | Existing probes were functional. Revoking DB connections in an isolated fixture produced health 200 / readiness 503; after restoration readiness and the pre-outage token recovered without restarting Node. |
| F15 | Old 97c5604 inventory was stale. Replaced by this review. |
| F16 | Owner replays only returned code/message. Now 409 / MCP error with original order_id; never a second placement. Twenty-four calls across two Node processes produced one order and 23 matching recoveries. Also covered high value, tracking and generic foreign not-found. |
| F17 | Minimum spice missing. Added inclusive floor paired with ceiling, rejecting impossible intervals. |

## Catalogue observations

Exactly 46 base names and 8 cuisines. Six city profiles, nonveg and no excluded allergens: 0/48 city-query cells returned a hit before, 29/48 after. Counts are eligible catalogue **rows**, not distinct recipes, independent user tasks or model success. The other cells lack a matching eligible offering. Direct literal matching remains strict.

| Query | Baseline | Refined |
|---|---:|---:|
| biryanis | 0 | 325 |
| dosas | 0 | 125 |
| gulab jamuns | 0 | 65 |
| idly | 0 | 59 |
| chhole | 0 | 41 |
| pao bhaji | 0 | 56 |
| biryani chicken | 0 | 69 |
| dessert (cuisine) | 0 | 300 |

Nine word-family probes including held-out spellings matched independent expected row sets across all 3,000 dishes. That does not establish precision for arbitrary natural language. In Bengaluru, vegetarian with ₹300 cart cap, top eight went from 2 to 5 restaurants and 6 to 8 distinct base names. No hard two-per-restaurant truncation. Unsupported exclusions still block alternatives. Sample IDs 5, 15 and 29 lack the requested biryani in the saved city; 6 lacks the literal restaurant; 20 and 34 lack that city's Desserts cuisine. These were tool-level feasibility checks, not successful completion of six prompts.

61 of 111 open restaurants have two different vegetarian bases at ≤₹500 before further exclusions. R001 can combine a ₹228 upma with ₹228 lemon rice; ₹455 fails; two upmas fit ₹456 as a single slot. No serving claims. [Meal contract](MCP.md#search-and-revisions).

1,536,000 labelled oracle comparisons = 3,000 rows × 4 diets × 128 masks. **12,800 distinct safety cases** = 25 unique diet/Jain/allergen signatures × 512. Separately checked monotone subset edges and 27,000 quantity/cap boundaries. Unknown terms such as fish or sesame block checkout, including alongside supported aliases.

## Timing and load

2,775 open-restaurant dish ETAs from saved city centres: min/median/p95/max = 15/39/57/68 simulated minutes. Cancellation closes at 20%. At 3, 5, 8 and 10 seconds/minute, minimum/median real windows are respectively 9/23.4, 15/39, 24/62.4 and 30/78 seconds. Default 10 leaves time to read and respond; set explicitly in deployed environments. Median accepted state starts after 39 s and delivery after 390 s. Actual model latency was not measured. Existing stored schedules remain authoritative.

Synthetic localhost SDK, one independent identity per concurrent user, mixed vegetarian/nonveg and alternating general/dosa queries. Fresh single-line orders each iteration. 100/104/128 samples **per operation** at 1/8/32 users. No workflow errors across 332 orders (1,660 measured calls) in either run. Times are p50 / p95 / p99 milliseconds, nearest rank. Bytes are median serialized SDK result (structured + text, not transport framing). Clients and server share Node; RSS includes both and excludes Postgres. Single runs, not capacity or significance claims.

| Users | Operation | Baseline ms | Refined ms | Bytes before → after |
|---:|---|---|---|---|
|1|Search|20.9 / 25.4 / 27.6|17.8 / 22.8 / 24.7|5431 → 5657|
|1|Menu|12.6 / 15.9 / 17.2|12.7 / 17.5 / 23.8|12813 → 12797|
|1|Add|15.3 / 18.4 / 19.2|15.3 / 19.2 / 19.9|1171 → 1171|
|1|Preview|14.2 / 18.7 / 22.7|14.2 / 19.2 / 24.3|1827 → 1827|
|1|Place|16.7 / 20.1 / 25.2|16.3 / 20.1 / 23.5|849 → 843|
|8|Search|101.6 / 123.1 / 124.9|69.8 / 86.6 / 91.9|7035 → 6409|
|8|Menu|72.4 / 112.8 / 115.5|60.8 / 76.8 / 83.9|12717 → 13337|
|8|Add|80 / 95.1 / 97.6|75.2 / 107.6 / 116|1171 → 1177|
|8|Preview|63.6 / 79.7 / 93.3|70.6 / 104.7 / 116.2|1827 → 1833|
|8|Place|76.3 / 169.5 / 174.6|83.8 / 102.5 / 106.1|849 → 843|
|32|Search|367.5 / 494.9 / 511.3|348.9 / 447.3 / 492.8|5437 → 5663|
|32|Menu|336.5 / 440.8 / 467.3|271.1 / 375.4 / 482|12717 → 12797|
|32|Add|246.1 / 272.7 / 279.2|264 / 310 / 316.7|1171 → 1177|
|32|Preview|244.5 / 263.5 / 267.2|273.1 / 320.1 / 344.1|1827 → 1833|
|32|Place|249.1 / 280.2 / 392.9|300.3 / 413.3 / 452.3|849 → 843|

Peak pool sizes 1/8/8, sampled waiters 0/0/24 for both runs. Peak RSS MiB before 221/237/241; after 216/215/268. Baseline city join EXPLAIN ANALYZE: 500 rows, 0.499 ms, indexed city and restaurant lookups. No speculative index. Grouping menus avoids repeating restaurant fields 25 times. Intermediate ungrouped refined search p95 27/119.3/536.6 ms. At 32 clients, checkout p95 **rose** in the grouped run; the ungrouped refined run was 283.2 ms. Different recommended items and synchronized queueing confound attribution. Repeat on target Linux hardware with fixed IDs before tuning pool or claiming general speedup. Retain transactional locks.

A second refined run also completed all 332 workflows with zero errors. Search p95 (1/8/32 users) was 24.8/103.7/376.1 ms, placement p95 19.1/103.2/370.0 ms. At 32 users, menu/add/preview p95 were 370.2/312.5/305.4 ms, peak RSS 267 MiB, eight connections and 24 waiters. The checkout tail remained higher than baseline. Treat it as an open performance risk, not a correctness failure.

## Focused pre-commit verification

- Integration: [Real cart tests](../tests/refinement.test.ts): all five returned pairs under each of four sorts were added as **new selections** and checked against eligible menus, cart and preview. Repeated quantities, stricter persisted caps, known/unsupported exclusions, exact names, inclusive price/ETA/total boundaries, 32-bit overflow, high-value confirmation and a price change before add are covered. Meal quantities now advertise the same integer bounds as cart lines. No evidence of an incompatible returned meal in these cases; this is not an exhaustive enumeration of arbitrary profiles.
- Admission: [Disconnect reproductions](../tests/operations.test.ts): with the first request blocked on a real PostgreSQL lock, a client abort previously let both the 49th issuance and 65th MCP request queue. Waiting for the HTTP adapter alone still failed for MCP. Admission now holds through response close **and** handler completion, including the SDK's outstanding tool work. Overflow returned 503 with Retry-After: 2; connected requests completed after unlock. The 48/64 limits and eight-connection pool did not change. This bounds in-process work, not distributed traffic or cancellation of committed writes.
- Exact restaurant and dish names remained literal. A cuisine normalizing to empty text was incorrectly marked as a restaurant change; alternatives now retain the original mismatch facet. [Two independent credentials](../tests/mcp-adversarial.test.ts) exercised concurrent tightening, named reset, a saved profile change, invalid swap rollback, incremental repair, and refusal of superseded proofs. No checkout bypass observed. Explicit revision remains last-writer-wins for the named temporary fields, not optimistic version control.
- All original 39 paths retained. Two additional changes harden [Git](../.gitignore) and [Docker](../.dockerignore) exclusions after simulated certificate/archive paths escaped the old Git rules and whole source subtrees were allowed into builds. CI checks for tracked ignored files before acquiring inputs. The smoke test checks that the runtime starts with an empty data directory and bounds probe inactivity. No schema migration, credential or catalogue payload belongs to this checkpoint.

### Fixed-dish checkout comparison

Run `npm run benchmark -- --fixed` using the same [launcher](../scripts/test.ts) and [benchmark](../scripts/benchmark.ts) on each revision (copy those two files into a separate baseline checkout; use the same verified inputs and dependency lock). This mode skips unrelated probes. Each run starts a fresh isolated PostgreSQL cluster, 32 independent SDK clients, alternating broad/dosa searches, menu, add, preview and place, ten loops per client. Every receipt must be one D0001 from R001 for INR 343. Windows, Node 22.17.0, sequential ABBA order; the baseline source was extracted with `git archive f4ed17e`. This measures mixed workload latency, not just SQL execution.

| Run | Placements | Place p50 / p95 / p99 ms | Preview p95 ms |
|---|---:|---:|---:|
| Baseline A1 | 320 | 344.8 / 535.9 / 583.5 | 504.5 |
| Refined B1 | 320 | 361.1 / 470.3 / 514.9 | 411.9 |
| Refined B2 | 320 | 340.1 / 430.5 / 457.1 | 398.9 |
| Baseline A2 | 320 | 322.4 / 407.7 / 441.2 | 450.1 |
| Baseline A3 | 320 | 330.9 / 411.4 / 451.0 | 386.8 |
| Final B3 | 320 | 331.6 / 414.3 / 442.1 | 373.9 |
| Final B4 | 320 | 319.2 / 426.9 / 468.6 | 386.7 |
| Baseline A4 | 320 | 293.4 / 372.4 / 416.8 | 363.2 |

Two ABBA blocks; the first preceded the final alternative-label and quantity-schema adjustments. Across 2,560 workflows: zero errors, peak eight connections and 24 waiters in each run. The first block was mixed. The final paired p95 differences were +2.9 ms (+0.7%) and +54.5 ms (+14.6%). Three of four pairs were slower. Treat the checkout tail as an open risk: the original +47.5% jump was not consistently reproduced, but these noisy local measurements cannot rule out a smaller regression. The new receipt lookup is on the consumed-proof path, not fresh placements. Keep all locks and validation. Repeat paired trials on comparable Linux hardware before tuning or making deployment latency claims.

## Review inventory for f4ed17e → fec288f (41 paths: 9 added, 32 modified)

### Added

- [.github/workflows/linux.yml](../.github/workflows/linux.yml)
- [docs/EVALUATION.md](../docs/EVALUATION.md)
- [scripts/benchmark.ts](../scripts/benchmark.ts)
- [scripts/container-smoke.sh](../scripts/container-smoke.sh)
- [scripts/test-peer.ts](../scripts/test-peer.ts)
- [src/domain/meals.ts](../src/domain/meals.ts)
- [src/domain/terms.ts](../src/domain/terms.ts)
- [tests/operations.test.ts](../tests/operations.test.ts)
- [tests/refinement.test.ts](../tests/refinement.test.ts)

### Modified

- [.dockerignore](../.dockerignore)
- [.env.example](../.env.example)
- [.gitignore](../.gitignore)
- [AI_USAGE.md](../AI_USAGE.md)
- [ARCHITECTURE.md](../ARCHITECTURE.md)
- [README.md](../README.md)
- [docs/CHECKPOINT.md](../docs/CHECKPOINT.md)
- [docs/MCP.md](../docs/MCP.md)
- [docs/RAILWAY.md](../docs/RAILWAY.md)
- [package.json](../package.json)
- [railway.cleanup.toml](../railway.cleanup.toml)
- [scripts/test.ts](../scripts/test.ts)
- [src/app.ts](../src/app.ts)
- [src/auth/routes.ts](../src/auth/routes.ts)
- [src/config/env.ts](../src/config/env.ts)
- [src/db/cli.ts](../src/db/cli.ts)
- [src/db/maintenance.ts](../src/db/maintenance.ts)
- [src/domain/cart.ts](../src/domain/cart.ts)
- [src/domain/checkout.ts](../src/domain/checkout.ts)
- [src/domain/context.ts](../src/domain/context.ts)
- [src/domain/errors.ts](../src/domain/errors.ts)
- [src/domain/policy.ts](../src/domain/policy.ts)
- [src/domain/search.ts](../src/domain/search.ts)
- [src/mcp/schemas.ts](../src/mcp/schemas.ts)
- [src/mcp/server.ts](../src/mcp/server.ts)
- [tests/checkout.test.ts](../tests/checkout.test.ts)
- [tests/commerce.test.ts](../tests/commerce.test.ts)
- [tests/evaluation.test.ts](../tests/evaluation.test.ts)
- [tests/mcp-adversarial.test.ts](../tests/mcp-adversarial.test.ts)
- [tests/mcp-proxy.test.ts](../tests/mcp-proxy.test.ts)
- [tests/policy.test.ts](../tests/policy.test.ts)
- [tests/railway.test.ts](../tests/railway.test.ts)
