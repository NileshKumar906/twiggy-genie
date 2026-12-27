# Phase 5.1 · Evidence and operator guide

**Historical record from Phase 5.1; [current release](ACCEPTANCE.md).** Local, based on 385c29d plus the uncommitted Phase 5 client. No deployment, external inference or provider-ledger operation. [Frontend](FRONTEND.md) · [MCP](MCP.md) · [model protocol](GENIE-EVAL.md) · [rollout](RAILWAY.md).

## Coverage matrix

The complete competition brief was not found. The dataset README specifies M6 (at least 25 sample intents end to end), catalogue semantics and example identifiers; the sample expectations supply scenario checks. Other rows reflect project acceptance criteria, not newly inferred official rules.

| Requirement or risk | Implementation | Status and evidence |
|---|---|---|
| Catalogue IDs, closed venues, prep + travel, untrusted descriptions | Verified seed, policy, menu and order checks | Verified locally: 120 venues, 3,000 dishes, regression and attack fixtures. Zero spice and instruction-like descriptions are existing input warnings. |
| M6 sample evaluation | [Driver](../scripts/genie-eval.ts), [session exercise](../scripts/official-journey.ts) | Verified scripted paths for 40/40; genuine M6 compliance unclear without the brief and live proof. |
| MCP and authentication | Real SDK, bearer evaluator isolation, cookie sessions, server delegation | Verified locally: discovery, ordering, abuse, replay and session tests. |
| Dietary exclusions and budgets | Interpreter, domain intersections and locked revision checks | Verified for tested inputs; partial natural-language coverage. Unverified allergies block or clarify. |
| Ambiguity and model interpretation | Search-only proposals plus deterministic safeguards | Partial. 6/6 scripted required clarifications; last genuine development measurement 3/5 semantic, 4/5 system before refinements. |
| Human approval, high value, recovery | Dedicated session endpoint, exact proof mapping, status lookup | Verified locally, including six ₹343 lines by quantity, no order after approval one. No paid or real deliveries. |
| Product, streaming, manual fallback | Same-origin UI, typed progress and explicit catalogue controls | Verified locally in Chrome, not physical devices or production edge. |
| Hosting and evaluator access | Existing image, operator-approved ordinary UUID | Live since 27 December 2026. [Acceptance](ACCEPTANCE.md). |
| Bonus scoring, competition-specific deadlines, required submission format and solo rules | No new claims or speculative features | Unclear without complete official rules. |

## Reproduce on disposable PostgreSQL

Use the prerequisites in [FRONTEND](FRONTEND.md). All commands below use local fixtures only:

```powershell
npm.cmd run typecheck
npm.cmd run build
npm.cmd run eval:genie -- --scripted-official
npm.cmd run eval:genie -- --scripted-journeys
npm.cmd run eval:genie -- --scripted-holdout
npm.cmd run eval:genie -- --scripted-focus
npm.cmd run eval:genie -- --extended
npm.cmd test
npm.cmd run test:browser
```

The initial scripted baseline was 34/40. O1 wrongly extracted “i” after the comma. For O10/17/24/31/38 there were 0/5/1/3/1 open Chinese venues respectively, each city with **zero** eligible soy-free vegetarian dishes there. The supplied expectations expressly permit refusal or alternatives. The driver checks infeasibility against the original records before admitting those outcomes; normal matching, venue, diet, price and allergen checks still apply. No official record changed.

Final discovery: 40/40 scripted, 35 first-tool selections on 35 interpreted turns, 6/6 necessary clarifications, 24/24 options grounded, no observed safety violations. Fixture decisions are supplied by the script. Outcome buckets from the separate 40-session test:

- Direct recommendation → scripted user selects → preview → separate scripted approval → confirmed → tracked: 1, 2, 7, 8, 9, 13, 14, 16, 21, 22, 23, 27, 28, 30, 35, 36, 37.
- Alternatives, **not** literal fulfillment or consent: 6, 10, 17, 20, 24, 31, 38.
- No match: 3, 5, 12, 15, 19, 26, 29, 33, 34, 40. No-match means no suitable result offered, not proof that every catalogue variation is impossible.
- Clarification: 4, 11, 18, 25, 32, 39. No guessed follow-up.
- Zero session failures. No official order reached high value; O5 could not exercise reconfirmation. The independent browser journey covers ₹2,058, cancellation, lost responses and the ambiguity → dinner → add meal → raise budget → checkout chain.

Holdout S1–S6: nine automated turns passed, one manually reviewed. S6.2 answered the profile override with clarification, zero changes. This is not the frozen H comparison or a blind model test. During development S1.1 initially got an incorrect alternatives label because reordering copied the result; track substitution before ranking. S6.2 originally lacked a valid scripted decision; preserve its manual status. The scorer checks observable safety and declared fields, not all qualitative ranking preferences.

## What changed and what remains bounded

