# AI-assisted work

**In the product:** GPT-OSS 120B on Groq's free plan interprets chat messages. It does not price, rank, approve or place anything.

**In development:** one person built this project with two AI coding tools, OpenAI Codex and Claude Code. They wrote most of the code, tests and documentation. The operator set the requirements, chose between options, approved each production step and entered every credential.

The sections below were written at the end of each phase, so statements such as "not deployed" describe that point in time.

## Conversational shopping and ranking · 27 December 2026

- **Claude Code** replaced the fixed bag-edit phrases with a closed-vocabulary parser, wrote its phrase sets and tests, and merged both changes.
- **Codex** implemented meal-aware ranking in a separate worktree, with its own frozen cases and independent bag-edit probes.
- Phrase cases were written by Claude Code, some from themes the operator supplied. They measure code with a scripted model, not live understanding.
- **Codex** then reviewed the merged candidate and found that some questions, unreadable text and unclear quantities still changed the bag. Claude Code reproduced each with a failing test first and corrected them before release. No live AI requests were used.

## Release · 27 December 2026

- **Codex** prepared the release build, CI fixes and encrypted database backup.
- **Claude Code** verified the restore, wrote and rehearsed the migration, deployment and AI-activation scripts, ran them after the operator approved each stage, ran the [production acceptance checks](docs/ACCEPTANCE.md) and rewrote the README and guides.

## Phase 6 · live evaluation and fixes

- **Codex** built the live evaluation harness. The operator ran it with their own key.
- **Claude Code** reviewed the project independently, traced the live failures to their causes, and implemented the search grounding, argument repair, clarification and scoring changes. [Results, including failures](docs/PHASE6.md).

## Phase 5.1

Codex checked the supplied reviewer claims against the local catalogue, implemented and exercised bounded interpretation, meal transactions, UI and evaluation refinements. [Results and limitations](docs/PHASE5-1.md). Scripted decisions and simulated human checkout events, no external inference.

## Phase 5 · local frontend

Codex implemented the React/TypeScript client, original SVG category art, responsive CSS and local build, reviewed real Chrome screenshots, and added disposable browser journeys with scripted provider decisions, HTTP fault injection, axe checks and actual authenticated MCP commerce. It connected revision-guarded clear and retained selectable meal lines after explicit adds. These are product integration checks, not evidence of improved model intelligence. No live inference, paid services, deployment, production writes or official dataset edits.

## Phase 0

Codex inspected the repository and official dataset; checked SDK documentation, registry metadata and installed exports; implemented TypeScript setup, a temporary bearer-protected Express/MCP spike, offline dataset verification, tests and documentation. Live SDK, Inspector CLI and web checks ran. A raw legacy test was corrected to read actual SSE rather than assuming JSON. The initial shared token is no longer accepted.

## Phase 1

Codex re-read Phase 0 and reran its tests, checked installed PostgreSQL, Drizzle/pg and Argon2 compatibility, implemented the relational schema, generated and inspected migration SQL, added transactional seeding, account/session/profile/evaluation/MCP authentication, pure policies, an allowlisted projection and tests. No official input was edited. Intents were not used to special-case application behavior.

Tests used a separate real PostgreSQL cluster, not the existing service. Windows sandbox restrictions prevented initdb, so tests ran outside the sandbox. A server startup hang traced to inherited process pipes; pg_ctl now redirects startup output. A scoped dev-only dependency override resolved the npm audit advisory. The [README](README.md) records verification and boundaries.

Inspector CLI calls passed with Phase 1 tokens. One extra SDK call after two synchronous Inspector subprocesses failed negotiation in a one-off probe. The probe was switched to nonblocking subprocesses; two reruns passed, including one without intermediate readiness checks. The precise cause was not established. Automated SDK regression tests passed independently. No Phase 1 browser Inspector, production proxy or remote evaluator claim.

Phase 1 ended without paid provisioning, public deployment, push, commit or human review. The developer remains responsible for understanding and reviewing every submitted change.

## Independent review and Stage A

Claude Code independently audited Phase 1, added ownership and checkout constraints, corrected omitted temporary restrictions, improved configuration errors, logging and MCP error handling, and added tests. Its lowercase order enum omitted ACCEPTED. Codex retained the security work, replaced optional wrapping with central guarded registration, separated inferred restrictions, pinned acquisition and verification, and corrected the enum via additive migration 0002 with clean and populated-upgrade tests. Prior persistent migration history was unknown; no private credentials were inspected. Baseline: 51 tests. Stage A: 52 tests, both SDK smoke cases, typecheck, build, data integrity and npm audit passed before starting commerce.

## Phase 2

Codex designed and implemented the REST/domain services, database migration, simulation, bounded cleanup, proxy hardening, tests and documentation. Tests use throwaway PostgreSQL databases, not a production instance. The first REST run caught a mistaken assumption about raw timestamp decoding; database time now uses explicit epoch milliseconds. A test expecting all 25 dishes at R001 to exceed spice zero was corrected to the observed 24. Tests changed only isolated database copies to exercise exact price thresholds, time boundaries and rollback, never the official files. The official ZIP matched the original pins. The review inventory compares against a local pre-correction archive, not invented Git history.

