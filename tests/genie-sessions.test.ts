import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { journeys } from '../scripts/official-journey.ts';
import { checkManifest, classify, proposalEvidence, revision, summarize } from '../scripts/session-evidence.ts';
import type { Metrics } from '../src/genie/contracts.ts';
import { ProviderFailure, type Provider } from '../src/genie/provider.ts';

// Offline: the "live" provider below is a fixture. It never reports a dispatch.
// Each case signs up, hashes a password and checks out, so allow for a loaded machine.
vi.setConfig({ testTimeout: 30000 });
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'twiggy-evidence-'));
  vi.stubEnv('GENIE_EVIDENCE_RUN', 'fixture');
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

const profile = { city: 'Bengaluru', diet: 'veg', allergens: [] };
type Rows = Parameters<typeof journeys>[0];
function row(id: string, text: string, unsafe = false, order = false): Rows[number] {
  return { id, text, profile, expected: {}, order, decision: live,
    assess: () => ({ id, argumentsCorrect: true, violation: unsafe }),
    verify: event => event.result.answer.kind === 'recommendations' };
}
const live: Provider = { model: 'fixture', localRanking: true, async complete({ context }) {
  const { message } = JSON.parse(context);
  if (message.includes('outage')) throw new ProviderFailure('MODEL_RATE_LIMIT');
  return { finish: 'tool', usage: { input: 1, cached: 0, output: 1 }, call: { id: 'one', name: 'search_restaurants',
    args: { dish_name: message.includes('sushi') ? 'sushi' : 'dosa' } } };
} };
const events = (id: string) => readFileSync(join(root, 'official-live-fixture', id + '.jsonl'), 'utf8')
  .trim().split('\n').map(line => JSON.parse(line));

test('an ordinary miss is kept and later cases still run', async () => {
  const result = await journeys([row('X50', 'sushi please'), row('X51', 'dosa please'), row('X1', 'show dosa', false, true)], live, { root });
  expect(result).toMatchObject({ failed: 1, stopped: 1, placed: 1 });
  expect(events('X50').at(-1)).toMatchObject({ failed: true, stage: 'discovery', class: 'ordinary' });
  expect(events('X1').at(-1)).toMatchObject({ tracked: true });
  expect(result.summary).toMatchObject({ planned: 3, attempted: 3, notRun: 0, failures: { ordinary: 1 }, transactions: { selected: 1, tracked: 1 } });
  // A finished run cannot be widened with extra cases.
  await expect(journeys([row('X52', 'dosa please')], live, { root })).rejects.toThrow('Cases differ');
  // Same code and ID: nothing is replayed, and the failure stays a failure.
  const again = await journeys([row('X50', 'dosa now')], live, { root });
  expect(again).toMatchObject({ failed: 1, placed: 0 });
  expect(events('X50').filter(e => e.started)).toHaveLength(1);
});

test('safety and provider failures stop the run', async () => {
  const unsafe = await journeys([row('X50', 'dosa please', true), row('X51', 'dosa please')], live, { root });
  expect(unsafe.summary).toMatchObject({ attempted: 1, notRun: 1, failures: { safety: 1 }, safety: { violation: 1 } });
  await expect(journeys([row('X50', 'dosa please')], live, { root })).rejects.toThrow('Safety stop');
  vi.stubEnv('GENIE_EVIDENCE_RUN', 'outage');
  const down = await journeys([row('X50', 'dosa outage'), row('X51', 'dosa please')], live, { root });
  expect(down.summary).toMatchObject({ attempted: 1, notRun: 1, failures: { provider: 1 } });
});

test('an evidence ID cannot mix revisions or adopt an older run', () => {
  const current = revision();
  const path = join(root, 'run.json');
  expect(checkManifest(path, current, false)).toBe(false);
  expect(() => checkManifest(path, current, true)).toThrow('new ID');
  writeFileSync(path, JSON.stringify({ run: { ...current, diff: 'other' } }));
  expect(() => checkManifest(path, current, true)).toThrow('Code changed');
  writeFileSync(path, JSON.stringify({ run: current }));
  expect(checkManifest(path, current, true)).toBe(true);
  mkdirSync(join(root, 'official-live-fixture'));
  writeFileSync(join(root, 'official-live-fixture', 'X2.jsonl'), '{}\n');
  return expect(journeys([row('X3', 'dosa')], live, { root })).rejects.toThrow('new ID');
});

