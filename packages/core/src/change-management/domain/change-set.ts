// The ChangeSet aggregate's commands, implemented against the contracts DomainTrail generates from
// models/change-management/change-set.dt. The generated bound constructors (`decide…`) check the model's
// requirements before each handler and its postconditions after it; the handlers only build the new fields.
// Do not weaken a rule here: change the model and regenerate.
import { ChangeManagement as CM, ok } from '../../generated/domaintrail/index.js';

export type ChangeSetAggregate = CM.ChangeSet;
export type ChangeSetEvent = CM.ChangeSetEvent;
export type DomainObligation = CM.Obligation;
export type DomainApproval = CM.Approval;
export type DomainEvidence = CM.Evidence;
export type DomainPublicationTarget = CM.PublicationTarget;
export type DomainObservation = CM.Observation;
export type DomainIntegrationEvidence = CM.IntegrationEvidence;

const committed = (cs: { id: CM.ChangeSetId; fingerprint: CM.Fingerprint }) => ({
  'ChangeManagement.ChangeSetCommitted': { type: 'ChangeManagement.ChangeSetCommitted', changeSetId: cs.id, fingerprint: cs.fingerprint } as const,
});

const evaluatedFields = (p: CM.EvaluateChangeSetParams) => ({
  fingerprint: p.fingerprint,
  governanceRevision: p.governanceRevision,
  obligations: p.obligations,
  blockers: p.blockers,
  targets: p.targets,
  approvals: [],
  evidence: [],
});
const evaluatedEvent = (cs: CM.ChangeSet, p: CM.EvaluateChangeSetParams): CM.ChangeSetEvaluated => ({ type: 'ChangeManagement.ChangeSetEvaluated', changeSetId: cs.id, fingerprint: p.fingerprint });
const incompleteEvent = (cs: CM.ChangeSet): CM.PublicationIncompleteDetected => ({ type: 'ChangeManagement.PublicationIncompleteDetected', changeSetId: cs.id });
const integrationEvent = (cs: CM.ChangeSet): CM.IntegrationAwaited => ({ type: 'ChangeManagement.IntegrationAwaited', changeSetId: cs.id });
const recoveryEvent = (cs: CM.ChangeSet, reason: string): CM.RecoveryRequested => ({ type: 'ChangeManagement.RecoveryRequested', changeSetId: cs.id, reason });
const staledEvent = (cs: CM.ChangeSet): CM.ChangeSetStaled => ({ type: 'ChangeManagement.ChangeSetStaled', changeSetId: cs.id });
const cancelledEvent = (cs: CM.ChangeSet): CM.ChangeSetCancelled => ({ type: 'ChangeManagement.ChangeSetCancelled', changeSetId: cs.id });

