import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createApp } from '../src/app.ts';
import { seed } from '../src/db/maintenance.ts';
import { ProviderFailure, type Provider } from '../src/genie/provider.ts';
import { testUrl } from '../tests/test-url.ts';
import { focusEvidence } from './focus-evidence.ts';

// Loopback, disposable accounts only. The operator creates the single eligible account in the UI.
export async function browserSession(
  provider: Provider,
  exercise?: (url: string, email: string) => Promise<void>,
) {
  const email = 'genie-' + randomUUID() + '@example.com';
  mkdirSync('.local/eval', { recursive: true });
  const run = exercise ? randomUUID() : process.env.GENIE_EVIDENCE_RUN;
  if (!run || !/^[a-zA-Z0-9_-]{1,48}$/.test(run)) throw Error('Evidence ID required');
  const path = '.local/eval/browser-' + run + '.jsonl';
  writeFileSync(path, JSON.stringify({ model: provider.model, started: true }) + '\n', {
    flag: 'wx',
    flush: true,
    mode: 0o600,
  });
  const log = (data: object) =>
    appendFileSync(path, JSON.stringify(data) + '\n', { mode: 0o600, flush: true });
  let attempts = 0,
    next = 0,
    active = false,
    stopped = false;
  const select = (id: string): Provider => ({
    model: provider.model,
    localRanking: true,
    async complete(request) {
      const owner = await service.db.$client.query(
        "SELECT 1 FROM users WHERE id=$1 AND email=$2 AND kind='ordinary'",
        [id, email],
      );
      if (!owner.rowCount || stopped) throw new ProviderFailure('MODEL_UNAVAILABLE');
      if (active || attempts >= 5 || Date.now() < next) throw new ProviderFailure('MODEL_RATE_LIMIT');
      active = true;
      const attempt = ++attempts;
      try {
        log({ attempt, started: true });
        const result = await provider.complete({
          ...request,
          diagnose: (diagnostic) => log({ attempt, diagnostic }),
          onDispatch: (n) => {
            request.onDispatch?.(n);
            log({ attempt, reserved: n, dispatched: 1 });
          },
        });
        const { tool, original, normalized } = focusEvidence({}, result.call?.name, result.call?.args, []);
        log({ attempt, tool, original, normalized });
        return result;
      } finally {
        active = false;
        next = Date.now() + 61000;
        console.log('Attempt ' + attempt + '/5. Wait at least 61 seconds before the next AI turn.');
      }
    },
  });
  const service = createApp({ NODE_ENV: 'test', DATABASE_URL: testUrl() }, select, (m) => {
    log({
      outcome: m.outcome,
      code: m.code,
      tools: m.calls.map((c) => c.name),
      ms: m.elapsedMs,
      inferenceMs: m.inferenceMs,
      dispatched: m.dispatched ?? 0,
      usage: m.usage.input ? m.usage : null,
      unknown: !!m.dispatched && !m.usage.input,
    });
  });
  const server = service.app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    await seed(service.db);
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('No listener');
    const url = 'http://127.0.0.1:' + address.port;
    if (exercise) return await exercise(url, email);
    console.log(
      'Open ' + url + ' in a private window. Sign up as ' + email + ' with synthetic details only.',
    );
    console.log('Evidence: ' + path + '. Press Enter here to stop. No more than five AI attempts.');
    await once(process.stdin, 'data');
    process.stdin.pause();
  } finally {
    stopped = true;
    server.close();
    await service.close();
  }
}
