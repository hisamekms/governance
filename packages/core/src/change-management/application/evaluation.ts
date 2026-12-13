// Evaluation of a change set: the coordination of the three bounded contexts. The candidate state is computed from
// Governance's own records (for internal items) and from trusted providers (for external candidates); nothing the
// proposer declares about impact, scope or verification is used.
import {
  META_TARGETS,
  parseScopeKey,
  scopeKey,
  type AssessedChange,
  type ChangeItem,
  type EffectivePolicy,
  type Evaluation,
  type ExternalCandidate,
  type ScopeNode,
  type Subject,
} from '@governance/contracts';
import { applyDefinitionOp, definitionIntegrity, type DefinitionRecords, type SchemaValidator } from '../../definition/index.js';
import {
  ROOT_SCOPE,
  applyGovernanceOp,
  bindingProblems,
  findRelaxations,
  hierarchyProblems,
  joinEffectivePolicies,
  resolve,
  scopeSnapshot,
  type GovernanceRecords,
  type PolicyState,
  type ScopeSnapshot,
} from '../../governance/index.js';
import { canonicalJson } from '../../shared/canonical-json.js';
import { deriveObligations, type AssessedWithPolicy } from '../domain/obligations.js';
import type { ApplicationDeps, WorkspaceState } from './ports.js';

export interface CandidateState {
  readonly governance: GovernanceRecords;
  readonly definitions: DefinitionRecords;
  readonly problems: string[];
  readonly changes: AssessedChange[];
}

const isDefinitionOp = (i: ChangeItem): i is Extract<ChangeItem, { op: 'definition.put' | 'definition.retire' | 'definition_type.put' | 'schema.register' }> =>
  i.op === 'definition.put' || i.op === 'definition.retire' || i.op === 'definition_type.put' || i.op === 'schema.register';

const TARGET_OF: Record<ChangeItem['op'], AssessedChange['target']> = {
  'definition.put': 'definition',
  'definition.retire': 'definition',
  'policy.put': 'policy',
  'policy.retire': 'policy',
  'binding.put': 'binding',
  'binding.remove': 'binding',
  'scope.put': 'scope',
  'scope.remove': 'scope',
  'scope.migrate': 'scope',
  'definition_type.put': 'definition_type',
  'schema.register': 'schema',
};

/** Apply the internal items in order to the current records. Pure: the result is a candidate, nothing is written. */
export function applyItems(ws: WorkspaceState, items: readonly ChangeItem[], validator: SchemaValidator): CandidateState {
  let governance = ws.governance;
  let definitions = ws.definitions;
  const problems: string[] = [];
  const changes: AssessedChange[] = [];
  items.forEach((item, index) => {
    const ref = `item[${index}] ${item.op}`;
    if (isDefinitionOp(item)) {
      const r = applyDefinitionOp(definitions, item, validator);
      definitions = r.state;
      problems.push(...r.problems.map((p) => `${ref}: ${p}`));
      const scope =
        item.op === 'definition.put' ? item.definition.scope
          : item.op === 'definition.retire' ? (ws.definitions.definitions.get(item.id)?.scope ?? ROOT_SCOPE)
            : ROOT_SCOPE;
      const definitionType =
        item.op === 'definition.put' ? item.definition.type
          : item.op === 'definition.retire' ? ws.definitions.definitions.get(item.id)?.type
            : undefined;
      for (const e of r.effects)
        changes.push({ ref, target: TARGET_OF[item.op], operation: e.operation, impact: e.impact, scope, ...(definitionType ? { definitionType } : {}), source: 'governance', detail: e.detail });
    } else {
      const r = applyGovernanceOp(governance, item);
      governance = r.state;
      problems.push(...r.problems.map((p) => `${ref}: ${p}`));
      for (const e of r.effects)
        for (const scope of dedupeScopes(e.scopes))
          changes.push({ ref, target: TARGET_OF[item.op], operation: e.operation, impact: e.impact, scope, source: 'governance', detail: e.detail });
      if (r.definitionMoves.length) {
        const moved = new Map(definitions.definitions);
        for (const m of r.definitionMoves)
          for (const d of definitions.definitions.values())
            if (d.state === 'active' && scopeKey(d.scope) === scopeKey(m.from)) moved.set(d.id, { ...d, scope: m.to, revision: d.revision + 1 });
        definitions = { ...definitions, definitions: moved };
      }
    }
  });
  return { governance, definitions, problems, changes };
}

function dedupeScopes<T extends { provider: string; namespace: string; externalId: string }>(xs: readonly T[]): T[] {
  const seen = new Set<string>();
  return xs.filter((x) => (seen.has(scopeKey(x)) ? false : (seen.add(scopeKey(x)), true)));
}

const policyState = (g: GovernanceRecords): PolicyState => ({ policies: g.policies, bindings: g.bindings });
const snapshotOf = (g: GovernanceRecords, external: readonly ScopeNode[]): { nodes: ScopeNode[]; snapshot: ScopeSnapshot } => {
  const nodes = [...g.scopes.values(), ...external].sort((a, b) => scopeKey(a.ref).localeCompare(scopeKey(b.ref)));
  return { nodes, snapshot: scopeSnapshot(nodes) };
};

/** The effective policy of a change: the join of the policy before and after, over each world the scope exists in. */
function effectiveFor(change: AssessedChange, before: { state: PolicyState; scopes: ScopeSnapshot }, after: { state: PolicyState; scopes: ScopeSnapshot }): EffectivePolicy {
  const subject: Subject = {
    scope: change.scope,
    target: change.target,
    operation: change.operation,
    impact: change.impact,
    ...(change.definitionType ? { definitionType: change.definitionType } : {}),
  };
  const key = scopeKey(change.scope);
  const resolutions = [before, after].filter((w) => w.scopes.nodes.has(key)).map((w) => resolve(w.state, w.scopes, subject));
  // A detected rename or move: the policies of where it continues apply as well (it must satisfy both).
  if (change.successor) resolutions.push(resolve(after.state, after.scopes, { ...subject, scope: change.successor }));
  if (!resolutions.length) return resolve(after.state, after.scopes, subject); // reports the unknown scope (fail closed)
  return resolutions.reduce(joinEffectivePolicies);
}

