import { isIP } from 'node:net';
import { z } from 'zod';

const environment = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']),
  DATABASE_URL: z.string().url(),
  PORT: z.string().regex(/^\d+$/).default('3000').transform(Number).pipe(z.int().min(1).max(65535)),
  HOST: z.string().default('127.0.0.1').refine(host => isIP(host) === 4),
  PUBLIC_ORIGIN: z.string().url().optional(),
  SIM_SECONDS_PER_MINUTE: z.string().regex(/^\d+$/).default('3').transform(Number).pipe(z.int().min(1).max(60)),
  PROBE_HOST: z.string().regex(/^[a-z0-9.-]+(?::\d{1,5})?$/).optional(),
  TRUSTED_PROXY: z.string().refine(ip => isIP(ip) !== 0).optional(),
});

// Messages may name variables but must never include their values.
export class ConfigError extends Error {}

export function readConfig(env: NodeJS.ProcessEnv) {
  const parsed = environment.safeParse(env);
  if (!parsed.success) throw new ConfigError('Invalid configuration: ' + parsed.error.issues.map(i => i.path[0]).join(', '));
  const { NODE_ENV, DATABASE_URL, HOST, PORT, PUBLIC_ORIGIN, TRUSTED_PROXY } = parsed.data;
  const production = NODE_ENV === 'production';
  const url = new URL(DATABASE_URL);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!['postgresql:', 'postgres:'].includes(url.protocol) || !url.username || !url.password || url.port === '0'
    || !/^\/[\w-]+$/.test(url.pathname) || !url.hostname || url.hash
    || (url.search && url.search !== '?sslmode=verify-full')
    || (!local && url.search !== '?sslmode=verify-full')) {
    throw new ConfigError('Invalid DATABASE_URL or insecure remote connection');
  }
  // pg decodes URL credentials; reject broken percent escapes at startup.
  try {
    decodeURIComponent(url.username);
    decodeURIComponent(url.password);
  } catch { throw new ConfigError('Invalid DATABASE_URL encoding'); }
  const origin = PUBLIC_ORIGIN ? new URL(PUBLIC_ORIGIN) : undefined;
  if (production && (origin?.protocol !== 'https:' || !TRUSTED_PROXY)
    || !production && (HOST !== '127.0.0.1' || origin || TRUSTED_PROXY)) {
    throw new ConfigError('Invalid deployment configuration: check NODE_ENV, HOST, PUBLIC_ORIGIN, TRUSTED_PROXY');
  }
  if (origin && (origin.origin !== PUBLIC_ORIGIN || !origin.hostname)) throw new ConfigError('Invalid PUBLIC_ORIGIN');
  let probe: URL | undefined;
  if (parsed.data.PROBE_HOST) {
    try { probe = new URL('http://' + parsed.data.PROBE_HOST); } catch { throw new ConfigError('Invalid PROBE_HOST'); }
    if (!production || probe.host !== parsed.data.PROBE_HOST || probe.port === '0') throw new ConfigError('Invalid PROBE_HOST');
  }
  return { secondsPerMinute: parsed.data.SIM_SECONDS_PER_MINUTE, probe, production, host: HOST, port: PORT, databaseUrl: DATABASE_URL, origin, proxy: TRUSTED_PROXY };
}
