# Evaluator guide

**Live service:** https://web-production-e4e22d9d.up.railway.app

Everything is simulated: no payment, no real delivery. Please use made-up names and addresses, and don't enter real health or personal information. Chat messages are sent to Groq, which runs the AI model.

## Web app

| Demo login | Value |
|---|---|
| Email | `evaluator@twiggygenie.example` |
| Password | `1234567887654321` |

This public demo account is the only one with AI chat. You can also choose **Create account** on the site for a private session; everything except AI chat works there.

1. Sign in with the demo account and choose **New chat**.
2. Type `Recommend a good vegetarian dinner under ₹350.`, then `Actually, make it under ₹420 and keep it mild.` Hinglish works too, for example `Kuch South Indian suggest karo, mirch kam ho please.`
3. Add a dish with its **+** button or by typing `Add the first one`.
4. Choose **Review order**, check the details, then **Approve**. Above ₹2,000 you confirm twice.
5. Follow the order in the same window or under **Orders**. You can cancel until the kitchen starts preparing it, usually 40 to 80 seconds after placement.

Each reply is labelled. **Genie · AI interpretation** used the model; **Shopping controls · No AI** and **Catalogue · No AI** did not.

**Please note**

- **Pace:** about two AI messages a minute, and 100 a day across all evaluators.
- **"AI limit reached":** wait a minute. If it continues, the daily limit is used up; **Browse food** still works.
- **"Busy":** someone else is using the same account. Try again in a few seconds.
- **The account is shared.** Everyone signed in sees the same bag, preferences and past orders. Please keep the preferences (vegetarian; dairy, shellfish and tree nuts excluded) and empty the bag when you finish. Use your own account, or MCP, for an isolated test.

The [demo script](DEMO.md) is a guided five-minute route.

## MCP server

**Endpoint:** `https://web-production-e4e22d9d.up.railway.app/mcp` (Streamable HTTP, bearer token)

Each token creates a separate account and lasts 24 hours. Treat it like a password.

```powershell
$base = 'https://web-production-e4e22d9d.up.railway.app'
$body = '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
$token = (Invoke-RestMethod "$base/api/eval/token" -Method Post -ContentType 'application/json' -Body $body).token
$headers = @{ Authorization = "Bearer $token"; Accept = 'application/json, text/event-stream'; 'MCP-Protocol-Version' = '2025-11-25' }
function Invoke-GenieTool($Name, $Arguments = @{}) {
  $call = @{ jsonrpc = '2.0'; id = 1; method = 'tools/call'; params = @{ name = $Name; arguments = $Arguments } } | ConvertTo-Json -Depth 8
  (Invoke-WebRequest "$base/mcp" -UseBasicParsing -Method Post -ContentType 'application/json' -Headers $headers -Body $call).Content
}
Invoke-GenieTool 'search_restaurants' @{ dish_name = 'Mysore Masala Dosa'; restaurant_id = 'R001' }
Invoke-GenieTool 'add_to_cart' @{ dish_id = 'D0001'; quantity = 1 }
Invoke-GenieTool 'preview_order'
```

`preview_order` returns a `confirmation_id`. Show the summary to the person ordering and continue only if they agree:

```powershell
Invoke-GenieTool 'place_order' @{ confirmation_id = '<confirmation_id>' }
Invoke-GenieTool 'track_order'
Invoke-GenieTool 'cancel_order' @{ order_id = '<order_id>' }
```

To use a graphical client such as MCP Inspector, choose Streamable HTTP, enter the endpoint, and add the header `Authorization: Bearer <token>`. You should see 13 tools. [Full reference](MCP.md)

**Worth trying**

- Add a dish that conflicts with the token's diet or allergens. It is refused.
- Order more than ₹2,000. The first `place_order` returns a challenge, not an order.
- Repeat `place_order` with a used `confirmation_id`. It returns `CONFIRMATION_USED` with the original order.
- Track an order from another token. It returns `NOT_FOUND`.
