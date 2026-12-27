import { z } from 'zod';
import { ConfigError } from '../config/env.ts';

const count = z.int().nonnegative();
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
export const proposal = z.strictObject({
  finish: z.enum(['tool', 'incomplete', 'refused']),
  call: z.strictObject({ id, name: id, args: z.record(z.string(), z.unknown()) }).optional(),
  usage: z.strictObject({ input: count, cached: count, output: count, reasoning: count.optional() })
    .refine(u => u.cached <= u.input && (u.reasoning ?? 0) <= u.output),
});
export type Proposal = z.infer<typeof proposal>;
export type ToolDefinition = { name: string; description: string; parameters: object; schema?: z.ZodType };
// Evaluation can inspect schema metadata. Web logs use only the projection below.
export type Diagnostic = { stage: string; status?: number; category?: string; finish?: string;
  calls?: number; usageAvailable: boolean; issue?: string;
  // Rejected arguments: our own schema's field names and slot counts, never model text.
  field?: string; fields?: string[]; slots?: { named: boolean; exact: boolean }[] };
export const errorCategory = z.enum(['tool_use_failed', 'unsupported_parameter', 'invalid_request_error',
  'rate_limit_exceeded', 'model_not_found', 'context_length_exceeded', 'invalid_api_key']);
const failureStage = z.enum(['preflight', 'reservation', 'transport', 'http', 'response_body', 'missing_body',
  'invalid_usage', 'missing_usage', 'settlement', 'response_schema', 'incomplete', 'refused', 'missing_tool',
  'unexpected_finish', 'duplicate_call', 'unknown_tool', 'argument_json', 'argument_schema', 'proposal_schema',
  'malformed_json', 'timeout', 'cancelled', 'controller', 'provider']);

// Never spread a diagnostic into logs: even strings supplied as labels are untrusted.
export function failureDiagnostic(event: Diagnostic) {
  const stage = failureStage.safeParse(event.stage).data ?? (event.stage === 'ok' ? 'controller' : 'provider');
  const category = stage === 'http' && (errorCategory.safeParse(event.category).data ?? 'other');
  const status = event.status;
  return { stage, ...(category ? { category } : {}),
    ...(typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599 ? { status } : {}) };
}
export type ModelRequest = {
  diagnose?: (event: Diagnostic) => void;
  instructions: string;
  context: string;
  steps: { call: NonNullable<Proposal['call']>; result: string }[];
  tools: ToolDefinition[];
  signal: AbortSignal;
  onDispatch?: (reservedTokens: number) => void;
};
export interface Provider {
  model: string;
  localRanking?: boolean;
  complete(request: ModelRequest): Promise<Proposal>;
  // Optional capability. Never send unchecked partial arguments or model prose to the UI.
  stream?: (request: ModelRequest, onDelta: (delta: string) => void) => Promise<Proposal>;
}
export class ProviderFailure extends Error {
  readonly usage?: Proposal['usage'];
  constructor(code: 'MODEL_UNAVAILABLE' | 'MODEL_LIMIT' | 'MODEL_RATE_LIMIT' | 'MODEL_INVALID' | 'MODEL_TIMEOUT' | 'MODEL_BUDGET',
    usage?: Proposal['usage']) {
    super(code);
    if (usage) this.usage = usage;
  }
}

const mini = 'gpt-5.4-mini-2026-03-17';
const prices = new Map([[mini, [0.75, 0.075, 4.5] as const],
  ['gpt-5.4-2026-03-05', [2.5, 0.25, 15] as const]]);
export const candidates = [...prices.keys()];

// One shared, synchronous preflight reservation per process (or comparison run).
// Failed/unknown usage keeps its reservation. A restart resets the local budget.
export function spendingLimit(value: string | undefined) {
  const usd = Number(value);
  if (!Number.isFinite(usd) || usd <= 0 || usd > 100) throw new ConfigError('Set GENIE_BUDGET_USD in (0, 100]');
  let remaining = Math.floor(usd * 1e6);
  let requests = 100;
  return (model: string) => {
    // Conservative estimate: at most 32 KB of JSON plus framing headroom, no cache discount.
    const reserved = Math.ceil(estimateUsd(model, { input: 35000, cached: 0, output: 600 })! * 1e6);
    if (remaining < reserved || requests <= 0) throw new ProviderFailure('MODEL_BUDGET');
    remaining -= reserved;
    requests--;
    return (usage: Proposal['usage']) => {
      remaining += reserved - Math.ceil(estimateUsd(model, usage)! * 1e6);
    };
  };
}

export function estimateUsd(model: string, u: Proposal['usage']) {
  const rate = prices.get(model);
  return rate ? ((u.input - u.cached) * rate[0] + u.cached * rate[1] + u.output * rate[2]) / 1e6 : null;
}

