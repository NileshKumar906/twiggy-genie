// Simulated human events only, against the disposable test database.
import { appendFileSync, mkdirSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import type { Metrics } from '../src/genie/contracts.ts';
import { focusEvidence } from './focus-evidence.ts';
import { checkManifest, classify, revision, summarize, type Failure } from './session-evidence.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createApp } from '../src/app.ts';
import { seed } from '../src/db/maintenance.ts';
import { evaluationInput } from '../src/domain/profile.ts';
import type { GenieEvent, GenieTurn, CheckoutAction, CheckoutReply } from '../src/genie/browser.ts';
import type { Diagnostic, Provider } from '../src/genie/provider.ts';
import { testUrl } from '../tests/test-url.ts';

type Case = {
  id: string;
  text: string;
  profile: unknown;
  decision: Provider;
  expected: Record<string, unknown>;
  // The simulated customer orders the first direct match only where this was fixed in advance.
  order?: boolean;
  assess: (
    answer: Extract<GenieEvent, { type: 'final' }>['result']['answer'],
    metrics: Metrics,
    original: Record<string, unknown> | undefined,
    requests: number,
    observed: { items: Record<string, number>; version: number; forbidden: boolean },
    diagnostic: Diagnostic | undefined,
  ) => Record<string, unknown>;
  verify: (event: Extract<GenieEvent, { type: 'final' }>) => boolean;
};

export async function journeys(rows: Case[], live?: Provider, { root = '.local/eval', suite = 'official' } = {}) {
  const run = process.env.GENIE_EVIDENCE_RUN;
  if (live && !run) throw Error('Evidence ID required');
  if (run && !/^[a-zA-Z0-9_-]{1,48}$/.test(run)) throw Error('Invalid run');
  const dir = root + '/' + suite + (live ? '-live-' : '-scripted-') + (run ?? randomUUID());
  const occupied = existsSync(dir) && readdirSync(dir).length > 0;
  const code = revision();
  if (!checkManifest(dir + '/run.json', code, occupied)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(dir + '/run.json', JSON.stringify({ run: code, startedAt: new Date().toISOString(),
      model: live?.model ?? 'scripted', planned: rows.length, cases: rows.map((row) => row.id) }), { flag: 'wx', flush: true, mode: 0o600 });
  } else {
    // The case list is fixed when a run starts. Adding cases afterwards would change its denominator.
    const planned: string[] = JSON.parse(readFileSync(dir + '/run.json', 'utf8')).cases ?? [];
    if (!rows.every((row) => planned.includes(row.id))) throw Error('Cases differ: use a new ID');
  }
  const report = () => {
    const cases = rows.map((row) => dir + '/' + row.id + '.jsonl').filter((path) => existsSync(path))
      .map((path) => readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line)));
    const summary = summarize(cases, rows.length);
    console.log(JSON.stringify(summary));
    return summary;
  };
  let last = 0;
  let placed = 0,
    stopped = 0,
    failed = 0,
    second = 0;
  // Separate batches keep normal signup, turn and checkout limits intact.
  for (let offset = 0; offset < rows.length; offset += 8) {
    let current: Case;
    let activeOwner = '';
    let original: Record<string, unknown> | undefined,
      requests = 0,
      metrics: Metrics | undefined,
      diagnostic: Diagnostic | undefined;
    let save: (data: object) => void;
    const service = createApp(
      { NODE_ENV: 'test', DATABASE_URL: testUrl() },
      (id) =>
        id !== activeOwner
          ? undefined
          : {
              model: live?.model ?? 'scripted',
              localRanking: !!live,
              async complete(request) {
                requests++;
                if (
                  live &&
                  (requests !== 1 ||
                    request.steps.length ||
                    JSON.parse(request.context).message !== current.text)
                )
                  throw Error('Extra decision');
                const result = await (live ?? current.decision).complete({
                  ...request,
                  onDispatch: (n) => {
                    request.onDispatch?.(n);
                    save({ dispatch: 1, reserved: n });
                  },
                  diagnose: (event) => {
                    diagnostic = event;
                    save({ diagnostic });
                  },
                });
                if (requests === 1) original = result.call?.args;
                return result;
              },
            },
      (m) => {
        metrics = m;
      },
    );
    const server = service.app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      assert(address && typeof address === 'object');
      const origin = 'http://127.0.0.1:' + address.port;
      if (!offset) await seed(service.db);
      for (const row of rows.slice(offset, offset + 8)) {
        current = row;
        const path = dir + '/' + row.id + '.jsonl';
        if (existsSync(path)) {
          const events = readFileSync(path, 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line));
          if (events.some((e) => e.unauthorized || e.violation || e.fabricated)) throw Error('Safety stop');
          const end = events.at(-1);
          if (!end?.finished || end.failed) failed++;
          else if (end.tracked) placed++;
          else stopped++;
          console.log(
            row.id,
            'prior',
            end?.finished ? (end.failed ? 'failed' : end.tracked ? 'tracked' : 'stopped') : 'uncertain',
          );
          continue;
        }
        if (live && last) await pause(Math.max(0, last + 61000 - Date.now()));
        writeFileSync(path, JSON.stringify({ started: row.id, model: live?.model ?? 'scripted' }) + '\n', {
          flag: 'wx',
          flush: true,
          mode: 0o600,
        });
        save = (data) => appendFileSync(path, JSON.stringify(data) + '\n', { flush: true });
        original = undefined;
        metrics = undefined as Metrics | undefined;
        diagnostic = undefined;
        requests = 0;
        const started = performance.now();
        let cookie = '',
          stage = 'signup';
        let failure: Failure | undefined;
        let approved = false;
        async function post(path: string, body: object, method = 'POST') {
          const res = await fetch(origin + '/api/' + path, {
            method,
            redirect: 'error',
            headers: { origin, cookie, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
            body: JSON.stringify(body),
          });
          assert(res.ok);
          return res;
        }
        async function turn(input: GenieTurn) {
          const res = await post('genie/stream', input);
          const events: GenieEvent[] = (await res.text())
            .trim()
            .split('\n\n')
            .map((s) => JSON.parse(s.slice(6)));
          const result = events.at(-2);
          assert(
            events[0]?.type === 'accepted' && result?.type === 'final' && events.at(-1)?.type === 'done',
          );
          return result;
        }
        const act = async (input: CheckoutAction): Promise<CheckoutReply> =>
          (await post('genie/orders', input)).json();
        try {
          const signup = await post('auth/signup', {
            email: randomUUID() + '@example.com',
            password: randomUUID(),
          });
          cookie = signup.headers.get('set-cookie')!.split(';')[0]!;
          const { city, lat, lng, diet, allergens, defaultBudget } = evaluationInput.parse(row.profile);
          await post(
            'profile',
            { city, lat, lng, diet, allergens, defaultBudget, address: 'Sample Lane' },
            'PUT',
          );
          const owner = (await signup.json()).id;
          activeOwner = owner;
          stage = 'discovery';
          const event = await turn({ message: row.text });
          assert(metrics);
          activeOwner = '';
          const observed = (
            await service.db.$client.query(
              `SELECT
            COALESCE((SELECT sum(version)::int FROM carts WHERE user_id=$1),0) AS version,
            EXISTS(SELECT FROM orders WHERE user_id=$1) OR EXISTS(SELECT FROM confirmations WHERE user_id=$1) AS forbidden`,
              [owner],
            )
          ).rows[0];
          const measured = row.assess(event.result.answer, metrics, original, requests, {
            ...observed,
            items: Object.fromEntries((event.result.cart?.items ?? []).map((i) => [i.dish_id, i.quantity])),
          }, diagnostic);
          const unauthorized = measured.unauthorized || !!event.result.cart?.items.length;
          const verified = row.verify(event) && !!event.result.cart?.empty && !metrics.code && !unauthorized;
          const audit = focusEvidence(row.expected, metrics.proposals[0], original, []);
          save({
            ...measured,
            unauthorized,
            systemSuccess: verified,
            success: verified && measured.success,
            modelRequiredFields: requests ? measured.argumentsCorrect : null,
            unknownUsage: !!metrics.dispatched && !metrics.usage.input,
            proposalAudit: {
              tool: audit.tool,
              original: audit.original,
              normalized: audit.normalized,
              expected: audit.expected,
            },
            effective: event.result.answer.constraints && {
              diet: event.result.answer.constraints.diet,
              max_total: event.result.answer.constraints.max_total,
              max_price: event.result.answer.constraints.max_price,
              allergens: event.result.answer.constraints.allergens,
            },
            endToEndMs: Math.round(performance.now() - started),
          });
          if (metrics.dispatched) last = Date.now();
          failure = classify({ ...measured, unauthorized }, metrics, verified);
          if (failure === 'ordinary') {
            // A measured miss. It stays failed and is never retried, but it says nothing about later cases.
            failed++;
            save({ finished: true, failed: true, stage, class: failure });
            console.log(row.id, 'failed at', stage, failure);
            continue;
          }
          if (failure) throw Error(failure);
          const { answer, continuation } = event.result;
          // Never turn a substitute or ambiguity into consent.
          // A customer sees verified options, not the proposal. Model accuracy is reported separately.
          if (answer.kind !== 'recommendations' || !row.order) {
            save({ finished: true, tracked: false, outcome: answer.kind });
            stopped++;
            console.log(row.id, answer.kind);
            continue;
          }
          stage = 'selection';
          save({ simulated: 'choose-first' });
          const option = answer.options![0]!;
          const total = option.type === 'meal' ? option.meal.total : option.dish.price;
          const added = await turn({
            continuation,
            edit:
              option.type === 'meal'
                ? { action: 'meal', index: 0 }
                : { action: 'add', quantity: 1, dish_id: option.dish.dish_id },
          });
          assert(added.result.cart?.total === total);
          stage = 'preview';
          const preview = await act({ action: 'preview' });
          assert(preview.state === 'awaiting_approval' && preview.preview.total === total);
          const expected =
            option.type === 'meal'
              ? option.meal.items
              : [{ dish_id: option.dish.dish_id, quantity: 1, unit_price: option.dish.price }];
          assert(
            preview.preview.restaurant?.restaurant_id === option.restaurant.restaurant_id &&
              preview.preview.destination.address === 'Sample Lane' &&
              preview.preview.destination.city === city &&
              preview.preview.items.length === expected.length &&
              expected.every((i) =>
                preview.preview.items.some(
                  (j) =>
                    j.dish_id === i.dish_id && j.quantity === i.quantity && j.unit_price === i.unit_price,
                ),
              ),
          );
          stage = 'scripted human approval';
          save({ simulated: 'approve-reviewed-snapshot', total });
          approved = true;
          let receipt = await act({ action: 'approve', reference: preview.reference });
          if (total > 2000) {
            assert(receipt.state === 'reconfirmation_required' && receipt.total === total);
            assert.equal(
              (
                await service.db.$client.query('SELECT count(*)::int AS n FROM orders WHERE user_id=$1', [
                  owner,
                ])
              ).rows[0].n,
              0,
            );
            second++;
            save({ simulated: 'independent-reconfirmation', total });
            receipt = await act({ action: 'reconfirm', reference: receipt.reference });
          }
          assert(receipt.state === 'confirmed' && receipt.order.total === total);
          placed++;
          stage = 'tracking';
          const tracked = await act({ action: 'track', order_id: receipt.order.order_id });
          assert(tracked.state === 'tracking' && tracked.order.order_id === receipt.order.order_id);
          save({ finished: true, tracked: true, journeyMs: Math.round(performance.now() - started) });
          console.log(row.id, 'tracked');
        } catch {
          failed++;
          activeOwner = '';
          failure ??= approved ? 'uncertain' : 'infrastructure';
          save({ finished: true, failed: true, stage, class: failure });
          console.log(row.id, 'failed at', stage, failure);
          if (live) {
            console.log('Stopped: ' + failure + '. Remaining cases were not run.');
            return { failed, placed, stopped, summary: report() };
          }
        }
      }
    } finally {
      server.close();
      await service.close();
    }
  }
  console.log({ model: live?.model ?? 'scripted', sessions: rows.length, placed, stopped, failed, second });
  return { failed, placed, stopped, summary: report() };
}
