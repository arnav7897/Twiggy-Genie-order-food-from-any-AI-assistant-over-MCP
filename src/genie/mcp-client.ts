import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../mcp/server.js';
import {
  isToolName,
  TOOL_SCHEMAS,
  validateToolArgs,
  type McpToolContext,
} from '../mcp/tools.js';
import { AppError, toEnvelope } from '../shared/errors.js';
import { TOOL_NAMES } from '../shared/schemas.js';

export interface McpToolOutcome {
  isError: boolean;
  data: Record<string, unknown>;
}

export interface GenieMcpClient {
  callTool(name: string, args?: Record<string, unknown>): Promise<McpToolOutcome>;
  close(): Promise<void>;
}

export async function createInMemoryMcpClient(ctx: McpToolContext): Promise<GenieMcpClient> {
  const server = createMcpServer(ctx);
  const client = new Client({ name: 'genie-in-memory', version: '0.1.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  await server.connect(serverTransport);
  await client.connect(clientTransport);

  return {
    async callTool(name: string, args: Record<string, unknown> = {}): Promise<McpToolOutcome> {
      if (!isToolName(name)) {
        const err = new AppError('TOOL_NOT_FOUND', `Unknown tool "${name}"`, {
          hint: `Valid tools: ${TOOL_NAMES.join(', ')}`,
          details: { tool: name, valid_tools: TOOL_NAMES },
        });
        return { isError: true, data: toEnvelope(err) as unknown as Record<string, unknown> };
      }

      try {
        validateToolArgs(TOOL_SCHEMAS[name], args);
      } catch (err) {
        return { isError: true, data: toEnvelope(err) as unknown as Record<string, unknown> };
      }

      const res = await client.callTool({ name, arguments: args });
      const content = Array.isArray(res.content) ? res.content : [];
      const firstText = content.find((c) => c.type === 'text') as { text?: string } | undefined;
      let data: Record<string, unknown> = {};
      if (firstText?.text) {
        try {
          data = JSON.parse(firstText.text) as Record<string, unknown>;
        } catch {
          data = { text: firstText.text };
        }
      }
      return { isError: Boolean(res.isError), data };
    },
    async close(): Promise<void> {
      await Promise.all([client.close().catch(() => {}), server.close().catch(() => {})]);
    },
  };
}
