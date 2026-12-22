import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerTwiggyTools, type McpToolContext } from './tools.js';

export function createMcpServer(ctx?: McpToolContext): McpServer {
  const server = new McpServer(
    { name: 'twiggy-genie', version: '0.1.0' },
    { capabilities: { tools: {} } },
  );
  if (ctx) {
    registerTwiggyTools(server, ctx);
  }
  return server;
}
