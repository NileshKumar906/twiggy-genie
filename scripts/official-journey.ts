// Only scripted decisions and simulated human events against the test harness DB.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createApp } from '../src/app.ts';
import { seed } from '../src/db/maintenance.ts';
import { evaluationInput } from '../src/domain/profile.ts';
import type { GenieEvent, GenieTurn, CheckoutAction, CheckoutReply } from '../src/genie/browser.ts';
import type { Provider } from '../src/genie/provider.ts';
import { testUrl } from '../tests/test-url.ts';

type Case = {
  id: string;
  text: string;
  profile: unknown;
  decision: Provider;
  verify: (event: Extract<GenieEvent, { type: 'final' }>) => boolean;
};

export async function journeys(rows: Case[]) {
  let placed = 0,
    stopped = 0,
    failed = 0,
    second = 0;
  // Separate batches keep normal signup, turn and checkout limits intact.
  for (let offset = 0; offset < rows.length; offset += 8) {
    let current: Case;
    const service = createApp(
      { NODE_ENV: 'test', DATABASE_URL: testUrl() },
      {
        model: 'scripted',
        complete: (request) => current.decision.complete(request),
      },
      () => {},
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
        let cookie = '',
          stage = 'signup';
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
          stage = 'discovery';
          const event = await turn({ message: row.text });
          assert(row.verify(event) && event.result.cart?.empty);
          const { answer, continuation } = event.result;
          // Never turn a substitute or ambiguity into consent.
          if (answer.kind !== 'recommendations') {
            stopped++;
            console.log(row.id, answer.kind);
            continue;
          }
          stage = 'selection';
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
          stage = 'scripted human approval';
          let receipt = await act({ action: 'approve', reference: preview.reference });
          if (total > 2000) {
            assert(receipt.state === 'reconfirmation_required' && receipt.total === total);
            assert.equal(
              (await service.db.$client.query('SELECT count(*)::int AS n FROM orders')).rows[0].n,
              placed,
            );
            second++;
            receipt = await act({ action: 'reconfirm', reference: receipt.reference });
          }
          assert(receipt.state === 'confirmed' && receipt.order.total === total);
          placed++;
          stage = 'tracking';
          const tracked = await act({ action: 'track', order_id: receipt.order.order_id });
          assert(tracked.state === 'tracking' && tracked.order.order_id === receipt.order.order_id);
          console.log(row.id, 'tracked');
        } catch {
          failed++;
          console.log(row.id, 'failed at', stage);
        }
      }
    } finally {
      server.close();
      await service.close();
    }
  }
  console.log({ scriptedSessions: rows.length, placed, stopped, failed, second });
  if (failed) process.exitCode = 1;
}
