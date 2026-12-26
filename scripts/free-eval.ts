import { z } from 'zod';
import { readDatabaseConfig } from '../src/config/env.ts';
import { connect } from '../src/db/client.ts';
import { freeConfig, freeModels, groq, requestCeiling } from '../src/genie/groq.ts';
import { ledger } from '../src/genie/quota.ts';
import { ProviderFailure, type Provider } from '../src/genie/provider.ts';

export function quotaDatabase(env: NodeJS.ProcessEnv) {
  const { databaseUrl } = readDatabaseConfig({ ...env, DATABASE_URL: env.GENIE_QUOTA_DATABASE_URL ?? '' });
  if (new URL(databaseUrl).hostname !== '127.0.0.1') throw new Error('Use a persistent local quota database');
  return connect(databaseUrl, undefined, 1);
}

export function plan(suite: string, turns: number, models: number) {
  const requests = turns * models;
  const smoke = suite === 'smoke';
  console.log(JSON.stringify({ suite, models, maximumRequests: requests,
    estimatedTokens: requests * (smoke ? 850 : 2000), reservationCeiling: requests * requestCeiling,
    assumption: smoke ? '250 input + 600 output' : '1400 input + 600 output per decision; deterministic turns use zero',
    live: process.argv.includes('--live') }));
}

export async function authorized(suite: string, run: (providers: Provider[]) => Promise<void>) {
  const env = process.env;
  const { model } = freeConfig(env);
  if (env.GENIE_ALLOW_DATA !== suite || env.GENIE_AUTHORIZE_RUN !== 'yes')
    throw new Error('Run and data approval required');
  const db = quotaDatabase(env);
  try {
    const reserve = ledger(db);
    const models = suite === 'compare' ? freeModels : [model];
    await run(models.map(m => groq({ ...env, GENIE_MODEL: m }, reserve)));
  } finally { await db.$client.end(); }
}

export async function smokeOrCheck(suite: string) {
  if (suite === 'check') {
    const { model } = freeConfig(process.env);
    const db = quotaDatabase(process.env);
    try {
      const result = await db.$client.query(`SELECT has_table_privilege('groq_reservations','SELECT')
        AND has_table_privilege('groq_reservations','INSERT')
        AND has_table_privilege('groq_reservations','UPDATE') AS ok`);
      if (!result.rows[0].ok) throw new Error('Missing grants');
      if (process.env.GENIE_LEDGER_SUMMARY === 'yes') {
        const history = await db.$client.query(`SELECT tokens AS accounted_or_reserved,
          settled_at IS NOT NULL AS response_recorded, blocked_until IS NOT NULL AS block_recorded,
          requests_left IS NOT NULL OR tokens_left IS NOT NULL AS quota_headers
          FROM groq_reservations ORDER BY created_at DESC LIMIT 6`);
        console.log(JSON.stringify({ latestFirst: history.rows }));
      }
      console.log(JSON.stringify({ model, localConfiguration: 'valid', inference: false, billingVerifiedByApi: false }));
    } finally { await db.$client.end(); }
    return;
  }
  plan('smoke', 1, 1);
  if (!process.argv.includes('--live')) return;
  await authorized('smoke', async providers => {
    const schema = z.strictObject({ quantity: z.int().positive() });
    const start = performance.now();
    let reserved = 0;
    const result = await providers[0]!.complete({ instructions: 'Extract the requested quantity. Use the count_items function.',
      onDispatch: n => { reserved = n; },
      context: 'Two imaginary moon cakes, please.', steps: [], signal: AbortSignal.timeout(10000),
      tools: [{ name: 'count_items', description: 'Return the item count.', schema, parameters: z.toJSONSchema(schema) }] })
      .catch(error => {
        console.error(JSON.stringify({ ok: false, code: error instanceof ProviderFailure ? error.message : 'MODEL_UNAVAILABLE',
          usage: error instanceof ProviderFailure ? error.usage : undefined, requests: reserved ? 1 : 0, reserved }));
        throw error;
      });
    const ok = result.call?.args.quantity === 2;
    console.log(JSON.stringify({ model: providers[0]!.model, ok, requests: 1, usage: result.usage,
      quotaTokens: result.usage.input - result.usage.cached + result.usage.output, ms: Math.round(performance.now() - start) }));
    if (!ok) process.exitCode = 1;
  });
}
