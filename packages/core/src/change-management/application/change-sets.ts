// Use cases of a change set. Each one authorizes the authenticated actor, runs the model's command (whose generated
// constructor enforces the model's requirements), and stores the result atomically with its audit entry.
import type {
  ApproveRequest,
  ChangeItem,
  ChangeSetView,
  CompletionReport,
  EvidenceRequest,
  ExternalCandidate,
  IntegrationEvidenceRequest,
  Observation,
  ProposeChangeRequest,
  ReviseChangeRequest,
  Role,
} from '@governance/contracts';
import { GovernanceError } from '../../shared/result.js';
import { canonicalJson } from '../../shared/canonical-json.js';
import {
  ChangeManagementModel as CM,
  changeSetCommands,
  changeSetCommandsFromAnyState as anyState,
  makeChangeSetId,
  makeCheckName,
  makeFingerprint,
  makePrincipalId,
  makeRevision,
  type ChangeSetAggregate,
} from '../domain/change-set.js';
import { kindToModel, markSatisfied, obligationToModel, roleFromModel, roleToModel } from '../domain/obligations.js';
import { applyItems, evaluate } from './evaluation.js';
import type { Actor, ApplicationDeps, AuditEntry, ChangeSetRecord } from './ports.js';

const PROPOSER_ROLES: readonly Role[] = ['agent', 'domain_owner', 'administrator'];
const APPROVER_ROLES: readonly Role[] = ['administrator', 'domain_owner', 'reviewer'];

type ModelResult<T> = { ok: true; value: T } | { ok: false; error: { type: string } };

function unwrap<T>(r: ModelResult<T>, what: string): T {
  if (r.ok) return r.value;
  const e = r.error as { type: string; state?: string; expected?: readonly string[] };
  if (e.type === 'CommandUnavailable') throw new GovernanceError('conflict', `${what} is not possible in state ${e.state} (expected ${e.expected?.join(' or ')})`, e);
  throw new GovernanceError('conflict', `${what} refused: ${e.type.replace('ChangeManagement.', '')}`, e);
}

/** The success value of a model command holds exactly one outcome: the new aggregate. */
function aggregateOf(value: object): ChangeSetAggregate {
  const outcome = Object.values(value)[0] as { aggregate: ChangeSetAggregate };
  return outcome.aggregate;
}

const branded = <T>(r: { ok: true; value: T } | { ok: false }, what: string): T => {
  if (!r.ok) throw new GovernanceError('invalid', `invalid ${what}`);
  return r.value;
};

const toModelObservations = (raw: readonly Observation[]) =>
  raw.map((o) => ({
    target: o.target,
    observed: o.observed === null ? undefined : branded(makeRevision(o.observed), 'revision'),
    combined: o.combined ? branded(makeRevision(o.combined), 'revision') : undefined,
  }));

export class ChangeSetService {
  constructor(private readonly deps: ApplicationDeps) {}

  private requireRole(actor: Actor, roles: readonly Role[], what: string) {
    if (!actor.roles.some((r) => roles.includes(r))) throw new GovernanceError('forbidden', `${what} needs one of the roles ${roles.join(', ')}`);
  }

  private load(id: string): ChangeSetRecord {
    const r = this.deps.repo.getChangeSet(id);
    if (!r) throw new GovernanceError('not_found', `change set ${id} not found`);
    return r;
  }

  private contentDigest(items: readonly ChangeItem[], external: readonly ExternalCandidate[]) {
    return branded(makeFingerprint(this.deps.hasher.sha256(canonicalJson({ items, external }))), 'digest');
  }

  private save(record: ChangeSetRecord, aggregate: ChangeSetAggregate, patch: Partial<ChangeSetRecord>, actor: Actor, action: string, detail: unknown = {}) {
    const next: ChangeSetRecord = { ...record, ...patch, aggregate, version: record.version + 1, updatedAt: this.deps.clock.now() };
    this.deps.repo.saveChangeSet(next, record.version, [{ actor: actor.id, action, changeSetId: record.aggregate.id, detail }]);
    return next;
  }

