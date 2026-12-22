import { expect, test } from 'vitest';
import { connectClient, discover, evaluation, finish, prepare, sdkCall } from '../scripts/mcp-contract.ts';
import { useServer } from './fixture.ts';
import { deploymentContract } from '../scripts/deployment-contract.ts';

const f = useServer(true);
test('deployment acceptance harness reconnects to a restarted app on the same database', async () => {
  await deploymentContract(f.url, async () => {
    await f.restart('3');
    return f.url;
  });
}, 30000);

test.each(['modern', 'legacy'] as const)('official SDK: %s fresh evaluation user, discovery, order and cancellation', async era => {
  const authorization = await evaluation(f.url);
  const { client, transport } = await connectClient(f.url, authorization, era);
  try {
    const { tools } = await client.listTools();
    discover(tools);
    for (const t of tools) {
      expect(t).toMatchObject({ annotations: { openWorldHint: false, readOnlyHint: expect.any(Boolean),
        destructiveHint: expect.any(Boolean), idempotentHint: expect.any(Boolean) },
        inputSchema: { type: 'object', additionalProperties: false }, outputSchema: { type: 'object' } });
      expect(t.inputSchema.properties).not.toHaveProperty('user_id');
      expect(JSON.stringify(t.outputSchema)).not.toContain('"type":[');
    }
    expect(tools.find(t => t.name === 'view_cart')?.annotations?.readOnlyHint).toBe(true);
    expect(tools.find(t => t.name === 'place_order')?.inputSchema.required).toEqual(['confirmation_id']);
    const call = sdkCall(client);
    for (let i = 0; i < 2; i++) expect(await call('view_cart')).toMatchObject({ empty: true, cart_version: 0 });
    const id = await prepare(call);
    const state = async () => (await f.db.$client.query(`SELECT o.id, o.status, c.consumed_at, a.closed_at,
      (SELECT count(*)::int FROM order_items WHERE order_id=o.id) AS lines
      FROM confirmations c JOIN carts a ON a.id=c.cart_id LEFT JOIN orders o ON o.confirmation_id=c.id WHERE c.id=$1`, [id])).rows;
    expect(await state()).toEqual([{ id: null, status: null, consumed_at: null, closed_at: null, lines: 0 }]);
    const orderId = await finish(call, id);
    expect(await state()).toEqual([{ id: orderId, status: 'CANCELLED', consumed_at: expect.any(Date),
      closed_at: expect.any(Date), lines: 1 }]);
    expect(transport.sessionId).toBeUndefined();
  } finally { await client.close(); }
}, 30000);
