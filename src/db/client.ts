import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

export function connect(databaseUrl: string, ca?: string, max = 8) {
  const url = new URL(databaseUrl);
  const verified = url.search === '?sslmode=verify-full';
  // pg parses URL options last; don't let sslmode replace the pinned CA.
  if (verified) url.search = '';
  const pool = new Pool({
    connectionString: url.href, max, connectionTimeoutMillis: 3000,
    ...(verified ? { ssl: { rejectUnauthorized: true, ...(ca ? { ca } : {}) } } : {}),
    idleTimeoutMillis: 30000, statement_timeout: 10000, idle_in_transaction_session_timeout: 15000,
  });
  pool.on('error', () => console.error('Idle database connection lost'));
  return drizzle(pool);
}

export type Db = ReturnType<typeof connect>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
