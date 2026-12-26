import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { expect, test } from 'vitest';
import { connect } from '../src/db/client.ts';
import { migrateDatabase } from '../src/db/maintenance.ts';
import { orderStatus } from '../src/db/schema.ts';
import { testUrl } from './fixture.ts';

const labels = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'];
const enumSql = 'SELECT unnest(enum_range(NULL::order_status)) AS label';

test('real PostgreSQL canonical enum, clean and populated legacy upgrade', async () => {
  const url = new URL(testUrl());
  const clean = connect(url.href);
  try {
    expect(orderStatus.enumValues).toEqual(labels);
    expect((await clean.$client.query(enumSql)).rows.map(r => r.label)).toEqual(labels);
    await clean.$client.query('CREATE DATABASE twiggy_upgrade');
  } finally { await clean.$client.end(); }
  url.pathname = '/twiggy_upgrade';
  const db = connect(url.href);
  try {
    // Run only the historical journal prefix in the second disposable database.
    const prefix = join(process.env.TEST_WORK!, 'phase1');
    mkdirSync(join(prefix, 'meta'), { recursive: true });
    const journal = JSON.parse(readFileSync('migrations/meta/_journal.json', 'utf8'));
    journal.entries = journal.entries.slice(0, 2);
    writeFileSync(join(prefix, 'meta/_journal.json'), JSON.stringify(journal));
    for (const { tag } of journal.entries) copyFileSync('migrations/' + tag + '.sql', join(prefix, tag + '.sql'));
    await migrate(db, { migrationsFolder: prefix });
    const pool = db.$client;
    const user = randomUUID();
    await pool.query("INSERT INTO users(id,kind) VALUES ($1,'evaluation')", [user]);
    for (const status of ['placed', 'preparing', 'out_for_delivery', 'delivered', 'cancelled']) {
      const cart = randomUUID(), confirmation = randomUUID();
      await pool.query('INSERT INTO carts(id,user_id,closed_at) VALUES ($1,$2,now())', [cart, user]);
      await pool.query(`INSERT INTO confirmations(id,user_id,cart_id,profile_version,snapshot,total,expires_at)
        VALUES ($1,$2,$3,1,'{}',100,now()+interval '1 hour')`, [confirmation,user,cart]);
      await pool.query(`INSERT INTO orders(user_id,cart_id,confirmation_id,status,total,destination,eta_minutes,cancelled_at)
        VALUES ($1,$2,$3,$4,100,'{}',20,$5)`, [user,cart,confirmation,status,status === 'cancelled' ? new Date() : null]);
    }
    // Stop at the previously deployed schema before applying both additive migrations.
    const deployed = JSON.parse(readFileSync('migrations/meta/_journal.json', 'utf8'));
    deployed.entries = deployed.entries.slice(0, 4);
    writeFileSync(join(prefix, 'meta/_journal.json'), JSON.stringify(deployed));
    for (const { tag } of deployed.entries.slice(2))
      copyFileSync('migrations/' + tag + '.sql', join(prefix, tag + '.sql'));
    await migrate(db, { migrationsFolder: prefix });
    expect((await pool.query('SELECT count(*)::int AS n FROM orders')).rows[0].n).toBe(5);
    await migrateDatabase(db);
    await migrateDatabase(db);
    await pool.query('SELECT parent_session_id, second_id, requests_reset FROM tokens, genie_approvals, groq_reservations LIMIT 0');
    expect((await pool.query(enumSql)).rows.map(r => r.label)).toEqual(labels);
    expect((await pool.query('SELECT status FROM orders ORDER BY status')).rows.map(r => r.status))
      .toEqual(labels.filter(label => label !== 'ACCEPTED'));
    await pool.query("UPDATE orders SET status='ACCEPTED' WHERE status='PLACED'");
    expect((await pool.query("UPDATE orders SET status=DEFAULT WHERE status='ACCEPTED' RETURNING status")).rows)
      .toEqual([{ status: 'PLACED' }]);
  } finally { await db.$client.end(); }
}, 30000);
