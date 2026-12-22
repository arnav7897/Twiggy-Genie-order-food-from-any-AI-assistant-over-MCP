import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

export function createMcpServer(): McpServer {
  // Phase 0: zero tools registered so the surface never exposes anything outside the 8 real tools.
  return new McpServer(
    { name: 'twiggy-genie', version: '0.1.0' },
    { capabilities: { tools: {} } },
  );
}