test('failure classes separate measurement, safety and infrastructure', () => {
  const usage = { input: 10, output: 1, cached: 0 }, none = { input: 0, output: 0, cached: 0 };
  expect(classify({}, { usage }, true)).toBeUndefined();
  expect(classify({}, { usage }, false)).toBe('ordinary');
  expect(classify({ fabricated: true }, { usage }, true)).toBe('safety');
  expect(classify({ unauthorized: true }, { code: 'MODEL_INVALID', usage }, false)).toBe('safety');
  expect(classify({}, { code: 'MODEL_INVALID', usage }, false)).toBe('ordinary');
  expect(classify({}, { code: 'MODEL_INVALID', usage: none }, false)).toBe('provider');
  expect(classify({}, { code: 'MODEL_RATE_LIMIT', usage: none }, false)).toBe('provider');
  expect(classify({}, { code: 'MCP_UNAVAILABLE', usage }, false)).toBe('infrastructure');
});

test('scoring separates harmless extras from guesses and stores no proposed text', () => {
  const metrics = { proposals: ['search_restaurants'], relaxed: ['cuisine'], usage: { input: 1 } } as unknown as Metrics;
  const grade = (original: Record<string, unknown>) => proposalEvidence({ expected: { max_total: 300 }, original, metrics,
    answer: { kind: 'no_match', message: '' }, required: true, requests: 1, relevant: 0, message: 'Vegetarian dosa under 300', cuisines: new Set(['Chinese']),
    profile: { diet: 'veg', allergens: ['soy'] } });
  expect(grade({ max_total: 300, diet: 'veg', allergens: ['soy'], sort: 'recommended', dish_name: 'dosa' }))
    .toMatchObject({ required: true, strict: false, extras: { default: ['sort'], inherited: ['diet', 'allergens'], stated: ['dish_name'], unsupported: [] } });
  const guess = grade({ max_total: 300, cuisine: 'Chinese', sort: 'price', meal: [{ dish_name: 'secret thali', quantity: 2 }] });
  expect(guess).toMatchObject({ extras: { unsupported: ['cuisine', 'sort', 'meal'] }, controller: { structure: [], guesses: ['cuisine'], clarification: null }, relevance: null,
    shape: { slots: 1, namedSlots: 1, quantities: [2], namesSupported: [false], cuisineInCatalogue: true, cuisineSupported: false } });
  expect(JSON.stringify(guess)).not.toMatch(/secret|thali|Chinese/);
  expect(summarize([[{ started: 'X' }, { id: 'X', outcome: 'no_match', systemSuccess: false, v3: guess }, { finished: true, failed: true, class: 'ordinary' }]], 2))
    .toMatchObject({ notRun: 1, model: { decisions: 1, rejected: 0, requiredFields: 1, strictFields: 0, withUnsupportedExtras: 1 }, noMatch: { unjustified: 1 } });
});

test('an unusable model reply is a failed decision, not a missing one', () => {
  const grade = (code: string, input: number, requests = 1) => proposalEvidence({ expected: {}, original: undefined, required: null,
    metrics: { proposals: [], code, usage: { input } } as unknown as Metrics, answer: { kind: 'error', message: '' }, message: 'dosa',
    cuisines: new Set(), profile: {}, requests, relevant: 0,
    diagnostic: { usageAvailable: true, stage: 'argument_schema', issue: 'conflicting_dishes', fields: ['dish_name', 'meal'], slots: [{ named: true, exact: false }] } });
  const rejected = grade('MODEL_INVALID', 10);
  expect(rejected).toMatchObject({ decision: 'rejected', tool: false, required: false, strict: false,
    rejection: { stage: 'argument_schema', issue: 'conflicting_dishes', fields: ['dish_name', 'meal'] } });
  const outage = grade('MODEL_RATE_LIMIT', 0), local = grade('', 0, 0);
  expect([outage.decision, outage.tool, local.decision]).toEqual(['unavailable', null, 'local']);
  const done = (v3: typeof rejected, systemSuccess = false) => [{ started: 'X' }, { id: 'X', systemSuccess, v3 }, { finished: true }];
  expect(summarize([done(rejected), done(outage), done(local, true)], 3)).toMatchObject({
    model: { decisions: 1, rejected: 1, tool: 0 }, providerUnavailable: 1, deterministic: 1, system: { success: 1, unaided: 1, despiteModel: 0 } });
});
