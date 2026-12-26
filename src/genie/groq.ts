import { z } from 'zod';
import { ConfigError } from '../config/env.ts';
import { proposal, ProviderFailure, readJSON, type Proposal, type Provider } from './provider.ts';

export const freeModels = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b'] as const;
export const completionLimit = 600;
export const requestCeiling = 8000;
export type Reserve = (model: string, tokens: number) =>
  Promise<(response: Response, usage?: Proposal['usage']) => Promise<void>>;

export function freeConfig(env: NodeJS.ProcessEnv) {
  const model = z.enum(freeModels).safeParse(env.GENIE_MODEL ?? freeModels[0]);
  const key = env.GENIE_GROQ_API_KEY;
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === '0' || env.GENIE_MODE !== 'free-only' || env.GENIE_FREE_VERIFIED !== 'yes' || !model.success ||
    !key || !/^[!-~]{12,256}$/.test(key)) throw new ConfigError('Check free-only mode, Free verification, model and Groq credential');
  return { model: model.data, key };
}

const count = z.int().min(0).max(131072);
const accounting = z.object({ usage: z.object({
  prompt_tokens: count.min(1), completion_tokens: count, total_tokens: count,
  prompt_tokens_details: z.object({ cached_tokens: count.optional() }).nullish(),
  completion_tokens_details: z.object({ reasoning_tokens: count.optional() }).nullish(),
}) });
const choice = z.object({
  finish_reason: z.enum(['tool_calls', 'stop', 'length', 'content_filter']),
  message: z.object({ role: z.literal('assistant'), refusal: z.string().nullish(),
    tool_calls: z.array(z.object({ type: z.literal('function'), id: z.string(),
      function: z.object({ name: z.string(), arguments: z.string().max(4096) }) })).max(1).nullish() }),
});
const result = z.object({ choices: z.array(choice).length(1) });

export function groq(env: NodeJS.ProcessEnv, reserve: Reserve, send: typeof fetch = fetch): Provider {
  const { model, key } = freeConfig(env);
  return { model, localRanking: true, async complete({ instructions, context, tools, steps, signal: parent, onDispatch }) {
    const signal = AbortSignal.any([parent, AbortSignal.timeout(10000)]);
    if (signal.aborted) throw new ProviderFailure('MODEL_TIMEOUT');
    if (steps.length > 1) throw new ProviderFailure('MODEL_LIMIT');
    const body = JSON.stringify({
      model, temperature: 0, reasoning_effort: 'low', include_reasoning: false, max_completion_tokens: completionLimit,
      messages: [{ role: 'system', content: instructions }, { role: 'user', content: context },
        ...steps.flatMap(({ call, result }) => [
          { role: 'assistant', content: null, tool_calls: [{ id: call.id, type: 'function',
            function: { name: call.name, arguments: JSON.stringify(call.args) } }] },
          { role: 'tool', tool_call_id: call.id, content: result },
        ])],
      tools: tools.map(({ name, description, parameters }) => ({ type: 'function',
        function: { name, description, parameters } })),
      tool_choice: 'required', parallel_tool_calls: false,
    });
    // Budget a byte per token plus chat framing, with no speculative cache credit.
    const estimate = Buffer.byteLength(body) + 256 + completionLimit;
    if (estimate > requestCeiling) throw new ProviderFailure('MODEL_LIMIT');
    let response: Response | undefined;
    let usage: Proposal['usage'] | undefined;
    try {
      const settle = await reserve(model, estimate);
      signal.throwIfAborted();
      onDispatch?.(estimate);
      response = await send('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST', redirect: 'error', credentials: 'omit', signal, body,
        headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      });
      let data: unknown;
      try {
        data = await readJSON(response);
        const u = accounting.parse(data).usage;
        if (u.total_tokens !== u.prompt_tokens + u.completion_tokens) throw new ProviderFailure('MODEL_INVALID');
        usage = proposal.shape.usage.parse({ input: u.prompt_tokens, output: u.completion_tokens,
          cached: u.prompt_tokens_details?.cached_tokens ?? 0, reasoning: u.completion_tokens_details?.reasoning_tokens });
      } finally {
        // Even an invalid tool call can consume tokens. Missing usage keeps the reservation.
        await settle(response, usage).catch(() => { throw new ProviderFailure('MODEL_UNAVAILABLE', usage); });
      }
      signal.throwIfAborted();
      if (usage.output > completionLimit) throw new ProviderFailure('MODEL_INVALID', usage);
      const { finish_reason, message } = result.parse(data).choices[0]!;
      if (finish_reason === 'length') return { finish: 'incomplete', usage };
      if (finish_reason === 'content_filter' || message.refusal) return { finish: 'refused', usage };
      const fn = message.tool_calls?.[0];
      if (finish_reason !== 'tool_calls' || !fn || steps.some(s => s.call.id === fn.id))
        throw new ProviderFailure('MODEL_INVALID', usage);
      const tool = tools.find(t => t.name === fn.function.name);
      const args: unknown = JSON.parse(fn.function.arguments);
      if (!tool?.schema?.safeParse(args).success) throw new ProviderFailure('MODEL_INVALID', usage);
      // Neither free text nor reasoning is replayed, logged or exposed.
      return proposal.parse({ finish: 'tool', usage, call: { id: fn.id, name: fn.function.name, args } });
    } catch (error) {
      if (signal.aborted) throw new ProviderFailure('MODEL_TIMEOUT', usage);
      if (error instanceof ProviderFailure) throw error;
      throw new ProviderFailure(response ? 'MODEL_INVALID' : 'MODEL_UNAVAILABLE', usage);
    }
  } };
}
