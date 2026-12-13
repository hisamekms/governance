// MCP server over stdio for an AI agent. It holds no data and no database access: it forwards to the Governance
// backend with the token the operator gave it (GOVERNANCE_TOKEN), so the agent's identity is fixed outside its reach.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { httpApi } from './client.js';
import { createMcpServer } from './server.js';

const url = process.env.GOVERNANCE_URL ?? 'http://127.0.0.1:4600';
const token = process.env.GOVERNANCE_TOKEN;
if (!token) {
  console.error('GOVERNANCE_TOKEN is required');
  process.exit(2);
}
await createMcpServer(httpApi(url, token)).connect(new StdioServerTransport());
