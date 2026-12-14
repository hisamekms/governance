// The main invariants of change management, exercised through the use cases with in-memory adapters.
import { beforeEach, describe, expect, test } from 'vitest';
import type { AssessedChange, ChangeItem, ScopeNode, ScopeRef } from '@governance/contracts';
import { ROOT_SCOPE } from '../../governance/index.js';
import { testDeps } from '../../testing/in-memory.js';
import { bootstrap, bootstrapState } from './bootstrap.js';
import { ChangeSetService } from './change-sets.js';
import type { Actor } from './ports.js';

const agent: Actor = { id: 'agent.a', kind: 'agent', roles: ['agent'] };
const otherAgent: Actor = { id: 'agent.b', kind: 'agent', roles: ['agent', 'reviewer'] };
const adminAgent: Actor = { id: 'agent.rogue', kind: 'agent', roles: ['agent', 'administrator', 'reviewer'] };
const admin: Actor = { id: 'alice', kind: 'human', roles: ['administrator', 'domain_owner', 'reviewer'] };
const verifier: Actor = { id: 'ci', kind: 'service', roles: ['verifier'] };
const ctx: ScopeRef = { provider: 'dt', namespace: 'context', externalId: 'Billing' };
const agg: ScopeRef = { provider: 'dt', namespace: 'aggregate', externalId: 'Billing.Invoice' };
const dtScopes: ScopeNode[] = [
  { ref: ctx, parent: ROOT_SCOPE, label: 'Billing' },
  { ref: agg, parent: ctx, label: 'Invoice' },
];
const latency = (id: string, key = 'checkout', payload: unknown = { target: 'checkout', percentile: 99, maximumMs: 300 }): ChangeItem => ({
  op: 'definition.put',
  definition: { id, type: 'application.latency', key, scope: agg, schemaVersion: 1, retention: 'persistent', payload },
  expectedRevision: null,
});
const sha = (c: string) => c.repeat(40);

let deps: ReturnType<typeof testDeps>;
let svc: ChangeSetService;
beforeEach(() => {
  deps = testDeps();
  deps.discovery.scopes = dtScopes;
  bootstrap(deps.repo, { actor: 'alice' });
  for (const check of ['build', 'unit-tests']) deps.repo.assignVerifier(check, 'ci');
  svc = new ChangeSetService(deps);
});

async function proposeAndEvaluate(items: ChangeItem[], external?: { repository: string; base: string; candidate: string }[]) {
  const cs = svc.propose(agent, { title: 't', items, ...(external ? { external } : {}) });
  return svc.evaluate(agent, cs.id);
}

describe('typed definitions', () => {
  test('an agent proposes, an independent agent reviews, and the change set commits atomically', async () => {
    const cs = await proposeAndEvaluate([latency('lat.checkout')]);
    expect(cs.evaluation!.blockers).toEqual([]);
    expect(cs.evaluation!.obligations.map((o) => o.id)).toEqual(['approval:reviewer']);
    await expect(svc.authorize(agent, cs.id)).rejects.toThrow(/ObligationsUnmet/);
    expect(() => svc.approve(agent, cs.id, { fingerprint: cs.evaluation!.fingerprint, role: 'reviewer' })).toThrow(/does not hold the role/);
    svc.approve(otherAgent, cs.id, { fingerprint: cs.evaluation!.fingerprint, role: 'reviewer' });
    const done = await svc.authorize(agent, cs.id);
    expect(done.state).toBe('Committed');
    const ws = deps.repo.loadWorkspace();
    expect(ws.revision).toBe(2);
    expect(ws.definitions.definitions.get('lat.checkout')?.state).toBe('active');
    expect(deps.repo.history().map((h) => h.action)).toEqual(['bootstrap', 'propose', 'evaluate', 'approve', 'authorize', 'commit']);
  });

  test('an invalid payload is rejected (blocker)', async () => {
    const cs = await proposeAndEvaluate([latency('lat.bad', 'bad', { fail: true })]);
    expect(cs.evaluation!.blockers.join()).toMatch(/lat.bad: \/ is invalid/);
  });

  test('two canonical definitions of the same thing are refused', async () => {
    const cs = await proposeAndEvaluate([latency('lat.one'), latency('lat.two')]);
    expect(cs.evaluation!.blockers.join()).toMatch(/both canonical/);
  });

  test('a DomainTrail-represented type cannot be stored as typed JSON', async () => {
    const item: ChangeItem = { op: 'definition.put', definition: { id: 'inv', type: 'business.invariant', key: 'x', scope: agg, schemaVersion: 1, retention: 'persistent', payload: {} }, expectedRevision: null };
    const cs = await proposeAndEvaluate([item]);
    expect(cs.evaluation!.blockers.join()).toMatch(/canonical in domaintrail/);
  });

  test('a schema version change needs the migration of existing definitions in the same change set', async () => {
    const first = await proposeAndEvaluate([latency('lat.checkout')]);
    svc.approve(otherAgent, first.id, { fingerprint: first.evaluation!.fingerprint, role: 'reviewer' });
    await svc.authorize(agent, first.id);
    const type = deps.repo.loadWorkspace().definitions.types.get('application.latency')!;
    const v2 = deps.repo.loadWorkspace().definitions.schemas.get('application.latency@1')!;
    const bump: ChangeItem[] = [
      { op: 'schema.register', schema: { ...v2, version: 2 } },
      { op: 'definition_type.put', definitionType: { id: type.id, subject: type.subject, semantics: type.semantics, representation: type.representation, schema: { id: type.id, version: 2 }, description: type.description }, expectedRevision: 1 },
    ];
    const unmigrated = await proposeAndEvaluate(bump);
    expect(unmigrated.evaluation!.blockers.join()).toMatch(/schema version 1 is not the current version 2/);
    const put = latency('lat.checkout') as Extract<ChangeItem, { op: 'definition.put' }>;
    const migrated = await proposeAndEvaluate([...bump, { ...put, expectedRevision: 1, definition: { ...put.definition, schemaVersion: 2 } }]);
    expect(migrated.evaluation!.blockers).toEqual([]);
    expect(migrated.evaluation!.obligations.find((o) => o.id === 'approval:administrator')?.humanOnly).toBe(true);
  });
});

