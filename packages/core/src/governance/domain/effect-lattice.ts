// The composition of policy effects: a join-semilattice. Every applicable rule's effect is joined into one
// accumulated effect; the join is commutative, associative and idempotent, and adding a rule never makes the
// result less strict (monotone). There is no "last one wins": a stricter constraint always survives, and
// constraints that cannot both hold are reported as conflicts (fail closed), never resolved silently.
import {
  CHANGE_AUTHORITIES,
  REPRESENTATIONS,
  type ApprovalRequirement,
  type ChangeAuthority,
  type EffectivePolicy,
  type Existence,
  type Representation,
  type Retention,
  type Role,
  type RuleEffect,
} from '@governance/contracts';
import { uniqueSorted } from '../../shared/canonical-json.js';

/** Existence: none < optional < required, optional < prohibited; required ⊔ prohibited = conflict. */
export type ExistenceLevel = 'none' | 'optional' | 'required' | 'prohibited' | 'conflict';
/** Retention: none < transient < persistent (a definition that must be kept is never made transient by another policy). */
export type RetentionLevel = 'none' | 'transient' | 'persistent';

export interface Effect {
  readonly denied: boolean;
  readonly authority: ChangeAuthority;
  /** An antichain: a human-only requirement for a role subsumes the plain requirement for the same role. */
  readonly approvals: readonly ApprovalRequirement[];
  readonly checks: readonly string[];
  /** null = every representation allowed (top of the intersection). */
  readonly representations: readonly Representation[] | null;
  /** Every canonical representation demanded; more than one is a conflict. */
  readonly canonical: readonly Representation[];
  readonly existence: ExistenceLevel;
  readonly retention: RetentionLevel;
  readonly sources: readonly string[];
}

/** The identity of the join: no rule applied. */
export const EMPTY_EFFECT: Effect = {
  denied: false,
  authority: 'autonomous',
  approvals: [],
  checks: [],
  representations: null,
  canonical: [],
  existence: 'none',
  retention: 'none',
  sources: [],
};

const authorityRank = (a: ChangeAuthority) => CHANGE_AUTHORITIES.indexOf(a);

export function joinExistence(a: ExistenceLevel, b: ExistenceLevel): ExistenceLevel {
  if (a === b) return a;
  if (a === 'none') return b;
  if (b === 'none') return a;
  if (a === 'conflict' || b === 'conflict') return 'conflict';
  if (a === 'optional') return b;
  if (b === 'optional') return a;
  return 'conflict'; // required ⊔ prohibited
}

export const joinRetention = (a: RetentionLevel, b: RetentionLevel): RetentionLevel =>
  a === 'persistent' || b === 'persistent' ? 'persistent' : a === 'transient' || b === 'transient' ? 'transient' : 'none';

export function normalizeApprovals(reqs: Iterable<ApprovalRequirement>): ApprovalRequirement[] {
  const byRole = new Map<Role, boolean>();
  for (const r of reqs) byRole.set(r.role, (byRole.get(r.role) ?? false) || r.humanOnly);
  return [...byRole.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([role, humanOnly]) => ({ role, humanOnly }));
}

function intersect(a: readonly Representation[] | null, b: readonly Representation[] | null): readonly Representation[] | null {
  if (a === null) return b;
  if (b === null) return a;
  return a.filter((x) => b.includes(x));
}

export function join(a: Effect, b: Effect): Effect {
  return {
    denied: a.denied || b.denied,
    authority: authorityRank(a.authority) >= authorityRank(b.authority) ? a.authority : b.authority,
    approvals: normalizeApprovals([...a.approvals, ...b.approvals]),
    checks: uniqueSorted([...a.checks, ...b.checks]),
    representations: intersect(a.representations, b.representations),
    canonical: uniqueSorted([...a.canonical, ...b.canonical]),
    existence: joinExistence(a.existence, b.existence),
    retention: joinRetention(a.retention, b.retention),
    sources: uniqueSorted([...a.sources, ...b.sources]),
  };
}

export const joinAll = (effects: Iterable<Effect>): Effect => {
  let acc = EMPTY_EFFECT;
  for (const e of effects) acc = join(acc, e);
  return acc;
};

/** One rule's effect as a lattice element. */
export function effectOf(rule: RuleEffect, source?: string): Effect {
  return {
    denied: rule.deny === true || rule.changeAuthority === 'prohibited',
    authority: rule.changeAuthority ?? 'autonomous',
    approvals: normalizeApprovals(rule.approvals ?? []),
    checks: uniqueSorted(rule.checks ?? []),
    representations: rule.representations ? uniqueSorted(rule.representations) : null,
    canonical: rule.canonical ? [rule.canonical] : [],
    existence: rule.existence ?? 'none',
    retention: rule.retention ?? 'none',
    sources: source ? [source] : [],
  };
}