export interface EvaluationResult extends Evaluation {
  readonly scopes: { readonly before: ScopeNode[]; readonly after: ScopeNode[] };
}

export async function evaluate(
  deps: Pick<ApplicationDeps, 'validator' | 'discovery' | 'hasher' | 'clock'>,
  ws: WorkspaceState,
  input: { readonly contentDigest: string; readonly items: readonly ChangeItem[]; readonly external: readonly ExternalCandidate[] },
): Promise<EvaluationResult> {
  const blockers: string[] = [];
  const candidate = applyItems(ws, input.items, deps.validator);
  blockers.push(...candidate.problems);

  const external = input.external.length
    ? await deps.discovery.assess(input.external)
    : await deps.discovery.currentScopes().then((s) => ({ changes: [] as AssessedChange[], problems: [] as string[], scopesBefore: s, scopesAfter: s, targets: [] as { target: string; expected: string }[] }));
  blockers.push(...external.problems);

  const before = snapshotOf(ws.governance, external.scopesBefore);
  const after = snapshotOf(candidate.governance, external.scopesAfter);
  const beforeWorld = { state: policyState(ws.governance), scopes: before.snapshot };
  const afterWorld = { state: policyState(candidate.governance), scopes: after.snapshot };

  // Integrity of the candidate state as a whole (fail closed on anything unresolved).
  blockers.push(...hierarchyProblems(after.snapshot).map((p) => `candidate scopes: ${p}`));
  if (!after.snapshot.nodes.has(scopeKey(ROOT_SCOPE))) blockers.push('candidate scopes: the root scope is missing');
  blockers.push(...bindingProblems(afterWorld.state, after.snapshot).map((p) => `candidate policies: ${p}`));
  blockers.push(...definitionIntegrity(candidate.definitions, (k) => after.snapshot.nodes.has(k), deps.validator).map((p) => `candidate definitions: ${p}`));

  const changes = [...candidate.changes, ...external.changes];
  // Point a blocker about a vanished scope at its detected successor; the migration itself stays explicit.
  const successors = new Map(changes.filter((c) => c.successor).map((c) => [scopeKey(c.scope), c.successor!]));
  for (const [i, b] of blockers.entries())
    for (const [from, to] of successors)
      if (b.includes(`unknown scope ${from}`))
        blockers[i] = `${b} (it continues as ${scopeKey(to)}: add ${JSON.stringify({ op: 'scope.migrate', from: parseScopeKey(from), to: [to] })} to this change set)`;
  if (!changes.length && !blockers.length) blockers.push('the change set changes nothing');
  const assessed: AssessedWithPolicy[] = changes.map((change) => ({ change, effective: effectiveFor(change, beforeWorld, afterWorld) }));

  // Definition-specific consequences of the effective policy: existence and representation.
  for (const { change, effective } of assessed) {
    if (change.target !== 'definition' || !change.definitionType) continue;
    const type = candidate.definitions.types.get(change.definitionType);
    if (change.operation !== 'delete') {
      if (effective.existence === 'prohibited') blockers.push(`${change.ref}: ${change.definitionType} is prohibited in ${scopeKey(change.scope)}`);
      if (type && effective.representations && !effective.representations.includes(type.representation))
        blockers.push(`${change.ref}: ${type.representation} is not an allowed representation of ${change.definitionType} here`);
    } else if (effective.existence === 'required') {
      const remaining = [...candidate.definitions.definitions.values()].filter(
        (d) => d.state === 'active' && d.type === change.definitionType && scopeKey(d.scope) === scopeKey(change.scope),
      );
      if (!remaining.length) blockers.push(`${change.ref}: removes the last ${change.definitionType} required in ${scopeKey(change.scope)}`);
    }
  }

  const relaxations = findRelaxations(
    { state: beforeWorld.state, scopes: before.snapshot, definitionTypes: [...ws.definitions.types.keys()] },
    { state: afterWorld.state, scopes: after.snapshot, definitionTypes: [...candidate.definitions.types.keys()] },
  );
  const derived = deriveObligations(assessed, relaxations);
  blockers.push(...derived.blockers);
  const uniqueBlockers = [...new Set(blockers)];
  const schemaVersions = [...candidate.definitions.types.values()].map((t) => `${t.id}:${t.schema ? `${t.schema.id}@${t.schema.version}` : t.representation}`).sort();

  const fingerprint = deps.hasher.sha256(
    canonicalJson({
      contentDigest: input.contentDigest,
      items: input.items,
      external: input.external,
      governanceRevision: ws.revision,
      schemaVersions,
      changes,
      obligations: derived.obligations.map(({ satisfied: _s, ...o }) => o),
      blockers: uniqueBlockers,
      targets: external.targets,
      scopes: { before: before.nodes, after: after.nodes },
      metaChange: changes.some((c) => META_TARGETS.includes(c.target)),
    }),
  );
  return {
    fingerprint,
    governanceRevision: ws.revision,
    evaluatedAt: deps.clock.now(),
    changes: assessed.map(({ change, effective }) => ({ change, effective })),
    obligations: derived.obligations,
    blockers: uniqueBlockers,
    relaxations,
    targets: external.targets,
    scopes: { before: before.nodes, after: after.nodes },
  };
}