describe('approvals, evidence and staleness', () => {
  test('an agent holding the administrator role cannot meet a human-only obligation', async () => {
    const cs = await proposeAndEvaluate([{ op: 'binding.remove', id: 'root-baseline', expectedRevision: 1 }]);
    const fp = cs.evaluation!.fingerprint;
    svc.approve(adminAgent, cs.id, { fingerprint: fp, role: 'administrator' });
    await expect(svc.authorize(agent, cs.id)).rejects.toThrow(/ObligationsUnmet/);
    svc.approve(admin, cs.id, { fingerprint: fp, role: 'administrator' });
    expect((await svc.authorize(agent, cs.id)).state).toBe('Committed');
  });

  test('removing a binding is detected as a relaxation and needs a human administrator', async () => {
    const cs = await proposeAndEvaluate([{ op: 'binding.remove', id: 'root-baseline', expectedRevision: 1 }]);
    expect(cs.evaluation!.relaxations.length).toBeGreaterThan(0);
    expect(cs.evaluation!.obligations.find((o) => o.id === 'approval:administrator')?.reasons.join()).toMatch(/relaxes the effective policy/);
  });

  test('the proposer cannot approve its own change, even with the role', async () => {
    const proposer: Actor = { id: 'bob', kind: 'human', roles: ['agent', 'reviewer'] };
    const cs = svc.propose(proposer, { title: 't', items: [latency('lat.x')] });
    const e = await svc.evaluate(proposer, cs.id);
    expect(() => svc.approve(proposer, cs.id, { fingerprint: e.evaluation!.fingerprint, role: 'reviewer' })).toThrow(/SelfApproval/);
  });

  test('an approver withdraws only its own approval, before authorization, and it stops counting', async () => {
    const cs = await proposeAndEvaluate([latency('lat.x')]);
    const fp = cs.evaluation!.fingerprint;
    expect(() => svc.withdrawApproval(otherAgent, cs.id)).toThrow(/NoApproval/);
    svc.approve(otherAgent, cs.id, { fingerprint: fp, role: 'reviewer' });
    svc.approve(admin, cs.id, { fingerprint: fp, role: 'reviewer' });
    expect(() => svc.withdrawApproval(adminAgent, cs.id)).toThrow(/NoApproval/); // nobody withdraws another's approval
    const after = svc.withdrawApproval(otherAgent, cs.id);
    expect(after.approvals.map((a) => a.approver)).toEqual(['alice']);
    svc.withdrawApproval(admin, cs.id);
    expect(svc.get(cs.id).approvals).toEqual([]);
    await expect(svc.authorize(agent, cs.id)).rejects.toThrow(/ObligationsUnmet/);
    svc.approve(otherAgent, cs.id, { fingerprint: fp, role: 'reviewer' });
    expect((await svc.authorize(agent, cs.id)).state).toBe('Committed');
    expect(() => svc.withdrawApproval(otherAgent, cs.id)).toThrow(); // too late once authorized
    expect(deps.repo.history().map((h) => h.action)).toContain('withdraw-approval');
  });

  test('only the latest evidence for a check counts: a later failure takes it back, a re-run passes it again', async () => {
    deps.discovery.heads.set('app', sha('a'));
    deps.discovery.assessments.set(sha('b'), { changes: [{ ref: 'app:x.ts', target: 'implementation', operation: 'update', impact: 'unknown', scope: ROOT_SCOPE, source: 'git', detail: '' }] });
    const cs = await proposeAndEvaluate([], [{ repository: 'app', base: sha('a'), candidate: sha('b') }]);
    const fp = cs.evaluation!.fingerprint;
    for (const o of cs.evaluation!.obligations) if (o.kind === 'approval') svc.approve(otherAgent, cs.id, { fingerprint: fp, role: o.role! });
    const run = (check: string, passed: boolean, detail: string) => svc.recordEvidence(verifier, cs.id, { fingerprint: fp, check, passed, detail });
    run('build', true, 'run 1');
    run('unit-tests', true, 'run 1');
    expect(svc.completion(cs.id).canAuthorize).toBe(true);
    const failed = run('build', false, 'run 2: flaky');
    expect(failed.evidence.filter((e) => e.check === 'build')).toEqual([expect.objectContaining({ passed: false, detail: 'run 2: flaky' })]);
    expect(svc.completion(cs.id).unmet.map((o) => o.id)).toEqual(['check:build']);
    const rerun = run('build', true, 'run 3');
    expect(rerun.evidence.map((e) => [e.check, e.passed, e.detail])).toEqual([['unit-tests', true, 'run 1'], ['build', true, 'run 3']]);
    expect(svc.completion(cs.id).canAuthorize).toBe(true);
    expect(deps.repo.history().filter((h) => h.action === 'evidence')).toHaveLength(4); // every run stays in the history
  });

  test('an approval for another fingerprint is refused', async () => {
    const cs = await proposeAndEvaluate([latency('lat.x')]);
    expect(() => svc.approve(otherAgent, cs.id, { fingerprint: 'f'.repeat(64), role: 'reviewer' })).toThrow(/FingerprintMismatch/);
  });

  test('only verifiers submit evidence, and only for the current fingerprint', async () => {
    deps.discovery.heads.set('app', sha('a'));
    deps.discovery.assessments.set(sha('b'), { changes: [{ ref: 'app:src/x.ts', target: 'implementation', operation: 'update', impact: 'unknown', scope: agg, source: 'git', detail: 'M src/x.ts' }] });
    const cs = await proposeAndEvaluate([], [{ repository: 'app', base: sha('a'), candidate: sha('b') }]);
    expect(cs.evaluation!.obligations.map((o) => o.id)).toEqual(['approval:reviewer', 'check:build', 'check:unit-tests']);
    const fp = cs.evaluation!.fingerprint;
    expect(() => svc.recordEvidence(agent, cs.id, { fingerprint: fp, check: 'build', passed: true, detail: '' })).toThrow(/verifier/);
    expect(() => svc.recordEvidence(verifier, cs.id, { fingerprint: 'e'.repeat(64), check: 'build', passed: true, detail: '' })).toThrow(/FingerprintMismatch/);
    // A verifier speaks only for the checks it is assigned to; an unassigned check has no trusted verifier at all.
    const otherVerifier: Actor = { id: 'scanner', kind: 'service', roles: ['verifier'] };
    expect(() => svc.recordEvidence(otherVerifier, cs.id, { fingerprint: fp, check: 'build', passed: true, detail: '' })).toThrow(/not assigned/);
    expect(() => svc.recordEvidence(verifier, cs.id, { fingerprint: fp, check: 'privacy-scan', passed: true, detail: '' })).toThrow(/not assigned/);
    svc.recordEvidence(verifier, cs.id, { fingerprint: fp, check: 'build', passed: true, detail: 'ok' });
    svc.recordEvidence(verifier, cs.id, { fingerprint: fp, check: 'unit-tests', passed: false, detail: '1 failed' });
    svc.approve(otherAgent, cs.id, { fingerprint: fp, role: 'reviewer' });
    expect(svc.completion(cs.id).unmet.map((o) => o.id)).toEqual(['check:unit-tests']);
    await expect(svc.authorize(agent, cs.id)).rejects.toThrow(/ObligationsUnmet/);
  });

  test('a change set evaluated before another commit becomes stale, and its approvals do not carry over', async () => {
    const cs = await proposeAndEvaluate([latency('lat.x')]);
    svc.approve(otherAgent, cs.id, { fingerprint: cs.evaluation!.fingerprint, role: 'reviewer' });
    deps.repo.bumpRevision();
    await expect(svc.authorize(agent, cs.id)).rejects.toThrow(/stale/);
    expect(svc.get(cs.id).state).toBe('Stale');
    const again = await svc.evaluate(agent, cs.id);
    expect(again.approvals).toEqual([]);
    expect(again.evaluation!.fingerprint).not.toBe(cs.evaluation!.fingerprint);
    await expect(svc.authorize(agent, cs.id)).rejects.toThrow(/ObligationsUnmet/);
  });

  test('a revised change set loses its evaluation; approvals are never reused', async () => {
    const cs = svc.propose(agent, { title: 't', items: [latency('lat.x')] });
    const revised = svc.revise(agent, cs.id, { items: [latency('lat.y')] });
    expect(revised.evaluation).toBeNull();
    expect(() => svc.revise(otherAgent, cs.id, { items: [] })).toThrow(/only the proposer/);
  });
});

