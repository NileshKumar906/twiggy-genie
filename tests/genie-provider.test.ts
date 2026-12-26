import { expect, test } from 'vitest';
import { configuredProvider, estimateUsd, type ModelRequest } from '../src/genie/provider.ts';

const env = { GENIE_MODE: 'openai', GENIE_MODEL: 'gpt-5.4-mini-2026-03-17', GENIE_OPENAI_API_KEY: 'test-only', GENIE_BUDGET_USD: '1' };
const request: ModelRequest = { instructions: 'trusted', context: 'data', steps: [],
  tools: [{ name: 'search_restaurants', description: 'search', parameters: { type: 'object' } }],
  signal: new AbortController().signal };
const fn = { type: 'function_call', status: 'completed', name: 'search_restaurants', call_id: 'call_A',
  arguments: '{"dish_name":"dosa"}' };
const fixture = { status: 'completed', output: [fn],
  usage: { input_tokens: 100, output_tokens: 20, input_tokens_details: { cached_tokens: 10 } } };

test('Responses HTTP contract, isolated key, manual function result linkage and token rates', async () => {
  const bodies: Record<string, unknown>[] = [];
  const provider = configuredProvider(env, async (url, init) => {
    expect(url).toBe('https://api.openai.com/v1/responses');
    expect(init?.redirect).toBe('error');
    expect(init?.signal).toBe(request.signal);
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer test-only');
    expect(init?.body).not.toContain('test-only');
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json(fixture);
  })!;
  const { call, usage } = await provider.complete(request);
  expect(call).toEqual({ name: fn.name, id: 'call_A', args: { dish_name: 'dosa' } });
  expect(estimateUsd(provider.model, usage)).toBeCloseTo(0.00015825, 9);
  expect(estimateUsd('unknown', usage)).toBeNull();
  await provider.complete({ ...request, steps: [{ call: call!, result: '[]' }] });
  expect(bodies[1]).toMatchObject({ model: env.GENIE_MODEL, store: false, tool_choice: 'required',
    parallel_tool_calls: false, input: [{ role: 'user' }, { type: 'function_call', call_id: 'call_A' },
      { type: 'function_call_output', call_id: 'call_A', output: '[]' }] });
});
test('ambient credentials do not enable paid calls', () => {
  expect(configuredProvider({ OPENAI_API_KEY: 'unused' })).toBeUndefined();
  expect(configuredProvider({ ...env, GENIE_MODE: 'free-only' })).toBeUndefined();
  expect(configuredProvider({ ...env, GENIE_MODE: '' })).toBeUndefined();
  expect(() => configuredProvider({ ...env, GENIE_MODEL: 'unknown' })).toThrow('GENIE_MODEL');
});
test.each([[], [fn, fn], [{ ...fn, arguments: '{' }], [{ ...fn, arguments: '[]' }],
  [{ type: 'message', content: 'I placed it' }]])('reject malformed output %#', async (...output) => {
  const provider = configuredProvider(env, async () => Response.json({ ...fixture, output }))!;
  await expect(provider.complete(request)).rejects.toThrow('MODEL_INVALID');
});
test('provider errors and aborts do not disclose response bodies', async () => {
  const provider = configuredProvider(env, async () => new Response('private', { status: 429 }))!;
  await expect(provider.complete(request)).rejects.toThrow('MODEL_RATE_LIMIT');
  await expect(provider.complete({ ...request, signal: AbortSignal.abort() })).rejects.toThrow('MODEL_TIMEOUT');
});

test('encrypted reasoning is carried only into the correlated request, never a proposal or unrelated turn', async () => {
  const item = { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'opaque' };
  const steps: ModelRequest['steps'] = [];
  const inputs: unknown[][] = [];
  const provider = configuredProvider(env, async (_, init) => {
    inputs.push(JSON.parse(String(init?.body)).input);
    return Response.json({ ...fixture, output: [item, fn] });
  })!;
  const first = await provider.complete({ ...request, steps });
  expect(JSON.stringify(first)).not.toContain('opaque');
  steps.push({ call: first.call!, result: 'options' });
  await provider.complete({ ...request, steps });
  expect(inputs[1]).toMatchObject([{ role: 'user' }, item, { call_id: fn.call_id },
    { type: 'function_call_output', call_id: fn.call_id }]);
  await provider.complete({ ...request, steps: [] });
  expect(JSON.stringify(inputs[2])).not.toContain('opaque');
  steps[0]!.call.id = 'wrong_id';
  await expect(provider.complete({ ...request, steps })).rejects.toThrow('MODEL_INVALID');
});

test('incomplete, refusal and malformed outputs retain known usage; reject oversized context before sending', async () => {
  const outputs = [{ ...fixture, status: 'incomplete' }, { ...fixture, output: [
    { type: 'message', content: [{ type: 'refusal', refusal: 'sensitive' }] }] },
    { ...fixture, output: [fn, fn] }];
  const provider = configuredProvider(env, async () => Response.json(outputs.shift()))!;
  await expect(provider.complete({ ...request, context: 'x'.repeat(32001) })).rejects.toThrow('MODEL_LIMIT');
  expect((await provider.complete(request)).finish).toBe('incomplete');
  expect((await provider.complete(request)).finish).toBe('refused');
  await expect(provider.complete(request)).rejects.toMatchObject({ message: 'MODEL_INVALID',
    usage: { input: 100, cached: 10, output: 20 } });
});

test('preflight reserves concurrent spend and does not refund a lost response', async () => {
  let calls = 0;
  const provider = configuredProvider({ ...env, GENIE_BUDGET_USD: '0.03' }, async () => {
    calls++;
    throw new Error('private provider error');
  })!;
  const first = provider.complete(request);
  const second = provider.complete(request);
  await expect(first).rejects.toThrow('MODEL_UNAVAILABLE');
  await expect(second).rejects.toThrow('MODEL_BUDGET');
  await expect(provider.complete(request)).rejects.toThrow('MODEL_BUDGET');
  expect(calls).toBe(1);
  expect(() => configuredProvider({ ...env, GENIE_BUDGET_USD: 'Infinity' })).toThrow('GENIE_BUDGET_USD');
});
