// Public contracts of Governance: the language that AI agents (via MCP), the HTTP API, the admin UI and other
// products (wadachi, CI verifiers) share. Each contract is a TypeBox schema; its TypeScript type is derived from it
// (`Static`), so the type and the JSON Schema (2020-12) are never maintained twice.
// These contracts depend on nothing else in this repository and never on DomainTrail.
import { Type, type Static, type TSchema, type TProperties } from 'typebox';

const Strict = <P extends TProperties>(properties: P, description?: string) =>
  Type.Object(properties, { additionalProperties: false, ...(description ? { description } : {}) });
const Enum = <const T extends string[]>(values: readonly [...T], description?: string) =>
  Type.Enum<T>(values, description ? { description } : {});

export const Identifier = Type.String({ pattern: '^[a-z][a-z0-9._:-]{0,127}$', description: 'lower-case identifier' });

// ── Principals ──────────────────────────────────────────────────────────────────────────────────────────────
export const ROLES = ['administrator', 'domain_owner', 'reviewer', 'agent', 'verifier'] as const;
export const Role = Enum(ROLES);
export type Role = (typeof ROLES)[number];
export const PRINCIPAL_KINDS = ['human', 'agent', 'service'] as const;
export const PrincipalKind = Enum(PRINCIPAL_KINDS);
export type PrincipalKind = (typeof PRINCIPAL_KINDS)[number];
export const Principal = Strict({
  id: Identifier,
  kind: PrincipalKind,
  displayName: Type.String({ maxLength: 200 }),
  roles: Type.Array(Role, { uniqueItems: true }),
  active: Type.Boolean(),
});
export type Principal = Static<typeof Principal>;

// ── Scopes ──────────────────────────────────────────────────────────────────────────────────────────────────
/** A reference to a scope whose canonical owner is a provider (`gov` for Governance's own scopes, `dt` for DomainTrail). */
export const ScopeRef = Strict({
  provider: Type.String({ pattern: '^[a-z][a-z0-9-]{0,31}$' }),
  namespace: Type.String({ pattern: '^[a-z][a-z0-9-]{0,31}$' }),
  externalId: Type.String({ minLength: 1, maxLength: 256, pattern: '^[^\\s:]+$' }),
});
export type ScopeRef = Static<typeof ScopeRef>;
export const scopeKey = (s: ScopeRef): string => `${s.provider}:${s.namespace}:${s.externalId}`;
export const parseScopeKey = (key: string): ScopeRef | undefined => {
  const m = /^([a-z][a-z0-9-]{0,31}):([a-z][a-z0-9-]{0,31}):([^\s:]+)$/.exec(key);
  return m ? { provider: m[1]!, namespace: m[2]!, externalId: m[3]! } : undefined;
};
export const ScopeNode = Strict({
  ref: ScopeRef,
  parent: Type.Union([ScopeRef, Type.Null()]),
  label: Type.String({ maxLength: 200 }),
});
export type ScopeNode = Static<typeof ScopeNode>;

// ── Definition types and schemas ───────────────────────────────────────────────────────────────────────────
export const SEMANTICS = ['goal', 'structure', 'behavior', 'constraint', 'contract', 'quality', 'procedure', 'decision', 'governance'] as const;
export const Semantics = Enum(SEMANTICS);
export const REPRESENTATIONS = ['typed-json', 'domaintrail'] as const;
export const Representation = Enum(REPRESENTATIONS);
export type Representation = (typeof REPRESENTATIONS)[number];
export const SchemaRef = Strict({ id: Identifier, version: Type.Integer({ minimum: 1 }) });
export type SchemaRef = Static<typeof SchemaRef>;
export const DefinitionType = Strict({
  id: Identifier,
  subject: Type.String({ pattern: '^[a-z][a-z0-9_]{0,31}$', description: 'what the definition is about (business, application, …)' }),
  semantics: Semantics,
  representation: Representation,
  /** For typed-json: the schema the payloads must conform to. Absent for representations owned by another provider. */
  schema: Type.Optional(SchemaRef),
  description: Type.String({ maxLength: 2000 }),
});
export type DefinitionType = Static<typeof DefinitionType>;
export const SchemaRecord = Strict({
  id: Identifier,
  version: Type.Integer({ minimum: 1 }),
  description: Type.String({ maxLength: 2000 }),
  /** A JSON Schema 2020-12 document. Checked against safety limits before it is accepted. */
  schema: Type.Record(Type.String(), Type.Unknown()),
});
export type SchemaRecord = Static<typeof SchemaRecord>;