describe('policies inside the change set', () => {
  test('relaxing a policy in the same change set does not lift its constraints from the other changes', async () => {
    deps.discovery.heads.set('app', sha('a'));
    deps.discovery.assessments.set(sha('c'), { changes: [{ ref: 'app:src/x.ts', target: 'implementation', operation: 'update', impact: 'unknown', scope: agg, source: 'git', detail: '' }] });
    const relaxBaseline: ChangeItem = { op: 'policy.put', policy: { id: 'baseline', title: 'Baseline', rules: [] }, expectedRevision: 1 };
    const cs = await proposeAndEvaluate([relaxBaseline], [{ repository: 'app', base: sha('a'), candidate: sha('c') }]);
    const ids = cs.evaluation!.obligations.map((o) => o.id);
    expect(ids).toContain('check:build'); // from the policy as it is before the change
    expect(ids).toContain('approval:administrator');
    expect(cs.evaluation!.relaxations.length).toBeGreaterThan(0);
  });

  test('without any applicable policy, nothing is allowed (fail closed)', async () => {
    const cs = await proposeAndEvaluate([
      { op: 'binding.remove', id: 'root-baseline', expectedRevision: 1 },
      { op: 'binding.remove', id: 'root-policy-protection', expectedRevision: 1 },
      latency('lat.x'),
    ]);
    expect(cs.evaluation!.blockers.join()).toMatch(/no applicable policy/);
  });
});

