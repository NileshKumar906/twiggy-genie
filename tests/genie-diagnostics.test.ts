import { randomUUID } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { groq } from '../src/genie/groq.ts';
import { failureDiagnostic } from '../src/genie/provider.ts';
import { shop } from './shop.ts';

const send = vi.fn<typeof fetch>();
const { f, a } = shop(groq({
  GENIE_MODE: 'free-only', GENIE_FREE_VERIFIED: 'yes', GENIE_GROQ_API_KEY: 'fixture-secret-only',
}, async () => async () => {}, send));

test('web logs project bounded failure labels, not provider or customer data; never retry or leak to SSE', async () => {
  const log = vi.spyOn(console, 'info').mockImplementation(() => {});
  try {
    send.mockResolvedValueOnce(Response.json({ error: { code: 'tool_use_failed',
      message: 'hidden-body', failed_generation: 'hidden-model-output' } }, { status: 400 }))
      .mockRejectedValueOnce(new Error('hidden-transport'))
      .mockResolvedValueOnce(new Response('hidden-json'))
      .mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: 'tool_calls', message: {
        role: 'assistant', tool_calls: [{ type: 'function', id: 'one', function: {
          name: 'search_restaurants', arguments: '{}' } }] } }], usage: {
        prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } }));
    const body = { message: 'hidden-input show me lunch' };
    const stream = await f.api('/genie/stream', 'POST', body, a.cookie, { 'Idempotency-Key': randomUUID() });
    expect(await stream.text()).not.toMatch(/tool_use_failed|hidden-|"failure"/);
    await a.call('/genie', 'POST', body);
    await a.call('/genie', 'POST', body);
    const success = await a.call('/genie', 'POST', body);
    expect(success.answer.kind).toBe('recommendations');
    expect(send).toHaveBeenCalledTimes(4);
    const rows = log.mock.calls.map(([line]) => JSON.parse(line)).filter(row => row.event === 'genie');
    expect(rows.map(row => [row.code, row.failure])).toEqual([
      ['MODEL_UNAVAILABLE', { stage: 'http', status: 400, category: 'tool_use_failed' }],
      ['MODEL_UNAVAILABLE', { stage: 'transport' }],
      ['MODEL_INVALID', { stage: 'malformed_json', status: 200 }],
      [undefined, undefined],
    ]);
    const serialized = JSON.stringify(log.mock.calls);
    expect(serialized).not.toMatch(/hidden-|fixture-secret-only|12 Test Road|raw_description|cart_revision/);
    for (const value of [a.id, a.cookie, success.answer.options[0].dish.name]) expect(serialized).not.toContain(value);
  } finally {
    log.mockRestore();
  }
});

test('unknown diagnostic strings and invalid status values cannot escape the allowlist', () => {
  const unsafe = { stage: 'hidden', category: 'hidden', finish: 'hidden', fields: ['hidden'], usageAvailable: false };
  expect(failureDiagnostic({ ...unsafe, status: 999 })).toEqual({ stage: 'provider' });
  expect(failureDiagnostic({ ...unsafe, stage: 'http', status: 429.5 })).toEqual({ stage: 'http', category: 'other' });
});
