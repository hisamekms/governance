// The Governance BC's own records (policies, bindings, Governance-owned scopes) and the rules a change to them
// must satisfy. Pure functions over immutable maps.
import {
  scopeKey,
  type BindingInput,
  type Policy,
  type PolicyBinding,
  type PolicyInput,
  type ScopeNode,
  type ScopeRef,
} from '@governance/contracts';
import { putBinding, putPolicy, removeBinding, retirePolicy } from './lifecycle.js';

export const ROOT_SCOPE: ScopeRef = { provider: 'gov', namespace: 'workspace', externalId: 'root' };
export const GOV_PROVIDER = 'gov';

export interface GovernanceRecords {
  readonly policies: ReadonlyMap<string, Policy>;
  readonly bindings: ReadonlyMap<string, PolicyBinding>;
  /** Scopes owned by Governance itself (provider `gov`). Scopes of other providers are read from them, never stored. */
  readonly scopes: ReadonlyMap<string, ScopeNode>;
}

export type GovernanceOp =
  | { op: 'policy.put'; policy: PolicyInput; expectedRevision: number | null }
  | { op: 'policy.retire'; id: string; expectedRevision: number }
  | { op: 'binding.put'; binding: BindingInput; expectedRevision: number | null }
  | { op: 'binding.remove'; id: string; expectedRevision: number }
  | { op: 'scope.put'; scope: ScopeNode }
  | { op: 'scope.remove'; ref: ScopeRef }
  | { op: 'scope.migrate'; from: ScopeRef; to: ScopeRef[]; description?: string };

export interface GovernanceEffect {
  readonly operation: 'create' | 'update' | 'delete' | 'rename' | 'move' | 'split' | 'merge';
  readonly impact: 'editorial' | 'compatible' | 'equivalent' | 'breaking' | 'unknown';
  readonly scopes: readonly ScopeRef[];
  readonly detail: string;
}