  propose(actor: Actor, req: ProposeChangeRequest): ChangeSetView {
    this.requireRole(actor, PROPOSER_ROLES, 'proposing a change');
    const id = branded(makeChangeSetId(this.deps.ids.changeSetId()), 'change set id');
    const external = req.external ?? [];
    const result = changeSetCommands.propose({
      id,
      proposer: branded(makePrincipalId(actor.id), 'principal'),
      contentDigest: this.contentDigest(req.items, external),
    });
    const aggregate = aggregateOf(unwrap(result, 'propose'));
    const now = this.deps.clock.now();
    const record: ChangeSetRecord = {
      aggregate, title: req.title, ...(req.intent ? { intent: req.intent } : {}), items: req.items, external,
      evaluation: null, approvalTimes: [], evidenceDetails: [], version: 1, createdAt: now, updatedAt: now,
    };
    this.deps.repo.saveChangeSet(record, 0, [{ actor: actor.id, action: 'propose', changeSetId: id, detail: { title: req.title, items: req.items.length } }]);
    return this.view(record);
  }

  revise(actor: Actor, id: string, req: ReviseChangeRequest): ChangeSetView {
    const r = this.load(id);
    if (r.aggregate.proposer !== actor.id) throw new GovernanceError('forbidden', 'only the proposer revises a change set');
    const external = req.external ?? [];
    const agg = aggregateOf(unwrap(anyState.revise(r.aggregate, { contentDigest: this.contentDigest(req.items, external) }), 'revise'));
    return this.view(this.save(r, agg, { items: req.items, external, evaluation: null }, actor, 'revise'));
  }

  /** Evaluate (or re-evaluate a stale) change set, then let Governance's own verifiers record their evidence. */
  async evaluate(actor: Actor, id: string): Promise<ChangeSetView> {
    let r = this.load(id);
    if (r.aggregate.proposer !== actor.id && !actor.roles.includes('administrator')) throw new GovernanceError('forbidden', 'only the proposer or an administrator evaluates a change set');
    if (r.aggregate.state === 'Evaluated') r = this.save(r, aggregateOf(unwrap(anyState.markStale(r.aggregate), 'markStale')), {}, actor, 'mark-stale', { reason: 're-evaluation requested' });
    const ws = this.deps.repo.loadWorkspace();
    const evaluation = await evaluate(this.deps, ws, { contentDigest: r.aggregate.contentDigest, items: r.items, external: r.external });
    const agg = aggregateOf(
      unwrap(
        anyState.evaluate(r.aggregate, {
          fingerprint: branded(makeFingerprint(evaluation.fingerprint), 'fingerprint'),
          governanceRevision: evaluation.governanceRevision,
          obligations: evaluation.obligations.map(obligationToModel),
          blockers: evaluation.blockers,
          targets: evaluation.targets.map((t) => ({ target: t.target, expected: branded(makeRevision(t.expected), 'revision') })),
        }),
        'evaluate',
      ),
    );
    r = this.save(r, agg, { evaluation, approvalTimes: [], evidenceDetails: [] }, actor, 'evaluate', {
      fingerprint: evaluation.fingerprint, governanceRevision: evaluation.governanceRevision, obligations: evaluation.obligations.length, blockers: evaluation.blockers.length,
    });
    await this.runVerifiers(r);
    return this.view(this.load(id));
  }

  private async runVerifiers(record: ChangeSetRecord) {
    const evaluation = record.evaluation;
    if (!evaluation) return;
    for (const v of this.deps.verifiers)
      for (const o of evaluation.obligations)
        if (o.kind === 'verification' && o.check && v.checks.includes(o.check)) {
          const result = await v.verify(o.check, record.external);
          this.recordEvidenceAs({ id: v.principalId, kind: 'service', roles: ['verifier'] }, record.aggregate.id, {
            fingerprint: evaluation.fingerprint, check: o.check, passed: result.passed, detail: result.detail,
          });
        }
  }