// ── Typed definitions ──────────────────────────────────────────────────────────────────────────────────────
export const RETENTIONS = ['persistent', 'transient'] as const;
export const Retention = Enum(RETENTIONS);
export type Retention = (typeof RETENTIONS)[number];
export const DefinitionInput = Strict({
  id: Identifier,
  type: Identifier,
  /** Logical name, unique among the active definitions of one type in one scope: one canonical definition each. */
  key: Type.String({ pattern: '^[a-z0-9][a-z0-9._-]{0,63}$' }),
  scope: ScopeRef,
  schemaVersion: Type.Integer({ minimum: 1 }),
  retention: Retention,
  /** For transient definitions: the purpose that ends them (a ChangeSet, a migration, …). */
  expiresWhen: Type.Optional(Type.String({ maxLength: 500 })),
  payload: Type.Unknown(),
});
export type DefinitionInput = Static<typeof DefinitionInput>;
export const TypedDefinition = Strict({
  ...DefinitionInput.properties,
  state: Enum(['active', 'retired'] as const),
  revision: Type.Integer({ minimum: 1 }),
});
export type TypedDefinition = Static<typeof TypedDefinition>;

// ── Policies ───────────────────────────────────────────────────────────────────────────────────────────────
export const TARGET_KINDS = ['definition', 'model', 'implementation', 'test', 'policy', 'binding', 'scope', 'definition_type', 'schema'] as const;
export const TargetKind = Enum(TARGET_KINDS);
export type TargetKind = (typeof TARGET_KINDS)[number];
/** Targets whose change alters what is governed or how: guarded by the immutable bootstrap floor. */
export const META_TARGETS: readonly TargetKind[] = ['policy', 'binding', 'scope', 'definition_type', 'schema'];
export const OPERATIONS = ['create', 'update', 'delete', 'rename', 'move', 'split', 'merge'] as const;
export const Operation = Enum(OPERATIONS);
export type Operation = (typeof OPERATIONS)[number];
export const IMPACTS = ['editorial', 'equivalent', 'compatible', 'breaking', 'unknown'] as const;
export const Impact = Enum(IMPACTS);
export type Impact = (typeof IMPACTS)[number];
export const CHANGE_AUTHORITIES = ['autonomous', 'ai_review', 'human_approval', 'prohibited'] as const;
export const ChangeAuthority = Enum(CHANGE_AUTHORITIES);
export type ChangeAuthority = (typeof CHANGE_AUTHORITIES)[number];
export const EXISTENCES = ['required', 'optional', 'prohibited'] as const;
export const Existence = Enum(EXISTENCES);
export type Existence = (typeof EXISTENCES)[number];
export const CheckName = Type.String({ pattern: '^[a-z][a-z0-9._-]{0,63}$' });

export const ApprovalRequirement = Strict({ role: Role, humanOnly: Type.Boolean() });
export type ApprovalRequirement = Static<typeof ApprovalRequirement>;
export const RuleSelector = Strict({
  targets: Type.Optional(Type.Array(TargetKind, { minItems: 1, uniqueItems: true })),
  definitionTypes: Type.Optional(Type.Array(Identifier, { minItems: 1, uniqueItems: true })),
  operations: Type.Optional(Type.Array(Operation, { minItems: 1, uniqueItems: true })),
  impacts: Type.Optional(Type.Array(Impact, { minItems: 1, uniqueItems: true })),
});
export type RuleSelector = Static<typeof RuleSelector>;
export const RuleEffect = Strict({
  deny: Type.Optional(Type.Boolean()),
  changeAuthority: Type.Optional(ChangeAuthority),
  approvals: Type.Optional(Type.Array(ApprovalRequirement)),
  checks: Type.Optional(Type.Array(CheckName, { uniqueItems: true })),
  /** Representations allowed for the selected definitions (intersected across policies). */
  representations: Type.Optional(Type.Array(Representation, { uniqueItems: true })),
  /** The representation that is canonical for the selected definitions (must be unique across policies). */
  canonical: Type.Optional(Representation),
  existence: Type.Optional(Existence),
  retention: Type.Optional(Retention),
});
export type RuleEffect = Static<typeof RuleEffect>;
export const PolicyRule = Strict({
  selector: RuleSelector,
  effect: RuleEffect,
  rationale: Type.Optional(Type.String({ maxLength: 2000 })),
});
export type PolicyRule = Static<typeof PolicyRule>;
export const PolicyInput = Strict({
  id: Identifier,
  title: Type.String({ minLength: 1, maxLength: 200 }),
  rationale: Type.Optional(Type.String({ maxLength: 4000 })),
  rules: Type.Array(PolicyRule, { maxItems: 200 }),
});
export type PolicyInput = Static<typeof PolicyInput>;
export const Policy = Strict({
  ...PolicyInput.properties,
  revision: Type.Integer({ minimum: 1 }),
  status: Enum(['active', 'retired'] as const),
});
export type Policy = Static<typeof Policy>;
export const BindingInput = Strict({
  id: Identifier,
  policyId: Identifier,
  target: ScopeRef,
  includeDescendants: Type.Boolean(),
});
export type BindingInput = Static<typeof BindingInput>;
export const PolicyBinding = Strict({ ...BindingInput.properties, revision: Type.Integer({ minimum: 1 }) });
export type PolicyBinding = Static<typeof PolicyBinding>;

