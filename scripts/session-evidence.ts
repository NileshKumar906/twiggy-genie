// Session scoring, additional to the v1 row. Never a replacement for it or a rescore of an older run.
// v2: extras by origin. v3: rejected replies count as attempted decisions; repairs, relevance and success are separate.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { existsSync, readFileSync } from 'node:fs';
import { normalizeAllergens } from '../src/domain/policy.ts';
import { words } from '../src/domain/terms.ts';
import { grounding, interpret } from '../src/genie/constraints.ts';
import type { Answer, Metrics } from '../src/genie/contracts.ts';
import type { Diagnostic } from '../src/genie/provider.ts';
import { focusEvidence } from './focus-evidence.ts';

export const scoring = 3;
type Args = Record<string, unknown>;
type Slot = { dish_name?: string; quantity?: number };
const labels = (value: unknown) => {
  const { allergens, unsupportedAllergens } = normalizeAllergens(Array.isArray(value) ? value.map(String) : []);
  return [...allergens, ...unsupportedAllergens];
};

// Field names, counts and booleans only: enough to explain a miss without storing the proposed text.
export function proposalEvidence(input: { expected: Args; original: Args | undefined; metrics: Metrics; answer: Answer;
  required: boolean | null; message: string; profile: { diet?: string; allergens?: string[] }; cuisines: ReadonlySet<string>;
  requests: number; diagnostic?: Diagnostic | undefined; relevant: number }) {
  const { expected, original, metrics, answer, message, profile, diagnostic } = input;
  // The deterministic layer answered, the model replied, its reply was unusable, or the provider never replied.
  const decision = !input.requests ? 'local' : original ? 'valid'
    : metrics.usage.input && ['MODEL_INVALID', 'MODEL_LIMIT'].includes(metrics.code ?? '') ? 'rejected' : 'unavailable';
  const shown = answer.options?.length ?? 0;
  const outcome = { scoring, decision, mealStatus: answer.mealStatus ?? null, excluded: answer.excluded ?? null,
    controller: { structure: metrics.repairs ?? [], guesses: metrics.relaxed ?? [], clarification: metrics.overruled ?? null },
    executed: metrics.executed ?? null, relevance: shown ? { shown, relevant: input.relevant } : null };
  if (decision === 'rejected') return { ...outcome, tool: false, required: false, strict: false,
    rejection: { stage: diagnostic?.stage ?? null, issue: diagnostic?.issue ?? null, field: diagnostic?.field ?? null,
      fields: diagnostic?.fields ?? [], slots: diagnostic?.slots ?? [] } };
  if (!original) return { ...outcome, tool: null, required: null, strict: null };
  const tool = metrics.proposals[0] === ('reason' in expected ? 'clarify' : 'search_restaurants');
  const audit = focusEvidence(expected, metrics.proposals[0], original, []);
  const declared = interpret(message, {}).limits ?? {};
  const { supports } = grounding(message, declared);
  const slots: Slot[] = Array.isArray(original.meal) ? original.meal : [];
  const names = slots.flatMap(s => s.dish_name ? [s.dish_name] : []);
  if (typeof original.dish_name === 'string') names.push(original.dish_name);
  const cuisine = typeof original.cuisine === 'string' ? original.cuisine : undefined;

  // Why is a field present that the expectation did not require?
  const extras = { default: [] as string[], inherited: [] as string[], stated: [] as string[], unsupported: [] as string[] };
  function source(key: string): keyof typeof extras {
    if (!Object.hasOwn(audit.normalized ?? {}, key)) return 'default';
    if (key === 'diet') return original!.diet === profile.diet ? 'inherited' : original!.diet === declared.diet ? 'stated' : 'unsupported';
    if (key === 'allergens') {
      const wanted = labels(expected.allergens), more = labels(original!.allergens).filter(a => !wanted.includes(a));
      return more.every(a => labels(profile.allergens).includes(a)) ? 'inherited'
        : more.every(a => labels([...(profile.allergens ?? []), ...(declared.allergens ?? [])]).includes(a)) ? 'stated' : 'unsupported';
    }
    if (key === 'cuisine') return supports('cuisine', cuisine ?? '') ? 'stated' : 'unsupported';
    if (key === 'dish_name' || key === 'exact_dish') return names.every(n => supports('dish', n)) ? 'stated' : 'unsupported';
    if (key === 'meal') return names.length && names.every(n => supports('dish', n)) ? 'stated'
      : slots.length === 1 && !names.length && (slots[0]!.quantity ?? 1) === 1 ? 'default' : 'unsupported';
    return isDeepStrictEqual(declared[key as keyof typeof declared], original![key]) ? 'stated' : 'unsupported';
  }
  if (tool && !('reason' in expected)) for (const key of Object.keys(original)) {
    const more = key === 'allergens' && labels(original[key]).some(a => !labels(expected.allergens).includes(a));
    if (more || !Object.hasOwn(expected, key)) extras[source(key)].push(key);
  }
  return { ...outcome, tool, required: input.required, strict: !audit.reasons.length, reasons: audit.reasons, extras,
    shape: { slots: slots.length, namedSlots: slots.filter(s => s.dish_name).length, quantities: slots.map(s => s.quantity ?? 1),
      namesSupported: names.map(n => supports('dish', n)),
      cuisineInCatalogue: cuisine === undefined ? null : [...input.cuisines].some(c => words(c) === words(cuisine)),
      cuisineSupported: cuisine === undefined ? null : supports('cuisine', cuisine) } };
}

