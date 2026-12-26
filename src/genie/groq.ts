import { z } from 'zod';
import { ConfigError } from '../config/env.ts';
import { proposal, ProviderFailure, readBoundedJson, type Diagnostic, type Proposal, type Provider } from './provider.ts';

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

const errorCode = z.enum(['tool_use_failed', 'unsupported_parameter', 'invalid_request_error',
  'rate_limit_exceeded', 'model_not_found', 'context_length_exceeded', 'invalid_api_key']);

export function groq(env: NodeJS.ProcessEnv, reserve: Reserve, send: typeof fetch = fetch): Provider {
  const { model, key } = freeConfig(env);
  return { model, localRanking: true, async complete({ instructions, context, tools, steps, signal: parent, onDispatch, diagnose }) {
    const signal = AbortSignal.any([parent, AbortSignal.timeout(10000)]);
    const event: Diagnostic = { stage: 'preflight', usageAvailable: false };
    if (signal.aborted) {
      diagnose?.({ ...event, stage: 'cancelled' });
      throw new ProviderFailure('MODEL_TIMEOUT');
    }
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
        function: { name, description, parameters: JSON.parse(JSON.stringify(parameters,
            (k, value) => k === 'description' && typeof value === 'string' && /^(Integer Indian rupees|Inclusive |Additional exclusions;|Search intersects)/.test(value) ? undefined : value)) } })),
      tool_choice: 'required', parallel_tool_calls: false,
    });
    // Budget a byte per token plus chat framing, with no speculative cache credit.
    const estimate = Buffer.byteLength(body) + 256 + completionLimit;
    if (estimate > requestCeiling) throw new ProviderFailure('MODEL_LIMIT');
    let response: Response | undefined;
    let usage: Proposal['usage'] | undefined;
    try {
      event.stage = 'reservation';
      const settle = await reserve(model, estimate);
      signal.throwIfAborted();
      onDispatch?.(estimate);
      event.stage = 'transport';
      response = await send('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST', redirect: 'error', credentials: 'omit', signal, body,
        headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      });
      let data: unknown;
      try {
        event.status = response.status;
        if (!response.ok) {
          event.stage = 'http';
          if (diagnose && response.body) {
            const envelope = z.object({ error: z.object({ code: z.unknown().optional(), type: z.unknown().optional() }) })
              .safeParse(await readBoundedJson(response).catch(() => null));
            const error = envelope.data?.error;
            event.category = errorCode.safeParse(error?.code).data ?? errorCode.safeParse(error?.type).data ?? 'other';
          } else await response.body?.cancel().catch(() => {});
          throw new ProviderFailure(response.status === 429 ? 'MODEL_RATE_LIMIT' : 'MODEL_UNAVAILABLE');
        }
        event.stage = response.body ? 'response_body' : 'missing_body';
        data = await readBoundedJson(response);
        event.stage = data && typeof data === 'object' && 'usage' in data ? 'invalid_usage' : 'missing_usage';
        const u = accounting.parse(data).usage;
        if (u.total_tokens !== u.prompt_tokens + u.completion_tokens) throw new ProviderFailure('MODEL_INVALID');
        usage = proposal.shape.usage.parse({ input: u.prompt_tokens, output: u.completion_tokens,
          cached: u.prompt_tokens_details?.cached_tokens ?? 0, reasoning: u.completion_tokens_details?.reasoning_tokens });
      } finally {
        // Even an invalid tool call can consume tokens. Missing usage keeps the reservation.
        event.usageAvailable = !!usage;
        await settle(response, usage).catch(() => {
          event.stage = 'settlement';
          throw new ProviderFailure('MODEL_UNAVAILABLE', usage);
        });
      }
      signal.throwIfAborted();
      if (usage.output > completionLimit) throw new ProviderFailure('MODEL_INVALID', usage);
      event.stage = 'response_schema';
      const raw = z.object({ choices: z.array(z.object({ finish_reason: z.string(),
        message: z.object({ tool_calls: z.array(z.unknown()).nullish() }) })).length(1) }).safeParse(data).data?.choices[0];
      if (raw) {
        event.finish = choice.shape.finish_reason.safeParse(raw.finish_reason).data ?? 'unexpected';
        event.calls = raw.message.tool_calls?.length ?? 0;
      }
      const { finish_reason, message } = result.parse(data).choices[0]!;
      if (finish_reason === 'length' || finish_reason === 'content_filter' || message.refusal) {
        const finish = finish_reason === 'length' ? 'incomplete' : 'refused';
        diagnose?.({ ...event, stage: finish });
        return { finish, usage };
      }
      const fn = message.tool_calls?.[0];
      event.stage = !fn ? 'missing_tool' : finish_reason !== 'tool_calls' ? 'unexpected_finish' : 'duplicate_call';
      if (finish_reason !== 'tool_calls' || !fn || steps.some(s => s.call.id === fn.id))
        throw new ProviderFailure('MODEL_INVALID', usage);
      const tool = tools.find(t => t.name === fn.function.name);
      event.stage = 'unknown_tool';
      if (!tool?.schema) throw new ProviderFailure('MODEL_INVALID', usage);
      event.stage = 'argument_json';
      const args: unknown = JSON.parse(fn.function.arguments);
      event.stage = 'argument_schema';
      const checked = tool.schema.safeParse(args);
      if (!checked.success) {
        const known = (tool.parameters as { properties?: object }).properties ?? {};
        const issue = checked.error.issues[0];
        if (typeof issue?.path[0] === 'string' && Object.hasOwn(known, issue.path[0])) event.field = issue.path[0];
        if (args && typeof args === 'object') {
          event.fields = Object.keys(args).filter(key => Object.hasOwn(known, key));
          if ('meal' in args && Array.isArray(args.meal)) event.slots = args.meal.slice(0, 4).map(slot =>
            ({ named: !!slot?.dish_name, exact: !!slot?.exact_dish }));
        }
        throw checked.error;
      }
      event.stage = 'proposal_schema';
      // Neither free text nor reasoning is replayed, logged or exposed.
      const parsed = proposal.parse({ finish: 'tool', usage, call: { id: fn.id, name: fn.function.name, args } });
      diagnose?.({ ...event, stage: 'ok' });
      return parsed;
    } catch (error) {
      // A custom issue carries our own constant message, not provider text.
      if (error instanceof z.ZodError) {
        const issue = error.issues[0];
        event.issue = issue?.code === 'custom' && /^[a-z_]{1,40}$/.test(issue.message) ? issue.message : issue?.code ?? 'invalid';
      }
      if (event.stage === 'response_body' && error instanceof SyntaxError) event.stage = 'malformed_json';
      if (signal.aborted) event.stage = parent.aborted && parent.reason?.name !== 'TimeoutError' ? 'cancelled' : 'timeout';
      diagnose?.(event);
      if (signal.aborted) throw new ProviderFailure('MODEL_TIMEOUT', usage);
      if (error instanceof ProviderFailure) throw error;
      throw new ProviderFailure(response ? 'MODEL_INVALID' : 'MODEL_UNAVAILABLE', usage);
    }
  } };
}
