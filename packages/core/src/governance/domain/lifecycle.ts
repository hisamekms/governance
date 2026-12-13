// Policy and Binding lifecycles, implemented against the contracts DomainTrail generates from
// models/governance/policy.dt. The generated `decide…` constructors check each command's requirements (the expected
// revision) before the handler and its `changes` after it. Records go through these transitions; the rules that
// interpret a policy's content (resolution, relaxation) stay in effect-lattice.ts and resolver.ts.
import type { Policy, PolicyBinding } from '@governance/contracts';
import { Governance as G, ok } from '../../generated/domaintrail/index.js';

export const policyCommands: G.PolicyCommands = {
  define: G.decideDefinePolicy(({ id }) =>
    ok({ Active: { set: { id, revision: 1 }, events: { 'Governance.PolicyDefined': { type: 'Governance.PolicyDefined', policyId: id } } } }),
  ),
  revise: G.decideRevisePolicy({
    Active: (p) => {
      const revision = p.revision + 1;
      return ok({ Active: { set: { revision }, events: { 'Governance.PolicyRevised': { type: 'Governance.PolicyRevised', policyId: p.id, revision } } } });
    },
  }),
  retire: G.decideRetirePolicy({
    Active: (p) => {
      const revision = p.revision + 1;
      return ok({ Retired: { set: { revision }, events: { 'Governance.PolicyRetired': { type: 'Governance.PolicyRetired', policyId: p.id, revision } } } });
    },
  }),
};

export const bindingCommands: G.BindingCommands = {
  bind: G.decideBindBinding(({ id, policy, target, includeDescendants }) =>
    ok({
      Bound: {
        set: { id, policy, target, includeDescendants, revision: 1 },
        events: { 'Governance.PolicyBound': { type: 'Governance.PolicyBound', bindingId: id, policy, target } },
      },
    }),
  ),
  rebind: G.decideRebindBinding({
    Bound: (b, { nextPolicy, nextTarget, nextIncludeDescendants }) =>
      ok({
        Bound: {
          set: { policy: nextPolicy, target: nextTarget, includeDescendants: nextIncludeDescendants, revision: b.revision + 1 },
          events: { 'Governance.PolicyRebound': { type: 'Governance.PolicyRebound', bindingId: b.id, policy: nextPolicy, target: nextTarget } },
        },
      }),
  }),
  remove: G.decideRemoveBinding({
    Bound: (b) => ok({ Removed: { set: {}, events: { 'Governance.PolicyUnbound': { type: 'Governance.PolicyUnbound', bindingId: b.id } } } }),
  }),
};

const policyFromAnyState = G.anyStatePolicyCommands(policyCommands);
const bindingFromAnyState = G.anyStateBindingCommands(bindingCommands);

/** The next revision and status of a policy record, or why the transition is refused. */
export type Transition<T> = { ok: true; value: T } | { ok: false; problem: string };

const valid = <T>(r: { ok: true; value: T } | { ok: false }, what: string): T => {
  if (!r.ok) throw new Error(`invalid ${what}`); // ids are validated by the public contract before they get here
  return r.value;
};
const aggregateOf = (value: object) => Object.values(value)[0] as { aggregate: { revision: number; state: string } };

const policyAggregate = (p: Policy): G.Policy =>
  G.restorePolicy({ state: p.status === 'active' ? 'Active' : 'Retired', id: valid(G.makePolicyId(p.id), 'policy id'), revision: p.revision });

const conflict = (kind: string, id: string, expected: number | null, current: number | null) => `${kind} ${id}: expected revision ${expected}, current ${current}`;

/** policy.put: define a new policy (expected null) or revise the active one at the expected revision. */
export function putPolicy(current: Policy | undefined, id: string, expectedRevision: number | null): Transition<{ revision: number; status: 'active' }> {
  if (!current) {
    if (expectedRevision !== null) return { ok: false, problem: conflict('policy', id, expectedRevision, null) };
    const r = policyCommands.define({ id: valid(G.makePolicyId(id), 'policy id') });
    return { ok: true, value: { revision: aggregateOf(valid(r, 'policy definition')).aggregate.revision, status: 'active' } };
  }
  if (expectedRevision === null) return { ok: false, problem: conflict('policy', id, null, current.revision) };
  const r = policyFromAnyState.revise(policyAggregate(current), { expectedRevision });
  if (r.ok) return { ok: true, value: { revision: aggregateOf(r.value).aggregate.revision, status: 'active' } };
  if (r.error.type === 'Governance.RevisionConflict') return { ok: false, problem: conflict('policy', id, expectedRevision, current.revision) };
  return { ok: false, problem: `policy ${id} is retired; create a policy with a new id` };
}

/** policy.retire at the expected revision. */
export function retirePolicy(current: Policy, expectedRevision: number): Transition<{ revision: number; status: 'retired' }> {
  const r = policyFromAnyState.retire(policyAggregate(current), { expectedRevision });
  if (r.ok) return { ok: true, value: { revision: aggregateOf(r.value).aggregate.revision, status: 'retired' } };
  if (r.error.type === 'Governance.RevisionConflict') return { ok: false, problem: conflict('policy', current.id, expectedRevision, current.revision) };
  return { ok: false, problem: `policy ${current.id} is already retired` };
}

const bindingAggregate = (b: PolicyBinding, targetKey: string): G.Binding =>
  G.restoreBinding({
    state: 'Bound',
    id: valid(G.makeBindingId(b.id), 'binding id'),
    policy: valid(G.makePolicyId(b.policyId), 'policy id'),
    target: valid(G.makeScopeKey(targetKey), 'scope key'),
    includeDescendants: b.includeDescendants,
    revision: b.revision,
  });

/** binding.put: bind anew (expected null) or rebind at the expected revision. */
export function putBinding(current: PolicyBinding | undefined, currentTargetKey: string | null, next: { id: string; policyId: string; targetKey: string; includeDescendants: boolean }, expectedRevision: number | null): Transition<{ revision: number }> {
  const policy = valid(G.makePolicyId(next.policyId), 'policy id');
  const target = valid(G.makeScopeKey(next.targetKey), 'scope key');
  if (!current) {
    if (expectedRevision !== null) return { ok: false, problem: conflict('binding', next.id, expectedRevision, null) };
    const r = bindingCommands.bind({ id: valid(G.makeBindingId(next.id), 'binding id'), policy, target, includeDescendants: next.includeDescendants });
    return { ok: true, value: { revision: aggregateOf(valid(r, 'binding')).aggregate.revision } };
  }
  if (expectedRevision === null) return { ok: false, problem: conflict('binding', next.id, null, current.revision) };
  const r = bindingFromAnyState.rebind(bindingAggregate(current, currentTargetKey!), { expectedRevision, nextPolicy: policy, nextTarget: target, nextIncludeDescendants: next.includeDescendants });
  if (r.ok) return { ok: true, value: { revision: aggregateOf(r.value).aggregate.revision } };
  return { ok: false, problem: conflict('binding', next.id, expectedRevision, current.revision) };
}

/** binding.remove at the expected revision. */
export function removeBinding(current: PolicyBinding, currentTargetKey: string, expectedRevision: number): Transition<null> {
  const r = bindingFromAnyState.remove(bindingAggregate(current, currentTargetKey), { expectedRevision });
  return r.ok ? { ok: true, value: null } : { ok: false, problem: conflict('binding', current.id, expectedRevision, current.revision) };
}

export const makePolicyId = G.makePolicyId;
export const makeBindingId = G.makeBindingId;
export const makeScopeKey = G.makeScopeKey;