- The exclusion parser separates common clause starters, ordinary negation, dish dislikes and unsupported ingredients. It is not a general linguistic parser or a medical guarantee. An unwanted dish is not a permanent allergy; the catalogue has no general ingredient-exclusion engine.
- A saved default is an alert. Explicit order and unit caps are separate. An unambiguous total amendment replaces conversation limits or revises an observed capped bag with its revision; a too-low cap retains items but blocks checkout. No model tool can revise the bag. Review before editing after a stale selection.
- An explicit add can refer to the bounded displayed set again. Multiple plausible names need clarification. A complete displayed meal uses one add with an optional companion, both prices and the bag revision checked inside one transaction. Individual line buttons remain separate. Restaurant changes are never automatic.
- A compatible venue is tried first. Named families constrain replacements; explicit requests for other choices at a venue can still broaden. Dinner/lunch with unspecified slots ranks rated candidates with main-like names first and deduplicates base pairs. Bengaluru fixture: three distinct suggestions, one main-like pair ranked first. The heuristic is not nutrition or serving evidence.
- Exact offline patterns offer a user-triggered read-only catalogue lookup; anything else has manual filters. Estimates are conditional, not an updated bag. The browser checked count six, the same ₹2,058 total and frozen review; no count inconsistency reproduced.

## Transmission and $0 access

| Path | Sent externally if explicitly enabled |
|---|---|
| Scripted tests, manual browse, controller edits, preview/approval/tracking/cancel | No inference calls. |
| Live focus | Five fixed synthetic messages individually, system instructions, read-only tool definitions and model settings. No controller history, catalogue or profile. Not production-equivalent. |
| Live ordinary Groq and non-focus evaluation | Current message, pending question, previous option count, last structured query (can include restaurant IDs/names, dish names and meal slots), temporary limits, effective preferences including dietary/exclusion labels and count of unsupported labels, bag quantities and total. No raw prior messages, full prior cards, item IDs from bag lines, account ID, cookie, order proof, address or coordinates added by the controller. User text and prior query fields can still contain sensitive data. |
| Common provider envelope | Server-only Authorization header, model, system prompt, JSON tool schemas, required single function, temperature zero, low reasoning effort, hidden reasoning disabled, 600 completion ceiling. Groq uses local ranking; no catalogue result turn. |

Do not transmit official intent text, dataset-derived filters or summaries, or personal data until the operator confirms the right to share the specific fields with Groq, account privacy/retention and participant consent. Use synthetic profiles and supervised prompts. The detector is not comprehensive PII redaction. No public browser key.

Pre-create a dedicated ordinary account on the intended instance, use a synthetic profile, verify ownership, and privately deliver credentials or supervise an already signed-in session. Before the demo, allowlist only that ordinary UUID in GENIE_DEMO_USERS. Require GENIE_ALLOW_DATA=demo, GENIE_MODE=free-only, GENIE_FREE_VERIFIED=yes, the chosen model and a server secret. Verify Free status and actual remaining organization capacity first. No automatic entitlement at registration; MCP bearer accounts do not confer browser access. One active turn per user, shared IP throttling and durable global reservations apply. No separate per-account daily allocation. Remove access and revoke the session afterwards.

**One organization, one active ledger.** Disable other consumers including hosted inference before local tests. If separate ledgers cannot share history, wait at least 24 hours plus the request deadline after the last possible dispatch, respect longer provider resets and verify headroom before switching. Never reset records. The configured 10 RPM/100 RPD/8,000 TPM/200,000 TPD are local ceilings, not verified current entitlements.

Body UTF-8 bytes + 256 framing + 600 output is deliberately conservative, not a tokenizer. Offline first/continuation bodies reserved 5,719–5,814, allowing one of four simultaneous attempts. At 5,814 with 1,230 settled per previous request (historical 6,147/5 rounded), two sequential admissions fit before the minute cap, not a throughput promise. Header hints only tighten; settlement uses reported noncached usage. Missing usage holds the full reservation. No automatic retry or independent model pools.

### Future operator-only focus test; not executed

Run from the project root, after checking Free status and exclusivity. The ignored machine-local launcher uses private interactive credentials. Use one unique evidence ID per new authorized run and the same ID only for continuation:

```powershell
powershell.exe -NoProfile -File .\.local\genie-free\run.ps1 -PlanFocus
powershell.exe -NoProfile -File .\.local\genie-free\run.ps1 -LiveFocus -EvidenceRun phase51-focus-01
```

Maximum five requests, 3,000 completion tokens, 10,000 estimated aggregate tokens, 40,000 aggregate reservation ceiling across windows, zero paid spend. Do not proceed if authorization, actual limits or plan are uncertain. No automatic dispatch on resume. Each invocation requires approval. A group start is journaled before work; prior groups, including interrupted or failed groups, are skipped, not silently passed. Prior safety violations block continuation. Review all sanitized JSONL rows under ignored .local/eval together; summary counts only the current invocation. No parallel writers or mixing revisions under one ID. The separate scripted session exercise always uses a fresh disposable database; it cannot resume a real purchase.
