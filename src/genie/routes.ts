import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import type { Identity } from '../auth/tokens.ts';
import { logFailure } from '../log.ts';
import { execute } from './controller.ts';
import { fresh, reply, turn, type Conversation, type Metrics, type progress } from './contracts.ts';
import { connectCommerce, endpoint } from './mcp.ts';
import type { Provider } from './provider.ts';

type Delegate = (identity: Identity) => Promise<{ token: string; revoke(): Promise<void> } | undefined>;
type Thread = { revision: string; state: Conversation; until: number };

export function genieRoutes(provider: Provider | undefined, origin: URL | undefined, delegate: Delegate,
  record: (metrics: Metrics) => void = metrics => console.info(JSON.stringify({ event: 'genie', ...metrics }))) {
  const threads = new Map<string, Thread>();
  const active = new Map<string, { session: string; abort: AbortController }>();
  function forget({ userId, tokenId }: Identity) {
    threads.delete(tokenId);
    const running = active.get(userId);
    if (running?.session === tokenId) running.abort.abort();
  }
  async function handle(identity: Identity, req: Request, res: Response) {
    const input = turn.parse(req.body);
    if (!provider) { res.status(503).json({ error: 'GENIE_DISABLED' }); return; }
    const { userId, tokenId } = identity;
    if (active.has(userId) || active.size >= 8) {
      res.set('Retry-After', '2').status(429).json({ error: 'GENIE_BUSY' }); return;
    }
    for (const [id, thread] of threads) if (thread.until <= Date.now()) threads.delete(id);
    const prior = threads.get(tokenId);
    if (input.continuation && input.continuation !== prior?.revision) {
      res.status(409).json({ error: 'STALE_CONVERSATION' }); return;
    }
    const state = input.continuation && prior ? prior.state : fresh();
    // Consume before the first await. A lost response requires a new read-only conversation.
    threads.delete(tokenId);
    const abort = new AbortController();
    active.set(userId, { session: tokenId, abort });
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(30000)]);
    const disconnect = () => abort.abort();
    res.once('close', disconnect);
    let credential: Awaited<ReturnType<Delegate>>;
    try {
      if (res.destroyed) return;
      const url = endpoint(origin, req.socket.localPort);
      credential = await delegate(identity);
      if (!credential) { res.status(401).json({ error: 'SESSION_EXPIRED' }); return; }
      const bearer = credential.token;
      const events: z.infer<typeof progress>[] = [];
      const { answer, cart, metrics } = await execute(input, state, provider,
        () => connectCommerce(url, bearer, signal), signal, event => events.push(event));
      await credential.revoke();
      credential = undefined;
      record(metrics);
      if (res.destroyed) return;
      if (abort.signal.aborted) { res.status(401).json({ error: 'SESSION_EXPIRED' }); return; }
      const revision = randomUUID();
      const output = reply.parse({ answer, cart, continuation: revision, progress: events,
        checkout: { state: 'unavailable' } });
      if (threads.size >= 512) threads.delete(threads.keys().next().value!);
      threads.set(tokenId, { state, revision, until: Date.now() + 20 * 60000 });
      res.json(output);
    } finally {
      res.off('close', disconnect);
      try { await credential?.revoke(); }
      catch (e) { logFailure('genie revoke', e); }
      active.delete(userId);
    }
  }
  return { forget, handle };
}
