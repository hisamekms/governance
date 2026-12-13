#!/usr/bin/env node
// Calls one tool of the Governance MCP server the way an agent does: it starts the built server over stdio with the
// principal's token and prints the result. For agents and shells that cannot load an MCP server themselves.
//
//   GOVERNANCE_TOKEN=$(cat ~/.governance/dev-agent.token) node scripts/dogfood/mcp-call.mjs check_completion '{"changeSetId":"cs_..."}'
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const [tool, args = '{}'] = process.argv.slice(2);
if (!tool || !process.env.GOVERNANCE_TOKEN) {
  console.error('usage: GOVERNANCE_TOKEN=... node scripts/dogfood/mcp-call.mjs <tool> [json-arguments]');
  process.exit(2);
}
const ROOT = resolve(import.meta.dirname, '..', '..');
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [join(ROOT, 'apps/mcp/dist/main.js')],
  env: { PATH: process.env.PATH ?? '', GOVERNANCE_TOKEN: process.env.GOVERNANCE_TOKEN, GOVERNANCE_URL: process.env.GOVERNANCE_URL ?? 'http://127.0.0.1:4600' },
});
const client = new Client({ name: 'mcp-call', version: '1' });
await client.connect(transport);
try {
  if (tool === 'list') {
    for (const t of (await client.listTools()).tools) console.log(`${t.name}\t${t.description}`);
  } else {
    const r = await client.callTool({ name: tool, arguments: JSON.parse(args) });
    const text = r.content?.[0]?.text ?? '';
    try { console.log(JSON.stringify(JSON.parse(text), null, 2)); } catch { console.log(text); }
    if (r.isError) process.exitCode = 1;
  }
} finally {
  await client.close();
}
