// Governance backend: HTTP API, admin UI and the endpoint the MCP server talks to.
import { compose } from './composition.js';
import { createApiServer } from './http.js';

const db = process.env.GOVERNANCE_DB;
if (!db) {
  console.error('GOVERNANCE_DB is required (a path outside any agent working tree).');
  process.exit(2);
}
const port = Number(process.env.GOVERNANCE_PORT ?? 4600);
const host = process.env.GOVERNANCE_HOST ?? '127.0.0.1';
const app = compose(db);
const server = createApiServer(app);
// Keep idle connections longer than typical client pauses (Node's default of 5 s drops them under long CI runs).
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;
server.listen(port, host, () => {
  const bound = (server.address() as { port: number }).port; // the real port, also when GOVERNANCE_PORT=0
  console.log(`governance backend on http://${host}:${bound} (repositories: ${app.repositories.map((r) => r.id).join(', ') || 'none'})`);
});
const stop = () => server.close(() => (app.close(), process.exit(0)));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
