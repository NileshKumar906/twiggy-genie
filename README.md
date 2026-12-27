<div align="center">

# Twiggy Genie

### Food ordering through AI. Commerce controlled by code.

An English and Hinglish food-ordering agent with a live web experience, an authenticated remote MCP server, and explicit human approval before checkout.

[**Try the live app**](https://web-production-e4e22d9d.up.railway.app) · [**Evaluator guide**](docs/EVALUATOR.md) · [**Five-minute demo**](docs/DEMO.md) · [**Architecture**](ARCHITECTURE.md)

[![Linux CI](https://github.com/NileshKumar906/twiggy-genie/actions/workflows/linux.yml/badge.svg)](https://github.com/NileshKumar906/twiggy-genie/actions/workflows/linux.yml) ![Regression tests](https://img.shields.io/badge/regression_tests-424%2F424-238636) ![MCP tools](https://img.shields.io/badge/MCP-13_tools-2563eb) ![Inference spend](https://img.shields.io/badge/paid_inference-%E2%82%B90-238636)

India AI Open · Round 2 · AI Engineer (Build) · Solo, AI-assisted project

</div>

---

## Try it in two minutes

**[Open Twiggy Genie](https://web-production-e4e22d9d.up.railway.app)** and sign in with the demo account:

| Demo login | Value |
| :--- | :--- |
| Email | `evaluator@twiggygenie.example` |
| Password | `1234567887654321` |

This is a shared demo account with no special privileges. Orders and deliveries are simulated and no payment is taken. Anyone signed in can see its bag and orders, and Groq processes the chat text, so use made-up details only. Please keep its dietary preferences and empty the bag when you finish.

1. Start a new chat with an empty bag and ask: `Recommend a good vegetarian dinner under ₹350.`
2. Follow up: `Actually, make it under ₹420 and keep it mild.`
3. Choose an eligible recommendation, adjust the quantity, review the total and approve one simulated order.
4. Follow the order in tracking. To test cancellation, cancel straight away: the kitchen usually starts preparing within 40 to 80 seconds.

The second reply should keep the vegetarian and allergy restrictions, raise the total cap to ₹420 and limit spice to 2/5. The dishes themselves can vary.

**If AI is busy or its free quota is used up,** choose **Browse food**: search, bag, checkout and tracking all work without AI. For a private session, create your own account (everything except AI chat) or issue an [MCP token](#evaluate-the-mcp-server-independently).

| Recommendations after a follow-up | Order review above ₹2,000 |
| :---: | :---: |
| [![Three vegetarian dishes under a 420 rupee cap, with diet, budget, spice and allergy limits shown as chips](docs/images/recommendations.png)](docs/images/recommendations.png) | [![Order review showing items, total and the first of two approval steps](docs/images/order-review.png)](docs/images/order-review.png) |
| Live site, real model. The new ₹420 cap applies and the earlier restrictions stay. | Local test run with sample data. The first approval does not place the order. |

## The problem

A food-ordering assistant must do more than generate a convincing reply. A recommendation needs to correspond to a real, available item; a budget must apply to the actual cart; and a misunderstood message must not authorize an order.

Twiggy Genie enforces these rules in code, across 120 restaurants and 3,000 dishes in six cities. It does not rely on asking the model to follow them.

## What makes Genie different

| Capability | Engineering approach |
| :--- | :--- |
| Contextual discovery | English and Hinglish requests, follow-up preferences, grounded alternatives and clarification when necessary. |
| Natural bag edits | "I want the second one", "dusra wala bhi add karo" and "add two of the first and one of the second" are read by code, without an AI request. A question, an unknown word or symbol, or an unclear quantity changes nothing. |
| Reliable shopping | Catalogue-derived prices, dietary labels, availability and estimated delivery times; deterministic ranking and cart edits. |
| Constraint enforcement | Diet, allergy exclusions and stated price caps are checked again when the cart changes, at review and at placement. A saved budget alert is a warning, not a cap. |
| Safe authorization | The model cannot write to the cart or authorize an order. Approval happens on a separate review screen; orders above ₹2,000 need a second one. |
| Transactional recovery | Revision-checked edits, single-use confirmations that expire after five minutes, and exact-order recovery when a checkout response is lost. |
| Real interoperability | Authenticated Streamable HTTP MCP supports independent clients, with isolated evaluator identities and persistent commerce state. |
| Graceful fallback | Manual browsing, cart management, checkout and tracking remain usable without LLM inference. |

## Architecture: the model proposes, code decides

```mermaid
flowchart LR
    U[User] --> W[React web app]
    W --> C[Genie controller]
    C -->|Message and active limits| L[GPT-OSS 120B / Groq]
    L -->|Proposed search or question| C
    C -->|Validated search, explicit edits| M[Authenticated MCP server]
    W -->|Explicit checkout approval| A[Approval controller]
    A --> M
    E[External MCP client] --> M
    M --> P[Deterministic commerce policies]
    P --> D[(PostgreSQL)]
```

- **Interpretation:** the model proposes one search or one question. The controller validates it and resolves context. Dish names, prices and order state always come from the database.
- **Enforcement:** the same rules protect web and MCP orders, whatever the model says. Catalogue text is treated as data, not instructions. An allergy the catalogue cannot check blocks ordering.
- **Authorization:** checkout uses a server-generated confirmation tied to the exact reviewed cart. PostgreSQL transactions, ownership checks and unique constraints guard against competing writes and duplicate orders.
- **Recovery:** if an order is placed but the response is lost, the app looks up that exact order instead of placing another.

**Stack:** TypeScript · Node.js 22 · Express · React · PostgreSQL 18 · Drizzle ORM · Zod · MCP TypeScript SDK · GPT-OSS 120B via Groq · Railway.

[Architecture, data model, trade-offs and trust boundaries →](ARCHITECTURE.md)

## Evaluate the MCP server independently

| Connection | Configuration |
| :--- | :--- |
| Endpoint | `https://web-production-e4e22d9d.up.railway.app/mcp` |
| Transport | Streamable HTTP |
| Authentication | Bearer token on every request |
| Token issuance | `POST /api/eval/token` — isolated identity, valid for 24 hours |

No web login is needed. This PowerShell example issues a token and lists the tools:

```powershell
$base = 'https://web-production-e4e22d9d.up.railway.app'
$body = '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
$token = (Invoke-RestMethod "$base/api/eval/token" -Method Post -ContentType 'application/json' -Body $body).token
$headers = @{
  Authorization = "Bearer $token"
  Accept = 'application/json, text/event-stream'
  'MCP-Protocol-Version' = '2025-11-25'
}
(Invoke-WebRequest "$base/mcp" -UseBasicParsing -Method Post `
  -ContentType 'application/json' -Headers $headers `
  -Body '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}').Content
```

In an SDK or MCP Inspector, choose Streamable HTTP, enter the endpoint and add the header `Authorization: Bearer <token>`. Use one token for a whole journey, because each token is a separate account, and keep it private. The raw example returns a streamed event.

### Core tools

| Discover | Manage cart | Checkout and lifecycle |
| :--- | :--- | :--- |
| `search_restaurants`<br>`get_menu` | `add_to_cart`<br>`view_cart` | `preview_order` · `place_order`<br>`track_order` · `cancel_order` |

Five additional tools: `update_cart_item`, `remove_from_cart`, `swap_cart_item`, `clear_cart`, `update_order_constraints`.

External clients must show the preview and get the user's consent before calling `place_order`. The server enforces the confirmation steps, including the second one above ₹2,000, but cannot see what a client showed its user. After an uncertain placement, check the order; do not retry automatically.

[Complete evaluator walkthrough (PowerShell)](docs/EVALUATOR.md) · [Tool schemas and example calls](docs/MCP.md) · [HTTP API](docs/API.md)

## Evidence

| Verification | Result | Interpretation |
| :--- | :--- | :--- |
| Automated regression suite | **424/424** · 40 files | Commerce rules, concurrency, MCP, approval, ranking and language handling, on real PostgreSQL. |
| Official cases, scripted model | **40/40** | Tests the controller with supplied model decisions. Not model accuracy. |
| Official cases, live model | **24/40** | Before the fixes described below. 35 AI requests, 10 of 17 planned orders tracked, no recorded safety violations. |
| Targeted synthetic cases, live model | **7/7** | After those fixes, before revision `2355945`. Five unaided, two corrected by the controller. Too small to show general accuracy. |
| Unseen shopping phrases, first run | **38/45** | Bag-edit wording set aside before scoring, run once. The previous release scored 15/45. Tests the parser, not the model. |
| All shopping phrases, after refinement | **212/214** | Development result: the vocabulary was widened after the first run. The previous release scored 117/214. |
| Frozen lunch and dinner searches | **69/69** | First suggestion is a main dish, up from 49/69. Six cities, scripted search arguments, part of a 114-case set. |
| Production acceptance | **Passed** | On the current release: access, tools, catalogue and [one live AI conversation](docs/ACCEPTANCE.md#live-ai-check-on-this-release) with bag edits and an order preview. Completed web and MCP orders were checked on an earlier release the same day. |

### A real production failure, reproduced and fixed

Browser testing on the live site found a multi-turn bug: the user raised the budget, but the controller kept the earlier, stricter limit. It was reproduced locally on a real MCP server and database, fixed so that only an explicit change can loosen a limit, covered by regression tests, and then checked by repeating the same conversation on production.

| Production test | Before correction | After correction |
| :--- | :--- | :--- |
| Explicit budget increase ₹350 → ₹420 | Old ₹350 cap retained | ₹420 cap applied |
| ₹368 cart, under revised cap | Rejected | Accepted |
| ₹460 cart, over revised cap | Not reached; ₹368 was already refused | Rejected |
| Vegetarian and allergy constraints | Retained | Retained |

That run used two AI requests, answered in 3.3 and 1.5 seconds, with no retries and no order placed. Two timings are not a latency benchmark.

### What the evidence does not show

Only the two rows marked "live model" and the production checks involved real AI requests. The shopping phrases were written by the AI tools that built the parser, and the ranking score uses a coarse list of main dishes. Neither measures how well the live model understands people.

The 16 live failures came from malformed search arguments, unnecessary questions and cuisines used as dish names. All three causes were fixed, but **the 40 official cases have not been rerun with the live model since**. They contain only 13 distinct requests and were used during development, so they are not a blind benchmark.

Live revision: `65e124dd8d87144bf7b97f5107496230acd0604b` · deployed 27 December 2026. Later documentation-only commits do not change the running application. Natural bag edits and lunch and dinner ranking are new in this revision. In one live conversation, "I want the second one" added the right dish and a question about removing it changed nothing. The follow-up lost the dinner preference, and "make it one" asked which item instead of changing the quantity.

[Evaluation methodology and historical results](docs/PHASE6.md) · [Production acceptance and remaining gaps](docs/ACCEPTANCE.md) · [CI runs](https://github.com/NileshKumar906/twiggy-genie/actions)

## Run locally

Prerequisites: Node.js 22.17+ within the 22.x line, PostgreSQL 18 tools (`initdb`, `pg_ctl`) on PATH, and the official dataset. The local demo needs no API key.

```powershell
git clone https://github.com/NileshKumar906/twiggy-genie.git
cd twiggy-genie
npm.cmd ci
npm.cmd run data:acquire
npm.cmd run demo
```

On Linux/macOS, replace `npm.cmd` with `npm`. Open the address it prints, create a test account and choose **Browse food**. The demo uses a temporary database and no AI. Press Enter to stop it.

`data:acquire` downloads the [organizer-provided dataset](https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip) and checks it against [pinned hashes](docs/official-sha256.json). The dataset itself stays out of Git. For persistent configuration, copy [`.env.example`](.env.example) to `.env` and follow the [development guide](docs/DEVELOPMENT.md); never commit real environment values.

### Reproduce the checks

```powershell
npm.cmd run verify:data
npm.cmd run typecheck
npm.cmd run build
npm.cmd test
npm.cmd run smoke:mcp
npm.cmd run test:browser
npm.cmd run eval:genie -- --scripted-official
```

The database-backed tests use isolated temporary PostgreSQL clusters. Browser tests require Chrome. None of these commands uses AI.

## Project map

| Path | Responsibility |
| :--- | :--- |
| `src/genie/` | Intent interpretation, context, bounded model proposals and shopping controller |
| `src/domain/` | Commerce policies, cart, checkout, ETA and order lifecycle |
| `src/mcp/` | MCP transport, tool registration and schemas |
| `src/auth/` | Authentication and user identity |
| `web/` | Responsive React user experience |
| `migrations/` | Versioned PostgreSQL schema |
| `tests/`, `scripts/` | Regression tests, evaluation and verification tooling |

## Limitations and next steps

- **AI capacity:** at most 100 requests in any 24 hours, shared by everyone, and usually two a minute. There is no paid fallback. The public demo account also shares one bag and one set of preferences.
- **Conversation:** unusual wording can still trigger an unneeded question. Genie cannot answer questions about the dishes on screen, such as "which is least spicy?", and adds at most two dishes per message.
- **Recommendation quality:** main dishes are favoured only when the message mentions lunch or dinner. A follow-up such as "make it mild" can bring snacks back.
- **Allergy coverage:** only the catalogue's seven allergen labels are checked. Ingredients and cross-contact are not verified, and nothing here is medical advice.
- **Delivery:** estimates combine preparation and travel time, and may use the city centre as the destination. Order progress is sped up: one simulated minute takes ten seconds.
- **Operations:** one web server and one database, with no high availability, external monitoring or load test.
- **Visual polish:** dropdown arrows are slightly misaligned in some views.

**Next:** a larger blind evaluation with the live model, separate AI sessions for each evaluator, questions about displayed dishes and address-level delivery estimates.

## Documentation and AI disclosure

| Document | Purpose |
| :--- | :--- |
| [ARCHITECTURE.md](ARCHITECTURE.md) | System design, data model, trade-offs and security boundaries |
| [AI_USAGE.md](AI_USAGE.md) | How AI-assisted development and runtime inference were used |
| [Evaluator guide](docs/EVALUATOR.md) | Browser and external MCP onboarding |
| [Demo guide](docs/DEMO.md) | Guided walkthrough and fallback behaviour |
| [Acceptance record](docs/ACCEPTANCE.md) | Production release evidence |
| [Evaluation report](docs/PHASE6.md) | Methodology, failures and measured results |
| [Development guide](docs/DEVELOPMENT.md) | Setup, reproducibility and operations |
| [Railway runbook](docs/RAILWAY.md) | Hosting and deployment |

Developed as a solo, AI-assisted competition project by **Nilesh Kumar Raj**. Codex and Claude Code contributed most of the implementation, tests and documentation; the developer directed requirements, selected designs, reviewed the work and authorized production operations. See the detailed [AI usage log](AI_USAGE.md).

---

**Twiggy Genie — making AI-assisted commerce dependable, even when the model is imperfect.**