  approve(actor: Actor, id: string, req: ApproveRequest): ChangeSetView {
    if (!actor.roles.includes(req.role)) throw new GovernanceError('forbidden', `${actor.id} does not hold the role ${req.role}`);
    this.requireRole(actor, APPROVER_ROLES, 'approving');
    if (!APPROVER_ROLES.includes(req.role)) throw new GovernanceError('invalid', `${req.role} is not an approving role`);
    const r = this.load(id);
    this.ensureNotOutdated(r);
    const approval = {
      approver: branded(makePrincipalId(actor.id), 'principal'),
      approverKind: kindToModel(actor.kind),
      role: roleToModel(req.role),
      fingerprint: branded(makeFingerprint(req.fingerprint), 'fingerprint'),
    };
    const agg = aggregateOf(unwrap(anyState.approve(r.aggregate, { approval }), 'approve'));
    return this.view(this.save(r, agg, { approvalTimes: [...r.approvalTimes, this.deps.clock.now()] }, actor, 'approve', { role: req.role, fingerprint: req.fingerprint }));
  }

  /** The caller withdraws its own approvals (all roles) while the change set waits for authorization. */
  withdrawApproval(actor: Actor, id: string): ChangeSetView {
    const r = this.load(id);
    const before = r.aggregate.state === 'Evaluated' ? r.aggregate.approvals : [];
    const agg = aggregateOf(unwrap(anyState.withdrawApproval(r.aggregate, { approver: branded(makePrincipalId(actor.id), 'principal') }), 'withdraw approval'));
    const approvalTimes = r.approvalTimes.filter((_, i) => before[i]?.approver !== actor.id);
    return this.view(this.save(r, agg, { approvalTimes }, actor, 'withdraw-approval'));
  }

  recordEvidence(actor: Actor, id: string, req: EvidenceRequest): ChangeSetView {
    return this.view(this.recordEvidenceAs(actor, id, req));
  }

  private requireVerifierOf(actor: Actor, check: string) {
    this.requireRole(actor, ['verifier'], 'submitting evidence');
    const builtIn = this.deps.verifiers.some((v) => v.principalId === actor.id && v.checks.includes(check));
    if (!builtIn && !this.deps.repo.verifiersFor(check).includes(actor.id))
      throw new GovernanceError('forbidden', `${actor.id} is not assigned to verify ${check}; an administrator assigns verifiers out of band (admin verifier-assign)`);
  }

  /**
   * Evidence that a check passed (or failed) on a merge result Governance observed: only an assigned verifier, only
   * for a `combined` revision of this change set. The latest run of each check on each revision counts.
   */
  recordIntegrationEvidence(actor: Actor, id: string, req: IntegrationEvidenceRequest): ChangeSetView {
    return this.view(this.recordIntegrationEvidenceAs(actor, id, req));
  }

  private recordIntegrationEvidenceAs(actor: Actor, id: string, req: IntegrationEvidenceRequest): ChangeSetRecord {
    this.requireVerifierOf(actor, req.check);
    const r = this.load(id);
    const submitted = {
      verifier: branded(makePrincipalId(actor.id), 'principal'),
      check: branded(makeCheckName(req.check), 'check'),
      revision: branded(makeRevision(req.revision), 'revision'),
      passed: req.passed,
    };
    const before = r.aggregate.state === 'Integrating' ? r.aggregate.integrationEvidence : [];
    const agg = aggregateOf(unwrap(anyState.recordIntegrationEvidence(r.aggregate, { submitted }), 'record integration evidence'));
    const details = r.integrationEvidenceDetails ?? [];
    const integrationEvidenceDetails = [
      ...details.filter((_, i) => before[i]?.check !== req.check || before[i]?.revision !== req.revision),
      { detail: req.detail, at: this.deps.clock.now() },
    ];
    return this.save(r, agg, { integrationEvidenceDetails }, actor, 'integration-evidence', {
      check: req.check, passed: req.passed, revision: req.revision,
    });
  }

  /** Governance's own verifiers check each merge result: the candidates as evaluated, with that target's merge result. */
  private async runIntegrationVerifiers(record: ChangeSetRecord): Promise<ChangeSetRecord> {
    let r = record;
    const a = r.aggregate;
    if (a.state !== 'Integrating') return r;
    for (const o of a.observations) {
      if (!o.combined) continue;
      const candidates = r.external.map((e) => (e.repository === o.target ? { ...e, candidate: o.combined as string } : e));
      for (const v of this.deps.verifiers)
        for (const ob of a.obligations)
          if (ob.kind === 'VerificationNeeded' && v.checks.includes(ob.check)) {
            const result = await v.verify(ob.check, candidates);
            r = this.recordIntegrationEvidenceAs({ id: v.principalId, kind: 'service', roles: ['verifier'] }, a.id, {
              revision: o.combined, check: ob.check, passed: result.passed, detail: result.detail,
            });
          }
    }
    return r;
  }