/** The public view of an accumulated effect, with every conflict it contains spelled out. */
export function toEffectivePolicy(e: Effect, extraConflicts: readonly string[] = []): EffectivePolicy {
  const conflicts = [...extraConflicts];
  if (e.existence === 'conflict') conflicts.push('existence: required and prohibited');
  if (e.representations !== null && e.representations.length === 0) conflicts.push('representations: no common representation');
  // Conflict messages are monotone: a constraint added later never removes or rewrites a conflict already present.
  if (e.canonical.length > 1) conflicts.push('canonical: more than one canonical representation');
  for (const c of e.canonical)
    if (e.representations !== null && !e.representations.includes(c)) conflicts.push(`canonical: ${c} is not an allowed representation`);
  return {
    denied: e.denied,
    changeAuthority: e.denied ? 'prohibited' : e.authority,
    approvals: [...e.approvals],
    checks: [...e.checks],
    representations: e.representations === null ? null : [...e.representations],
    canonical: e.canonical.length === 1 ? e.canonical[0]! : null,
    existence: e.existence === 'none' || e.existence === 'conflict' ? (e.existence === 'conflict' ? 'prohibited' : null) : (e.existence as Existence),
    retention: e.retention === 'none' ? null : (e.retention as Retention),
    conflicts: uniqueSorted(conflicts),
    sources: [...e.sources],
  };
}

// ── Order: is `after` at least as strict as `before`? ─────────────────────────────────────────────────────
const existenceRank: Record<Existence | 'none', number> = { none: 0, optional: 1, required: 2, prohibited: 2 };

/**
 * The aspects in which `after` is less strict than `before` (empty: not a relaxation). A changed canonical
 * representation or a changed existence direction is reported too: neither is ordered, so neither is assumed safe.
 */
export function relaxedAspects(before: EffectivePolicy, after: EffectivePolicy): string[] {
  // A resolution with conflicts blocks every change (fail closed): it is the top of the order. Becoming blocked,
  // while keeping every conflict there was, is never a relaxation.
  if (after.conflicts.length > 0 && before.conflicts.every((c) => after.conflicts.includes(c))) return [];
  const aspects: string[] = [];
  if (before.denied && !after.denied) aspects.push('deny lifted');
  if (authorityRank(after.changeAuthority) < authorityRank(before.changeAuthority))
    aspects.push(`change authority ${before.changeAuthority} → ${after.changeAuthority}`);
  for (const req of before.approvals) {
    const kept = after.approvals.find((r) => r.role === req.role);
    if (!kept) aspects.push(`approval by ${req.role} removed`);
    else if (req.humanOnly && !kept.humanOnly) aspects.push(`approval by ${req.role} no longer human-only`);
  }
  for (const c of before.checks) if (!after.checks.includes(c)) aspects.push(`check ${c} removed`);
  if (after.representations !== null || before.representations !== null) {
    const wider = after.representations === null ? REPRESENTATIONS.filter((r) => !(before.representations ?? []).includes(r))
      : after.representations.filter((r) => before.representations !== null && !before.representations.includes(r));
    if (before.representations !== null && wider.length) aspects.push(`representations widened by ${wider.join(', ')}`);
  }
  const afterConflict = (prefix: string) => after.conflicts.some((c) => c.startsWith(prefix));
  if (before.canonical !== null && before.canonical !== after.canonical && !afterConflict('canonical:')) aspects.push(`canonical ${before.canonical} → ${after.canonical ?? 'none'}`);
  const be = before.existence ?? 'none', ae = after.existence ?? 'none';
  if (!afterConflict('existence:') && (existenceRank[ae] < existenceRank[be] || (be !== 'none' && be !== 'optional' && ae !== be))) aspects.push(`existence ${be} → ${ae}`);
  const retentionRank = (r: Retention | null) => (r === 'persistent' ? 2 : r === 'transient' ? 1 : 0);
  if (retentionRank(after.retention) < retentionRank(before.retention)) aspects.push(`retention ${before.retention} → ${after.retention ?? 'none'}`);
  for (const c of before.conflicts) if (!after.conflicts.includes(c)) aspects.push(`conflict resolved: ${c}`);
  return aspects;
}

/** The join of two resolved policies (e.g. before and after a change set): every constraint of both holds. */
export function joinEffectivePolicies(a: EffectivePolicy, b: EffectivePolicy): EffectivePolicy {
  const lift = (e: EffectivePolicy): Effect => ({
    denied: e.denied,
    authority: e.changeAuthority,
    approvals: e.approvals,
    checks: e.checks,
    representations: e.representations,
    canonical: e.canonical ? [e.canonical] : [],
    existence: e.existence ?? 'none',
    retention: e.retention ?? 'none',
    sources: e.sources,
  });
  return toEffectivePolicy(join(lift(a), lift(b)), uniqueSorted([...a.conflicts, ...b.conflicts]));
}