export const changeSetCommands: CM.ChangeSetCommands = {
  propose: CM.decideProposeChangeSet(({ id, proposer, contentDigest }) =>
    ok({
      Draft: {
        set: { id, proposer, contentDigest },
        events: { 'ChangeManagement.ChangeSetProposed': { type: 'ChangeManagement.ChangeSetProposed', changeSetId: id, proposer } },
      },
    }),
  ),

  revise: CM.decideReviseChangeSet({
    Draft: (_cs, { contentDigest }) => ok({ Draft: { set: { contentDigest }, events: {} } }),
    Evaluated: (_cs, { contentDigest }) => ok({ Draft: { set: { contentDigest }, events: {} } }),
    Stale: (_cs, { contentDigest }) => ok({ Draft: { set: { contentDigest }, events: {} } }),
  }),

  evaluate: CM.decideEvaluateChangeSet({
    Draft: (cs, p) => ok({ Evaluated: { set: evaluatedFields(p), events: { 'ChangeManagement.ChangeSetEvaluated': evaluatedEvent(cs, p) } } }),
    Stale: (cs, p) => ok({ Evaluated: { set: evaluatedFields(p), events: { 'ChangeManagement.ChangeSetEvaluated': evaluatedEvent(cs, p) } } }),
  }),

  approve: CM.decideApproveChangeSet({
    Evaluated: (cs, { approval }) =>
      ok({
        Evaluated: {
          set: { approvals: [...cs.approvals, approval] },
          events: { 'ChangeManagement.ApprovalRecorded': { type: 'ChangeManagement.ApprovalRecorded', changeSetId: cs.id, approval } },
        },
      }),
  }),

  withdrawApproval: CM.decideWithdrawApprovalChangeSet({
    Evaluated: (cs, { approver }) =>
      ok({
        Evaluated: {
          set: { approvals: cs.approvals.filter((a) => a.approver !== approver) },
          events: { 'ChangeManagement.ApprovalWithdrawn': { type: 'ChangeManagement.ApprovalWithdrawn', changeSetId: cs.id, approver } },
        },
      }),
  }),

  recordEvidence: CM.decideRecordEvidenceChangeSet({
    Evaluated: (cs, { submitted }) =>
      ok({
        Evaluated: {
          set: { evidence: [...cs.evidence.filter((e) => e.check !== submitted.check), submitted] },
          events: { 'ChangeManagement.EvidenceRecorded': { type: 'ChangeManagement.EvidenceRecorded', changeSetId: cs.id, submitted } },
        },
      }),
  }),

  authorize: CM.decideAuthorizeChangeSet({
    Evaluated: (cs) =>
      ok({
        Authorized: {
          set: {},
          events: { 'ChangeManagement.ChangeSetAuthorized': { type: 'ChangeManagement.ChangeSetAuthorized', changeSetId: cs.id, fingerprint: cs.fingerprint } },
        },
      }),
  }),

  commit: CM.decideCommitChangeSet({
    Authorized: (cs) => ok({ Committed: { set: {}, events: committed(cs) } }),
  }),

  beginPublication: CM.decideBeginPublicationChangeSet({
    Authorized: (cs) =>
      ok({
        Publishing: {
          set: {},
          events: { 'ChangeManagement.PublicationStarted': { type: 'ChangeManagement.PublicationStarted', changeSetId: cs.id } },
        },
      }),
  }),

  confirmPublication: CM.decideConfirmPublicationChangeSet({
    Publishing: (cs) => ok({ Committed: { set: {}, events: committed(cs) } }),
    PublicationIncomplete: (cs) => ok({ Committed: { set: {}, events: committed(cs) } }),
  }),

  awaitIntegration: CM.decideAwaitIntegrationChangeSet({
    Publishing: (cs, { observations }) => ok({ Integrating: { set: { observations, integrationEvidence: [] }, events: { 'ChangeManagement.IntegrationAwaited': integrationEvent(cs) } } }),
    PublicationIncomplete: (cs, { observations }) => ok({ Integrating: { set: { observations, integrationEvidence: [] }, events: { 'ChangeManagement.IntegrationAwaited': integrationEvent(cs) } } }),
  }),

  recordIntegrationEvidence: CM.decideRecordIntegrationEvidenceChangeSet({
    Integrating: (cs, { submitted }) =>
      ok({
        Integrating: {
          set: { integrationEvidence: [...cs.integrationEvidence.filter((e) => e.check !== submitted.check || e.revision !== submitted.revision), submitted] },
          events: { 'ChangeManagement.IntegrationEvidenceRecorded': { type: 'ChangeManagement.IntegrationEvidenceRecorded', changeSetId: cs.id, submitted } },
        },
      }),
  }),

  confirmIntegration: CM.decideConfirmIntegrationChangeSet({
    Integrating: (cs) => ok({ Committed: { set: {}, events: committed(cs) } }),
  }),

  reportIncomplete: CM.decideReportIncompleteChangeSet({
    Publishing: (cs, { observations }) => ok({ PublicationIncomplete: { set: { observations }, events: { 'ChangeManagement.PublicationIncompleteDetected': incompleteEvent(cs) } } }),
    PublicationIncomplete: (cs, { observations }) => ok({ PublicationIncomplete: { set: { observations }, events: { 'ChangeManagement.PublicationIncompleteDetected': incompleteEvent(cs) } } }),
  }),

  requireRecovery: CM.decideRequireRecoveryChangeSet({
    Publishing: (cs, { reason }) => ok({ RecoveryRequired: { set: { reason }, events: { 'ChangeManagement.RecoveryRequested': recoveryEvent(cs, reason) } } }),
    PublicationIncomplete: (cs, { reason }) => ok({ RecoveryRequired: { set: { reason }, events: { 'ChangeManagement.RecoveryRequested': recoveryEvent(cs, reason) } } }),
    Integrating: (cs, { reason }) => ok({ RecoveryRequired: { set: { reason }, events: { 'ChangeManagement.RecoveryRequested': recoveryEvent(cs, reason) } } }),
  }),

  recover: CM.decideRecoverChangeSet({
    RecoveryRequired: (cs) => ok({ Committed: { set: {}, events: committed(cs) } }),
  }),

  markStale: CM.decideMarkStaleChangeSet({
    Evaluated: (cs) => ok({ Stale: { set: {}, events: { 'ChangeManagement.ChangeSetStaled': staledEvent(cs) } } }),
    Authorized: (cs) => ok({ Stale: { set: {}, events: { 'ChangeManagement.ChangeSetStaled': staledEvent(cs) } } }),
  }),

  reject: CM.decideRejectChangeSet({
    Evaluated: (cs, { by, reason }) =>
      ok({
        Rejected: {
          set: { rejectedBy: by, reason },
          events: { 'ChangeManagement.ChangeSetRejected': { type: 'ChangeManagement.ChangeSetRejected', changeSetId: cs.id, rejectedBy: by } },
        },
      }),
  }),

  abandon: CM.decideAbandonChangeSet({
    RecoveryRequired: (cs, { reason }) =>
      ok({ Cancelled: { set: {}, events: { 'ChangeManagement.PublicationAbandoned': { type: 'ChangeManagement.PublicationAbandoned', changeSetId: cs.id, reason } } } }),
  }),

  cancel: CM.decideCancelChangeSet({
    Draft: (cs) => ok({ Cancelled: { set: {}, events: { 'ChangeManagement.ChangeSetCancelled': cancelledEvent(cs) } } }),
    Evaluated: (cs) => ok({ Cancelled: { set: {}, events: { 'ChangeManagement.ChangeSetCancelled': cancelledEvent(cs) } } }),
    Stale: (cs) => ok({ Cancelled: { set: {}, events: { 'ChangeManagement.ChangeSetCancelled': cancelledEvent(cs) } } }),
    Authorized: (cs) => ok({ Cancelled: { set: {}, events: { 'ChangeManagement.ChangeSetCancelled': cancelledEvent(cs) } } }),
  }),
};

/** Commands that look the aggregate's state up at run time and return `Unavailable` for a state they do not accept. */
export const changeSetCommandsFromAnyState = CM.anyStateChangeSetCommands(changeSetCommands);
export const availableChangeSetCommands = CM.availableChangeSetCommands;
export const checkChangeSet = CM.checkChangeSet;
export const makeChangeSetId = CM.makeChangeSetId;
export const makeFingerprint = CM.makeFingerprint;
export const makePrincipalId = CM.makePrincipalId;
export const makeCheckName = CM.makeCheckName;
export const makeRevision = CM.makeRevision;
export { CM as ChangeManagementModel };
