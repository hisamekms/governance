// Bootstrap of an empty workspace: the one change that cannot go through a change set, because before it there is
// no policy to evaluate one against. It runs out of band (the admin CLI, with direct access to the database), never
// through the API an agent can reach, and it only ever succeeds on an empty workspace.
import type { PolicyBinding } from '@governance/contracts';
import { scopeKey } from '@governance/contracts';
import { STANDARD_DEFINITION_TYPES, STANDARD_SCHEMAS, schemaKey } from '../../definition/index.js';
import { ROOT_SCOPE, STANDARD_POLICIES } from '../../governance/index.js';
import { GovernanceError } from '../../shared/result.js';
import type { GovernanceRepository, WorkspaceState } from './ports.js';

export interface BootstrapOptions {
  /** Standard policies to activate at the root; the rest are offered for adoption through change sets. */
  readonly policies?: readonly string[];
  readonly actor: string;
}

export const DEFAULT_BOOTSTRAP_POLICIES = ['baseline', 'policy-protection'] as const;

export function bootstrapState(options: BootstrapOptions): Omit<WorkspaceState, 'revision'> {
  const chosen = options.policies ?? DEFAULT_BOOTSTRAP_POLICIES;
  const unknown = chosen.filter((id) => !STANDARD_POLICIES.some((p) => p.id === id));
  if (unknown.length) throw new GovernanceError('invalid', `unknown standard policies: ${unknown.join(', ')}`);
  const policies = new Map(STANDARD_POLICIES.filter((p) => chosen.includes(p.id)).map((p) => [p.id, { ...p, revision: 1, status: 'active' as const }]));
  const bindings = new Map<string, PolicyBinding>(
    [...policies.keys()].map((id) => [`root-${id}`, { id: `root-${id}`, policyId: id, target: ROOT_SCOPE, includeDescendants: true, revision: 1 }]),
  );
  return {
    governance: { policies, bindings, scopes: new Map([[scopeKey(ROOT_SCOPE), { ref: ROOT_SCOPE, parent: null, label: 'Workspace' }]]) },
    definitions: {
      types: new Map(STANDARD_DEFINITION_TYPES.map((t) => [t.id, { ...t, revision: 1 }])),
      schemas: new Map(STANDARD_SCHEMAS.map((s) => [schemaKey(s.id, s.version), s])),
      definitions: new Map(),
    },
  };
}

export function bootstrap(repo: GovernanceRepository, options: BootstrapOptions): number {
  const state = bootstrapState(options);
  return repo.initializeWorkspace(state, { actor: options.actor, action: 'bootstrap', changeSetId: null, detail: { policies: [...state.governance.policies.keys()] } });
}