/** What a scope × subject must satisfy, composed from every applicable policy. Never stored as a source of truth. */
export const EffectivePolicy = Strict({
  denied: Type.Boolean(),
  changeAuthority: ChangeAuthority,
  approvals: Type.Array(ApprovalRequirement),
  checks: Type.Array(CheckName),
  representations: Type.Union([Type.Array(Representation), Type.Null()], { description: 'null: unconstrained' }),
  canonical: Type.Union([Representation, Type.Null()]),
  existence: Type.Union([Existence, Type.Null()], { description: 'null: unconstrained' }),
  retention: Type.Union([Retention, Type.Null()]),
  conflicts: Type.Array(Type.String()),
  sources: Type.Array(Type.String(), { description: 'policyId@revision via bindingId' }),
});
export type EffectivePolicy = Static<typeof EffectivePolicy>;
export const Subject = Strict({
  scope: ScopeRef,
  target: TargetKind,
  operation: Operation,
  impact: Impact,
  definitionType: Type.Optional(Identifier),
});
export type Subject = Static<typeof Subject>;

// ── Change sets ────────────────────────────────────────────────────────────────────────────────────────────
const Expected = Type.Union([Type.Integer({ minimum: 1 }), Type.Null()], { description: 'current revision; null to create' });
export const ChangeItem = Type.Union([
  Strict({ op: Type.Literal('definition.put'), definition: DefinitionInput, expectedRevision: Expected }),
  Strict({ op: Type.Literal('definition.retire'), id: Identifier, expectedRevision: Type.Integer({ minimum: 1 }) }),
  Strict({ op: Type.Literal('policy.put'), policy: PolicyInput, expectedRevision: Expected }),
  Strict({ op: Type.Literal('policy.retire'), id: Identifier, expectedRevision: Type.Integer({ minimum: 1 }) }),
  Strict({ op: Type.Literal('binding.put'), binding: BindingInput, expectedRevision: Expected }),
  Strict({ op: Type.Literal('binding.remove'), id: Identifier, expectedRevision: Type.Integer({ minimum: 1 }) }),
  Strict({ op: Type.Literal('scope.put'), scope: ScopeNode }),
  Strict({ op: Type.Literal('scope.remove'), ref: ScopeRef }),
  Strict({
    op: Type.Literal('scope.migrate'),
    from: ScopeRef,
    to: Type.Array(ScopeRef, { minItems: 1, maxItems: 16 }),
    description: Type.Optional(Type.String({ maxLength: 500 })),
  }),
  Strict({ op: Type.Literal('definition_type.put'), definitionType: DefinitionType, expectedRevision: Expected }),
  Strict({ op: Type.Literal('schema.register'), schema: SchemaRecord }),
]);
export type ChangeItem = Static<typeof ChangeItem>;
export type ChangeItemOp = ChangeItem['op'];

/** Pointers to the candidate in an external repository. Governance computes the diff itself; it is never declared. */
export const ExternalCandidate = Strict({
  repository: Identifier,
  base: Type.String({ pattern: '^[0-9a-f]{40}$' }),
  candidate: Type.String({ pattern: '^[0-9a-f]{40}$' }),
});
export type ExternalCandidate = Static<typeof ExternalCandidate>;
export const ProposeChangeRequest = Strict({
  title: Type.String({ minLength: 1, maxLength: 200 }),
  intent: Type.Optional(Type.String({ maxLength: 4000 })),
  items: Type.Array(ChangeItem, { maxItems: 500 }),
  external: Type.Optional(Type.Array(ExternalCandidate, { maxItems: 8 })),
});
export type ProposeChangeRequest = Static<typeof ProposeChangeRequest>;
export const ReviseChangeRequest = Strict({
  items: Type.Array(ChangeItem, { maxItems: 500 }),
  external: Type.Optional(Type.Array(ExternalCandidate, { maxItems: 8 })),
});
export type ReviseChangeRequest = Static<typeof ReviseChangeRequest>;

