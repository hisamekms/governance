# Governance 設計決定案

## Context map
Definition BC: schema/type registry and typed definition lifecycle. Governance BC: reusable policy, explicit scope bindings, pure resolver. Change Management BC: candidate revision, obligations, approval and evidence. Application orchestrates BCs; domain does not call another BC's implementation. Public contracts are TypeScript/JSON Schema; no DT runtime dependency in contracts.

## Decisions
- Policy and Binding separate; latest active policy revision applies. All candidate changes re-evaluated against current revision before authorization. Policy/schema/binding edits require independent administrator approval as immutable bootstrap floor; stronger policies may add obligations. This conservative rule is not a semantic relaxation detector.
- Scope hierarchy supplied by trusted provider, not duplicated as canonical model. Snapshot in prototype is supplied by caller. Dangling references and cycles fail closed. Scope rename/move/delete requires explicit mapping and before/after impact review in future orchestration.
- Compose constraints by union of obligations/approvals, intersection of allowed representations, deny-any, conflicts explicit. Persistent beats transient; required plus prohibited conflicts. No implicit override. Unknown changes block.
- Definitions use versioned schema, active or retired, persistent or transient. Drafts are candidates; current-state reads exclude retired by default in future API. Explicit migration required for schema version changes. Definition cardinality and canonical uniqueness not implemented.
- Actor comes from trusted authentication layer, never from MCP user input. Agent proposes, independent reviewer/owner approves, trusted verifier emits evidence. Bind approvals and checks to evaluation fingerprint and base/candidate revisions. Prototype trusts actor fields; production must verify and persist them.
- Publication: authorize immutable candidate against current revisions, then external controller publishes with CAS; reconcile observed heads before marking committed. Partial publication is blocked/recovery-required. No distributed transaction promised. SQLite snapshot/history uses local atomic transaction only.

## Event Storming (design, not validated DT syntax)
| Command | Event | Guard |
|---|---|---|
| RegisterDefinitionType | DefinitionTypeRegistered | unique id/version, valid schema |
| ProposePolicyRevision | PolicyRevisionProposed | expected revision, valid rules |
| BindPolicy / UnbindPolicy | PolicyBound / PolicyUnbound | resolved scope, authorized change |
| EvaluateChangeSet | ChangeSetEvaluated | trusted diff, all scopes resolved |
| RecordApproval | ApprovalRecorded | independent actor, exact fingerprint |
| RecordEvidence | EvidenceRecorded | trusted verifier, exact fingerprint |
| AuthorizeChangeSet | ChangeSetAuthorized | all obligations satisfied, current base |
| ObservePublication | ChangeSetCommitted / PublicationIncomplete | exact candidate revisions |
| RetireDefinition | DefinitionRetired | no required definition removed |

## Acceptance and gaps
Executed tests: inheritance, deterministic composition, conflicts, dangling reference, unknown impact, bootstrap protection, approval/evidence, stale base/fingerprint, SQLite CAS/history, validation port, absent policy. Remaining: real DT discovery and trusted semantic diff, scope migration, full before/after policy relaxation/management obligation evaluation, schema registry and migration, canonical uniqueness, actual TypeBox/Ajv adapter verification, durable changes/approvals/evidence, authenticated backend/MCP/UI, external publication reconciliation, DT model and formal/MBT verification. No direct deployment. Current code is a foundation, not the full acceptance suite.

## Planned public MCP contract
Read: list_definition_types, get_definition_schema, discover_definitions, get_effective_policy. Write proposals: propose_change, submit_evidence (trusted verifier only), check_completion. Actual diff acquisition belongs to backend/controller, not agent self-report. Final publication requires trusted controller. No endpoint implemented yet.