describe('autonomy', () => {
  test('a change classified as editorial goes through an autonomous policy without approval; an unknown impact still needs review', async () => {
    deps = testDeps();
    const state = bootstrapState({ actor: 'alice', policies: ['policy-protection'] });
    const docs = { id: 'docs-autonomous', title: 'Docs', rules: [{ selector: { targets: ['implementation' as const] }, effect: { changeAuthority: 'autonomous' as const, checks: ['build'] } }], revision: 1, status: 'active' as const };
    const governance = {
      ...state.governance,
      policies: new Map([...state.governance.policies, [docs.id, docs]]),
      bindings: new Map([...state.governance.bindings, ['root-docs', { id: 'root-docs', policyId: docs.id, target: ROOT_SCOPE, includeDescendants: true, revision: 1 }]]),
    };
    deps.repo.initializeWorkspace({ ...state, governance }, { actor: 'alice', action: 'bootstrap', changeSetId: null, detail: {} });
    svc = new ChangeSetService(deps);
    deps.discovery.heads.set('app', sha('a'));
    const file = (ref: string, impact: AssessedChange['impact']): AssessedChange => ({ ref, target: 'implementation', operation: 'update', impact, scope: ROOT_SCOPE, source: 'git', detail: '' });
    deps.discovery.assessments.set(sha('b'), { changes: [file('app:docs/guide.md', 'editorial')] });
    deps.discovery.assessments.set(sha('c'), { changes: [file('app:docs/guide.md', 'editorial'), file('app:src/app.ts', 'unknown')] });

    const editorial = await proposeAndEvaluate([], [{ repository: 'app', base: sha('a'), candidate: sha('b') }]);
    expect(editorial.evaluation!.obligations.map((o) => o.id)).toEqual(['check:build']); // no human, no reviewer
    const mixed = await proposeAndEvaluate([], [{ repository: 'app', base: sha('a'), candidate: sha('c') }]);
    expect(mixed.evaluation!.obligations.map((o) => o.id)).toEqual(['approval:reviewer', 'check:build']); // the floor
    expect(mixed.evaluation!.obligations[0]!.reasons.join()).toMatch(/src\/app\.ts: impact could not be classified/);
  });
});

