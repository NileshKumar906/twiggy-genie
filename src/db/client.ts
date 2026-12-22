import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

export function connect(databaseUrl: string) {
  const pool = new Pool({
    connectionString: databaseUrl, max: 8, connectionTimeoutMillis: 3000,
    idleTimeoutMillis: 30000, statement_timeout: 10000, idle_in_transaction_session_timeout: 15000,
  });
  pool.on('error', () => console.error('Idle database connection lost'));
  return drizzle(pool);
}

export type Db = ReturnType<typeof connect>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
