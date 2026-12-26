import { expect, test, vi } from 'vitest';
import { groq } from '../src/genie/groq.ts';
import { ledger } from '../src/genie/quota.ts';
import { shop } from './shop.ts';

const send = vi.fn<typeof fetch>();
const requests: number[] = [];
const provider = groq({ GENIE_MODE: 'free-only', GENIE_FREE_VERIFIED: 'yes', GENIE_GROQ_API_KEY: 'fixture-key-only' },
  async (model, tokens) => {
    requests.push(tokens);
    return ledger(f.db)(model, tokens);
  }, send);
const { f, a } = shop(provider, () => {});
const search = (args: object) => Response.json({ choices: [{ finish_reason: 'tool_calls', message: {
  role: 'assistant', reasoning: 'private', tool_calls: [{ id: 'call_1', type: 'function',
    function: { name: 'search_restaurants', arguments: JSON.stringify(args) } }],
} }], usage: { prompt_tokens: 1200, completion_tokens: 100, total_tokens: 1300 } });

test('real prompt and follow-up fit free reservations; rank locally and do not transmit private data', async () => {
  send.mockResolvedValueOnce(search({ cuisine: 'South Indian' })).mockResolvedValueOnce(search({ sort: 'eta', cuisine: 'South Indian' }));
  const first = await a.call('/genie', 'POST', { message: 'South Indian kam teekha under 300' });
  expect(first.assistance, JSON.stringify([first.answer, requests])).toBe('model');
  expect(first.answer.options).toHaveLength(3);
  const next = await a.call('/genie', 'POST', { message: 'fastest please', continuation: first.continuation });
  expect(next.assistance, JSON.stringify([next.answer, requests])).toBe('model');
  expect(next.answer.constraints).toMatchObject({ max_total: 300, max_spice: 2 });
  expect(send).toHaveBeenCalledTimes(2);
  for (const [, init] of send.mock.calls) {
    expect(String(init?.body)).not.toMatch(/fixture-key-only|12 Test Road|confirmation_id|raw_description|cart_revision/);
    expect(String(init?.body)).not.toContain(a.id);
  }
  expect(JSON.stringify(next)).not.toContain('private');
});

test('429 is labelled; fallback preserves declared exclusions, deterministic shopping and checkout stay available', async () => {
  await f.db.$client.query('DELETE FROM groq_reservations');
  send.mockClear().mockResolvedValueOnce(new Response('sensitive', { status: 429, headers: { 'retry-after': '30' } }));
  const failed = await a.call('/genie', 'POST', { message: 'lunch without peanuts' });
  expect(failed.assistance).toBe('quota_exhausted');
  const retry = await a.call('/genie', 'POST', { message: 'more options', continuation: failed.continuation });
  expect(retry.assistance).toBe('quota_exhausted');
  const result = await a.call('/genie', 'POST', { continuation: retry.continuation, browse: { restaurant_id: 'R001' } });
  expect(result.answer.constraints.allergens).toContain('peanut');
  const edited = await a.call('/genie', 'POST', { continuation: result.continuation, message: 'add the second displayed dish' });
  expect(edited.cart.items[0].dish_id).toBe(result.answer.options[1].dish.dish_id);
  const pending = await a.call('/genie/orders', 'POST', { action: 'preview' });
  const placed = await a.call('/genie/orders', 'POST', { action: 'approve', reference: pending.reference });
  expect(placed.state).toBe('confirmed');
  expect(send).toHaveBeenCalledTimes(1);
});
