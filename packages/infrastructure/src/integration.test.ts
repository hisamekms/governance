// Integration of the real adapters: SQLite, Ajv, Git and the pinned DomainTrail CLI, driven by the use cases.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { ChangeManagement, Governance } from '@governance/core';
import { AjvSchemaValidator, DtCheckVerifier, GitChangeDiscovery, SqliteGovernanceRepository, randomIds, sha256Hasher, systemClock } from './index.js';

const MODEL_V1 = `context Billing "請求" {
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
const MODEL_V2 = MODEL_V1.replace('invariant positive { amount > 0 }', 'invariant positive { amount > 0 && amount < 1000000 }');
const MODEL_RENAMED = MODEL_V1.replaceAll('Invoice "請求書"', 'Bill "請求書"').replace('aggregate Invoice', 'aggregate Bill');

let dir: string;
let repoPath: string;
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

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'gov-int-'));
  repoPath = join(dir, 'app');
  mkdirSync(repoPath);
  git('init', '-q', '-b', 'main');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('real adapters', () => {
  test('discovery reads the model, assesses a change and observes publication', async () => {
    const c1 = commit({ 'domaintrail.jsonc': '{}', 'model/billing.dt': MODEL_V1, 'src/billing/invoice.ts': 'export {};\n' }, 'v1');
    const root: { provider: string; namespace: string; externalId: string } = Governance.ROOT_SCOPE;
    const discovery = new GitChangeDiscovery([
      { id: 'app', path: repoPath, ref: 'refs/heads/main', modelRoot: '.', scopeMount: root, pathRules: [{ pattern: 'src/billing/**', scope: { provider: 'dt', namespace: 'context', externalId: 'Billing' } }], testPatterns: ['**/*.test.ts'] },
    ]);
    const scopes = await discovery.currentScopes();
    expect(scopes.map((s) => s.ref.externalId).sort()).toEqual(['Billing', 'Billing.Invoice']);

    git('checkout', '-q', '-b', 'work');
    const c2 = commit({ 'model/billing.dt': MODEL_V2, 'src/billing/invoice.ts': 'export const x = 1;\n', 'src/billing/invoice.test.ts': 'export {};\n' }, 'v2');
    const a = await discovery.assess([{ repository: 'app', base: c1, candidate: c2 }]);
    expect(a.problems).toEqual([]);
    const summary = a.changes.map((c) => `${c.target}:${c.operation}:${c.impact}:${c.scope.externalId}:${c.definitionType ?? ''}`).sort();
    expect(summary).toEqual([
      'implementation:update:unknown:Billing:',
      'model:update:unknown:Billing.Invoice:business.invariant',
      'test:create:unknown:Billing:',
    ]);
    expect(a.targets).toEqual([{ target: 'app', expected: c2 }]);
    expect(await discovery.observe([{ target: 'app', expected: c2, base: c1 }])).toEqual([{ target: 'app', observed: c1, head: c1, via: null, combined: null }]);

    const verifier = new DtCheckVerifier(discovery, ['app']);
    expect((await verifier.verify('dt-check', [{ repository: 'app', base: c1, candidate: c2 }])).passed).toBe(true);

    const c3 = commit({ 'model/billing.dt': MODEL_RENAMED }, 'rename');
    const r = await discovery.assess([{ repository: 'app', base: c1, candidate: c3 }]);
    // Renamed without other changes: detected, with its successor; nothing reported as deleted.
    expect(r.changes.filter((c) => c.target === 'model').map((c) => `${c.operation}:${c.scope.externalId}->${c.successor?.externalId ?? ''}`)).toEqual(['rename:Billing.Invoice->Billing.Bill']);
    expect(r.scopesAfter.map((s) => s.ref.externalId)).toContain('Billing.Bill');

    const stale = await discovery.assess([{ repository: 'app', base: c2, candidate: c3 }]);
    expect(stale.problems.join()).toMatch(/is not the current head/);
  });

  test('use cases over SQLite: commit is atomic, history is separate from current definitions', async () => {
    const repo = new SqliteGovernanceRepository(':memory:');
    const discovery = new GitChangeDiscovery([]);
    const deps: ChangeManagement.ApplicationDeps = { repo, validator: new AjvSchemaValidator(), discovery, observer: discovery, verifiers: [], clock: systemClock, ids: randomIds, hasher: sha256Hasher };
    ChangeManagement.bootstrap(repo, { actor: 'alice' });
    const svc = new ChangeManagement.ChangeSetService(deps);
    const agent = { id: 'agent.a', kind: 'agent' as const, roles: ['agent' as const] };
    const reviewer = { id: 'agent.r', kind: 'agent' as const, roles: ['reviewer' as const] };
    const put = (payload: unknown, expectedRevision: number | null) => ({
      op: 'definition.put' as const,
      definition: { id: 'lat.home', type: 'application.latency', key: 'home', scope: Governance.ROOT_SCOPE, schemaVersion: 1, retention: 'persistent' as const, payload },
      expectedRevision,
    });

    const bad = await svc.evaluate(agent, svc.propose(agent, { title: 'bad', items: [put({ target: 'home', percentile: 97, maximumMs: 100, extra: 1 }, null)] }).id);
    expect(bad.evaluation!.blockers.join()).toMatch(/percentile|extra/);

    for (const [payload, rev] of [[{ target: 'home', percentile: 99, maximumMs: 200 }, null], [{ target: 'home', percentile: 99, maximumMs: 150 }, 1]] as const) {
      const cs = await svc.evaluate(agent, svc.propose(agent, { title: 'ok', items: [put(payload, rev)] }).id);
      expect(cs.evaluation!.blockers).toEqual([]);
      svc.approve(reviewer, cs.id, { fingerprint: cs.evaluation!.fingerprint, role: 'reviewer' });
      expect((await svc.authorize(agent, cs.id)).state).toBe('Committed');
    }
    const ws = repo.loadWorkspace();
    expect(ws.revision).toBe(3);
    expect((ws.definitions.definitions.get('lat.home')!.payload as { maximumMs: number }).maximumMs).toBe(150);
    expect(repo.definitionHistory('lat.home')).toHaveLength(2);

    // A concurrent writer: the commit's revision check fails and nothing is written.
    const cs = await svc.evaluate(agent, svc.propose(agent, { title: 'race', items: [put({ target: 'home', percentile: 99, maximumMs: 120 }, 2)] }).id);
    svc.approve(reviewer, cs.id, { fingerprint: cs.evaluation!.fingerprint, role: 'reviewer' });
    const record = repo.getChangeSet(cs.id)!;
    expect(() => repo.commitChangeSet(record, record.version, ws.revision - 1, ws, [])).toThrow(/revision/);
    expect(repo.loadWorkspace().revision).toBe(3);
    // A commit that changes no record keeps the revision but still records the change set and its history.
    const same = repo.commitChangeSet({ ...record, version: record.version + 1 }, record.version, ws.revision, ws, [{ actor: 'x', action: 'commit', changeSetId: cs.id, detail: {} }]);
    expect(same.revision).toBe(3);
    expect(repo.loadWorkspace().revision).toBe(3);
    expect(repo.getChangeSet(cs.id)!.version).toBe(record.version + 1);
    expect(repo.history({ changeSetId: cs.id })[0]).toMatchObject({ action: 'commit', governanceRevision: 3 });
    repo.close();
  });
});
