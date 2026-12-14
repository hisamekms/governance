// End to end through the real process boundary: admin CLI bootstrap, HTTP API with bearer tokens, the MCP server
// (over an in-memory MCP transport, calling the real HTTP API), SQLite, Git discovery and the pinned DomainTrail CLI.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { compose, createApiServer, runAdmin, type App } from '@governance/backend';
import { createMcpServer, httpApi } from '@governance/mcp';
import type { Server } from 'node:http';

const MODEL = `context Billing "請求" {
  id InvoiceId: UUID
  aggregate Invoice "請求書" {
    id: InvoiceId
    amount: Int
    invariant positive { amount > 0 }
    state Open
    state Paid
    create command issue(id: InvoiceId, amount: Int) -> Open
      changes id = id, amount = amount
    command pay() Open -> Paid
      emits InvoicePaid
  }
  event InvoicePaid { invoiceId: InvoiceId }
}
`;

let dir: string;
let repoPath: string;
let app: App;
let server: Server;
let base: string;
const tokens: Record<string, string> = {};
const git = (...args: string[]) => execFileSync('git', ['-C', repoPath, ...args], { encoding: 'utf8' }).trim();
const commit = (files: Record<string, string>, message: string) => {
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(join(repoPath, p, '..'), { recursive: true });
    writeFileSync(join(repoPath, p), c);
  }
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', message);
  return git('rev-parse', 'HEAD');
};
const admin = (...args: string[]) => {
  const out: string[] = [];
  const code = runAdmin([...args, '--db', join(dir, 'gov.db')], (s) => out.push(s));
  if (code !== 0) throw new Error(out.join('\n'));
  return out;
};
async function http(who: string | null, method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(who ? { authorization: `Bearer ${tokens[who]}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, headers: res.headers, body: (await res.text()) as string };
}
const json = async (who: string, method: string, path: string, body?: unknown) => {
  const r = await http(who, method, path, body);
  if (r.status !== 200) throw new Error(`${r.status} ${r.body}`);
  return JSON.parse(r.body);
};
async function mcpAs(who: string) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createMcpServer(httpApi(base, tokens[who]!)).connect(a);
  const client = new Client({ name: 'test-agent', version: '0' });
  await client.connect(b);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
    return { isError: r.isError === true, value: JSON.parse(r.content[0]!.text) };
  };
  return { client, call };
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'gov-e2e-'));
  repoPath = join(dir, 'app');
  mkdirSync(repoPath);
  git('init', '-q', '-b', 'main');
  commit({ 'domaintrail.jsonc': '{}', 'model/billing.dt': MODEL, 'src/billing/invoice.ts': 'export {};\n' }, 'v1');

  tokens.alice = admin('init', '--admin', 'alice').find((l) => l.startsWith('token: '))!.slice(7);
  admin('principal-add', '--id', 'agent-a', '--kind', 'agent', '--roles', 'agent');
  admin('principal-add', '--id', 'agent-b', '--kind', 'agent', '--roles', 'reviewer');
  admin('principal-add', '--id', 'ci', '--kind', 'service', '--roles', 'verifier');
  for (const id of ['agent-a', 'agent-b', 'ci']) tokens[id] = admin('token', '--id', id)[0]!;
  expect(() => admin('principal-add', '--id', 'bot', '--kind', 'agent', '--roles', 'administrator')).toThrow(/only a human/);
  for (const check of ['build', 'unit-tests']) admin('verifier-assign', '--check', check, '--id', 'ci');
  expect(() => admin('verifier-assign', '--check', 'dt-check', '--id', 'ci')).toThrow(/built-in/);
  expect(() => admin('verifier-assign', '--check', 'build', '--id', 'agent-b')).toThrow(/verifier role/);
  admin('repo-add', '--id', 'app', '--path', repoPath, '--model-root', '.', '--rule', 'src/billing/**=dt:context:Billing');

  app = compose(join(dir, 'gov.db'));
  server = createApiServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
  app.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('agent workflow over MCP and HTTP', () => {
  test('authentication is required and identity cannot be declared', async () => {
    expect((await http(null, 'GET', '/api/scopes')).status).toBe(401);
    expect((await http(null, 'GET', '/api/me')).status).toBe(401);
    const forged = await fetch(base + '/api/me', { headers: { authorization: 'Bearer gov_not-a-token' } });
    expect(forged.status).toBe(401);
    const { client } = await mcpAs('agent-a');
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const n of ['list_definition_types', 'get_definition_schema', 'get_effective_policy', 'discover_definitions', 'propose_change', 'evaluate_changes', 'submit_evidence', 'check_completion'])
      expect(names).toContain(n);
    for (const t of tools) for (const p of ['actor', 'principal', 'proposer', 'approver', 'verifier', 'kind']) expect(Object.keys(t.inputSchema.properties ?? {})).not.toContain(p);
    // An unknown property (e.g. a self-declared role on a proposal) is rejected by the contract.
    const bad = await http('agent-a', 'POST', '/api/change-sets', { title: 'x', items: [], actor: 'alice' });
    expect(bad.status).toBe(400);
  });

  test('an external code and model change is governed from proposal to observed publication', async () => {
    const head = git('rev-parse', 'HEAD');
    git('checkout', '-q', '-b', 'work');
    const candidate = commit({
      'model/billing.dt': MODEL.replace('invariant positive { amount > 0 }', 'invariant positive { amount > 0 && amount < 1000000 }'),
      'src/billing/invoice.ts': 'export const limit = 1000000;\n',
    }, 'tighten invoice amount');
    git('checkout', '-q', 'main');

    const a = await mcpAs('agent-a');
    const scopes = (await a.call('list_scopes')).value.scopes.map((s: { ref: { externalId: string } }) => s.ref.externalId);
    expect(scopes).toEqual(expect.arrayContaining(['root', 'Billing', 'Billing.Invoice']));
    const eff = await a.call('get_effective_policy', { scope: { provider: 'dt', namespace: 'context', externalId: 'Billing' }, target: 'implementation', operation: 'update', impact: 'unknown' });
    expect(eff.value.effective.checks).toEqual(expect.arrayContaining(['build', 'unit-tests']));

    const proposed = await a.call('propose_change', { title: 'Cap invoice amounts', items: [], external: [{ repository: 'app', base: head, candidate }] });
    expect(proposed.isError).toBe(false);
    const id = proposed.value.id as string;
    const evaluated = (await a.call('evaluate_changes', { changeSetId: id })).value;
    expect(evaluated.state).toBe('Evaluated');
    expect(evaluated.evaluation.blockers).toEqual([]);
    const obligations = Object.fromEntries(evaluated.evaluation.obligations.map((o: { id: string; satisfied: boolean }) => [o.id, o.satisfied]));
    // dt-check ran in the trusted built-in verifier, not on the agent's word.
    expect(obligations).toMatchObject({ 'approval:reviewer': false, 'check:build': false, 'check:unit-tests': false, 'check:dt-check': true });
    const fingerprint = evaluated.evaluation.fingerprint as string;

    // The proposer can neither approve nor verify its own change.
    expect((await a.call('approve_change', { changeSetId: id, fingerprint, role: 'reviewer' })).value.error).toBe('forbidden');
    expect((await a.call('submit_evidence', { changeSetId: id, fingerprint, check: 'build', passed: true, detail: 'trust me' })).value.error).toBe('forbidden');
    expect((await a.call('submit_integration_evidence', { changeSetId: id, revision: 'a'.repeat(40), check: 'build', passed: true, detail: 'trust me' })).value.error).toBe('forbidden');
    expect((await a.call('authorize_change', { changeSetId: id })).value.error).toBe('conflict');

    await json('agent-b', 'POST', `/api/change-sets/${id}/approvals`, { fingerprint, role: 'reviewer' });
    // A reviewer can take its approval back before authorization; nobody else can, and it then stops counting.
    expect((await a.call('withdraw_approval', { changeSetId: id })).value.error).toBe('conflict');
    const b = await mcpAs('agent-b');
    expect((await b.call('withdraw_approval', { changeSetId: id })).value.approvals).toEqual([]);
    expect((await a.call('check_completion', { changeSetId: id })).value.unmet.map((o: { id: string }) => o.id)).toContain('approval:reviewer');
    await json('agent-b', 'POST', `/api/change-sets/${id}/approvals`, { fingerprint, role: 'reviewer' });
    // Evidence bound to another fingerprint is refused.
    expect((await http('ci', 'POST', `/api/change-sets/${id}/evidence`, { fingerprint: 'a'.repeat(64), check: 'build', passed: true, detail: 'x' })).status).toBe(409);
    // ci is trusted for build and unit-tests only.
    expect((await http('ci', 'POST', `/api/change-sets/${id}/evidence`, { fingerprint, check: 'dt-check', passed: true, detail: 'x' })).status).toBe(403);
    for (const check of ['build', 'unit-tests']) await json('ci', 'POST', `/api/change-sets/${id}/evidence`, { fingerprint, check, passed: true, detail: 'ci run' });

    const completion = (await a.call('check_completion', { changeSetId: id })).value;
    expect(completion).toMatchObject({ canAuthorize: true, unmet: [], blockers: [] });
    expect((await a.call('authorize_change', { changeSetId: id })).value.state).toBe('Authorized');
    expect((await a.call('start_publication', { changeSetId: id })).value.state).toBe('Publishing');
    // Nothing merged yet: authorization alone never becomes committed.
    expect((await a.call('observe_publication', { changeSetId: id })).value.state).toBe('Publishing');
    git('merge', '-q', '--ff-only', 'work');
    expect((await a.call('observe_publication', { changeSetId: id })).value.state).toBe('Committed');

    const history = await json('alice', 'GET', `/api/history?changeSet=${id}`);
    expect(history.map((h: { actor: string }) => h.actor)).toEqual(expect.arrayContaining(['agent-a', 'agent-b', 'ci']));
  });

  test('a policy change needs a human administrator; an AI reviewer cannot satisfy it', async () => {
    const a = await mcpAs('agent-a');
    const policies = (await a.call('list_policies')).value.policies as { id: string; revision: number }[];
    const baseline = policies.find((p) => p.id === 'baseline')!;
    const id = (await a.call('propose_change', { title: 'Drop baseline', items: [{ op: 'policy.retire', id: 'baseline', expectedRevision: baseline.revision }] })).value.id;
    const ev = (await a.call('evaluate_changes', { changeSetId: id })).value.evaluation;
    // Retiring a bound policy leaves a dangling binding, so it is blocked outright, and the relaxation is detected.
    expect(ev.blockers.length).toBeGreaterThan(0);
    expect(ev.obligations.find((o: { id: string }) => o.id === 'approval:administrator')).toMatchObject({ humanOnly: true });

    const bindings = await json('alice', 'GET', '/api/bindings');
    const b = bindings.find((x: { id: string }) => x.id === 'root-baseline');
    await json('agent-a', 'PUT', `/api/change-sets/${id}/items`, { items: [
      { op: 'binding.remove', id: b.id, expectedRevision: b.revision },
      { op: 'policy.retire', id: 'baseline', expectedRevision: baseline.revision },
    ] });
    const ev2 = (await json('agent-a', 'POST', `/api/change-sets/${id}/evaluate`)).evaluation;
    expect(ev2.blockers).toEqual([]);
    expect(ev2.relaxations.length).toBeGreaterThan(0);
    await json('agent-b', 'POST', `/api/change-sets/${id}/approvals`, { fingerprint: ev2.fingerprint, role: 'reviewer' });
    expect((await http('agent-b', 'POST', `/api/change-sets/${id}/approvals`, { fingerprint: ev2.fingerprint, role: 'administrator' })).status).toBe(403);
    expect((await http('agent-a', 'POST', `/api/change-sets/${id}/authorize`)).status).toBe(409);
    await json('alice', 'POST', `/api/change-sets/${id}/approvals`, { fingerprint: ev2.fingerprint, role: 'administrator' });
    const done = await json('agent-a', 'POST', `/api/change-sets/${id}/authorize`);
    expect(done.state).toBe('Committed');
    expect((await json('alice', 'GET', '/api/policies')).map((p: { id: string }) => p.id)).not.toContain('baseline');
  });

  test('the admin UI is served with a restrictive CSP and path traversal is refused', async () => {
    const page = await http(null, 'GET', '/');
    expect(page.status).toBe(200);
    expect(page.headers.get('content-security-policy')).toContain("script-src 'self'");
    expect((await http(null, 'GET', '/app.js')).status).toBe(200);
    expect((await http(null, 'GET', '/%2e%2e/%2e%2e/package.json')).status).toBe(404);
    expect((await http(null, 'POST', '/')).status).toBe(405);
  });
});
