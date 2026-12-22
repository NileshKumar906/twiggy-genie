import {
  McpServer, MissingRequiredClientCapabilityError, UrlElicitationRequiredError, type CallToolResult,
} from '@modelcontextprotocol/server';
import type { z } from 'zod';
import { DomainError, errorBody } from '../domain/errors.ts';
import { logFailure } from '../log.ts';

type Register = (
  name: string,
  config: { inputSchema: z.ZodObject; outputSchema?: z.ZodObject; description?: string;
    annotations?: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean } },
  run: (args: Record<string, unknown>) => Promise<CallToolResult>,
) => void;

// Tool definitions receive only this registrar, never the unguarded SDK registration API.
export function toolServer(info: { name: string; version: string }, define: (register: Register) => void) {
  const server = new McpServer(info);
  define((name, config, run) => {
    server.registerTool(name, config, async args => {
      try {
        return await run(args);
      } catch (error) {
        // The SDK special-cases these signals. Keep their protocol data, never a custom exception message.
        if (error instanceof UrlElicitationRequiredError) throw new UrlElicitationRequiredError(error.elicitations);
        if (error instanceof MissingRequiredClientCapabilityError) {
          throw new MissingRequiredClientCapabilityError({ requiredCapabilities: error.requiredCapabilities },
            'Required client capability missing');
        }
        if (!(error instanceof DomainError)) logFailure('tool ' + name, error);
        const failure = errorBody(error);
        return { isError: true, structuredContent: failure, content: [{ type: 'text', text: JSON.stringify(failure) }] };
      }
    });
  });
  return server;
}
