# Phase 5 · Local product walkthrough

## Run without inference

Use Node 22.17+ (22.x), npm, the verified local data files (see [setup](../README.md)), and PostgreSQL binaries including initdb and pg_ctl on PATH. No running database, .env file, provider key, Docker, external service or production credentials required. Use a non-admin account that can create a temporary directory. From the project root:

```powershell
npm.cmd ci
npm.cmd run verify:data
npm.cmd run typecheck
npm.cmd test
npm.cmd run test:browser
npm.cmd run demo
```

The last command builds both targets, starts a temporary loopback-only database, migrates, seeds and prints a local URL. Open that exact URL. Press Enter in the terminal to stop and discard the disposable cluster. The local launcher supplies a fresh test configuration, not the operator's free-evaluation ledger. Never substitute a deployed URL. The demo has **no model**. Natural-language discovery may report AI unavailable. The browser test uses a scripted provider, never shipped in the bundle.

1. Create an ordinary account with a synthetic email and a unique test password (12–128 characters). Choose Bengaluru, a sample address, Vegetarian and a ₹500 budget alert. The alert is not a hard cap. City centres approximate new locations. Changing a profile starts a fresh conversation.
2. Choose Browse food → South Indian, or search for dosa. Try a total cap and extra allergen exclusions. The filters use the same deterministic shopping path; they retain current restrictions. New chat drops conversation-only restrictions, not profile or bag rules. No claim about ingredients or cross-contact. Choose the restaurant name for a menu; selecting there rechecks against the conversation before offering Add.
3. Add an item, type “make it two”, and inspect the authoritative total. Try a two-dish search with an empty bag; choose Add meal for one atomic operation or + to select an individual line. Refresh after a conflicting change. Clear bag also discards temporary bag limits, never saved restrictions.
4. Review the actual destination, lines, warnings, total and deadline. Decline or explicitly approve. Above ₹2,000, review the second notice, tick the total and confirm again. The automated journey uses six ₹343 Mysore Masala Dosas at Chaat Hub 1. All purchases and delivery are simulated.
5. If placement is uncertain, select Check order status, **not another purchase**. The same in-memory reference survives closing/reopening the sheet. Reload, logout or profile remount clears it: inspect Orders before any new attempt; history is not proof of an exact match. Select a specific order to track or request cancellation. Delivery status comes from the server, not a browser timer.

## Integration map

- [Build](../web/build.mjs): esbuild bundles React, selected Lucide icons, a local variable font and CSS, with no env-file import, client secrets, third-party resource calls or source maps. [Artwork](../web/art.tsx) is original category art, not product photography. [Styles](../web/app.css) define the palette, type, spacing, focus, motion and responsive grids. Desktop keeps a side bag; compact screens use a bag summary, stacked cards and native dialogs. Enter sends, Shift+Enter inserts a line, Escape/back closes an unlocked sheet.
- [Account](../web/account.tsx) and [API](../web/api.ts): same-origin ordinary HttpOnly cookie. Restore via auth/me and profile. No bearer persistence or evaluator token flow. The API contract remains authoritative. [Workspace](../web/main.tsx) owns the last 30 displayed turns, draft, active sheet and cart. Refs guard overlapping sends and hold the current continuation, not permanent conversation storage.
- [Discovery](../web/discover.tsx) displays validated suggestions. [Streaming client](../src/genie/browser.ts) makes one authenticated POST with a fresh idempotency key. Actual operation events drive status; final + done are required. Stop aborts the request. An ambiguous interruption invalidates selection and reads “show cart” without replaying the edit. If recovery fails, refresh manually. A pre-admission 429 is not a failed mutation to retry. Only current recommendations are actionable, including deliberate separate adds from a combination. Explicit clear uses the displayed revision on DELETE /api/cart.
- [Order UI](../web/order.tsx) uses /api/genie/orders, never chat, for preview, approval, reconfirmation, decline, exact status, tracking and cancellation. No approval data in the feed, URL or web storage. A timeout is not success. Poll tracking every six seconds for up to 40 ticks per active interval, skipping hidden documents and stopping on error, confirmation, close or terminal state. Refresh is read-only. A cancellation requires selecting an owned order and an explicit confirmation.
- For normal configured development, use **only a deliberately isolated local configuration** per the README. npm run dev builds assets once then watches the server; run npm run build:web after client edits and reload. npm run build emits dist/server.js and dist/web; npm start uses the configured database. The demo is safer for inspection.

## Browser evidence and release gate

[Harness](../scripts/browser-test.ts) uses an installed Chrome (or set CHROME_PATH to a Chromium executable), production assets, real HTTP/SSE, real MCP and disposable PostgreSQL. The app restarts between groups to test cookie restoration with fresh in-process state and stay within per-process turn limits. Automation manipulates only test timestamps/session state and simulates dropped responses. Screenshots in ignored .local/phase5 are local catalogue evidence, not public marketing assets. Axe checks selected WCAG A/AA rules on representative views; not a conformance certification. Repeat on physical devices, Safari/Firefox, keyboard and screen readers, throttled mobile networks, and the actual proxy before release.

For a competition walkthrough, ordinary sign-up enables deterministic shopping. MCP evaluator tokens are separate. If live assistance is separately authorized, an operator must verify Free status, consent, permitted context and ledger headroom, then allowlist **only** the intended ordinary test UUID in GENIE_DEMO_USERS under the existing server-only free/data gates. Use a time-limited supervised demo and remove access afterwards. No public wildcard, credential sharing, shipping keys, paid fallback or live test as part of these commands. See [operator guide](GENIE-EVAL.md) and [rollout](RAILWAY.md).
