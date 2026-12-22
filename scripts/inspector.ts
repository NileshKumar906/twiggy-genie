// Run only via scripts/test.ts --inspector (disposable cluster). The CLI and runtime are separate installs.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { discover, evaluation, finish, prepare } from './mcp-contract.ts';
import { testUrl } from '../tests/test-url.ts';

const modules = resolve('.local/inspector/node_modules');
const node = process.env.INSPECTOR_NODE ?? (process.platform === 'win32'
  ? join(modules, 'node-win-x64/bin/node.exe') : process.execPath);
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

// Supply the temporary bearer through stdin, never the OS command line, logs or a catalog file.
function inspector(mode: 'cli' | 'web', era: string, authorization: string, args: string[], webPort?: number) {
  const entry = join(modules, '@modelcontextprotocol/inspector/clients', mode, 'build/index.js');
  const launch = `const args=JSON.parse(require('node:fs').readFileSync(0,'utf8'));
    process.argv.push(...args); import(require('node:url').pathToFileURL(process.argv[1]).href)`;
  const child = spawn(node, ['-e', launch, entry], { windowsHide: true, timeout: mode === 'cli' ? 30000 : 240000,
    env: { ...process.env, TEST_DATABASE_URL: '', MCP_AUTO_OPEN_ENABLED: process.env.MCP_INSPECTOR_API_TOKEN ? 'false' : 'true',
      MCP_STORAGE_DIR: work, MCP_INSPECTOR_SECRET_STORE: 'memory', CLIENT_PORT: webPort?.toString(),
      SERVER_PORT: '0', MCP_APP_ORIGIN_PORT: '0',
      MCP_CATALOG_PATH: mode === 'cli' ? join(work, 'catalog.json') : undefined } });
  child.stdin.end(JSON.stringify(['--server-url', base + '/mcp', '--transport', 'http', '--protocol-era', era,
    '--header', 'Authorization: ' + authorization, ...args]));
  return child;
}

async function contract(era: string) {
  const auth = await evaluation(base);
  async function invoke(method: string, name?: string, args: Record<string, unknown> = {}) {
    const flags = ['--method', method, '--format', 'json'];
    if (method === 'tools/list') flags.push('--strict');
    if (name) flags.push('--tool-name', name);
    for (const [key, value] of Object.entries(args)) flags.push('--tool-arg', key + '=' + String(value));
    const child = inspector('cli', era, auth, flags);
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const [code] = await once(child, 'close');
    if (code !== 0) {
      console.error('Inspector failure', era, method, name, code);
      throw new Error('Inspector exited unsuccessfully');
    }
    const envelope = JSON.parse(stdout);
    if (method === 'tools/list') console.log('Strict discovery diagnostics:', stderr.trim() ? 'present' : 'none');
    const result = envelope.result ?? envelope;
    if (result.isError) throw new Error('Unexpected refusal');
    console.log('Inspector CLI', era, name ?? method, 'OK', Object.keys(result).join(','));
    return result;
  }
  const list = await invoke('tools/list');
  discover(list.tools);
  const call = async (name: string, args?: Record<string, unknown>) => {
    const r = await invoke('tools/call', name, args);
    return r.structuredContent ?? JSON.parse(r.content[0].text);
  };
  await finish(call, await prepare(call));
  console.log(era, 'contract passed');
}

try {
  console.log('Compiled runtime seed', await seed(service.db));
  if (process.argv.includes('--web')) {
    const auth = await evaluation(base);
    const probe = createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const socket = probe.address();
    probe.close();
    if (!socket || typeof socket === 'string') throw new Error('No UI port');
    const child = inspector('web', 'modern', auth, [], socket.port);
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => {
      for (const url of String(chunk).match(/https?:\/\/(?:localhost|127\.0\.0\.1):\d+/g) ?? []) console.log('Inspector UI', url);
      if (String(chunk).startsWith('Error:')) console.error('Inspector web failed to start');
    });
    const [code] = await once(child, 'close');
    if (code) throw new Error('Inspector web exited unsuccessfully');
  } else {
    for (const era of ['modern', 'legacy']) await contract(era);
  }
} catch (error) {
  console.error('Inspector contract failed:', error instanceof Error ? error.name : 'Unknown');
  process.exitCode = 1;
} finally {
  server.close();
  await service.close();
}