const envelope = z.object({
  status: z.enum(['completed', 'incomplete']),
  output: z.array(z.unknown()).max(8),
  usage: z.object({ input_tokens: count, output_tokens: count,
    input_tokens_details: z.object({ cached_tokens: count }) }),
});
const action = z.object({ type: z.literal('function_call'), status: z.literal('completed'),
  call_id: id, name: id, arguments: z.string().max(4096) });

export async function readJSON(response: Response): Promise<unknown> {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new ProviderFailure(response.status === 429 ? 'MODEL_RATE_LIMIT' : 'MODEL_UNAVAILABLE');
  }
  return readBoundedJson(response);
}

export async function readBoundedJson(response: Response): Promise<unknown> {
  if (!response.body) throw new ProviderFailure('MODEL_UNAVAILABLE');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > 65536) throw new ProviderFailure('MODEL_INVALID');
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
}

const reasoning = z.object({ type: z.literal('reasoning'), id, summary: z.array(z.never()).max(0),
  encrypted_content: z.string().min(1).max(20000) });
export function configuredProvider(env: NodeJS.ProcessEnv, send: typeof fetch = fetch,
  sharedLimit?: ReturnType<typeof spendingLimit>): Provider | undefined {
  if (env.GENIE_MODE !== 'openai') return;
  if (!env.GENIE_MODEL) return;
  const model = env.GENIE_MODEL;
  const key = env.GENIE_OPENAI_API_KEY;
  if (!prices.has(model) || !key || !/^[!-~]+$/.test(key))
    throw new ConfigError('Check GENIE_MODEL and GENIE_OPENAI_API_KEY');
  const reserve = sharedLimit ?? spendingLimit(env.GENIE_BUDGET_USD);
  // Scope opaque replay to the steps array of this single turn, not a user, global call ID or thread.
  const replay = new WeakMap<ModelRequest['steps'], { id: string; items: unknown[] }>();
  return {
    model,
    async complete({ instructions, context, steps, tools, signal }) {
      if (signal.aborted) throw new ProviderFailure('MODEL_TIMEOUT');
      const previous = replay.get(steps);
      if (steps.length > 1 || (previous && previous.id !== steps[0]?.call.id))
        throw new ProviderFailure('MODEL_INVALID');
      const body = JSON.stringify({
        model, store: false, instructions, reasoning: { effort: 'none' }, max_output_tokens: 600,
        input: [{ role: 'user', content: context }, ...steps.flatMap(({ call, result }) => [
          ...(previous?.items ?? [{ type: 'function_call', name: call.name, call_id: call.id, arguments: JSON.stringify(call.args) }]),
          { type: 'function_call_output', call_id: call.id, output: result },
        ])],
        // Search has genuinely optional filters; do not let Responses make all of them required.
        tools: tools.map(({ name, description, parameters }) => ({ type: 'function', name, description, parameters, strict: false })),
        tool_choice: 'required', parallel_tool_calls: false,
      });
      if (Buffer.byteLength(body) > 32000) throw new ProviderFailure('MODEL_LIMIT');
      const settle = reserve(model);
      let billed: Proposal['usage'] | undefined;
      let received = false;
      try {
        const response = await send('https://api.openai.com/v1/responses', {
          method: 'POST', redirect: 'error', signal,
          headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body,
        });
        received = true;
        const data = envelope.parse(await readJSON(response));
        const usage = { input: data.usage.input_tokens, cached: data.usage.input_tokens_details.cached_tokens,
          output: data.usage.output_tokens };
        if (usage.cached > usage.input) throw new ProviderFailure('MODEL_INVALID');
        settle(usage);
        billed = usage;
        if (data.status === 'incomplete') return { finish: 'incomplete', usage };
        const items = data.output.slice(0, -1).map(item => reasoning.parse(item));
        const item = data.output.at(-1);
        if (z.object({ type: z.literal('message'), content: z.array(z.object({ type: z.literal('refusal') })).length(1) })
          .safeParse(item).success) return { finish: 'refused', usage };
        const fn = action.parse(item);
        const parsed = proposal.parse({ finish: 'tool', usage,
          call: { id: fn.call_id, name: fn.name, args: JSON.parse(fn.arguments) } });
        const { status: _, ...functionItem } = fn;
        if (items.length) replay.set(steps, { id: fn.call_id, items: [...items, functionItem] });
        return parsed;
      } catch (error) {
        if (signal.aborted) throw new ProviderFailure('MODEL_TIMEOUT');
        if (error instanceof ProviderFailure) throw error;
        throw new ProviderFailure(received ? 'MODEL_INVALID' : 'MODEL_UNAVAILABLE', billed);
      }
    },
  };
}