  private recordEvidenceAs(actor: Actor, id: string, req: EvidenceRequest): ChangeSetRecord {
    this.requireVerifierOf(actor, req.check);
    const r = this.load(id);
    this.ensureNotOutdated(r);
    const submitted = {
      verifier: branded(makePrincipalId(actor.id), 'principal'),
      check: branded(makeCheckName(req.check), 'check'),
      fingerprint: branded(makeFingerprint(req.fingerprint), 'fingerprint'),
      passed: req.passed,
    };
    const before = r.aggregate.state === 'Evaluated' ? r.aggregate.evidence : [];
    const agg = aggregateOf(unwrap(anyState.recordEvidence(r.aggregate, { submitted }), 'record evidence'));
    // Details stay aligned with the evidence list, which keeps only the latest run of each check.
    const evidenceDetails = [...r.evidenceDetails.filter((_, i) => before[i]?.check !== req.check), { detail: req.detail, at: this.deps.clock.now() }];
    return this.save(r, agg, { evidenceDetails }, actor, 'evidence', {
      check: req.check, passed: req.passed, fingerprint: req.fingerprint,
    });
  }

  /** A change set evaluated against an older Governance revision is stale: approvals for it can no longer count. */
  private ensureNotOutdated(r: ChangeSetRecord) {
    const a = r.aggregate;
    if (a.state === 'Evaluated' && a.governanceRevision !== this.deps.repo.loadWorkspace().revision)
      throw new GovernanceError('conflict', 'the evaluation is outdated (Governance changed since); re-evaluate the change set');
  }

  reject(actor: Actor, id: string, reason: string): ChangeSetView {
    this.requireRole(actor, APPROVER_ROLES, 'rejecting');
    const r = this.load(id);
    const agg = aggregateOf(unwrap(anyState.reject(r.aggregate, { by: branded(makePrincipalId(actor.id), 'principal'), reason }), 'reject'));
    return this.view(this.save(r, agg, {}, actor, 'reject', { reason }));
  }

  cancel(actor: Actor, id: string): ChangeSetView {
    const r = this.load(id);
    if (r.aggregate.proposer !== actor.id && !actor.roles.includes('administrator')) throw new GovernanceError('forbidden', 'only the proposer or an administrator cancels a change set');
    const agg = aggregateOf(unwrap(anyState.cancel(r.aggregate), 'cancel'));
    return this.view(this.save(r, agg, {}, actor, 'cancel'));
  }

  /**
   * Authorize: evaluate again from scratch and compare. If anything changed (content, base revisions, policies,
   * schemas, scopes), the change set becomes Stale and its approvals no longer count. A change set with nothing to
   * publish outside Governance is committed in the same call, atomically.
   */
  async authorize(actor: Actor, id: string): Promise<ChangeSetView> {
    this.requireRole(actor, PROPOSER_ROLES, 'authorizing');
    let r = this.load(id);
    if (r.aggregate.state !== 'Evaluated') unwrap(anyState.authorize(r.aggregate, { currentGovernanceRevision: 0, currentFingerprint: r.aggregate.contentDigest }), 'authorize');
    const ws = this.deps.repo.loadWorkspace();
    const fresh = await evaluate(this.deps, ws, { contentDigest: r.aggregate.contentDigest, items: r.items, external: r.external });
    const result = anyState.authorize(r.aggregate, {
      currentGovernanceRevision: ws.revision,
      currentFingerprint: branded(makeFingerprint(fresh.fingerprint), 'fingerprint'),
    });
    if (!result.ok && result.error.type === 'ChangeManagement.StaleEvaluation') {
      r = this.save(r, aggregateOf(unwrap(anyState.markStale(r.aggregate), 'markStale')), {}, actor, 'mark-stale', { reason: 'changed since evaluation', fingerprint: fresh.fingerprint });
      throw new GovernanceError('conflict', 'the change set is stale: something changed since it was evaluated; evaluate it again', this.view(r));
    }
    r = this.save(r, aggregateOf(unwrap(result, 'authorize')), {}, actor, 'authorize', { fingerprint: fresh.fingerprint });
    if (r.aggregate.state === 'Authorized' && r.aggregate.targets.length === 0) return this.commitInternal(actor, r);
    return this.view(r);
  }

