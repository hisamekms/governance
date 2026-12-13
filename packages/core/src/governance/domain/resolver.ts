// Policy Resolution: which policies apply to a subject, and what they demand together. A pure function of the
// policy state and the scope snapshot: no database, no provider, no LLM.
import { scopeKey, type EffectivePolicy, type Policy, type PolicyBinding, type PolicyRule, type Subject } from '@governance/contracts';
import { ancestry, type ScopeSnapshot } from './scope.js';
import { effectOf, joinAll, toEffectivePolicy } from './effect-lattice.js';

export interface PolicyState {
  readonly policies: ReadonlyMap<string, Policy>;
  readonly bindings: ReadonlyMap<string, PolicyBinding>;
}

export function ruleMatches(rule: PolicyRule, subject: Subject): boolean {
  const s = rule.selector;
  if (s.targets && !s.targets.includes(subject.target)) return false;
  if (s.operations && !s.operations.includes(subject.operation)) return false;
  if (s.impacts && !s.impacts.includes(subject.impact)) return false;
  if (s.definitionTypes && (subject.definitionType === undefined || !s.definitionTypes.includes(subject.definitionType))) return false;
  return true;
}

/**
 * Problems that make every resolution untrustworthy: a binding whose scope or policy is gone could have covered any
 * subject, so its constraints are not dropped silently; resolution fails closed for all subjects instead.
 */
export function bindingProblems(state: PolicyState, scopes: ScopeSnapshot): string[] {
  const problems: string[] = [];
  for (const b of state.bindings.values()) {
    if (!scopes.nodes.has(scopeKey(b.target))) problems.push(`binding ${b.id} targets unknown scope ${scopeKey(b.target)}`);
    const p = state.policies.get(b.policyId);
    if (!p) problems.push(`binding ${b.id} references missing policy ${b.policyId}`);
    else if (p.status !== 'active') problems.push(`binding ${b.id} references retired policy ${b.policyId}`);
  }
  return problems.sort();
}

/** The bindings that apply to a scope: bound to it, or to an ancestor with `includeDescendants`. Deterministic order. */
export function applicableBindings(state: PolicyState, chain: readonly string[]): PolicyBinding[] {
  const self = chain[0];
  return [...state.bindings.values()]
    .filter((b) => {
      const key = scopeKey(b.target);
      return key === self || (b.includeDescendants && chain.includes(key));
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function resolve(state: PolicyState, scopes: ScopeSnapshot, subject: Subject): EffectivePolicy {
  const extra: string[] = [];
  const chain = ancestry(scopes, scopeKey(subject.scope));
  if (!chain.ok) return toEffectivePolicy(joinAll([]), [chain.problem, 'no applicable policy']);
  extra.push(...bindingProblems(state, scopes));
  const bindings = applicableBindings(state, chain.chain);
  const effects = [];
  for (const b of bindings) {
    const policy = state.policies.get(b.policyId);
    if (!policy || policy.status !== 'active') continue; // already reported by bindingProblems
    const source = `${policy.id}@${policy.revision} via ${b.id}`;
    effects.push(effectOf({}, source)); // the policy applies even if no rule matches this subject
    for (const rule of policy.rules) if (ruleMatches(rule, subject)) effects.push(effectOf(rule.effect, source));
  }
  if (bindings.length === 0) extra.push('no applicable policy');
  return toEffectivePolicy(joinAll(effects), extra);
}
