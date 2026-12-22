import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { deploymentContract } from './deployment-contract.ts';
import { runInspector } from './inspector-client.ts';

async function main() {
  const [base, consent, ...flags] = process.argv.slice(2);
  if (!base || !URL.canParse(base) || new URL(base).origin !== base || !base.startsWith('https://')
    || process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0' || consent !== '--simulate'
    || flags.some(flag => !['--restart', '--inspector'].includes(flag))) {
    console.error('Usage: npm run verify:public -- https://YOUR-HOST --simulate [--restart] [--inspector]');
    process.exitCode = 1;
    return;
  }
  await deploymentContract(base, flags.includes('--restart') ? async () => {
    const input = createInterface({ input: process.stdin, output: process.stdout });
    try {
      await input.question('Restart the web deployment now. Check it is healthy, then press Enter: ');
      return base;
    } finally { input.close(); }
  } : undefined);
  console.log('HTTPS, probes, auth, token shape, SSE and reconfirmation passed');
  if (flags.includes('--inspector')) {
    const work = await mkdtemp(join(tmpdir(), 'twiggy-inspector-'));
    try { await runInspector(base, work); }
    finally { await rm(work, { recursive: true, force: true }); }
  }
}

main().catch(() => {
  // SDK and assertion errors can include sensitive request or response data.
  console.error('Public verification failed. Check deployment health and sanitized logs.');
  process.exitCode = 1;
});