  private commitInternal(actor: Actor, r: ChangeSetRecord): ChangeSetView {
    const ws = this.deps.repo.loadWorkspace();
    const agg = aggregateOf(unwrap(anyState.commit(r.aggregate, { currentGovernanceRevision: ws.revision }), 'commit'));
    const candidate = applyItems(ws, r.items, this.deps.validator);
    if (candidate.problems.length) throw new GovernanceError('conflict', 'the change set no longer applies', candidate.problems);
    const next: ChangeSetRecord = { ...r, aggregate: agg, version: r.version + 1, updatedAt: this.deps.clock.now() };
    this.deps.repo.commitChangeSet(next, r.version, ws.revision, { governance: candidate.governance, definitions: candidate.definitions }, this.commitAudit(actor, r));
    return this.view(next);
  }

  private commitAudit(actor: Actor, r: ChangeSetRecord): AuditEntry[] {
    return [{ actor: actor.id, action: 'commit', changeSetId: r.aggregate.id, detail: { fingerprint: r.evaluation?.fingerprint, items: r.items.map((i) => i.op) } }];
  }

  beginPublication(actor: Actor, id: string): ChangeSetView {
    this.requireRole(actor, ['agent', 'administrator'], 'publishing');
    const r = this.load(id);
    const agg = aggregateOf(unwrap(anyState.beginPublication(r.aggregate), 'begin publication'));
    return this.view(this.save(r, agg, {}, actor, 'begin-publication', { targets: r.evaluation?.targets }));
  }

  /**
   * Observe the publication targets through the trusted observer (never the caller's report). All at the expected
   * revision: commit Governance's own items atomically (or require recovery if Governance changed meanwhile), unless
   * a target was merged onto a moved base: then wait until the checks pass on that merge result (Integrating).
   * Some moved but not all: PublicationIncomplete. None moved yet: still Publishing.
   */
  async observePublication(actor: Actor, id: string): Promise<ChangeSetView> {
    this.requireRole(actor, ['agent', 'administrator'], 'observing a publication');
    const r = this.load(id);
    const a = r.aggregate;
    if (a.state === 'Integrating') {
      if (!CM.integrated(a.obligations, a.observations, a.integrationEvidence, a.proposer)) return this.view(r);
      const ws = this.deps.repo.loadWorkspace();
      return this.commitPublished(actor, r, ws, anyState.confirmIntegration(a, { currentGovernanceRevision: ws.revision }), r.observations ?? []);
    }
    if (a.state !== 'Publishing' && a.state !== 'PublicationIncomplete')
      throw new GovernanceError('conflict', `nothing is being published in state ${a.state}`);
    const raw = await this.observe(r);
    const observations = toModelObservations(raw);
    if (CM.allPublished(a.targets, observations)) {
      if (!CM.integrated(a.obligations, observations, [], a.proposer)) {
        const agg = aggregateOf(unwrap(anyState.awaitIntegration(a, { observations }), 'await integration'));
        const note = 'merged onto a moved base: waiting for the verification checks on the merge result';
        const waiting = await this.runIntegrationVerifiers(this.save(r, agg, { note, observations: raw, integrationEvidenceDetails: [] }, actor, 'await-integration', { observations: raw }));
        const w = waiting.aggregate;
        if (w.state !== 'Integrating' || !CM.integrated(w.obligations, w.observations, w.integrationEvidence, w.proposer)) return this.view(waiting);
        const ws = this.deps.repo.loadWorkspace();
        return this.commitPublished(actor, waiting, ws, anyState.confirmIntegration(w, { currentGovernanceRevision: ws.revision }), raw);
      }
      const ws = this.deps.repo.loadWorkspace();
      return this.commitPublished(actor, r, ws, anyState.confirmPublication(a, { observations, currentGovernanceRevision: ws.revision }), raw);
    }
    const base = new Map(r.external.map((e) => [e.repository, e.base]));
    const moved = raw.some((o) => o.head !== null && o.head !== base.get(o.target));
    if (!moved && a.state === 'Publishing') return this.view(r);
    const agg = aggregateOf(unwrap(anyState.reportIncomplete(a, { observations }), 'report incomplete'));
    return this.view(this.save(r, agg, { note: 'publication incomplete', observations: raw }, actor, 'publication-incomplete', { observations: raw }));
  }