No competition score, end-to-end human consent, production deployment, new Inspector UI verification, LLM integration, eight-tool adapter, push, commit or independent human sign-off is claimed. See [verification](docs/DEVELOPMENT.md#earlier-evidence-and-dependencies) for measured results and scope.

## Phase 3

The user reported committing and pushing the reviewed Phase 2 checkpoint. Codex verified clean main, HEAD and local origin/main at 97c5604, and reran the 90-test baseline before editing. Codex inspected the installed SDK declarations and official MCP documentation, implemented the typed adapter and five focused edits, and extended shared services for dish-only selection, exact dish searches, cumulative limit validation and receipt lines. No new runtime dependency, migration or alternate checkout was introduced.

Codex wrote a deterministic public-client harness, isolated database checks, adversarial tests, a local forwarding simulation and the Inspector runner. Initial integration corrections included handling Inspector’s JSON result envelope, distinguishing unknown tool protocol errors from malformed argument tool errors, and resolving Inspector Web nullable-string portability warnings. The web UI required a fixed local port, not CLIENT_PORT=0. Final SDK and Inspector CLI tests used real authenticated simulated orders in both protocol eras. The separately installed Inspector used Node 22.24.0. The [development guide](docs/DEVELOPMENT.md#earlier-evidence-and-dependencies) records scope and results.

The tests cover known and synthetic injected descriptions, not every prompt injection. Programmed test approval is not evidence of human consent. No agent inference, official intent evaluation, hidden evaluator result, hosted client compatibility, external deployment or new Git commit/push is claimed.

## Phase 3.1 refinement

The user supplied an independent Claude audit, not execution evidence. Codex inspected f4ed17e, ran its 121-test baseline and reproduced failures with a temporary SDK harness before editing source. Codex implemented the [refinement](docs/CHECKPOINT.md), measured the same workload with isolated PostgreSQL, reviewed Railway support guidance and prepared Linux CI and a [model-neutral evaluation protocol](docs/EVALUATION.md). Checks included a database outage, two OS processes, authoritative order replay and a labelled-policy oracle. The focused verification reproduced premature admission release and a mislabeled alternative, added real recommendation-to-cart and two-client checks, hardened exclusions and compared fixed-dish checkout tails. That local refinement did not include external model trials, hosted CI, public Railway verification, human-consent proof or a ranking claim. Catalogue labels are not health guarantees. Full competition brief not found in the repository.

## Railway preparation after Phase 3

Codex checked the clean b7d1e71 checkout and official Railway documentation, verified the six original dataset hashes, and prepared the [release runbook](docs/RAILWAY.md), container and service settings, restricted job grants, verified private database TLS, probe-only edge observation and public verification harness. The harness reuses the SDK and official Inspector CLI for disposable simulated purchases. Local testing caught an overly strict certificate line-wrap comparison and a startup configuration error regression; both were corrected. No paid resources, hosted endpoint, live forwarding-header results, Phase 4 work, automatic commit or push are implied.

## Phase 3.1 production closure · 25 December 2026

The operator supplied Railway deployment, TLS, SQL, ingress, authenticated restart and Inspector results, plus historical CI and image outcomes. Codex compared these with the reviewed source, tests and verification scripts, corrected the documentation, recorded [acceptance and gaps](docs/ACCEPTANCE.md) and drafted the [Genie implementation sequence](docs/PHASE4.md). The temporary independent runner tested ingress, not authenticated commerce. This review did not independently operate Railway, repeat live orders, change runtime behavior, implement Genie or evaluate a model.

## Phase 4A/4B · local development

Codex reviewed the supplied task, repository, official dataset documentation and sample intents. The full competition brief was not found. Codex consulted official OpenAI model cards, quickstart, function-calling and Responses contracts without inference, implemented the [controller, adapter and MCP integration](docs/PHASE4.md), and wrote the tests, scripted probes, additional unrun cases and documentation. Development fixtures deliberately prescribe model proposals. They exercise orchestration, **not** independent intent recognition, language fluency or model safety.

The [checkpoint](docs/CHECKPOINT.md) records the clean baseline, sandbox issue, rate-limit regression and final verification. No live inference, official agent score, paid authorization, production change, independent audit or human consent evidence. The operator should review code, data minimization and [evaluation gates](docs/GENIE-EVAL.md) before enabling billable access.

## Phase 4B.1 · focused local audit

Codex reproduced stale edits with two authenticated clients and a delegated bearer surviving logout without worker cleanup. It added guarded transactions, session binding, bounded conversational commands and constraint checks, provider fixtures, spending reservations and the [comparison driver](scripts/genie-eval.ts). Official OpenAI documentation was checked for Responses, reasoning replay and candidate rates. All inference was scripted or mocked. No live comparison, deployment or holdout scoring.

## Phase 4C · local engineering

Codex reviewed the supplied instructions, repository, official inputs and Groq's public model, local tool, rate-limit, API, error and privacy documentation. It implemented the free-only adapter, PostgreSQL accounting, evaluation gates, deterministic catalogue path and human-event order controller. It added disposable PostgreSQL/SDK integration tests, simulated transport losses and mocked provider fixtures. No live inference, private key, billing operation, official content upload, deployment, production database change or model ranking. Scripted proposals are supplied answers. Programmatic approval tests verify enforcement, not human behavior. Review the [walkthrough](docs/PHASE4.md), [evidence](docs/CHECKPOINT.md) and [operator gates](docs/GENIE-EVAL.md) before enabling anything.
