import { expect, test, vi } from 'vitest';
import { z } from 'zod';
import { groq, type Reserve } from '../src/genie/groq.ts';
import type { ModelRequest } from '../src/genie/provider.ts';

const env = { GENIE_MODE: 'free-only', GENIE_FREE_VERIFIED: 'yes', GENIE_GROQ_API_KEY: 'fixture-only-value' };
const schema = z.strictObject({ dish: z.string() });
const request: ModelRequest = { instructions: 'system', context: 'data', steps: [],
  tools: [{ name: 'find', description: 'search', parameters: z.toJSONSchema(schema), schema }],
  signal: new AbortController().signal };
const fn = { id: 'one', type: 'function', function: { name: 'find', arguments: '{"dish":"soup"}' } };
const payload = (calls: unknown[] = [fn], finish_reason = 'tool_calls') => ({
  choices: [{ finish_reason, message: { role: 'assistant', reasoning: 'private', tool_calls: calls } }],
  usage: { prompt_tokens: 100, completion_tokens: 24, total_tokens: 124,
    prompt_tokens_details: { cached_tokens: 8 }, completion_tokens_details: { reasoning_tokens: 12 } },
});
const reserve: Reserve = async () => async () => {};

test('pinned Groq local tools, correlated history, private reasoning and actual usage', async () => {
  const settle = vi.fn(async () => {});
  const send = vi.fn<typeof fetch>(async () => Response.json(payload()));
  const p = groq(env, async () => settle, send);
  const first = await p.complete(request);
  expect(first).toEqual({ finish: 'tool', call: { id: 'one', name: 'find', args: { dish: 'soup' } },
    usage: { input: 100, cached: 8, output: 24, reasoning: 12 } });
  expect(settle).toHaveBeenCalledWith(expect.any(Response), first.usage);
  await expect(p.complete({ ...request, steps: [{ call: first.call!, result: 'verified' }] })).rejects.toThrow('MODEL_INVALID');
  const [url, init] = send.mock.calls[1]!;
  expect(url).toBe('https://api.groq.com/openai/v1/chat/completions');
  expect(init?.redirect).toBe('error');
  expect(String(init?.body)).not.toMatch(/private|fixture-only/);
  expect(JSON.parse(String(init?.body))).toMatchObject({ model: 'openai/gpt-oss-120b', max_completion_tokens: 600,
    parallel_tool_calls: false, tool_choice: 'required', messages: [{}, {}, { tool_calls: [fn] },
      { role: 'tool', tool_call_id: 'one', content: 'verified' }] });
});

test('reject unknown functions, ambiguous calls, wrong shapes, malformed or oversized responses without reflecting data', async () => {
  for (const body of [payload([]), payload([fn, fn]), ...[{ arguments: '{' }, { arguments: '{"dish":1}' },
    { name: 'place_order' }].map(f => payload([{ ...fn, function: { ...fn.function, ...f } }]))]) {
    await expect(groq(env, reserve, async () => Response.json(body)).complete(request))
      .rejects.toMatchObject({ message: 'MODEL_INVALID', usage: { output: 24 } });
  }
  for (const raw of ['private', 'x'.repeat(65537)])
    await expect(groq(env, reserve, async () => new Response(raw)).complete(request)).rejects.toThrow(/^MODEL_INVALID$/);
  for (const [reason, finish] of [['length', 'incomplete'], ['content_filter', 'refused']] as const)
    expect((await groq(env, reserve, async () => Response.json(payload([], reason))).complete(request)).finish).toBe(finish);
});

test('opt in and supported model required; no credential-only, paid or unreserved calls', async () => {
  const send = vi.fn<typeof fetch>();
  for (const patch of [{ GENIE_MODE: '' }, { GENIE_MODEL: 'gpt-5.4' }, { GENIE_FREE_VERIFIED: '' }, { GENIE_GROQ_API_KEY: '' }])
    expect(() => groq({ ...env, ...patch }, reserve, send)).toThrow(/free-only/);
  const p = groq(env, async () => { throw new Error('private'); }, send);
  await expect(p.complete(request)).rejects.toThrow(/^MODEL_UNAVAILABLE$/);
  await expect(p.complete({ ...request, context: 'ø'.repeat(4000) })).rejects.toThrow('MODEL_LIMIT');
  await expect(p.complete({ ...request, signal: AbortSignal.abort() })).rejects.toThrow('MODEL_TIMEOUT');
  expect(send).not.toHaveBeenCalled();
});

test('rate-limit headers reach durable accounting, no retries or raw errors; in-flight deadline cancels fetch', async () => {
  const settle = vi.fn(async () => {});
  const response = new Response('private', { status: 429, headers: { 'retry-after': '31' } });
  const send = vi.fn(async () => response);
  await expect(groq(env, async () => settle, send).complete(request)).rejects.toThrow(/^MODEL_RATE_LIMIT$/);
  expect(settle).toHaveBeenCalledWith(response, undefined);
  expect(send).toHaveBeenCalledTimes(1);
  const slow = groq(env, reserve, async (_, init) => new Promise((_, reject) => {
    init!.signal!.addEventListener('abort', () => reject(new Error('private')));
  }));
  await expect(slow.complete({ ...request, signal: AbortSignal.timeout(30) })).rejects.toThrow('MODEL_TIMEOUT');
});