describe('scopes', () => {
  test('a detected rename names the successor in the blocker, and a move must satisfy the policies of where it goes', async () => {
    const pay: ScopeRef = { provider: 'dt', namespace: 'context', externalId: 'Payments' };
    deps.discovery.scopes = [...dtScopes, { ref: pay, parent: ROOT_SCOPE, label: 'Payments' }];
    const strict = { id: 'strict', title: 'Strict', rules: [{ selector: { targets: ['model' as const] }, effect: { checks: ['model-based-tests'] } }] };
    const setup = await proposeAndEvaluate([
      { op: 'policy.put', policy: strict, expectedRevision: null },
      { op: 'binding.put', binding: { id: 'pay-strict', policyId: 'strict', target: pay, includeDescendants: true }, expectedRevision: null },
      { op: 'binding.put', binding: { id: 'b-invoice', policyId: 'baseline', target: agg, includeDescendants: true }, expectedRevision: null },
    ]);
    expect(setup.evaluation!.blockers).toEqual([]);
    svc.approve(admin, setup.id, { fingerprint: setup.evaluation!.fingerprint, role: 'administrator' });
    expect((await svc.authorize(agent, setup.id)).state).toBe('Committed');

    const moved: ScopeRef = { provider: 'dt', namespace: 'aggregate', externalId: 'Payments.Invoice' };
    const move: AssessedChange = { ref: 'app:dt:Billing.Invoice', target: 'model', operation: 'move', impact: 'unknown', scope: agg, successor: moved, source: 'domaintrail', detail: 'aggregate Billing.Invoice moved to Payments.Invoice' };
    deps.discovery.heads.set('app', sha('a'));
    deps.discovery.assessments.set(sha('e'), { changes: [move], scopesAfter: [dtScopes[0]!, { ref: pay, parent: ROOT_SCOPE, label: 'Payments' }, { ref: moved, parent: pay, label: 'Invoice' }] });
    const external = [{ repository: 'app', base: sha('a'), candidate: sha('e') }];
    const blocked = await proposeAndEvaluate([], external);
    expect(blocked.evaluation!.blockers.join()).toContain('it continues as dt:aggregate:Payments.Invoice: add {"op":"scope.migrate"');
    // The successor's policies (strict, via Payments) apply on top of the old scope's.
    expect(blocked.evaluation!.obligations.map((o) => o.id)).toContain('check:model-based-tests');
    const migrated = await proposeAndEvaluate([{ op: 'scope.migrate', from: agg, to: [moved] }], external);
    expect(migrated.evaluation!.blockers).toEqual([]);
    expect(migrated.evaluation!.obligations.map((o) => o.id)).toEqual(expect.arrayContaining(['check:model-based-tests', 'approval:administrator']));
  });

  test('a model change that removes a bound scope is blocked until the binding is migrated', async () => {
    const bind: ChangeItem = { op: 'binding.put', binding: { id: 'b-invoice', policyId: 'baseline', target: agg, includeDescendants: true }, expectedRevision: null };
    const first = await proposeAndEvaluate([bind]);
    svc.approve(admin, first.id, { fingerprint: first.evaluation!.fingerprint, role: 'administrator' });
    expect((await svc.authorize(agent, first.id)).state).toBe('Committed');

    const renamed: AssessedChange = { ref: 'app:dt:Billing.Invoice#structure', target: 'model', operation: 'delete', impact: 'breaking', scope: agg, definitionType: 'business.structure', source: 'domaintrail', detail: 'removed' };
    const bill: ScopeRef = { provider: 'dt', namespace: 'aggregate', externalId: 'Billing.Bill' };
    deps.discovery.heads.set('app', sha('a'));
    deps.discovery.assessments.set(sha('d'), { changes: [renamed], scopesAfter: [dtScopes[0]!, { ref: bill, parent: ctx, label: 'Bill' }] });
    const external = [{ repository: 'app', base: sha('a'), candidate: sha('d') }];
    const blocked = await proposeAndEvaluate([], external);
    expect(blocked.evaluation!.blockers.join()).toMatch(/binding b-invoice targets unknown scope dt:aggregate:Billing.Invoice/);

    const migrated = await proposeAndEvaluate([{ op: 'scope.migrate', from: agg, to: [bill] }], external);
    expect(migrated.evaluation!.blockers).toEqual([]);
    expect(migrated.evaluation!.obligations.some((o) => o.id === 'approval:administrator')).toBe(true);
  });

  test('gov scopes are created and moved through change sets; other providers cannot be written', async () => {
    const cs = await proposeAndEvaluate([{ op: 'scope.put', scope: { ref: { provider: 'dt', namespace: 'context', externalId: 'X' }, parent: ROOT_SCOPE, label: 'X' } }]);
    expect(cs.evaluation!.blockers.join()).toMatch(/only gov scopes/);
  });
});

