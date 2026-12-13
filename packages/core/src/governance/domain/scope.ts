import { scopeKey, type ScopeRef } from '@governance/contracts';

/**
 * The scope hierarchy as the providers report it at one revision: Governance's own scopes and those derived from
 * DomainTrail. Not a canonical copy of the business model: it is assembled for an evaluation and kept as evidence.
 */
export interface ScopeSnapshot {
  readonly nodes: ReadonlyMap<string, { readonly ref: ScopeRef; readonly parent: string | null; readonly label: string }>;
}

export const scopeSnapshot = (nodes: readonly { ref: ScopeRef; parent: ScopeRef | null; label: string }[]): ScopeSnapshot => ({
  nodes: new Map(nodes.map((n) => [scopeKey(n.ref), { ref: n.ref, parent: n.parent ? scopeKey(n.parent) : null, label: n.label }])),
});

export type Ancestry = { readonly ok: true; readonly chain: readonly string[] } | { readonly ok: false; readonly problem: string };

/** The scope and its ancestors, nearest first. An unknown scope, a broken parent or a cycle is a problem (fail closed). */
export function ancestry(snapshot: ScopeSnapshot, key: string): Ancestry {
  const chain: string[] = [];
  let current: string | null = key;
  while (current !== null) {
    if (chain.includes(current)) return { ok: false, problem: `scope cycle at ${current}` };
    const node = snapshot.nodes.get(current);
    if (!node) return { ok: false, problem: chain.length === 0 ? `unknown scope ${current}` : `scope ${chain.at(-1)} has unknown parent ${current}` };
    chain.push(current);
    current = node.parent;
  }
  return { ok: true, chain };
}

/** Problems of the hierarchy itself: broken parents and cycles. */
export function hierarchyProblems(snapshot: ScopeSnapshot): string[] {
  const problems = new Set<string>();
  for (const key of snapshot.nodes.keys()) {
    const a = ancestry(snapshot, key);
    if (!a.ok) problems.add(a.problem);
  }
  return [...problems].sort();
}

export const descendantsOf = (snapshot: ScopeSnapshot, key: string): string[] =>
  [...snapshot.nodes.keys()].filter((k) => {
    const a = ancestry(snapshot, k);
    return a.ok && a.chain.includes(key);
  });