/** A change Governance found itself: from its own store, or by a trusted provider's diff of an external candidate. */
export const AssessedChange = Strict({
  ref: Type.String({ description: 'stable reference of the changed thing (item index, model element, file path)' }),
  target: TargetKind,
  operation: Operation,
  impact: Impact,
  scope: ScopeRef,
  definitionType: Type.Optional(Identifier),
  /** For a rename or move Governance detected itself: the scope the thing continues as. Policies of both apply. */
  successor: Type.Optional(ScopeRef),
  source: Enum(['governance', 'domaintrail', 'git'] as const),
  detail: Type.String(),
});
export type AssessedChange = Static<typeof AssessedChange>;
export const Obligation = Strict({
  id: Type.String(),
  kind: Enum(['approval', 'verification'] as const),
  role: Type.Optional(Role),
  humanOnly: Type.Optional(Type.Boolean()),
  check: Type.Optional(CheckName),
  reasons: Type.Array(Type.String()),
  satisfied: Type.Boolean(),
});
export type Obligation = Static<typeof Obligation>;
export const Relaxation = Strict({
  subject: Subject,
  before: EffectivePolicy,
  after: EffectivePolicy,
  aspects: Type.Array(Type.String()),
});
export type Relaxation = Static<typeof Relaxation>;
export const CHANGE_SET_STATES = [
  'Draft', 'Evaluated', 'Authorized', 'Publishing', 'PublicationIncomplete', 'Integrating', 'RecoveryRequired', 'Committed', 'Stale', 'Rejected', 'Cancelled',
] as const;
export const ChangeSetState = Enum(CHANGE_SET_STATES);
export type ChangeSetState = (typeof CHANGE_SET_STATES)[number];
export const ApprovalRecord = Strict({
  approver: Identifier,
  approverKind: PrincipalKind,
  role: Role,
  fingerprint: Type.String(),
  at: Type.String(),
});
export type ApprovalRecord = Static<typeof ApprovalRecord>;
export const EvidenceRecord = Strict({
  verifier: Identifier,
  check: CheckName,
  fingerprint: Type.String(),
  passed: Type.Boolean(),
  detail: Type.String(),
  at: Type.String(),
});
export type EvidenceRecord = Static<typeof EvidenceRecord>;
/** A verification check run by a trusted verifier on a merge result (`revision`), not on the candidate. */
export const IntegrationEvidenceRecord = Strict({
  verifier: Identifier,
  check: CheckName,
  revision: Type.String(),
  passed: Type.Boolean(),
  detail: Type.String(),
  at: Type.String(),
});
export type IntegrationEvidenceRecord = Static<typeof IntegrationEvidenceRecord>;
export const PublicationTarget = Strict({ target: Type.String(), expected: Type.String() });
export const PUBLICATION_PROOFS = ['exact', 'merge', 'tree'] as const;
/**
 * Where a publication target was found. `observed` is the candidate when Governance proved the watched ref contains
 * exactly the reviewed content (`via`): the head is the candidate (`exact`), a first-parent commit is a clean merge of
 * the candidate (`merge`), or a first-parent commit since the base has the candidate's tree (`tree`, squash/rebase).
 * Otherwise `observed` is the head itself and `via` is null. `combined` is the merge commit when the candidate was
 * merged onto a moved base: its content is not the verified candidate, so the verification checks run there again.
 */
