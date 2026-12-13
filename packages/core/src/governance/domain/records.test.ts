import { describe, expect, test } from 'vitest';
import type { PolicyInput } from '@governance/contracts';
import { applyGovernanceOp, ROOT_SCOPE, type GovernanceRecords } from './records.js';

const empty: GovernanceRecords = { policies: new Map(), bindings: new Map(), scopes: new Map([['gov:workspace:root', { ref: ROOT_SCOPE, parent: null, label: 'root' }]]) };
const policy: PolicyInput = { id: 'p', title: 'P', rules: [] };
const child = { provider: 'gov', namespace: 'workspace', externalId: 'a' };

describe('policy and binding lifecycle (models/governance/policy.dt)', () => {
  test('define, revise at the expected revision, retire; a retired id is not redefined', () => {
    const s1 = applyGovernanceOp(empty, { op: 'policy.put', policy, expectedRevision: null });
    expect(s1.problems).toEqual([]);
    expect(s1.state.policies.get('p')).toMatchObject({ revision: 1, status: 'active' });
    expect(applyGovernanceOp(s1.state, { op: 'policy.put', policy, expectedRevision: null }).problems).toEqual(['policy p: expected revision null, current 1']);
    expect(applyGovernanceOp(s1.state, { op: 'policy.put', policy, expectedRevision: 2 }).problems).toEqual(['policy p: expected revision 2, current 1']);
    const s2 = applyGovernanceOp(s1.state, { op: 'policy.put', policy: { ...policy, title: 'P2' }, expectedRevision: 1 });
    expect(s2.state.policies.get('p')).toMatchObject({ revision: 2, title: 'P2' });
    const s3 = applyGovernanceOp(s2.state, { op: 'policy.retire', id: 'p', expectedRevision: 2 });
    expect(s3.state.policies.get('p')).toMatchObject({ revision: 3, status: 'retired' });
    expect(applyGovernanceOp(s3.state, { op: 'policy.put', policy, expectedRevision: 3 }).problems).toEqual(['policy p is retired; create a policy with a new id']);
    expect(applyGovernanceOp(s3.state, { op: 'policy.retire', id: 'p', expectedRevision: 3 }).problems).toEqual(['policy p is already retired']);
  });

  test('bind, rebind, remove with optimistic revisions; a split keeps valid binding ids', () => {
    const b = { id: 'b', policyId: 'p', target: ROOT_SCOPE, includeDescendants: true };
    const s1 = applyGovernanceOp(empty, { op: 'binding.put', binding: b, expectedRevision: null });
    expect(s1.state.bindings.get('b')?.revision).toBe(1);
    expect(applyGovernanceOp(s1.state, { op: 'binding.remove', id: 'b', expectedRevision: 2 }).problems).toEqual(['binding b: expected revision 2, current 1']);
    const s2 = applyGovernanceOp(s1.state, { op: 'binding.put', binding: { ...b, target: child }, expectedRevision: 1 });
    expect(s2.state.bindings.get('b')).toMatchObject({ revision: 2, target: child });
    const split = applyGovernanceOp(s2.state, { op: 'scope.migrate', from: child, to: [ROOT_SCOPE, child] });
    expect([...split.state.bindings.keys()].sort()).toEqual(['b.1', 'b.2']);
    for (const id of split.state.bindings.keys()) expect(id).toMatch(/^[a-z][a-z0-9._:-]{0,127}$/);
    expect(applyGovernanceOp(s2.state, { op: 'binding.remove', id: 'b', expectedRevision: 2 }).state.bindings.has('b')).toBe(false);
  });
});
