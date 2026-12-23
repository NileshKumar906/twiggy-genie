import { X509Certificate } from 'node:crypto';
import { isIP } from 'node:net';
import { z } from 'zod';

const environment = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']),
  DATABASE_URL: z.string().url(),
  PORT: z.string().regex(/^\d+$/).default('3000').transform(Number).pipe(z.int().min(1).max(65535)),
  HOST: z.string().default('127.0.0.1').refine(host => isIP(host) === 4),
  PUBLIC_ORIGIN: z.string().url().optional(),
  SIM_SECONDS_PER_MINUTE: z.string().regex(/^\d+$/).default('10').transform(Number).pipe(z.int().min(1).max(60)),
  PROBE_HOST: z.string().regex(/^[a-z0-9.-]+(?::\d{1,5})?$/).optional(),
  TRUSTED_PROXY: z.string().refine(value => value.split(',').every(ip => isIP(ip) !== 0 && !ip.includes('%'))).optional(),
  RAILWAY_EDGE_MODE: z.enum(['observe', 'enforce', 'isolated']).optional(),
});

// Messages may name variables but must never include their values.
export class ConfigError extends Error {}

// Maintenance jobs have no listener or ingress credentials.
export function readDatabaseConfig(env: NodeJS.ProcessEnv) {
  const { DATABASE_URL, DATABASE_CA } = env;
  if (!DATABASE_URL || !URL.canParse(DATABASE_URL)) throw new ConfigError('Invalid DATABASE_URL');
  const url = new URL(DATABASE_URL);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!['postgresql:', 'postgres:'].includes(url.protocol) || !url.username || !url.password || url.port === '0'
    || !/^\/[\w-]+$/.test(url.pathname) || !url.hostname || url.hash
    || (url.search && url.search !== '?sslmode=verify-full')
    || ((!local || DATABASE_CA) && url.search !== '?sslmode=verify-full')
    || env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    throw new ConfigError('Invalid DATABASE_URL or insecure remote connection');
  }
  // pg decodes URL credentials; reject broken percent escapes at startup.
  try {
    decodeURIComponent(url.username);
    decodeURIComponent(url.password);
  } catch { throw new ConfigError('Invalid DATABASE_URL encoding'); }
  const internal = /^[a-z0-9-]+\.railway\.internal$/i.test(url.hostname);
  if ((env.RAILWAY_PROJECT_ID && !internal) || (internal && !DATABASE_CA)) {
    throw new ConfigError('Railway requires private DATABASE_URL and DATABASE_CA');
  }
  let databaseCa: string | undefined;
  if (DATABASE_CA !== undefined) {
    try {
      const certificate = new X509Certificate(DATABASE_CA);
      if (!certificate.ca || certificate.toString().replace(/\s/g, '') !== DATABASE_CA.replace(/\s/g, '')) throw new Error();
      databaseCa = certificate.toString();
    } catch { throw new ConfigError('Invalid DATABASE_CA: expected one PEM CA certificate'); }
  }
  return { databaseUrl: DATABASE_URL, databaseCa };
}

export function readConfig(env: NodeJS.ProcessEnv) {
  const parsed = environment.safeParse(env);
  if (!parsed.success) throw new ConfigError('Invalid configuration: ' + parsed.error.issues.map(i => i.path[0]).join(', '));
  const { NODE_ENV, HOST, PORT, PUBLIC_ORIGIN, TRUSTED_PROXY, RAILWAY_EDGE_MODE: edge } = parsed.data;
  const production = NODE_ENV === 'production';
  if (env.RAILWAY_PROJECT_ID && (!production || !edge)) throw new ConfigError('Railway requires production and RAILWAY_EDGE_MODE');
  // Railway has no stable proxy-peer identity. A reviewed environment is the trust boundary.
  if (edge && env.RAILWAY_TCP_PROXY_DOMAIN) throw new ConfigError('Remove the public Railway TCP proxy');
  if (env.RAILWAY_PROJECT_ID && edge === 'enforce') throw new ConfigError('Use observe or isolated on Railway');
  if (edge === 'isolated' && (TRUSTED_PROXY || !env.RAILWAY_ENVIRONMENT_ID
    || env.RAILWAY_ENVIRONMENT_ID !== env.RAILWAY_TRUSTED_ENVIRONMENT_ID)) {
    throw new ConfigError('Review isolation and set RAILWAY_TRUSTED_ENVIRONMENT_ID; do not pin peers');
  }
  const origin = PUBLIC_ORIGIN ? new URL(PUBLIC_ORIGIN) : undefined;
  if (production && (origin?.protocol !== 'https:' || (!TRUSTED_PROXY && edge !== 'observe' && edge !== 'isolated'))
    || !production && (HOST !== '127.0.0.1' || origin || TRUSTED_PROXY || edge)) {
    throw new ConfigError('Invalid deployment configuration: check NODE_ENV, HOST, PUBLIC_ORIGIN, TRUSTED_PROXY');
  }
  if (origin && (origin.origin !== PUBLIC_ORIGIN || !origin.hostname)) throw new ConfigError('Invalid PUBLIC_ORIGIN');
  let probe: URL | undefined;
  if (parsed.data.PROBE_HOST) {
    try { probe = new URL('http://' + parsed.data.PROBE_HOST); } catch { throw new ConfigError('Invalid PROBE_HOST'); }
    if (!production || probe.host !== parsed.data.PROBE_HOST || probe.port === '0') throw new ConfigError('Invalid PROBE_HOST');
  }
  return { ...readDatabaseConfig(env), secondsPerMinute: parsed.data.SIM_SECONDS_PER_MINUTE,
    probe, production, host: HOST, port: PORT, origin, proxy: TRUSTED_PROXY, edge };
}
