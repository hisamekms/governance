// Composition root: the one place that knows every adapter. HTTP and MCP (through HTTP) share these services, so
// no use case is implemented twice.
import { scopeKey, type ScopeNode } from '@governance/contracts';
import { ChangeManagement, Definition, Governance } from '@governance/core';
import {
  AjvSchemaValidator,
  DtCheckVerifier,
  GitChangeDiscovery,
  SqliteGovernanceRepository,
  randomIds,
  sha256Hasher,
  systemClock,
  type RepositoryConfig,
} from '@governance/infrastructure';

export interface App {
  readonly repo: SqliteGovernanceRepository;
  readonly changeSets: ChangeManagement.ChangeSetService;
  readonly policies: Governance.PolicyQueries;
  readonly definitions: Definition.DefinitionQueries;
  readonly discovery: GitChangeDiscovery;
  readonly repositories: readonly RepositoryConfig[];
  close(): void;
}

export function loadRepositories(repo: SqliteGovernanceRepository): RepositoryConfig[] {
  return (repo.db.prepare('SELECT body FROM repositories ORDER BY id').all() as { body: string }[]).map((r) => JSON.parse(r.body) as RepositoryConfig);
}

export function compose(dbPath: string): App {
  const repo = new SqliteGovernanceRepository(dbPath);
  const repositories = loadRepositories(repo);
  const discovery = new GitChangeDiscovery(repositories);
  const validator = new AjvSchemaValidator();
  const deps: ChangeManagement.ApplicationDeps = {
    repo,
    validator,
    discovery,
    observer: discovery,
    verifiers: [new DtCheckVerifier(discovery, repositories.filter((r) => r.modelRoot).map((r) => r.id))],
    clock: systemClock,
    ids: randomIds,
    hasher: sha256Hasher,
  };
  const allScopes = async (): Promise<ScopeNode[]> => [...repo.loadWorkspace().governance.scopes.values(), ...(await discovery.currentScopes())];
  const policies = new Governance.PolicyQueries({
    governance: () => {
      const ws = repo.loadWorkspace();
      return { revision: ws.revision, records: ws.governance, definitionTypes: [...ws.definitions.types.values()] };
    },
    externalScopes: () => discovery.currentScopes(),
  });
  const definitions = new Definition.DefinitionQueries({
    definitions: () => {
      const ws = repo.loadWorkspace();
      return { revision: ws.revision, records: ws.definitions };
    },
    definitionHistory: (id) => repo.definitionHistory(id),
    descendants: async (key) => Governance.descendantsOf(Governance.scopeSnapshot(await allScopes()), key),
  });
  return {
    repo,
    changeSets: new ChangeManagement.ChangeSetService(deps),
    policies,
    definitions,
    discovery,
    repositories,
    close: () => repo.close(),
  };
}

export { scopeKey };
