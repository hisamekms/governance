import { describe, expect, test } from 'vitest';
import fc from 'fast-check';
import type { Policy, PolicyBinding, ScopeRef, Subject } from '@governance/contracts';
import { resolve, type PolicyState } from './resolver.js';
import { scopeSnapshot } from './scope.js';
import { findRelaxations } from './impact-analysis.js';

const gov = (id: string): ScopeRef => ({ provider: 'gov', namespace: 'scope', externalId: id });
const dt = (ns: string, id: string): ScopeRef => ({ provider: 'dt', namespace: ns, externalId: id });
const scopes = scopeSnapshot([
  { ref: gov('root'), parent: null, label: 'root' },
  { ref: dt('context', 'Billing'), parent: gov('root'), label: 'Billing' },
  { ref: dt('aggregate', 'Billing.Invoice'), parent: dt('context', 'Billing'), label: 'Invoice' },
]);
const policy = (id: string, rules: Policy['rules'], revision = 1): Policy => ({ id, title: id, rules, revision, status: 'active' });
const binding = (id: string, policyId: string, target: ScopeRef, includeDescendants = true): PolicyBinding => ({ id, policyId, target, includeDescendants, revision: 1 });
const state = (policies: Policy[], bindings: PolicyBinding[]): PolicyState => ({
  policies: new Map(policies.map((p) => [p.id, p])),
  bindings: new Map(bindings.map((b) => [b.id, b])),
});
const baseline = policy('baseline', [{ selector: {}, effect: { checks: ['unit'] } }]);
const money = policy('money', [
  { selector: { targets: ['model'], definitionTypes: ['business.invariant'] }, effect: { changeAuthority: 'human_approval', checks: ['mbt'], existence: 'required' } },
]);
const s0 = state([baseline, money], [binding('b-root', 'baseline', gov('root')), binding('b-billing', 'money', dt('context', 'Billing'))]);
const invariantChange: Subject = { scope: dt('aggregate', 'Billing.Invoice'), target: 'model', operation: 'update', impact: 'breaking', definitionType: 'business.invariant' };

describe('policy resolution', () => {
  test('inherits from ancestors and accumulates', () => {
    const e = resolve(s0, scopes, invariantChange);
    expect(e.checks).toEqual(['mbt', 'unit']);
    expect(e.changeAuthority).toBe('human_approval');
    expect(e.existence).toBe('required');
    expect(e.sources).toEqual(['baseline@1 via b-root', 'money@1 via b-billing']);
    expect(e.conflicts).toEqual([]);
  });
  test('a policy can be reused by several scopes, and a scope can have several policies', () => {
    const s = state([baseline, money], [binding('b1', 'money', dt('aggregate', 'Billing.Invoice'), false), binding('b2', 'money', gov('root'), false), binding('b3', 'baseline', gov('root'))]);
    expect(resolve(s, scopes, invariantChange).sources).toEqual(['baseline@1 via b3', 'money@1 via b1']);
    expect(resolve(s, scopes, { ...invariantChange, scope: gov('root') }).checks).toEqual(['mbt', 'unit']);
  });
  test('a binding without descendants does not apply below its scope', () => {
    const s = state([baseline], [binding('b', 'baseline', gov('root'), false)]);
    expect(resolve(s, scopes, invariantChange).conflicts).toContain('no applicable policy');
  });
  test('an unknown scope fails closed', () => {
    expect(resolve(s0, scopes, { ...invariantChange, scope: dt('aggregate', 'Billing.Gone') }).conflicts).toContain('unknown scope dt:aggregate:Billing.Gone');
  });
  test('a dangling binding fails every resolution closed (its policy is never silently lost)', () => {
    const s = state([baseline, money], [...s0.bindings.values(), binding('b-gone', 'money', dt('aggregate', 'Billing.Gone'))]);
    expect(resolve(s, scopes, { ...invariantChange, scope: gov('root') }).conflicts).toContain('binding b-gone targets unknown scope dt:aggregate:Billing.Gone');
  });
  test('a binding to a retired policy fails closed', () => {
    const s = state([baseline, { ...money, status: 'retired' }], [...s0.bindings.values()]);
    expect(resolve(s, scopes, invariantChange).conflicts.join()).toContain('retired policy money');
  });
  test('resolution does not depend on the order bindings and policies are stored in', () =>
    fc.assert(
      fc.property(fc.shuffledSubarray([...s0.bindings.values()], { minLength: 2, maxLength: 2 }), fc.shuffledSubarray([baseline, money], { minLength: 2, maxLength: 2 }), (bs, ps) => {
        expect(resolve(state(ps, bs), scopes, invariantChange)).toEqual(resolve(s0, scopes, invariantChange));
      }),
    ));
});

describe('relaxation analysis', () => {
  const world = (s: PolicyState, sc = scopes) => ({ state: s, scopes: sc, definitionTypes: ['business.invariant', 'application.latency'] });
  test('removing a binding is a relaxation', () => {
    const after = state([baseline, money], [binding('b-root', 'baseline', gov('root'))]);
    const r = findRelaxations(world(s0), world(after));
    expect(r.some((x) => x.aspects.includes('check mbt removed') && x.subject.definitionType === 'business.invariant')).toBe(true);
  });
  test('editing a policy to weaken it is a relaxation; strengthening is not', () => {
    const weaker = state([baseline, policy('money', [{ selector: { targets: ['model'], definitionTypes: ['business.invariant'] }, effect: { changeAuthority: 'ai_review' } }], 2)], [...s0.bindings.values()]);
    expect(findRelaxations(world(s0), world(weaker)).length).toBeGreaterThan(0);
    const stronger = state([policy('baseline', [{ selector: {}, effect: { checks: ['unit', 'lint'] } }], 2), money], [...s0.bindings.values()]);
    expect(findRelaxations(world(s0), world(stronger))).toEqual([]);
  });
  test('moving a scope out from under a policy is a relaxation', () => {
    const moved = scopeSnapshot([
      { ref: gov('root'), parent: null, label: 'root' },
      { ref: dt('context', 'Billing'), parent: gov('root'), label: 'Billing' },
      { ref: dt('aggregate', 'Billing.Invoice'), parent: gov('root'), label: 'Invoice' },
    ]);
    const r = findRelaxations(world(s0), world(s0, moved));
    expect(r.every((x) => x.subject.scope.externalId === 'Billing.Invoice')).toBe(true);
    expect(r.length).toBeGreaterThan(0);
  });
  test('retargeting a binding to a scope that was deleted fails closed instead of relaxing', () => {
    const noBilling = scopeSnapshot([{ ref: gov('root'), parent: null, label: 'root' }]);
    const r = findRelaxations(world(s0), world(s0, noBilling));
    expect(r).toEqual([]); // every subject now resolves with conflicts: stricter, never looser
  });
});
