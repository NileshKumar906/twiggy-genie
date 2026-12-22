// Optional isolated integration check: npm run build && npm test -- --tls (OpenSSL 3).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readDatabaseConfig } from '../src/config/env.ts';
import { connect } from '../src/db/client.ts';

export function configureTestTls(cluster: string) {
  const run = (...args: string[]) => execFileSync(process.env.OPENSSL_BIN || 'openssl', args,
    { cwd: cluster, windowsHide: true, timeout: 15000, stdio: 'pipe' });
  const request = ['req', '-new', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-noenc'];
  run(...request, '-x509', '-days', '1', '-subj', '/CN=Disposable CA', '-addext', 'basicConstraints=critical,CA:TRUE',
    '-keyout', 'test-ca.key', '-out', 'test-ca.crt');
  run(...request, '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost',
    '-keyout', 'server.key', '-out', 'server.csr');
  chmodSync(join(cluster, 'server.key'), 0o600);
  run('x509', '-req', '-in', 'server.csr', '-CA', 'test-ca.crt', '-CAkey', 'test-ca.key', '-CAcreateserial',
    '-days', '1', '-copy_extensions', 'copy', '-out', 'server.crt');
}

export async function verifyTestTls(cluster: string, url: string) {
  const DATABASE_CA = readFileSync(join(cluster, 'test-ca.crt'), 'utf8');
  const ip = url + '?sslmode=verify-full';
  const DATABASE_URL = ip.replace('@127.0.0.1:', '@localhost:');
  async function check(databaseUrl: string, ca?: string) {
    const config = readDatabaseConfig({ DATABASE_URL: databaseUrl, DATABASE_CA: ca });
    const db = connect(config.databaseUrl, config.databaseCa);
    try {
      const result = await db.$client.query('SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()');
      assert.equal(result.rows[0].ssl, true);
    } finally { await db.$client.end(); }
  }
  await check(DATABASE_URL, DATABASE_CA);
  await assert.rejects(check(ip, DATABASE_CA), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' });
  await assert.rejects(check(DATABASE_URL), /certificate|issuer/i);
  for (const command of ['migrate', 'seed', 'cleanup']) {
    execFileSync(process.execPath, ['dist/db/cli.js', command], { windowsHide: true, timeout: 30000,
      env: { ...process.env, NODE_ENV: 'production', DATABASE_URL, DATABASE_CA }, stdio: 'inherit' });
  }
  console.log('Verified PostgreSQL TLS, rejected wrong hostname and untrusted CA, compiled maintenance passed');
}
