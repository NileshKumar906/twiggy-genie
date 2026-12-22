// Run only via scripts/test.ts --inspector (disposable cluster). The CLI and runtime are separate installs.
import { once } from 'node:events';
import { resolve } from 'node:path';
import { runInspector } from './inspector-client.ts';
import { pathToFileURL } from 'node:url';
import { testUrl } from '../tests/test-url.ts';

const runtime = (file: string) => import(pathToFileURL(resolve('.local/runtime/dist', file)).href);
const { createApp }: typeof import('../src/app.ts') = await runtime('app.js');
const { seed }: typeof import('../src/db/maintenance.ts') = await runtime('db/maintenance.js');
const service = createApp({ NODE_ENV: 'test', DATABASE_URL: testUrl(), SIM_SECONDS_PER_MINUTE: '60' });
const server = service.app.listen(0, '127.0.0.1');
await once(server, 'listening');
const address = server.address();
if (!address || typeof address === 'string') throw new Error('Missing listener');
const base = 'http://127.0.0.1:' + address.port;
const work = process.env.TEST_WORK!;

try {
  console.log('Compiled runtime seed', await seed(service.db));
  await runInspector(base, work, process.argv.includes('--web'));
} catch (error) {
  console.error('Inspector contract failed:', error instanceof Error ? error.name : 'Unknown');
  process.exitCode = 1;
} finally {
  server.close();
  await service.close();
}
