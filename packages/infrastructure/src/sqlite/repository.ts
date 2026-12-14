// SQLite persistence (node:sqlite). One database, one process. Current records and their history are separate
// tables; every write is one transaction (BEGIN IMMEDIATE), with optimistic concurrency on the workspace revision and
// on each change set's version. The database lives outside any agent's working tree.
import { DatabaseSync } from 'node:sqlite';
import type { ChangeSetView, DefinitionType, HistoryEntry, Policy, PolicyBinding, Principal, ScopeNode, SchemaRecord, TypedDefinition } from '@governance/contracts';
import { scopeKey } from '@governance/contracts';
import { ChangeManagement, GovernanceError } from '@governance/core';

type Repo = ChangeManagement.GovernanceRepository;
type WorkspaceState = ChangeManagement.WorkspaceState;
type ChangeSetRecord = ChangeManagement.ChangeSetRecord;
type AuditEntry = ChangeManagement.AuditEntry;

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS workspace (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS scopes (key TEXT PRIMARY KEY, body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS policies (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, status TEXT NOT NULL, body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS policy_revisions (id TEXT NOT NULL, revision INTEGER NOT NULL, workspace_revision INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY (id, revision));
CREATE TABLE IF NOT EXISTS policy_bindings (id TEXT PRIMARY KEY, policy_id TEXT NOT NULL, target TEXT NOT NULL, revision INTEGER NOT NULL, body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS definition_types (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS schemas (id TEXT NOT NULL, version INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY (id, version));
CREATE TABLE IF NOT EXISTS typed_definitions (id TEXT PRIMARY KEY, type TEXT NOT NULL, scope TEXT NOT NULL, key TEXT NOT NULL, state TEXT NOT NULL, revision INTEGER NOT NULL, body TEXT NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS typed_definitions_canonical ON typed_definitions (type, scope, key) WHERE state = 'active';
CREATE TABLE IF NOT EXISTS definition_history (id TEXT NOT NULL, revision INTEGER NOT NULL, workspace_revision INTEGER NOT NULL, change_set_id TEXT, body TEXT NOT NULL, PRIMARY KEY (id, revision));
CREATE TABLE IF NOT EXISTS change_sets (id TEXT PRIMARY KEY, state TEXT NOT NULL, proposer TEXT NOT NULL, version INTEGER NOT NULL, updated_at TEXT NOT NULL, body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS change_history (seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, change_set_id TEXT, workspace_revision INTEGER NOT NULL, detail TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS principals (id TEXT PRIMARY KEY, kind TEXT NOT NULL, display_name TEXT NOT NULL, roles TEXT NOT NULL, active INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS tokens (hash TEXT PRIMARY KEY, principal_id TEXT NOT NULL REFERENCES principals(id), label TEXT NOT NULL, created_at TEXT NOT NULL, revoked_at TEXT);
CREATE TABLE IF NOT EXISTS repositories (id TEXT PRIMARY KEY, body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS check_verifiers (check_name TEXT NOT NULL, principal_id TEXT NOT NULL REFERENCES principals(id), PRIMARY KEY (check_name, principal_id));
`;

const json = (x: unknown) => JSON.stringify(x);
const parse = <T>(s: unknown): T => JSON.parse(String(s)) as T;

export class SqliteGovernanceRepository implements Repo {
  readonly db: DatabaseSync;

  constructor(path: string, private readonly now: () => string = () => new Date().toISOString()) {
    this.db = new DatabaseSync(path);
    this.db.exec(SCHEMA);
    this.db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('schema_version', '1')").run();
  }

  close() {
    this.db.close();
  }

  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  private revision(): number {
    const r = this.db.prepare('SELECT revision FROM workspace WHERE id = 1').get() as { revision: number } | undefined;
    return r?.revision ?? 0;
  }

  loadWorkspace(): WorkspaceState {
    const all = <T>(sql: string) => (this.db.prepare(sql).all() as { body: string }[]).map((r) => parse<T>(r.body));
    const scopes = all<ScopeNode>('SELECT body FROM scopes');
    const policies = all<Policy>('SELECT body FROM policies');
    const bindings = all<PolicyBinding>('SELECT body FROM policy_bindings');
    const types = all<DefinitionType & { revision: number }>('SELECT body FROM definition_types');
    const schemas = all<SchemaRecord>('SELECT body FROM schemas');
    const definitions = all<TypedDefinition>('SELECT body FROM typed_definitions');
    return {
      revision: this.revision(),
      governance: {
        scopes: new Map(scopes.map((s) => [scopeKey(s.ref), s])),
        policies: new Map(policies.map((p) => [p.id, p])),
        bindings: new Map(bindings.map((b) => [b.id, b])),
      },
      definitions: {
        types: new Map(types.map((t) => [t.id, t])),
        schemas: new Map(schemas.map((s) => [`${s.id}@${s.version}`, s])),
        definitions: new Map(definitions.map((d) => [d.id, d])),
      },
    };
  }

  initializeWorkspace(state: Omit<WorkspaceState, 'revision'>, audit: AuditEntry): number {
    return this.transaction(() => {
      if (this.revision() !== 0 || this.db.prepare('SELECT 1 FROM workspace').get()) throw new GovernanceError('conflict', 'the workspace is already initialized');
      this.db.prepare('INSERT INTO workspace (id, revision, updated_at) VALUES (1, 1, ?)').run(this.now());
      this.writeState({ ...state, revision: 0 }, state, 1, null);
      this.audit([audit], 1);
      return 1;
    });
  }

  /** Replace the current records with `next`, appending history for every record that changed. */
  private writeState(prev: Omit<WorkspaceState, 'revision'> & { revision: number }, next: Omit<WorkspaceState, 'revision'>, revision: number, changeSetId: string | null) {
    const db = this.db;
    const sync = <T>(table: string, keyCol: string, before: ReadonlyMap<string, T>, after: ReadonlyMap<string, T>, insert: (k: string, v: T) => void, onChange?: (k: string, v: T) => void) => {
      for (const k of before.keys()) if (!after.has(k)) db.prepare(`DELETE FROM ${table} WHERE ${keyCol} = ?`).run(k);
      for (const [k, v] of after) {
        if (prev.revision !== 0 && json(before.get(k)) === json(v)) continue;
        db.prepare(`DELETE FROM ${table} WHERE ${keyCol} = ?`).run(k);
        insert(k, v);
        onChange?.(k, v);
      }
    };
    sync('scopes', 'key', prev.governance.scopes, next.governance.scopes, (k, v) => db.prepare('INSERT INTO scopes (key, body) VALUES (?, ?)').run(k, json(v)));
    sync('policies', 'id', prev.governance.policies, next.governance.policies,
      (k, p) => db.prepare('INSERT INTO policies (id, revision, status, body) VALUES (?, ?, ?, ?)').run(k, p.revision, p.status, json(p)),
      (k, p) => db.prepare('INSERT OR REPLACE INTO policy_revisions (id, revision, workspace_revision, body) VALUES (?, ?, ?, ?)').run(k, p.revision, revision, json(p)));
    sync('policy_bindings', 'id', prev.governance.bindings, next.governance.bindings,
      (k, b) => db.prepare('INSERT INTO policy_bindings (id, policy_id, target, revision, body) VALUES (?, ?, ?, ?, ?)').run(k, b.policyId, scopeKey(b.target), b.revision, json(b)));
    sync('definition_types', 'id', prev.definitions.types, next.definitions.types,
      (k, t) => db.prepare('INSERT INTO definition_types (id, revision, body) VALUES (?, ?, ?)').run(k, t.revision, json(t)));
    for (const [k, s] of next.definitions.schemas)
      if (!prev.definitions.schemas.has(k) || prev.revision === 0) db.prepare('INSERT OR IGNORE INTO schemas (id, version, body) VALUES (?, ?, ?)').run(s.id, s.version, json(s));
    sync('typed_definitions', 'id', prev.definitions.definitions, next.definitions.definitions,
      (k, d) => db.prepare('INSERT INTO typed_definitions (id, type, scope, key, state, revision, body) VALUES (?, ?, ?, ?, ?, ?, ?)').run(k, d.type, scopeKey(d.scope), d.key, d.state, d.revision, json(d)),
      (k, d) => db.prepare('INSERT INTO definition_history (id, revision, workspace_revision, change_set_id, body) VALUES (?, ?, ?, ?, ?)').run(k, d.revision, revision, changeSetId, json(d)));
  }

  private audit(entries: readonly AuditEntry[], revision: number) {
    for (const e of entries)
      this.db.prepare('INSERT INTO change_history (at, actor, action, change_set_id, workspace_revision, detail) VALUES (?, ?, ?, ?, ?, ?)').run(this.now(), e.actor, e.action, e.changeSetId, revision, json(e.detail));
  }

  private putChangeSet(record: ChangeSetRecord, expectedVersion: number) {
    const row = this.db.prepare('SELECT version FROM change_sets WHERE id = ?').get(record.aggregate.id) as { version: number } | undefined;
    if ((row?.version ?? 0) !== expectedVersion) throw new GovernanceError('conflict', `change set ${record.aggregate.id} was changed concurrently (version ${row?.version ?? 0}, expected ${expectedVersion})`);
    if (record.version !== expectedVersion + 1) throw new GovernanceError('conflict', 'a change set version advances by one');
    this.db.prepare('INSERT OR REPLACE INTO change_sets (id, state, proposer, version, updated_at, body) VALUES (?, ?, ?, ?, ?, ?)')
      .run(record.aggregate.id, record.aggregate.state, record.aggregate.proposer, record.version, record.updatedAt, json(record));
  }

  getChangeSet(id: string): ChangeSetRecord | undefined {
    const r = this.db.prepare('SELECT body FROM change_sets WHERE id = ?').get(id) as { body: string } | undefined;
    return r ? parse<ChangeSetRecord>(r.body) : undefined;
  }

  listChangeSets(filter: { state?: string; limit?: number } = {}): ChangeSetRecord[] {
    const limit = Math.min(Math.max(filter.limit ?? 100, 1), 500);
    const rows = (filter.state
      ? this.db.prepare('SELECT body FROM change_sets WHERE state = ? ORDER BY updated_at DESC LIMIT ?').all(filter.state, limit)
      : this.db.prepare('SELECT body FROM change_sets ORDER BY updated_at DESC LIMIT ?').all(limit)) as { body: string }[];
    return rows.map((r) => parse<ChangeSetRecord>(r.body));
  }

  saveChangeSet(record: ChangeSetRecord, expectedVersion: number, audit: readonly AuditEntry[]): void {
    this.transaction(() => {
      this.putChangeSet(record, expectedVersion);
      this.audit(audit, this.revision());
    });
  }

  commitChangeSet(record: ChangeSetRecord, expectedVersion: number, expectedRevision: number, next: Omit<WorkspaceState, 'revision'>, audit: readonly AuditEntry[]): { revision: number } {
    return this.transaction(() => {
      const current = this.loadWorkspace();
      if (current.revision !== expectedRevision)
        throw new GovernanceError('conflict', `Governance revision is ${current.revision}, expected ${expectedRevision}`);
      // A commit that changes no record (external code only) keeps the revision: other evaluations stay valid.
      const unchanged = ChangeManagement.sameWorkspaceState(current, next);
      const revision = unchanged ? expectedRevision : expectedRevision + 1;
      if (!unchanged) {
        this.db.prepare('UPDATE workspace SET revision = ?, updated_at = ? WHERE id = 1').run(revision, this.now());
        this.writeState(current, next, revision, record.aggregate.id);
      }
      this.putChangeSet(record, expectedVersion);
      this.audit(audit, revision);
      return { revision };
    });
  }

  history(filter: { changeSetId?: string; limit?: number } = {}): HistoryEntry[] {
    const limit = Math.min(Math.max(filter.limit ?? 200, 1), 1000);
    const rows = (filter.changeSetId
      ? this.db.prepare('SELECT * FROM change_history WHERE change_set_id = ? ORDER BY seq DESC LIMIT ?').all(filter.changeSetId, limit)
      : this.db.prepare('SELECT * FROM change_history ORDER BY seq DESC LIMIT ?').all(limit)) as Record<string, unknown>[];
    return rows.map((r) => ({
      seq: Number(r.seq), at: String(r.at), actor: String(r.actor), action: String(r.action),
      changeSetId: r.change_set_id === null ? null : String(r.change_set_id), governanceRevision: Number(r.workspace_revision), detail: parse(r.detail),
    }));
  }

  definitionHistory(id: string): unknown[] {
    return (this.db.prepare('SELECT revision, workspace_revision, change_set_id, body FROM definition_history WHERE id = ? ORDER BY revision').all(id) as Record<string, unknown>[]).map((r) => ({
      revision: Number(r.revision), governanceRevision: Number(r.workspace_revision), changeSetId: r.change_set_id, definition: parse(r.body),
    }));
  }

  policyHistory(id: string): { revision: number; governanceRevision: number; policy: Policy }[] {
    return (this.db.prepare('SELECT revision, workspace_revision, body FROM policy_revisions WHERE id = ? ORDER BY revision').all(id) as Record<string, unknown>[]).map((r) => ({
      revision: Number(r.revision), governanceRevision: Number(r.workspace_revision), policy: parse<Policy>(r.body),
    }));
  }

  // ── Principals and tokens (identity, outside the change-set flow; managed only by a human administrator) ──
  putPrincipal(p: Principal) {
    this.db.prepare('INSERT OR REPLACE INTO principals (id, kind, display_name, roles, active) VALUES (?, ?, ?, ?, ?)').run(p.id, p.kind, p.displayName, json(p.roles), p.active ? 1 : 0);
  }
  getPrincipal(id: string): Principal | undefined {
    const r = this.db.prepare('SELECT * FROM principals WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return r ? { id: String(r.id), kind: r.kind as Principal['kind'], displayName: String(r.display_name), roles: parse(r.roles), active: r.active === 1 } : undefined;
  }
  listPrincipals(): Principal[] {
    return (this.db.prepare('SELECT id FROM principals ORDER BY id').all() as { id: string }[]).map((r) => this.getPrincipal(r.id)!);
  }
  addToken(hash: string, principalId: string, label: string) {
    this.db.prepare('INSERT INTO tokens (hash, principal_id, label, created_at) VALUES (?, ?, ?, ?)').run(hash, principalId, label, this.now());
  }
  principalByTokenHash(hash: string): Principal | undefined {
    const r = this.db.prepare('SELECT principal_id FROM tokens WHERE hash = ? AND revoked_at IS NULL').get(hash) as { principal_id: string } | undefined;
    const p = r ? this.getPrincipal(r.principal_id) : undefined;
    return p?.active ? p : undefined;
  }
  revokeTokens(principalId: string) {
    this.db.prepare('UPDATE tokens SET revoked_at = ? WHERE principal_id = ? AND revoked_at IS NULL').run(this.now(), principalId);
  }
  verifiersFor(check: string): readonly string[] {
    return (this.db.prepare('SELECT principal_id FROM check_verifiers WHERE check_name = ? ORDER BY principal_id').all(check) as { principal_id: string }[]).map((r) => r.principal_id);
  }
  assignVerifier(check: string, principalId: string) {
    this.db.prepare('INSERT OR IGNORE INTO check_verifiers (check_name, principal_id) VALUES (?, ?)').run(check, principalId);
  }
  unassignVerifier(check: string, principalId: string) {
    this.db.prepare('DELETE FROM check_verifiers WHERE check_name = ? AND principal_id = ?').run(check, principalId);
  }
  verifierAssignments(): { check: string; principal: string }[] {
    return (this.db.prepare('SELECT check_name, principal_id FROM check_verifiers ORDER BY check_name, principal_id').all() as { check_name: string; principal_id: string }[]).map((r) => ({ check: r.check_name, principal: r.principal_id }));
  }
  recordAudit(entry: AuditEntry) {
    this.transaction(() => this.audit([entry], this.revision()));
  }
}

export type { ChangeSetView };