describe('publication', () => {
  async function authorizedExternal() {
    deps.discovery.heads.set('app', sha('a'));
    deps.discovery.heads.set('lib', sha('1'));
    deps.discovery.assessments.set(sha('b'), { changes: [{ ref: 'app:README.md', target: 'implementation', operation: 'update', impact: 'unknown', scope: ROOT_SCOPE, source: 'git', detail: '' }] });
    deps.discovery.assessments.set(sha('2'), { changes: [] });
    const cs = await proposeAndEvaluate([latency('lat.pub')], [{ repository: 'app', base: sha('a'), candidate: sha('b') }, { repository: 'lib', base: sha('1'), candidate: sha('2') }]);
    const fp = cs.evaluation!.fingerprint;
    svc.approve(otherAgent, cs.id, { fingerprint: fp, role: 'reviewer' });
    for (const check of ['build', 'unit-tests']) svc.recordEvidence(verifier, cs.id, { fingerprint: fp, check, passed: true, detail: '' });
    const auth = await svc.authorize(agent, cs.id);
    expect(auth.state).toBe('Authorized');
    expect(svc.beginPublication(agent, cs.id).state).toBe('Publishing');
    return cs.id;
  }

  async function ready(items: ChangeItem[], external?: { repository: string; base: string; candidate: string }[]) {
    const cs = await proposeAndEvaluate(items, external);
    const fp = cs.evaluation!.fingerprint;
    for (const o of cs.evaluation!.obligations) {
      if (o.kind === 'approval') svc.approve(o.role === 'reviewer' ? otherAgent : admin, cs.id, { fingerprint: fp, role: o.role! });
      else if (!o.satisfied) svc.recordEvidence(verifier, cs.id, { fingerprint: fp, check: o.check!, passed: true, detail: '' });
    }
    return cs.id;
  }

  test('commits that leave Governance unchanged do not outdate other change sets; one that changes Governance does', async () => {
    deps.discovery.heads.set('app', sha('a'));
    for (const c of ['b', 'c', 'e']) deps.discovery.assessments.set(sha(c), { changes: [{ ref: `app:${c}.md`, target: 'implementation', operation: 'update', impact: 'unknown', scope: ROOT_SCOPE, source: 'git', detail: '' }] });
    const codeOnly1 = await ready([], [{ repository: 'app', base: sha('a'), candidate: sha('b') }]);
    const codeOnly2 = await ready([], [{ repository: 'app', base: sha('a'), candidate: sha('c') }]);
    const internal = await ready([latency('lat.rev')]);
    const withItems = await ready([latency('lat.rev2')], [{ repository: 'app', base: sha('a'), candidate: sha('e') }]);
    for (const id of [codeOnly1, codeOnly2, withItems]) {
      expect((await svc.authorize(agent, id)).state).toBe('Authorized');
      svc.beginPublication(agent, id);
    }
    const revision = deps.repo.loadWorkspace().revision;

    deps.discovery.heads.set('app', sha('b'));
    expect((await svc.observePublication(agent, codeOnly1)).state).toBe('Committed');
    expect(deps.repo.loadWorkspace().revision).toBe(revision); // nothing in Governance changed
    deps.discovery.heads.set('app', sha('9'));
    deps.discovery.merged.set('app', new Set([sha('b'), sha('c')]));
    deps.discovery.combined.set(sha('c'), sha('9')); // merged onto the moved base: its checks run again there
    expect((await svc.observePublication(agent, codeOnly2)).state).toBe('Integrating'); // no recovery needed
    for (const check of ['build', 'unit-tests']) svc.recordIntegrationEvidence(verifier, codeOnly2, { revision: sha('9'), check, passed: true, detail: '' });
    expect((await svc.observePublication(agent, codeOnly2)).state).toBe('Committed');
    expect(deps.repo.loadWorkspace().revision).toBe(revision);

    expect((await svc.authorize(agent, internal)).state).toBe('Committed'); // its evaluation still holds
    expect(deps.repo.loadWorkspace().revision).toBe(revision + 1);
    deps.discovery.merged.set('app', new Set([sha('b'), sha('c'), sha('e')]));
    expect((await svc.observePublication(agent, withItems)).state).toBe('RecoveryRequired'); // Governance did change
  });

  test('partial publication is detected and never committed', async () => {
    const id = await authorizedExternal();
    expect((await svc.observePublication(agent, id)).state).toBe('Publishing'); // nothing moved yet
    deps.discovery.heads.set('app', sha('b'));
    expect((await svc.observePublication(agent, id)).state).toBe('PublicationIncomplete');
    expect(deps.repo.loadWorkspace().definitions.definitions.has('lat.pub')).toBe(false);
    deps.discovery.heads.set('lib', sha('2'));
    expect((await svc.observePublication(agent, id)).state).toBe('Committed');
    expect(deps.repo.loadWorkspace().definitions.definitions.has('lat.pub')).toBe(true);
  });

  test('if Governance changed after authorization, a completed publication requires recovery', async () => {
    const id = await authorizedExternal();
    deps.discovery.heads.set('app', sha('b'));
    deps.discovery.heads.set('lib', sha('2'));
    deps.repo.bumpRevision();
    const r = await svc.observePublication(agent, id);
    expect(r.state).toBe('RecoveryRequired');
    await expect(svc.recover(adminAgent, id)).rejects.toThrow(/human administrator/);
    expect((await svc.recover(admin, id)).state).toBe('Committed');
  });

  test('a merge onto an unchanged base commits: its content is the verified candidate', async () => {
    const id = await authorizedExternal();
    deps.discovery.heads.set('app', sha('c')); // a merge commit, not the candidate itself
    deps.discovery.merged.set('app', new Set([sha('b')]));
    deps.discovery.heads.set('lib', sha('2'));
    const r = await svc.observePublication(agent, id);
    expect(r.state).toBe('Committed');
    expect(r.observations.find((o) => o.target === 'app')).toMatchObject({ observed: sha('b'), head: sha('c'), via: 'merge' });
  });

  test('a merge onto a moved base commits only after the checks pass on the merge result', async () => {
    const id = await authorizedExternal();
    deps.discovery.heads.set('app', sha('c'));
    deps.discovery.merged.set('app', new Set([sha('b')]));
    deps.discovery.combined.set(sha('b'), sha('c'));
    deps.discovery.heads.set('lib', sha('2'));
    let r = await svc.observePublication(agent, id);
    expect(r.state).toBe('Integrating');
    expect(r.observations.find((o) => o.target === 'app')).toMatchObject({ observed: sha('b'), head: sha('c'), via: 'merge', combined: sha('c') });
    expect(deps.repo.loadWorkspace().definitions.definitions.has('lat.pub')).toBe(false); // nothing committed yet
    let c = svc.completion(id);
    expect(c.integration).toEqual([{ target: 'app', revision: sha('c'), unmet: ['build', 'unit-tests'] }]);
    expect(c.next).toMatch(/merge result/);

    expect(() => svc.recordIntegrationEvidence(agent, id, { revision: sha('c'), check: 'build', passed: true, detail: '' })).toThrow(/verifier/);
    expect(() => svc.recordIntegrationEvidence(verifier, id, { revision: sha('d'), check: 'build', passed: true, detail: '' })).toThrow(/NotCombinedRevision/);
    svc.recordIntegrationEvidence(verifier, id, { revision: sha('c'), check: 'build', passed: true, detail: '' });
    svc.recordIntegrationEvidence(verifier, id, { revision: sha('c'), check: 'unit-tests', passed: false, detail: 'broken by the merge' });
    expect((await svc.observePublication(agent, id)).state).toBe('Integrating'); // a failed check holds the commit
    expect(svc.completion(id).integration).toEqual([{ target: 'app', revision: sha('c'), unmet: ['unit-tests'] }]);
    r = svc.recordIntegrationEvidence(verifier, id, { revision: sha('c'), check: 'unit-tests', passed: true, detail: 'rerun' });
    expect(r.integrationEvidence.map((e) => [e.check, e.passed])).toEqual([['build', true], ['unit-tests', true]]);
    r = await svc.observePublication(agent, id);
    expect(r.state).toBe('Committed');
    expect(deps.repo.loadWorkspace().definitions.definitions.has('lat.pub')).toBe(true);
    c = svc.completion(id);
    expect(c.integration).toEqual([]);
  });

  test("Governance's own verifiers check the merge result by themselves; with nothing else to wait for, it commits at once", async () => {
    const calls: string[][] = [];
    const svcWithBuiltIn = new ChangeSetService({ ...deps, verifiers: [{
      principalId: 'system.checks', checks: ['build', 'unit-tests'],
      verify: async (_check, candidates) => (calls.push(candidates.map((c) => `${c.repository}@${c.candidate[0]}`)), { passed: true, detail: 'built-in' }),
    }] });
    svc = svcWithBuiltIn;
    const id = await authorizedExternal();
    calls.length = 0;
    deps.discovery.heads.set('app', sha('c'));
    deps.discovery.merged.set('app', new Set([sha('b')]));
    deps.discovery.combined.set(sha('b'), sha('c'));
    deps.discovery.heads.set('lib', sha('2'));
    const r = await svc.observePublication(agent, id);
    expect(r.state).toBe('Committed');
    // Each check ran on the candidates as evaluated, with app's candidate replaced by its merge result.
    expect(calls).toEqual([['app@c', 'lib@2'], ['app@c', 'lib@2']]);
    expect(deps.repo.history({ changeSetId: id }).filter((e) => e.action === 'integration-evidence').map((e) => e.actor)).toEqual(['system.checks', 'system.checks']);
  });

  test('a merge result that fails its checks goes to a human administrator, not to Committed', async () => {
    const id = await authorizedExternal();
    deps.discovery.heads.set('app', sha('c'));
    deps.discovery.merged.set('app', new Set([sha('b')]));
    deps.discovery.combined.set(sha('b'), sha('c'));
    deps.discovery.heads.set('lib', sha('2'));
    await svc.observePublication(agent, id);
    svc.recordIntegrationEvidence(verifier, id, { revision: sha('c'), check: 'build', passed: false, detail: '' });
    expect(() => svc.requireRecovery(agent, id, 'main is broken')).toThrow(/human administrator/);
    expect(svc.requireRecovery(admin, id, 'main is broken by the merge').state).toBe('RecoveryRequired');
    expect(svc.abandon(admin, id, 'fix main in a new change set').state).toBe('Cancelled');
    expect(deps.repo.loadWorkspace().definitions.definitions.has('lat.pub')).toBe(false);
  });

  test('if Governance changed while waiting for the merge result, the commit requires recovery', async () => {
    const id = await authorizedExternal();
    deps.discovery.heads.set('app', sha('c'));
    deps.discovery.merged.set('app', new Set([sha('b')]));
    deps.discovery.combined.set(sha('b'), sha('c'));
    deps.discovery.heads.set('lib', sha('2'));
    await svc.observePublication(agent, id);
    for (const check of ['build', 'unit-tests']) svc.recordIntegrationEvidence(verifier, id, { revision: sha('c'), check, passed: true, detail: '' });
    deps.repo.bumpRevision();
    expect((await svc.observePublication(agent, id)).state).toBe('RecoveryRequired');
  });

  test('an unprovable publication is taken into recovery and abandoned only by a human administrator', async () => {
    const id = await authorizedExternal();
    deps.discovery.heads.set('app', sha('d')); // moved, but the reviewed content cannot be found there
    expect((await svc.observePublication(agent, id)).state).toBe('PublicationIncomplete');
    expect(() => svc.requireRecovery(agent, id, 'squashed on a moved main')).toThrow(/human administrator/);
    expect(() => svc.requireRecovery(adminAgent, id, 'squashed on a moved main')).toThrow(/human administrator/);
    expect(svc.requireRecovery(admin, id, 'squashed on a moved main').state).toBe('RecoveryRequired');
    await expect(svc.recover(admin, id)).rejects.toThrow(/PublicationMismatch/);
    expect(() => svc.abandon(agent, id, 'x')).toThrow(/human administrator/);
    const r = svc.abandon(admin, id, 'content differs from the review; re-propose what is on main');
    expect(r.state).toBe('Cancelled');
    expect(deps.repo.loadWorkspace().definitions.definitions.has('lat.pub')).toBe(false);
  });
});
