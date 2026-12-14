// Ports of the application layer. Adapters live in packages/infrastructure; the application depends only on these.
import type {
  AssessedChange,
  Observation,
  ChangeItem,
  Evaluation,
  ExternalCandidate,
  HistoryEntry,
  PrincipalKind,
  Role,
  ScopeNode,
} from '@governance/contracts';
import type { DefinitionRecords, SchemaValidator } from '../../definition/index.js';
import type { GovernanceRecords } from '../../governance/index.js';
import type { ChangeSetAggregate } from '../domain/change-set.js';
import { canonicalJson } from '../../shared/canonical-json.js';

/** The authenticated caller. Built by the edge (HTTP, MCP via HTTP) from a verified credential, never from input. */
export interface Actor {
  readonly id: string;
  readonly kind: PrincipalKind;
  readonly roles: readonly Role[];
}

/** Governance's current state: the canonical records of the Definition and Governance BCs at one revision. */
export interface WorkspaceState {
  readonly revision: number;
  readonly governance: GovernanceRecords;
  readonly definitions: DefinitionRecords;
}

/**
 * Whether two workspace states hold the same records. A commit that changes nothing in Governance (a change set that
 * only publishes external code) keeps the revision, so evaluations made against it stay valid.
 */
export function sameWorkspaceState(a: Omit<WorkspaceState, 'revision'>, b: Omit<WorkspaceState, 'revision'>): boolean {
  const same = (x: ReadonlyMap<string, unknown>, y: ReadonlyMap<string, unknown>) =>
    x.size === y.size && [...x].every(([k, v]) => y.has(k) && canonicalJson(v) === canonicalJson(y.get(k)));
  return same(a.governance.policies, b.governance.policies) && same(a.governance.bindings, b.governance.bindings) && same(a.governance.scopes, b.governance.scopes)
    && same(a.definitions.types, b.definitions.types) && same(a.definitions.schemas, b.definitions.schemas) && same(a.definitions.definitions, b.definitions.definitions);
}

export interface ApprovalMeta {
  readonly approver: string;
  readonly at: string;
}

/** What is stored for a change set: the model aggregate and what Governance keeps around it. */
export interface ChangeSetRecord {
  readonly aggregate: ChangeSetAggregate;
  readonly title: string;
  readonly intent?: string;
  readonly items: readonly ChangeItem[];
  readonly external: readonly ExternalCandidate[];
  readonly evaluation: (Evaluation & { readonly scopes: { readonly before: readonly ScopeNode[]; readonly after: readonly ScopeNode[] } }) | null;
  readonly approvalTimes: readonly string[];
  readonly evidenceDetails: readonly { readonly detail: string; readonly at: string }[];
  readonly observations?: readonly Observation[];
  /** Detail and time of each integration evidence, aligned with the aggregate's list (Integrating only). */
  readonly integrationEvidenceDetails?: readonly { readonly detail: string; readonly at: string }[];
  readonly note?: string;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AuditEntry {
  readonly actor: string;
  readonly action: string;
  readonly changeSetId: string | null;
  readonly detail: unknown;
}

/**
 * Persistence. Every method is atomic: current state, change set and audit history are written in one transaction,
 * with optimistic concurrency on the change set's version and, for a commit, on the workspace revision.
 */
export interface GovernanceRepository {
  loadWorkspace(): WorkspaceState;
  getChangeSet(id: string): ChangeSetRecord | undefined;
  listChangeSets(filter?: { state?: string; limit?: number }): ChangeSetRecord[];
  /** Insert (expectedVersion 0) or update a change set; throws a conflict when the stored version differs. */
  saveChangeSet(record: ChangeSetRecord, expectedVersion: number, audit: readonly AuditEntry[]): void;
  /** Apply a committed change set: write the next workspace state if the revision is still `expectedRevision`. */
  commitChangeSet(
    record: ChangeSetRecord,
    expectedVersion: number,
    expectedRevision: number,
    next: Omit<WorkspaceState, 'revision'>,
    audit: readonly AuditEntry[],
  ): { revision: number };
  /** Write the first state of an empty workspace; refuses when the workspace already has one. */
  initializeWorkspace(state: Omit<WorkspaceState, 'revision'>, audit: AuditEntry): number;
  history(filter?: { changeSetId?: string; limit?: number }): HistoryEntry[];
  definitionHistory(id: string): unknown[];
  /** Principals trusted to report the result of a check (configured out of band, like principals themselves). */
  verifiersFor(check: string): readonly string[];
}

/** The scopes a provider owns, at a revision (e.g. the DomainTrail model at a commit). */
export interface ScopeSource {
  readonly provider: string;
  /** `revision` undefined: the provider's current published revision. */
  scopes(revision?: { repository: string; commit: string }): Promise<ScopeNode[]>;
}

/** Trusted change discovery: Governance computes the diff of an external candidate itself. */
export interface ChangeDiscovery {
  assess(candidates: readonly ExternalCandidate[]): Promise<{
    readonly changes: AssessedChange[];
    readonly problems: string[];
    readonly scopesBefore: ScopeNode[];
    readonly scopesAfter: ScopeNode[];
    readonly targets: { target: string; expected: string }[];
  }>;
  /** Scopes of the external providers at their current published revision (for queries outside a change set). */
  currentScopes(): Promise<ScopeNode[]>;
}

/** Reads where each publication target actually is, from the source of truth (not from the caller). */
export interface PublicationObserver {
  /** For each target, whether the watched ref now contains exactly `expected` as reviewed on top of `base`. */
  observe(targets: readonly { target: string; expected: string; base: string | null }[]): Promise<Observation[]>;
}

/** A verifier Governance runs itself (e.g. `dt check` on the candidate model). Separate from representation providers. */
export interface VerificationProvider {
  readonly principalId: string;
  readonly checks: readonly string[];
  verify(check: string, candidates: readonly ExternalCandidate[]): Promise<{ passed: boolean; detail: string }>;
}

export interface Clock {
  now(): string;
}
export interface Ids {
  changeSetId(): string;
}
export interface Hasher {
  sha256(text: string): string;
}

export interface ApplicationDeps {
  readonly repo: GovernanceRepository;
  readonly validator: SchemaValidator;
  readonly discovery: ChangeDiscovery;
  readonly observer: PublicationObserver;
  readonly verifiers: readonly VerificationProvider[];
  readonly clock: Clock;
  readonly ids: Ids;
  readonly hasher: Hasher;
}