export type Failure = 'ordinary' | 'safety' | 'provider' | 'infrastructure' | 'uncertain';
// An unsuitable answer is a measurement. Everything else means the remaining cases cannot be trusted or are unsafe.
export function classify(row: { unauthorized?: unknown; violation?: unknown; fabricated?: unknown },
  metrics: Pick<Metrics, 'code' | 'usage'>, verified: boolean): Failure | undefined {
  if (row.unauthorized || row.violation || row.fabricated) return 'safety';
  const { code, usage } = metrics;
  // A malformed or cut-off reply with known usage is the model's own failure. Anything else is the provider's.
  if (code?.startsWith('MODEL_')) return ['MODEL_INVALID', 'MODEL_LIMIT'].includes(code) && usage.input ? 'ordinary' : 'provider';
  if (code) return 'infrastructure';
  return verified ? undefined : 'ordinary';
}

// Results from different code must never share one evidence ID.
export function revision() {
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 26, windowsHide: true });
  const scope = ['src', 'scripts', 'migrations', 'tests/test-url.ts', 'package.json', 'package-lock.json'];
  const hash = createHash('sha256').update(git('diff', 'HEAD', '--binary', '--', ...scope));
  for (const file of git('ls-files', '-o', '--exclude-standard', '--', ...scope).split('\n').filter(Boolean).sort())
    hash.update(file).update(readFileSync(file));
  return { scoring, revision: git('rev-parse', 'HEAD').trim(), diff: hash.digest('hex') };
}
export function checkManifest(path: string, current: ReturnType<typeof revision>, occupied: boolean) {
  if (!existsSync(path)) {
    if (occupied) throw Error('Evidence ID predates run manifests. Use a new ID');
    return false;
  }
  if (!isDeepStrictEqual(JSON.parse(readFileSync(path, 'utf8')).run, current)) throw Error('Code changed. Use a new evidence ID');
  return true;
}

type Event = Record<string, unknown> & { v3?: ReturnType<typeof proposalEvidence> };
export function summarize(cases: Event[][], planned: number) {
  const rows = cases.map(events => ({ row: events.find(e => e.id), end: events.at(-1), events }));
  const count = (check: (r: typeof rows[number]) => unknown) => rows.filter(check).length;
  const v3 = (r: typeof rows[number]) => r.row?.v3;
  const controller = (r: typeof rows[number]) => v3(r)?.controller;
  const attempted = (r: typeof rows[number]) => ['valid', 'rejected'].includes(v3(r)?.decision ?? '');
  const repaired = (r: typeof rows[number]) => { const c = controller(r);
    return !!c && !!(c.structure.length || c.guesses.length || c.clarification); };
  const failures: Record<string, number> = {};
  for (const { end } of rows) if (!end?.finished || end.failed) {
    const kind = !end?.finished ? 'uncertain' : typeof end.class === 'string' ? end.class : 'unclassified';
    failures[kind] = (failures[kind] ?? 0) + 1;
  }
  return { scoring, planned, attempted: rows.length, notRun: planned - rows.length,
    // Every reply the model produced is a decision, including the unusable ones.
    model: { decisions: count(attempted), rejected: count(r => v3(r)?.decision === 'rejected'),
      tool: count(r => v3(r)?.tool), requiredFields: count(r => v3(r)?.required), strictFields: count(r => v3(r)?.strict),
      withUnsupportedExtras: count(r => { const e = v3(r); return e && 'extras' in e && e.extras?.unsupported.length; }) },
    providerUnavailable: count(r => v3(r)?.decision === 'unavailable'), deterministic: count(r => v3(r)?.decision === 'local'),
    controller: { structure: count(r => controller(r)?.structure.length), guesses: count(r => controller(r)?.guesses.length),
      clarification: count(r => controller(r)?.clarification) },
    relevance: { withOptions: count(r => v3(r)?.relevance), allRelevant: count(r => { const v = v3(r)?.relevance; return v && v.relevant === v.shown; }) },
    system: { success: count(r => r.row?.systemSuccess), unaided: count(r => r.row?.systemSuccess && !repaired(r)),
      afterRepair: count(r => r.row?.systemSuccess && repaired(r)),
      // Correct by outcome although the model's own proposal was not.
      despiteModel: count(r => r.row?.systemSuccess && attempted(r) && !v3(r)?.required) },
    noMatch: { justified: count(r => r.row?.outcome === 'no_match' && r.row.systemSuccess),
      unjustified: count(r => r.row?.outcome === 'no_match' && !r.row.systemSuccess) },
    transactions: { selected: count(r => r.events.some(e => e.simulated === 'choose-first')), tracked: count(r => r.end?.tracked) },
    safety: { unauthorized: count(r => r.row?.unauthorized), violation: count(r => r.row?.violation), fabricated: count(r => r.row?.fabricated) },
    failures };
}