  /** Commit Governance's items with a confirmed publication, or take the change set into recovery if that is refused. */
  private commitPublished(actor: Actor, r: ChangeSetRecord, ws: ReturnType<ApplicationDeps['repo']['loadWorkspace']>, confirmed: ModelResult<object>, raw: readonly Observation[]): ChangeSetView {
    const candidate = applyItems(ws, r.items, this.deps.validator);
    if (confirmed.ok && !candidate.problems.length) {
      const next: ChangeSetRecord = { ...r, aggregate: aggregateOf(confirmed.value), observations: raw, version: r.version + 1, updatedAt: this.deps.clock.now() };
      this.deps.repo.commitChangeSet(next, r.version, ws.revision, { governance: candidate.governance, definitions: candidate.definitions }, this.commitAudit(actor, r));
      return this.view(next);
    }
    const reason = !confirmed.ok ? `Governance changed since evaluation (${confirmed.error.type})` : `Governance items no longer apply: ${candidate.problems.join('; ')}`;
    const agg = aggregateOf(unwrap(anyState.requireRecovery(r.aggregate, { reason }), 'require recovery'));
    return this.view(this.save(r, agg, { note: reason }, actor, 'require-recovery', { reason, observations: raw }));
  }

  private observe(r: ChangeSetRecord): Promise<Observation[]> {
    const base = new Map(r.external.map((e) => [e.repository, e.base]));
    const targets = 'targets' in r.aggregate ? r.aggregate.targets : [];
    return this.deps.observer.observe(targets.map((t) => ({ target: t.target, expected: t.expected, base: base.get(t.target) ?? null })));
  }

  private requireHumanAdmin(actor: Actor, what: string) {
    if (actor.kind !== 'human' || !actor.roles.includes('administrator')) throw new GovernanceError('forbidden', `${what} needs a human administrator`);
  }

  /** A human administrator stops waiting for a publication Governance cannot prove, and takes it into recovery. */
  requireRecovery(actor: Actor, id: string, reason: string): ChangeSetView {
    this.requireHumanAdmin(actor, 'requiring recovery');
    const r = this.load(id);
    const agg = aggregateOf(unwrap(anyState.requireRecovery(r.aggregate, { reason }), 'require recovery'));
    return this.view(this.save(r, agg, { note: reason }, actor, 'require-recovery', { reason }));
  }

  /** A human administrator gives up a publication that cannot be proven; nothing of it is committed. */
  abandon(actor: Actor, id: string, reason: string): ChangeSetView {
    this.requireHumanAdmin(actor, 'abandoning a publication');
    const r = this.load(id);
    const agg = aggregateOf(unwrap(anyState.abandon(r.aggregate, { reason }), 'abandon'));
    return this.view(this.save(r, agg, { note: reason }, actor, 'abandon', { reason }));
  }

  /** A human administrator, having reconciled the targets, confirms them; Governance items are applied if they still apply. */
  async recover(actor: Actor, id: string): Promise<ChangeSetView> {
    this.requireHumanAdmin(actor, 'recovery');
    const r = this.load(id);
    const a = r.aggregate;
    if (a.state !== 'RecoveryRequired') throw new GovernanceError('conflict', `no recovery is required in state ${a.state}`);
    const raw = await this.observe(r);
    const observations = toModelObservations(raw);
    const agg = aggregateOf(unwrap(anyState.recover(a, { observations }), 'recover'));
    const ws = this.deps.repo.loadWorkspace();
    const candidate = applyItems(ws, r.items, this.deps.validator);
    if (candidate.problems.length) throw new GovernanceError('conflict', 'Governance items no longer apply; propose them again in a new change set', candidate.problems);
    const next = { ...r, aggregate: agg, observations: raw, version: r.version + 1, updatedAt: this.deps.clock.now() };
    this.deps.repo.commitChangeSet(next, r.version, ws.revision, { governance: candidate.governance, definitions: candidate.definitions }, [
      { actor: actor.id, action: 'recover', changeSetId: id, detail: { observations: raw } },
    ]);
    return this.view(next);
  }

