import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { ApiError } from './client.js';
import { TOOLS, type Api } from './tools.js';

export function createMcpServer(api: Api): Server {
  const server = new Server(
    { name: 'governance', version: '0.1.0' },
    {
      capabilities: { tools: {} },
      instructions:
        'Governance decides what must be defined and how changes are approved. Read the effective policy before changing a scope, propose changes as change sets, evaluate them, and use check_completion to see what is missing. You cannot approve your own change or submit verification evidence.',
    },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema as { type: 'object' } })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const tool = TOOLS.find((t) => t.name === req.params.name);
    if (!tool) return { isError: true, content: [{ type: 'text', text: `unknown tool ${req.params.name}` }] };
    try {
      const result = await tool.call((req.params.arguments ?? {}) as Record<string, unknown>, api);
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    } catch (e) {
      const body = e instanceof ApiError ? e.body : { error: 'client', message: (e as Error).message };
      return { isError: true, content: [{ type: 'text', text: JSON.stringify(body) }] };
    }
  });
  return server;
}