export const Observation = Strict({
  target: Type.String(),
  observed: Type.Union([Type.String(), Type.Null()]),
  head: Type.Union([Type.String(), Type.Null()]),
  via: Type.Union([Enum(PUBLICATION_PROOFS), Type.Null()]),
  combined: Type.Union([Type.String(), Type.Null()]),
});
export type Observation = Static<typeof Observation>;
export const Evaluation = Strict({
  fingerprint: Type.String(),
  governanceRevision: Type.Integer({ minimum: 0 }),
  evaluatedAt: Type.String(),
  changes: Type.Array(Strict({ change: AssessedChange, effective: EffectivePolicy })),
  obligations: Type.Array(Obligation),
  blockers: Type.Array(Type.String()),
  relaxations: Type.Array(Relaxation),
  targets: Type.Array(PublicationTarget),
});
export type Evaluation = Static<typeof Evaluation>;
export const ChangeSetView = Strict({
  id: Type.String(),
  title: Type.String(),
  intent: Type.Optional(Type.String()),
  proposer: Identifier,
  state: ChangeSetState,
  version: Type.Integer({ minimum: 1 }),
  contentDigest: Type.String(),
  items: Type.Array(ChangeItem),
  external: Type.Array(ExternalCandidate),
  evaluation: Type.Union([Evaluation, Type.Null()]),
  approvals: Type.Array(ApprovalRecord),
  evidence: Type.Array(EvidenceRecord),
  observations: Type.Array(Observation),
  integrationEvidence: Type.Array(IntegrationEvidenceRecord),
  note: Type.Optional(Type.String()),
  createdAt: Type.String(),
  updatedAt: Type.String(),
});
export type ChangeSetView = Static<typeof ChangeSetView>;
export const CompletionReport = Strict({
  changeSetId: Type.String(),
  state: ChangeSetState,
  fingerprint: Type.Union([Type.String(), Type.Null()]),
  canAuthorize: Type.Boolean(),
  unmet: Type.Array(Obligation),
  blockers: Type.Array(Type.String()),
  stale: Type.Boolean(),
  /** Merge results awaiting their verification checks, by target, with the checks not yet passed there. */
  integration: Type.Array(Strict({ target: Type.String(), revision: Type.String(), unmet: Type.Array(CheckName) })),
  next: Type.String(),
});
export type CompletionReport = Static<typeof CompletionReport>;

// ── Commands on a change set ───────────────────────────────────────────────────────────────────────────────
export const ApproveRequest = Strict({
  fingerprint: Type.String({ pattern: '^[0-9a-f]{64}$' }),
  /** Which of the caller's own roles it acts in. Checked against the authenticated principal; never trusted alone. */
  role: Role,
});
export type ApproveRequest = Static<typeof ApproveRequest>;
export const RejectRequest = Strict({ reason: Type.String({ minLength: 1, maxLength: 2000 }) });
export const EvidenceRequest = Strict({
  fingerprint: Type.String({ pattern: '^[0-9a-f]{64}$' }),
  check: CheckName,
  passed: Type.Boolean(),
  detail: Type.String({ maxLength: 4000 }),
});
export type EvidenceRequest = Static<typeof EvidenceRequest>;
export const IntegrationEvidenceRequest = Strict({
  /** The merge result the check ran on: a `combined` revision Governance observed, never one the caller picks. */
  revision: Type.String({ pattern: '^[0-9a-f]{40}([0-9a-f]{24})?$' }),
  check: CheckName,
  passed: Type.Boolean(),
  detail: Type.String({ maxLength: 4000 }),
});
export type IntegrationEvidenceRequest = Static<typeof IntegrationEvidenceRequest>;
export const EffectivePolicyQuery = Strict({
  scope: ScopeRef,
  target: Type.Optional(TargetKind),
  operation: Type.Optional(Operation),
  impact: Type.Optional(Impact),
  definitionType: Type.Optional(Identifier),
});
export type EffectivePolicyQuery = Static<typeof EffectivePolicyQuery>;
export const DefinitionQuery = Strict({
  type: Type.Optional(Identifier),
  scope: Type.Optional(ScopeRef),
  includeDescendants: Type.Optional(Type.Boolean()),
});
export type DefinitionQuery = Static<typeof DefinitionQuery>;

export const HistoryEntry = Strict({
  seq: Type.Integer(),
  at: Type.String(),
  actor: Type.String(),
  action: Type.String(),
  changeSetId: Type.Union([Type.String(), Type.Null()]),
  governanceRevision: Type.Integer(),
  detail: Type.Unknown(),
});
export type HistoryEntry = Static<typeof HistoryEntry>;

export const ApiError = Strict({ error: Type.String(), message: Type.String(), details: Type.Optional(Type.Unknown()) });
export type ApiError = Static<typeof ApiError>;

/** JSON Schema documents of the contracts, by name: for MCP tool input schemas and external consumers. */
export const jsonSchemas = {
  ScopeRef, ScopeNode, DefinitionType, SchemaRecord, DefinitionInput, TypedDefinition, PolicyInput, Policy, PolicyRule,
  BindingInput, PolicyBinding, EffectivePolicy, Subject, ChangeItem, ProposeChangeRequest, ReviseChangeRequest,
  ChangeSetView, CompletionReport, ApproveRequest, RejectRequest, EvidenceRequest, IntegrationEvidenceRequest, EffectivePolicyQuery, DefinitionQuery,
  Principal, HistoryEntry, ApiError,
} as const;
export const toJsonSchema = (schema: TSchema): Record<string, unknown> => JSON.parse(JSON.stringify(schema)) as Record<string, unknown>;
export type { TSchema } from 'typebox';
