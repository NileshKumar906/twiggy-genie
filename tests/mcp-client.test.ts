import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { expect, test } from 'vitest';
import { serverInfoSchema } from '../src/mcp/server.ts';
import { useServer } from './fixture.ts';

const fixture = useServer();

test.each([
  ['modern', '2026-07-28'],
  ['legacy', '2025-11-25'],
] as const)('official SDK: %s %s discovery and repeated calls', async (era, version) => {
  const client = new Client({ name: 'phase-zero-smoke', version: '1.0.0' }, {
    versionNegotiation: { mode: era === 'modern' ? { pin: version } : 'legacy' },
  });
  const transport = new StreamableHTTPClientTransport(new URL('/mcp', fixture.url), {
    requestInit: { headers: { Authorization: fixture.authorization } },
  });
  try {
    await client.connect(transport);
    expect(client.getProtocolEra()).toBe(era);
    expect(client.getNegotiatedProtocolVersion()).toBe(version);
    const { tools } = await client.listTools();
    expect(tools.map(tool => tool.name)).toEqual(['get_server_info']);
    expect(tools[0]).toMatchObject({
      annotations: { readOnlyHint: true },
      inputSchema: { type: 'object', additionalProperties: false },
      outputSchema: { type: 'object', required: ['name', 'version', 'phase'] },
    });
    for (let i = 0; i < 2; i++) {
      const result = await client.callTool({ name: 'get_server_info', arguments: {} });
      expect(result.isError).not.toBe(true);
      expect(serverInfoSchema.parse(result.structuredContent)).toEqual({
        name: 'twiggy-genie', version: '0.0.1', phase: 1,
      });
      expect(result.content).toEqual([{ type: 'text', text: 'twiggy-genie 0.0.1 (Phase 1)' }]);
      expect(transport.sessionId).toBeUndefined();
    }
  } finally {
    await client.close();
  }
});
