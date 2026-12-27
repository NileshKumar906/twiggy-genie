# Five-minute production demo

Uses the [demo account](EVALUATOR.md#web-app) on the [live site](https://web-production-e4e22d9d.up.railway.app). **Two AI messages in total.**

**Before you start:** the profile is Bengaluru, vegetarian, with dairy, shellfish and tree nuts excluded; the bag is empty; nobody else is using the account; no AI message was sent in the last minute. Check `/readyz` shows 200.

| # | Do this | What to point out | AI |
|---|---|---|---|
| 1 | Type `Kuch South Indian suggest karo, mirch kam ho please.` | Hinglish became a cuisine and a spice limit, both listed in the reply. "Vegetarian" came from the saved profile, not the message. Prices and times come from the catalogue. | 1 |
| 2 | Type `Actually under 420 is fine.` | It remembers the cuisine and spice limit and adds a budget cap. | 1 |
| 3 | Type `Add the first one` | The reply says **No AI**. The model cannot change the bag. | 0 |
| 4 | Type `Make it two` | If two would cost more than ₹420, the edit is **refused** and the bag stays the same. If it fits, continue. | 0 |
| 5 | Choose **Review order** | Exact items, address, total and limits. Nothing is ordered yet. | 0 |
| 6 | Choose **Approve** | Only this button places the order. It belongs to this exact review and works once. | 0 |
| 7 | Watch the order, then choose **Refresh status** | The order moves to Accepted within about a minute. One simulated minute takes ten seconds. | 0 |
| 8 | Optional: **Cancel order** | Allowed only before preparation starts, usually 40 to 80 seconds after placement. To show it, cancel before step 7. | 0 |

**High-value approval, if there's time.** Start a new chat, choose **Browse food**, add a dish and use **+** in the bag until the total passes ₹2,000. The first approval places nothing; the second one, with its tick box, places the order.

## If something goes wrong

- **AI limit reached:** wait 60 seconds and retry once, or show the same journey with **Browse food**. This is the designed behaviour, so explain it.
- **Different dishes appear:** expected. The model's search can vary; the limits still apply.
- **Connection drops while approving:** choose **Check order status**. Don't approve a new order.

## Likely questions

- **What does the model actually do?** It turns a message into one proposed search or question. Code does the rest.
- **How do you know it isn't inventing dishes?** Results come from the database through MCP. The model never writes a dish name or price into a reply.
- **How accurate is it?** 24 of 40 official samples in the last full live run. Three causes were found and fixed; the full set has not been re-run live since. The scripted 40 of 40 tests the controller, not the model.
- **Why let code override the model?** A wrong guess should cost relevance, never safety. Corrections are counted separately and never reported as model accuracy.

Rehearsed in Chrome on 27 December 2026 against the released build with a **simulated** AI reply. Steps 1 and 2 used phrasings that also succeeded with the live model in an earlier local evaluation. A similar two-message conversation, with bag edits, [passed on production with the live model](ACCEPTANCE.md#live-ai-check-of-the-budget-correction). This exact sequence has not been run there.
