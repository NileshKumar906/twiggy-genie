import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { once } from 'node:events';
import { connect } from '../src/db/client.ts';
import { migrateDatabase } from '../src/db/maintenance.ts';
import { configureTestTls, verifyTestTls } from './test-tls.ts';

// Always provision a private SCRAM cluster. Never use a caller's DB or drop any database.
async function run() {
  // Synthetic smoke and configuration checks require neither catalogue files nor a disposable cluster.
  if (process.argv[2] === '--genie-eval' && ['--free-smoke', '--free-check'].includes(process.argv[3] ?? '')) {
    const args = process.argv.slice(3);
    if (args.length !== 1 && !(args.length === 2 && args[0] === '--free-smoke' && args[1] === '--live'))
      throw new Error('Invalid smoke arguments');
    const { smokeOrCheck } = await import('./free-eval.ts');
    try { await smokeOrCheck(args[0]!.slice(7)); }
    catch { console.error('Free provider check failed. Check local configuration, permissions, quota and authorization.'); process.exitCode = 1; }
    return;
  }
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const address = socket.address();
  socket.close();
  if (!address || typeof address === 'string') throw new Error('Port unavailable');
  const root = realpathSync(tmpdir());
  const work = mkdtempSync(join(root, 'twiggy-test-'));
  const cluster = join(work, 'pg');
  const password = randomBytes(32).toString('hex');
  const pwfile = join(work, 'initial-password');
  const postgresEnv = { ...process.env };
  for (const key of Object.keys(postgresEnv)) if (key.startsWith('GENIE_')) delete postgresEnv[key];
  const common = { windowsHide: true, timeout: 60000, stdio: 'pipe', env: postgresEnv } as const;
  let running = false;
  try {
    writeFileSync(pwfile, password, { flag: 'wx', mode: 0o600 });
    execFileSync('initdb', ['-D', cluster, '-U', 'twiggy_test', '--auth=scram-sha-256',
      '--pwfile=' + pwfile, '--no-locale', '-E', 'UTF8', '--no-sync'], common);
    unlinkSync(pwfile);
    const tls = process.argv[2] === '--tls';
    if (tls) configureTestTls(cluster);
    execFileSync('pg_ctl', ['-D', cluster, '-l', join(work, 'pg.log'), '-o',
      '-h 127.0.0.1 -p ' + address.port + (tls ? ' -c ssl=on' : '') + (process.platform === 'win32' ? '' : " -c unix_socket_directories=''"),
      '-w', 'start'], { ...common, stdio: 'ignore' });
    running = true;
    const base = `postgresql://twiggy_test:${password}@127.0.0.1:${address.port}/`;
    const admin = connect(base + 'postgres');
    try {
      await admin.$client.query('CREATE DATABASE twiggy_test');
    } finally { await admin.$client.end(); }
    const testUrl = base + 'twiggy_test';
    if (tls) return await verifyTestTls(cluster, testUrl);
    const db = connect(testUrl);
    try {
      await migrateDatabase(db);
      console.log('Clean PostgreSQL migration passed');
    } finally { await db.$client.end(); }
    const args = ['--browser', '--demo'].includes(process.argv[2] ?? '')
      ? ['--experimental-strip-types', 'scripts/browser-test.ts', process.argv[2]!]
      : process.argv[2] === '--genie-eval'
      ? ['--experimental-strip-types', 'scripts/genie-eval.ts', ...process.argv.slice(3)]
      : process.argv[2] === '--benchmark'
      ? ['--experimental-strip-types', 'scripts/benchmark.ts', ...process.argv.slice(3)]
      : process.argv[2] === '--inspector'
      ? ['--experimental-strip-types', 'scripts/inspector.ts', ...process.argv.slice(3)]
      // Don't scan ignored audit copies or start a PostgreSQL-backed worker per logical CPU.
      : ['node_modules/vitest/vitest.mjs', 'run', '--dir', 'tests', '--maxWorkers=4', '--testTimeout=15000', ...process.argv.slice(2)];
    const result = spawnSync(process.execPath, args, {
      stdio: 'inherit', env: { ...process.env, NODE_ENV: 'test', DATABASE_URL: '', TEST_DATABASE_URL: testUrl, TEST_WORK: work },
    });
    process.exitCode = result.status ?? 1;
  } finally {
    if (!running && existsSync(join(work, 'pg.log'))) console.error(readFileSync(join(work, 'pg.log'), 'utf8'));
    if (running || existsSync(join(cluster, 'postmaster.pid'))) {
      execFileSync('pg_ctl', ['-D', cluster, '-w', '-m', 'fast', 'stop'], common);
    }
    if (dirname(realpathSync(work)) === root && realpathSync(work) === work) {
      rmSync(work, { recursive: true, maxRetries: 3 });
    }
  }
}

run().catch(error => {
  if (error instanceof Error && 'stderr' in error) console.error(String(error.stderr));
  console.error('Isolated PostgreSQL test setup failed. Check initdb/pg_ctl on PATH and temp directory permissions.');
  process.exitCode = 1;
});
