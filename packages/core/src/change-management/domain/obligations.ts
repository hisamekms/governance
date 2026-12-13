// From the effective policies of a change set's changes to the obligations that must be met before it may be
// committed, and the blockers that forbid it outright. Includes the immutable floors that no policy can lower.
import { META_TARGETS, type AssessedChange, type EffectivePolicy, type Obligation, type Role } from '@governance/contracts';
import { ChangeManagement as CM } from '../../generated/domaintrail/index.js';

export interface AssessedWithPolicy {
  readonly change: AssessedChange;
  readonly effective: EffectivePolicy;
}

interface Draft {
  kind: 'approval' | 'verification';
  role?: Role;
  humanOnly?: boolean;
  check?: string;
  reasons: Set<string>;
}

/**
 * Immutable floors (not configurable, and not described by any policy):
 * - a change to what is governed (policy, binding, scope, definition type, schema) needs a human administrator;
 * - a relaxation of any effective policy needs a human administrator;
 * - a change whose impact could not be classified is never autonomous: it needs an independent review.
 * Everything else comes from the policies; conflicts and denials are blockers (fail closed).
 */
export function deriveObligations(
  changes: readonly AssessedWithPolicy[],
  relaxations: readonly { aspects: readonly string[] }[],
): { obligations: Obligation[]; blockers: string[] } {
  const drafts = new Map<string, Draft>();
  const blockers = new Set<string>();
  const approval = (role: Role, humanOnly: boolean, reason: string) => {
    const id = `approval:${role}`;
    const d = drafts.get(id) ?? { kind: 'approval', role, humanOnly: false, reasons: new Set() };
    d.humanOnly = d.humanOnly || humanOnly;
    d.reasons.add(reason);
    drafts.set(id, d);
  };
  const check = (name: string, reason: string) => {
    const id = `check:${name}`;
    const d = drafts.get(id) ?? { kind: 'verification', check: name, reasons: new Set() };
    d.reasons.add(reason);
    drafts.set(id, d);
  };

  for (const { change, effective } of changes) {
    const what = `${change.target} ${change.operation} ${change.ref}`;
    if (effective.denied) blockers.add(`${what}: denied by ${effective.sources.join(', ') || 'policy'}`);
    for (const c of effective.conflicts) blockers.add(`${what}: ${c}`);
    for (const a of effective.approvals) approval(a.role, a.humanOnly, `${what} (${effective.sources.join(', ')})`);
    if (effective.changeAuthority === 'ai_review' && !effective.approvals.length) approval('reviewer', false, `${what}: independent review`);
    if (effective.changeAuthority === 'human_approval' && !effective.approvals.some((a) => a.humanOnly))
      approval('domain_owner', true, `${what}: human approval`);
    for (const c of effective.checks) check(c, what);
    if (META_TARGETS.includes(change.target)) approval('administrator', true, `${what}: governance change (bootstrap floor)`);
    if (change.impact === 'unknown' && effective.changeAuthority === 'autonomous' && !effective.approvals.length)
      approval('reviewer', false, `${what}: impact could not be classified`);
  }
  if (relaxations.length) approval('administrator', true, `relaxes the effective policy of ${relaxations.length} subject(s)`);

  const obligations = [...drafts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, d]): Obligation => ({
      id,
      kind: d.kind,
      ...(d.role ? { role: d.role, humanOnly: d.humanOnly ?? false } : {}),
      ...(d.check ? { check: d.check } : {}),
      reasons: [...d.reasons].sort(),
      satisfied: false,
    }));
  return { obligations, blockers: [...blockers].sort() };
}

// ── Translation to and from the DomainTrail model's vocabulary ──────────────────────────────────────────────
const ROLE_TO_MODEL: Record<Role, CM.Role> = {
  administrator: 'Administrator',
  domain_owner: 'DomainOwner',
  reviewer: 'Reviewer',
  agent: 'Agent',
  verifier: 'Verifier',
};
export const roleToModel = (r: Role): CM.Role => ROLE_TO_MODEL[r];
export const roleFromModel = (r: CM.Role): Role => (Object.entries(ROLE_TO_MODEL).find(([, m]) => m === r)![0] as Role);
const KIND_TO_MODEL = { human: 'Human', agent: 'Agent', service: 'Service' } as const;
export const kindToModel = (k: keyof typeof KIND_TO_MODEL): CM.PrincipalKind => KIND_TO_MODEL[k];

export function obligationToModel(o: Obligation): CM.Obligation {
  return o.kind === 'approval'
    ? { kind: 'ApprovalNeeded', role: roleToModel(o.role!), humanOnly: o.humanOnly ?? false }
    : { kind: 'VerificationNeeded', check: o.check! as CM.CheckName };
}

/** Whether each obligation is met, decided by the model's own `satisfied` function (one source of truth). */
export function markSatisfied(
  obligations: readonly Obligation[],
  approvals: readonly CM.Approval[],
  evidence: readonly CM.Evidence[],
  proposer: CM.PrincipalId,
  fingerprint: CM.Fingerprint,
): Obligation[] {
  return obligations.map((o) => ({ ...o, satisfied: CM.satisfied(obligationToModel(o), approvals, evidence, proposer, fingerprint) }));
}
