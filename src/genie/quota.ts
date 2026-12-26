import { and, eq, gt, isNull, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.ts';
import { inference } from '../db/schema.ts';
import { databaseTime } from '../domain/context.ts';
import { type Reserve } from './groq.ts';
import { ProviderFailure } from './provider.ts';

const minute = 60000, day = 1440 * minute;
export const limits = { rpm: 10, rpd: 100, tpm: 8000, tpd: 200000 };
export class Capacity extends ProviderFailure {
  readonly transient: boolean;
  constructor(transient: boolean) {
    super('MODEL_RATE_LIMIT');
    this.transient = transient;
  }
}

// Groq sends durations (e.g. 2m59.56s), not a calendar reset time.
function duration(raw: string | null) {
  if (!raw || !/^(?:\d+(?:\.\d+)?(?:ms|s|m|h|d))+$/.test(raw)) return;
  const unit: Record<string, number> = { ms: 1, s: 1000, m: minute, h: minute * 60, d: day };
  const ms = Array.from(raw.matchAll(/([\d.]+)(ms|s|m|h|d)/g))
    .reduce((sum, m) => sum + Number(m[1]) * unit[m[2]!]!, 0);
  return Number.isSafeInteger(Math.ceil(ms)) && ms > 0 ? Math.ceil(ms) : undefined;
}
function hints(response: Response, now: number) {
  const get = (key: string) => response.headers.get(key);
  const number = (key: string) => {
    const value = get(key);
    return value && /^\d{1,9}$/.test(value) ? Number(value) : undefined;
  };
  const remaining = (key: string) => number('x-ratelimit-remaining-' + key) ?? number('x-ratelimit-limit-' + key);
  const requests = duration(get('x-ratelimit-reset-requests'));
  const tokens = duration(get('x-ratelimit-reset-tokens'));
  const after = get('retry-after');
  const wait = after && /^\d+(?:\.\d+)?$/.test(after) ? Math.ceil(Number(after) * 1000)
    : after ? Date.parse(after) - now : 0;
  const delay = wait > 0 ? wait : response.status === 429 ? Math.max(minute, tokens ?? 0, requests ?? 0) : 0;
  return { blockedUntil: delay ? new Date(now + delay) : null,
    requestsLeft: remaining('requests') ?? null, requestsReset: new Date(now + (requests ?? day)),
    tokensLeft: remaining('tokens') ?? null, tokensReset: new Date(now + (tokens ?? minute)) };
}

// One shared organization pool for all allowlisted models. No network I/O under this lock.
export function ledger(db: Db, clock: (tx: Tx) => Promise<Date> = databaseTime,
  caps = limits): Reserve {
  async function locked<T>(run: (tx: Tx, now: Date) => Promise<T>) {
    return db.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(492819, 4)`);
      return run(tx, await clock(tx));
    });
  }
  return async (model, tokens) => {
    if (!Number.isSafeInteger(tokens) || tokens <= 0 || tokens > caps.tpm) throw new Capacity(false);
    const id = await locked(async (tx, at) => {
      const now = at.getTime();
      const history = await tx.select().from(inference).where(or(
        gt(inference.createdAt, new Date(now - day - 10000)), gt(inference.settledAt, new Date(now - day)),
        gt(inference.blockedUntil, at), gt(inference.requestsReset, at), gt(inference.tokensReset, at)));
      // Unknown outcomes occupy the entire request deadline in addition to the window.
      const end = (row: typeof history[number]) => row.settledAt?.getTime() ?? row.createdAt.getTime() + 10000;
      const sum = (rows: typeof history) => rows.reduce((n, r) => n + r.tokens, 0);
      const daily = history.filter(r => end(r) > now - day);
      const recent = daily.filter(r => end(r) > now - minute);
      if (daily.length >= caps.rpd || sum(daily) + tokens > caps.tpd) throw new Capacity(false);
      for (const r of history) {
        if (r.blockedUntil && r.blockedUntil > at) throw new Capacity(false);
        // Don't spend a stale header twice. Count all newer and overlapping reservations.
        if (!r.settledAt) continue;
        const others = history.filter(o => o.id !== r.id && end(o) >= r.createdAt.getTime());
        if (r.requestsReset && r.requestsReset > at && r.requestsLeft !== null && others.length >= r.requestsLeft)
          throw new Capacity(false);
        if (r.tokensReset && r.tokensReset > at && r.tokensLeft !== null && sum(others) + tokens > r.tokensLeft)
          throw new Capacity(true);
      }
      if (recent.length >= caps.rpm || sum(recent) + tokens > caps.tpm) throw new Capacity(true);
      const [row] = await tx.insert(inference).values({ model, tokens, createdAt: at }).returning({ id: inference.id });
      return row!.id;
    });
    return async (response, usage) => locked(async (tx, at) => {
      const rows = await tx.update(inference).set({ ...hints(response, at.getTime()), settledAt: at,
        tokens: usage ? Math.max(1, usage.input - usage.cached + usage.output) : tokens })
        .where(and(eq(inference.id, id), isNull(inference.settledAt))).returning({ id: inference.id });
      if (!rows.length) throw new ProviderFailure('MODEL_UNAVAILABLE');
    });
  };
}