test('evaluation diagnostics isolate HTTP causes without reflecting error bodies or retrying', async () => {
  for (const [status, code, category] of [[400, 'tool_use_failed', 'tool_use_failed'],
    [400, 'unsupported_parameter', 'unsupported_parameter'], [429, 'rate_limit_exceeded', 'rate_limit_exceeded'],
    [503, 'private', 'other']] as const) {
    const diagnose = vi.fn();
    const send = vi.fn(async () => Response.json({ error: { code, message: 'private', failed_generation: 'private' } }, { status }));
    await expect(groq(env, reserve, send).complete({ ...request, diagnose }))
      .rejects.toThrow(status === 429 ? 'MODEL_RATE_LIMIT' : 'MODEL_UNAVAILABLE');
    expect(diagnose).toHaveBeenCalledWith({ status, category, stage: 'http', usageAvailable: false });
    expect(send).toHaveBeenCalledTimes(1);
  }
});

test('bounded diagnostics distinguish missing data, finish, envelope, transport, settlement and tool failures', async () => {
  const badArg = (args: string) => payload([{ ...fn, function: { ...fn.function, arguments: args } }]);
  const cases: [string, () => Promise<Response>][] = [
    ['transport', async () => { throw new Error('private'); }],
    ['missing_body', async () => new Response(null)],
    ['malformed_json', async () => new Response('{private')],
    ['missing_usage', async () => Response.json({ choices: [] })],
    ['invalid_usage', async () => Response.json({ usage: {} })],
    ['missing_tool', async () => Response.json(payload([]))],
    ['response_schema', async () => Response.json(payload([fn, fn]))],
    ['response_schema', async () => Response.json(payload([fn], 'private'))],
    ['unexpected_finish', async () => Response.json(payload([fn], 'stop'))],
    ['unknown_tool', async () => Response.json(payload([{ ...fn, function: { ...fn.function, name: 'private' } }]))],
    ['argument_json', async () => Response.json(badArg('{private'))],
    ['argument_schema', async () => Response.json(badArg('{"private":1}'))],
    ['settlement', async () => Response.json(payload())],
  ];
  for (const [stage, send] of cases) {
    const diagnose = vi.fn();
    const fail: Reserve = async () => async () => { throw new Error('private'); };
    await expect(groq(env, stage === 'settlement' ? fail : reserve, send).complete({ ...request, diagnose })).rejects.toThrow(/^MODEL_/);
    expect(diagnose).toHaveBeenCalledWith(expect.objectContaining({ stage }));
    expect(JSON.stringify(diagnose.mock.calls)).not.toMatch(/private|fixture-only/);
  }
});

test('a rejected layout is diagnosed by our field names and slot shapes, never by its values', async () => {
  const layout = z.strictObject({ dish_name: z.string().optional(), meal: z.array(z.object({ dish_name: z.string().optional() })).optional() })
    .refine(q => !(q.dish_name && q.meal), { error: 'conflicting_dishes' });
  const tools = [{ name: 'find', description: 'search', parameters: z.toJSONSchema(layout), schema: layout }];
  const reply = (args: object) => async () => Response.json(payload([{ ...fn, function: { name: 'find', arguments: JSON.stringify(args) } }]));
  const diagnose = vi.fn();
  await expect(groq(env, reserve, reply({ dish_name: 'private', meal: [{ dish_name: 'private' }, {}] }))
    .complete({ ...request, tools, diagnose })).rejects.toThrow('MODEL_INVALID');
  expect(diagnose).toHaveBeenCalledWith(expect.objectContaining({ stage: 'argument_schema', issue: 'conflicting_dishes',
    fields: ['dish_name', 'meal'], slots: [{ named: true, exact: false }, { named: false, exact: false }] }));
  await expect(groq(env, reserve, reply({ private: 1 })).complete({ ...request, tools, diagnose })).rejects.toThrow('MODEL_INVALID');
  expect(JSON.stringify(diagnose.mock.calls)).not.toMatch(/private/);
});

test('success, refusal, length, cancellation and deadline remain distinct', async () => {
  for (const [finish, stage] of [['tool_calls', 'ok'], ['length', 'incomplete'], ['content_filter', 'refused']] as const) {
    const diagnose = vi.fn();
    await groq(env, reserve, async () => Response.json(payload([fn], finish))).complete({ ...request, diagnose });
    expect(diagnose).toHaveBeenCalledWith({ stage, status: 200, calls: 1, finish, usageAvailable: true });
  }
  const diagnose = vi.fn();
  const provider = groq(env, reserve, async (_, init) => new Promise((_, reject) => {
    init!.signal!.addEventListener('abort', () => reject(new Error('private')));
  }));
  for (const [signal, stage] of [[AbortSignal.abort(), 'cancelled'], [AbortSignal.timeout(30), 'timeout']] as const) {
    await expect(provider.complete({ ...request, signal, diagnose })).rejects.toThrow('MODEL_TIMEOUT');
    expect(diagnose).toHaveBeenLastCalledWith(expect.objectContaining({ stage }));
  }
});
