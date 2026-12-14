// In-memory adapters for tests of the application layer. Not for production use.
import { createHash } from 'node:crypto';
import type { AssessedChange, ExternalCandidate, HistoryEntry, Observation, ScopeNode } from '@governance/contracts';
import type {
  ApplicationDeps,
  AuditEntry,
  ChangeDiscovery,
  ChangeSetRecord,
  GovernanceRepository,
  PublicationObserver,
  WorkspaceState,
} from '../change-management/index.js';
import { sameWorkspaceState } from '../change-management/index.js';
import type { SchemaValidator } from '../definition/index.js';
import { GovernanceError } from '../shared/result.js';

const clone = <T>(x: T): T => structuredClone(x);

export class InMemoryRepository implements GovernanceRepository {
  private ws: WorkspaceState = {
    revision: 0,
    governance: { policies: new Map(), bindings: new Map(), scopes: new Map() },
    definitions: { types: new Map(), schemas: new Map(), definitions: new Map() },
  };
  private readonly sets = new Map<string, ChangeSetRecord>();
  readonly audit: (AuditEntry & { revision: number })[] = [];
  readonly definitionRevisions: { id: string; body: unknown }[] = [];

  private readonly checkVerifiers = new Map<string, Set<string>>();
  assignVerifier(check: string, principal: string) {
    this.checkVerifiers.set(check, new Set([...(this.checkVerifiers.get(check) ?? []), principal]));
  }
  verifiersFor(check: string): readonly string[] {
    return [...(this.checkVerifiers.get(check) ?? [])];
  }

  loadWorkspace(): WorkspaceState {
    return clone(this.ws);
  }
  initializeWorkspace(state: Omit<WorkspaceState, 'revision'>, audit: AuditEntry): number {
    if (this.ws.revision !== 0) throw new GovernanceError('conflict', 'already initialized');
    this.ws = { ...clone(state), revision: 1 };
    this.audit.push({ ...audit, revision: 1 });
    return 1;
  }
  getChangeSet(id: string) {
    const r = this.sets.get(id);
    return r ? clone(r) : undefined;
  }
  listChangeSets() {
    return [...this.sets.values()].map(clone);
  }
  private put(record: ChangeSetRecord, expectedVersion: number) {
    const v = this.sets.get(record.aggregate.id)?.version ?? 0;
    if (v !== expectedVersion) throw new GovernanceError('conflict', `version ${v}, expected ${expectedVersion}`);
    this.sets.set(record.aggregate.id, clone(record));
  }
  saveChangeSet(record: ChangeSetRecord, expectedVersion: number, audit: readonly AuditEntry[]) {
    this.put(record, expectedVersion);
    audit.forEach((a) => this.audit.push({ ...a, revision: this.ws.revision }));
  }
  commitChangeSet(record: ChangeSetRecord, expectedVersion: number, expectedRevision: number, next: Omit<WorkspaceState, 'revision'>, audit: readonly AuditEntry[]) {
    if (this.ws.revision !== expectedRevision) throw new GovernanceError('conflict', `revision ${this.ws.revision}, expected ${expectedRevision}`);
    this.put(record, expectedVersion);
    for (const [id, d] of next.definitions.definitions) if (JSON.stringify(this.ws.definitions.definitions.get(id)) !== JSON.stringify(d)) this.definitionRevisions.push({ id, body: clone(d) });
    this.ws = { ...clone(next), revision: sameWorkspaceState(this.ws, next) ? expectedRevision : expectedRevision + 1 };
    audit.forEach((a) => this.audit.push({ ...a, revision: this.ws.revision }));
    return { revision: this.ws.revision };
  }
  /** Simulates another writer committing in between. */
  bumpRevision() {
    this.ws = { ...this.ws, revision: this.ws.revision + 1 };
  }
  history(): HistoryEntry[] {
    return this.audit.map((a, i) => ({ seq: i + 1, at: '', actor: a.actor, action: a.action, changeSetId: a.changeSetId, governanceRevision: a.revision, detail: a.detail }));
  }
  definitionHistory(id: string) {
    return this.definitionRevisions.filter((r) => r.id === id).map((r) => r.body);
  }
}

/** A permissive structural validator for tests that do not exercise schemas: objects with a `fail` key are invalid. */
export const fakeValidator: SchemaValidator = {
  checkSchema: () => [],
  validate: (_s, payload) => (payload && typeof payload === 'object' && 'fail' in payload ? ['/ is invalid'] : []),
};

/** Change discovery with scripted answers, standing in for the Git / DomainTrail providers. */
export class FakeDiscovery implements ChangeDiscovery, PublicationObserver {
  scopes: ScopeNode[] = [];
  assessments = new Map<string, { changes: AssessedChange[]; scopesAfter?: ScopeNode[]; problems?: string[] }>();
  heads = new Map<string, string | null>();
  async assess(candidates: readonly ExternalCandidate[]) {
    const changes: AssessedChange[] = [];
    const problems: string[] = [];
    let after = this.scopes;
    for (const c of candidates) {
      const a = this.assessments.get(c.candidate);
      if (!a) problems.push(`unknown candidate ${c.candidate}`);
      else {
        changes.push(...a.changes);
        problems.push(...(a.problems ?? []));
        if (a.scopesAfter) after = a.scopesAfter;
      }
      if ((this.heads.get(c.repository) ?? null) !== c.base) problems.push(`${c.repository}: base is not the current head`);
    }
    return { changes, problems, scopesBefore: this.scopes, scopesAfter: after, targets: candidates.map((c) => ({ target: c.repository, expected: c.candidate })) };
  }
  async currentScopes() {
    return this.scopes;
  }
  /** Candidates the fake repository proves are merged into its head (as the Git observer would by merge or tree). */
  readonly merged = new Map<string, Set<string>>();
  /** Merge commits of a candidate onto a moved base (their content differs from the candidate's), by candidate. */
  readonly combined = new Map<string, string>();
  async observe(targets: readonly { target: string; expected: string; base: string | null }[]): Promise<Observation[]> {
    return targets.map(({ target, expected }) => {
      const head = this.heads.get(target) ?? null;
      if (head === expected) return { target, observed: expected, head, via: 'exact' as const, combined: null };
      if (head && this.merged.get(target)?.has(expected)) return { target, observed: expected, head, via: 'merge' as const, combined: this.combined.get(expected) ?? null };
      return { target, observed: head, head, via: null, combined: null };
    });
  }
}

let counter = 0;
export function testDeps(overrides: Partial<ApplicationDeps> = {}): ApplicationDeps & { repo: InMemoryRepository; discovery: FakeDiscovery } {
  const discovery = new FakeDiscovery();
  return {
    repo: new InMemoryRepository(),
    validator: fakeValidator,
    discovery,
    observer: discovery,
    verifiers: [],
    clock: { now: () => '2026-12-13T00:00:00.000Z' },
    ids: { changeSetId: () => `cs_test${(++counter).toString().padStart(4, '0')}` },
    hasher: { sha256: (t) => createHash('sha256').update(t).digest('hex') },
    ...overrides,
  } as ApplicationDeps & { repo: InMemoryRepository; discovery: FakeDiscovery };
}
