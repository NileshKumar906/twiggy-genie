import { z } from 'zod';
import type { Db } from '../db/client.ts';
import { groq } from './groq.ts';
import { ledger } from './quota.ts';
import type { Provider } from './provider.ts';

// Fail closed for inference, not for the rest of the application. Only explicitly
// authorized demo identities can spend shared capacity or send shopping context.
export function webProvider(env: NodeJS.ProcessEnv, db: Db): (id: string) => Provider | undefined {
  const allowed = z.array(z.uuid()).min(1).max(100).safeParse(env.GENIE_DEMO_USERS?.split(','));
  if (!allowed.success || env.GENIE_ALLOW_DATA !== 'demo' || env.GENIE_MODE !== 'free-only') return () => undefined;
  try {
    const provider = groq(env, ledger(db));
    return id => allowed.data.includes(id) ? provider : undefined;
  } catch { return () => undefined; }
}
