import { type McpRequestContext } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { toolServer } from './safely.ts';

const info = { name: 'twiggy-genie', version: '0.0.1' };

export const serverInfoSchema = z.strictObject({
  name: z.literal(info.name),
  version: z.literal(info.version),
  phase: z.literal(1),
});

// One fresh server per request, including for initialization-era clients.
export function buildServer({ authInfo }: McpRequestContext) {
  if (!authInfo?.clientId) throw new Error('Missing authenticated caller');
  return toolServer(info, register => register('get_server_info', {
    description: 'Return the name, version and phase of this authenticated server.',
    inputSchema: z.strictObject({}),
    outputSchema: serverInfoSchema,
    annotations: { readOnlyHint: true },
  }, async () => ({
    content: [{ type: 'text', text: `${info.name} ${info.version} (Phase 1)` }],
    structuredContent: { ...info, phase: 1 as const },
  })));

}
