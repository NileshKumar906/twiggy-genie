# Twiggy Genie

A food-ordering agent that understands requests in English and Hinglish, recommends only dishes that exist in the catalogue, and never places an order without your explicit approval.

**Live: [web-production-e4e22d9d.up.railway.app](https://web-production-e4e22d9d.up.railway.app)** · Orders and deliveries are simulated. Use made-up details only.

| Start here | |
|---|---|
| [Evaluator guide](docs/EVALUATOR.md) | Access to the web app and MCP server |
| [Five-minute demo](docs/DEMO.md) | Conversation, recommendation, approval and tracking |
| [Architecture](ARCHITECTURE.md) | Design and trust boundaries |
| [Production acceptance](docs/ACCEPTANCE.md) | What was checked on the live service, and what is still open |
| [AI use](AI_USAGE.md) | How AI tools were used to build this |

## What it does

- **Conversation.** Asks for food by dish, cuisine, budget, spice or diet, and refines over several turns.
- **Grounded recommendations.** Names, prices, labels and delivery estimates come from the catalogue, not from the model.
- **Hard limits.** Saved diet, allergy exclusions and budget caps are checked again when the bag changes, at review and at placement. An allergy the catalogue cannot check blocks ordering.
- **Explicit approval.** Only the review screen can place an order. Orders above ₹2,000 need a second approval.
- **Recovery.** If the connection drops during placement, the app looks up that exact order instead of ordering again.
- **MCP server.** 13 tools over authenticated Streamable HTTP, with separate accounts for each evaluator.

## How it works

```mermaid
flowchart LR
  User -->|message| Controller
  Controller -->|request text and limits| Model[GPT-OSS 120B on Groq]
  Model -->|proposed search| Controller
  Controller -->|validated tool call| MCP[MCP server]
  Client[External MCP client] --> MCP
  MCP --> Rules[Diet, allergy, budget and price rules]
  Rules --> DB[(PostgreSQL)]
  User -->|approve button| Checkout[Approval controller]
  Checkout --> MCP
```

The model does one job: turn a message into a proposed search or a question. Ordinary code checks the proposal, applies the user's limits, runs the search and ranks the results. The model has no tool that edits the bag, approves, places or cancels an order.

Bag edits such as "add the first one" and "make it two", browsing, checkout and tracking use no AI, so they keep working when the free AI quota runs out.

## Evaluator quick start

**Web app with AI:** sign in with the account supplied privately to evaluators. Anyone can also sign up and use everything except AI chat.

**MCP:** create your own 24-hour token, then connect any Streamable HTTP client to `/mcp`. No sign-up needed.

```bash
BASE=https://web-production-e4e22d9d.up.railway.app
TOKEN=$(curl -s -X POST "$BASE/api/eval/token" -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}' | sed 's/.*"token":"\([^"]*\)".*/\1/')

curl -s "$BASE/mcp" -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' -H 'mcp-protocol-version: 2025-11-25' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"search_restaurants","arguments":{"dish_name":"Mysore Masala Dosa","restaurant_id":"R001"}}}'
```

The [evaluator guide](docs/EVALUATOR.md) has a PowerShell version and the full order flow. [MCP reference](docs/MCP.md) · [HTTP API](docs/API.md)

## Evidence

| Check | Result | What it shows |
|---|---|---|
| Automated tests | 284 of 284, 37 files; also passed in Linux CI | Commerce rules, races, recovery, MCP, chat control, budget amendments and sanitized diagnostics, on real PostgreSQL |
| Official samples, scripted model | 40 of 40 | The controller handles each case when the model's decision is supplied. **Not** model accuracy |
| Official samples, live model | **24 of 40**; 10 of 17 planned orders completed | Real end-to-end behaviour, before the fixes below. No safety violations seen |
| New synthetic requests, live model | 7 of 7; 5 unaided, 2 after the controller corrected the model | The main failure types from that run, after the fixes |
| Production checks | Passed on 27 December 2026 | Full web and MCP ordering on revision `575ac72`; access, tools, catalogue, settings and a live AI conversation again on the current release |

The 16 live failures came from three causes: malformed search arguments, unnecessary questions, and cuisines used as dish names. All three were fixed, but **the 40 samples have not been run again with the live model**. The seven synthetic requests ran on an earlier revision, before a small Hinglish parsing fix and the budget correction below. [Method and full results](docs/PHASE6.md).

**Current release: `2355945`, live since 27 December 2026.** It fixes a budget bug found by testing the live site: after "under ₹350", the follow-up "actually, make it under ₹420" kept the old limit. The fix was then **confirmed on production with the live model**, using the same two messages. That is one conversation, not a rerun of the 40 samples. [What was checked, and what is still open](docs/ACCEPTANCE.md).

## Known limits

- **Free AI capacity.** At most 100 AI requests a day, shared by everyone, and usually two a minute. After that, chat says the limit is reached and browsing still works. There is no paid fallback.
- **Language.** Request parsing is tuned for English and Hinglish. Unusual wording may get an unneeded question or a labelled alternative.
- **Ranking.** A broad request such as "dinner" can rank a dessert first. Naming a dish or cuisine works better.
- **Allergies.** Only the catalogue's seven allergen labels are checked. This is not medical advice and says nothing about ingredients or cross-contact.
- **Hosting.** One server and one database, with no high availability.

## Try Genie locally

Needs Node 22.17 or later in the 22.x line, PostgreSQL 18 tools (`initdb`, `pg_ctl`) on PATH, and the competition dataset. On macOS or Linux use `npm` instead of `npm.cmd`.

```powershell
npm.cmd ci
npm.cmd run data:acquire
npm.cmd run demo
```

Open the printed address, create an account and choose **Browse food**. The demo uses a temporary database and no AI. Press Enter to stop it.

`data:acquire` downloads the [official dataset](https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip) and checks it against [pinned hashes](docs/official-sha256.json). The files stay out of Git; do not redistribute them without permission.

## Verify without a persistent database

Every command creates its own temporary PostgreSQL cluster and removes it afterwards. None of them uses AI.

```powershell
npm.cmd run verify:data
npm.cmd run typecheck
npm.cmd run build
npm.cmd test
npm.cmd run smoke:mcp
npm.cmd run test:browser                          # needs Chrome
npm.cmd run eval:genie -- --scripted-official
```

Persistent setup, operations and earlier results: [development guide](docs/DEVELOPMENT.md). Hosting: [Railway runbook](docs/RAILWAY.md).