export interface GovernanceApplied {
  readonly state: GovernanceRecords;
  readonly problems: readonly string[];
  readonly effects: readonly GovernanceEffect[];
  /** Typed definitions to move to other scopes (scope.migrate), applied by the Definition BC. */
  readonly definitionMoves: readonly { from: ScopeRef; to: ScopeRef }[];
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const boundScopes = (s: GovernanceRecords, policyId: string) => [...s.bindings.values()].filter((b) => b.policyId === policyId).map((b) => b.target);

export function applyGovernanceOp(s: GovernanceRecords, item: GovernanceOp): GovernanceApplied {
  const problems: string[] = [];
  const done = (state: GovernanceRecords, effects: GovernanceEffect[], definitionMoves: GovernanceApplied['definitionMoves'] = []): GovernanceApplied => ({ state, problems, effects, definitionMoves });
  switch (item.op) {
    case 'policy.put': {
      // Revisions and states follow the Policy lifecycle in models/governance/policy.dt.
      const current = s.policies.get(item.policy.id);
      const t = putPolicy(current, item.policy.id, item.expectedRevision);
      if (!t.ok) problems.push(t.problem);
      const next: Policy = { ...item.policy, revision: t.ok ? t.value.revision : (current?.revision ?? 0) + 1, status: 'active' };
      const policies = new Map(s.policies).set(next.id, next);
      const unchanged = current && same({ ...current, revision: 0 }, { ...next, revision: 0 });
      return done({ ...s, policies }, [
        { operation: current ? 'update' : 'create', impact: unchanged ? 'equivalent' : current ? 'unknown' : 'compatible', scopes: [ROOT_SCOPE, ...boundScopes(s, next.id)], detail: `policy ${next.id}` },
      ]);
    }
    case 'policy.retire': {
      const current = s.policies.get(item.id);
      if (!current) return { state: s, problems: [`policy ${item.id} does not exist`], effects: [], definitionMoves: [] };
      const t = retirePolicy(current, item.expectedRevision);
      if (!t.ok) problems.push(t.problem);
      const policies = new Map(s.policies).set(item.id, { ...current, status: 'retired', revision: t.ok ? t.value.revision : current.revision + 1 });
      return done({ ...s, policies }, [{ operation: 'delete', impact: 'breaking', scopes: [ROOT_SCOPE, ...boundScopes(s, item.id)], detail: `retire policy ${item.id}` }]);
    }
    case 'binding.put': {
      // Revisions follow the Binding lifecycle in models/governance/policy.dt.
      const b = item.binding;
      const current = s.bindings.get(b.id);
      const t = putBinding(current, current ? scopeKey(current.target) : null, { id: b.id, policyId: b.policyId, targetKey: scopeKey(b.target), includeDescendants: b.includeDescendants }, item.expectedRevision);
      if (!t.ok) problems.push(t.problem);
      const next: PolicyBinding = { ...b, revision: t.ok ? t.value.revision : (current?.revision ?? 0) + 1 };
      const bindings = new Map(s.bindings).set(b.id, next);
      const scopes = current ? [current.target, b.target] : [b.target];
      const operation = !current ? 'create' : scopeKey(current.target) !== scopeKey(b.target) ? 'move' : 'update';
      return done({ ...s, bindings }, [{ operation, impact: current ? 'unknown' : 'compatible', scopes, detail: `binding ${b.id}: ${b.policyId} → ${scopeKey(b.target)}` }]);
    }
    case 'binding.remove': {
      const current = s.bindings.get(item.id);
      if (!current) return { state: s, problems: [`binding ${item.id} does not exist`], effects: [], definitionMoves: [] };
      const t = removeBinding(current, scopeKey(current.target), item.expectedRevision);
      if (!t.ok) problems.push(t.problem);
      const bindings = new Map(s.bindings);
      bindings.delete(item.id);
      return done({ ...s, bindings }, [{ operation: 'delete', impact: 'breaking', scopes: [current.target], detail: `remove binding ${item.id} (${current.policyId} on ${scopeKey(current.target)})` }]);
    }
    case 'scope.put': {
      const n = item.scope;
      if (n.ref.provider !== GOV_PROVIDER) problems.push(`scope ${scopeKey(n.ref)}: only gov scopes are stored in Governance; ${n.ref.provider} scopes come from their provider`);
      if (scopeKey(n.ref) === scopeKey(ROOT_SCOPE) && n.parent !== null) problems.push('the root scope has no parent');
      if (scopeKey(n.ref) !== scopeKey(ROOT_SCOPE) && n.parent === null) problems.push(`scope ${scopeKey(n.ref)} needs a parent`);
      const current = s.scopes.get(scopeKey(n.ref));
      const scopes = new Map(s.scopes).set(scopeKey(n.ref), n);
      const moved = current && JSON.stringify(current.parent) !== JSON.stringify(n.parent);
      const operation = !current ? 'create' : moved ? 'move' : current.label !== n.label ? 'rename' : 'update';
      return done({ ...s, scopes }, [{ operation, impact: !current ? 'compatible' : moved ? 'unknown' : 'editorial', scopes: [n.ref], detail: `scope ${scopeKey(n.ref)}` }]);
    }
    case 'scope.remove': {
      const key = scopeKey(item.ref);
      if (!s.scopes.has(key)) return { state: s, problems: [`scope ${key} is not a gov scope`], effects: [], definitionMoves: [] };
      if (key === scopeKey(ROOT_SCOPE)) problems.push('the root scope cannot be removed');
      const scopes = new Map(s.scopes);
      scopes.delete(key);
      return done({ ...s, scopes }, [{ operation: 'delete', impact: 'breaking', scopes: [item.ref], detail: `remove scope ${key}` }]);
    }
    case 'scope.migrate': {
      // A scope renamed, moved, split or merged in its provider: carry the policies and definitions that referenced
      // it to its successors explicitly. A binding is copied to each successor (a split keeps every constraint).
      const from = scopeKey(item.from);
      const bindings = new Map(s.bindings);
      const affected = [...s.bindings.values()].filter((b) => scopeKey(b.target) === from);
      for (const b of affected) {
        bindings.delete(b.id);
        item.to.forEach((to, i) => {
          const id = item.to.length === 1 ? b.id : `${b.id}.${i + 1}`;
          if (item.to.length > 1 && s.bindings.has(id)) problems.push(`scope.migrate: binding id ${id} already exists`);
          bindings.set(id, { ...b, id, target: to, revision: (item.to.length === 1 ? b.revision : 0) + 1 });
        });
      }
      const operation = item.to.length > 1 ? 'split' : 'move';
      return {
        state: { ...s, bindings },
        problems,
        effects: [{ operation, impact: 'unknown', scopes: [item.from, ...item.to], detail: `migrate ${from} → ${item.to.map(scopeKey).join(', ')} (${affected.length} bindings)` }],
        definitionMoves: item.to.length === 1 ? [{ from: item.from, to: item.to[0]! }] : [],
      };
    }
  }
}