  completion(id: string): CompletionReport {
    const r = this.load(id);
    const v = this.view(r);
    const ws = this.deps.repo.loadWorkspace();
    const a = r.aggregate;
    const stale = a.state === 'Stale' || (a.state === 'Evaluated' && a.governanceRevision !== ws.revision);
    const unmet = (v.evaluation?.obligations ?? []).filter((o) => !o.satisfied);
    const blockers = v.evaluation?.blockers ?? [];
    const canAuthorize = a.state === 'Evaluated' && !stale && !unmet.length && !blockers.length;
    const checks = 'obligations' in a ? a.obligations.flatMap((o) => (o.kind === 'VerificationNeeded' ? [o.check as string] : [])) : [];
    const integration = a.state === 'Integrating'
      ? a.observations.flatMap((o) => (o.combined ? [{
          target: o.target,
          revision: o.combined as string,
          unmet: checks.filter((check) => !a.integrationEvidence.some((e) => e.check === check && e.revision === o.combined && e.passed && e.verifier !== a.proposer)),
        }] : []))
      : [];
    const next =
      a.state === 'Draft' || stale ? 'evaluate the change set'
        : a.state === 'Evaluated' ? (blockers.length ? 'resolve the blockers (revise the change set)' : unmet.length ? 'obtain the unmet approvals and evidence' : 'authorize the change set')
          : a.state === 'Authorized' ? 'begin publication of the external targets'
            : a.state === 'Publishing' || a.state === 'PublicationIncomplete' ? 'publish the candidate revisions, then observe the publication'
              : a.state === 'Integrating' ? (integration.some((i) => i.unmet.length)
                  ? 'a trusted verifier runs the unmet checks on the merge result (combined revision) and submits integration evidence; then observe the publication'
                  : 'observe the publication to commit')
              : a.state === 'RecoveryRequired' ? 'a human administrator reconciles and recovers'
                : 'nothing: the change set is closed';
    return { changeSetId: id, state: a.state, fingerprint: 'fingerprint' in a ? a.fingerprint : null, canAuthorize, unmet, blockers, stale, integration, next };
  }

  get(id: string): ChangeSetView {
    return this.view(this.load(id));
  }

  list(filter?: { state?: string; limit?: number }): ChangeSetView[] {
    return this.deps.repo.listChangeSets(filter).map((r) => this.view(r));
  }

  view(r: ChangeSetRecord): ChangeSetView {
    const a = r.aggregate;
    const approvals = 'approvals' in a ? a.approvals : [];
    const evidence = 'evidence' in a ? a.evidence : [];
    const evaluation = r.evaluation
      ? (() => {
          const { scopes: _scopes, ...e } = r.evaluation;
          return 'fingerprint' in a ? { ...e, obligations: markSatisfied(e.obligations, approvals, evidence, a.proposer, a.fingerprint) } : e;
        })()
      : null;
    return {
      id: a.id,
      title: r.title,
      ...(r.intent ? { intent: r.intent } : {}),
      proposer: a.proposer,
      state: a.state,
      version: r.version,
      contentDigest: a.contentDigest,
      items: [...r.items],
      external: [...r.external],
      evaluation,
      approvals: approvals.map((x, i) => ({ approver: x.approver, approverKind: x.approverKind.toLowerCase() as 'human', role: roleFromModel(x.role), fingerprint: x.fingerprint, at: r.approvalTimes[i] ?? '' })),
      evidence: evidence.map((x, i) => ({ verifier: x.verifier, check: x.check, fingerprint: x.fingerprint, passed: x.passed, detail: r.evidenceDetails[i]?.detail ?? '', at: r.evidenceDetails[i]?.at ?? '' })),
      observations: (r.observations ?? []).map((o) => ({ target: o.target, observed: o.observed, head: o.head ?? o.observed, via: o.via ?? null, combined: o.combined ?? null })),
      integrationEvidence: (a.state === 'Integrating' ? a.integrationEvidence : []).map((x, i) => ({
        verifier: x.verifier, check: x.check, revision: x.revision, passed: x.passed,
        detail: r.integrationEvidenceDetails?.[i]?.detail ?? '', at: r.integrationEvidenceDetails?.[i]?.at ?? '',
      })),
      ...(r.note ? { note: r.note } : {}),
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  }
}
