// Before/after comparison of effective policies: does a change of policies, bindings, scopes or definition types
// make anything less strict? Evaluated over every scope that exists before the change and every equivalence class
// of subjects: a value of a dimension that no rule's selector mentions behaves like every other unmentioned value,
// so one representative of the unmentioned values is enough. Within that universe the comparison is exhaustive.
import {
  IMPACTS,
  OPERATIONS,
  TARGET_KINDS,
  type Impact,
  type Operation,
  type Relaxation,
  type Subject,
  type TargetKind,
} from '@governance/contracts';
import { relaxedAspects } from './effect-lattice.js';
import { resolve, type PolicyState } from './resolver.js';
import type { ScopeSnapshot } from './scope.js';

const TYPED_TARGETS: readonly TargetKind[] = ['definition', 'model'];

function representatives<T extends string>(all: readonly T[], mentioned: ReadonlySet<string>): T[] {
  const reps = all.filter((v) => mentioned.has(v));
  const other = all.find((v) => !mentioned.has(v));
  if (other !== undefined) reps.push(other);
  return reps;
}

function mentioned(states: readonly PolicyState[]) {
  const ops = new Set<string>(), impacts = new Set<string>(), types = new Set<string>();
  for (const s of states)
    for (const p of s.policies.values())
      for (const r of p.rules) {
        r.selector.operations?.forEach((o) => ops.add(o));
        r.selector.impacts?.forEach((i) => impacts.add(i));
        r.selector.definitionTypes?.forEach((t) => types.add(t));
      }
  return { ops, impacts, types };
}

export function subjectUniverse(states: readonly PolicyState[], scopes: ScopeSnapshot, definitionTypes: readonly string[]): Subject[] {
  const m = mentioned(states);
  const ops = representatives<Operation>(OPERATIONS, m.ops);
  const impacts = representatives<Impact>(IMPACTS, m.impacts);
  const typeReps: (string | undefined)[] = [undefined, ...[...m.types].sort()];
  const unmentionedType = [...definitionTypes].sort().find((t) => !m.types.has(t));
  if (unmentionedType) typeReps.push(unmentionedType);
  const subjects: Subject[] = [];
  for (const node of [...scopes.nodes.values()].sort((a, b) => (a.ref.externalId < b.ref.externalId ? -1 : 1)))
    for (const target of TARGET_KINDS)
      for (const operation of ops)
        for (const impact of impacts)
          for (const definitionType of TYPED_TARGETS.includes(target) ? typeReps : [undefined])
            subjects.push({ scope: node.ref, target, operation, impact, ...(definitionType ? { definitionType } : {}) });
  return subjects;
}

export interface PolicyWorld {
  readonly state: PolicyState;
  readonly scopes: ScopeSnapshot;
  readonly definitionTypes: readonly string[];
}

/** Every subject whose effective policy is less strict after the change, with the aspects that relaxed. */
export function findRelaxations(before: PolicyWorld, after: PolicyWorld, limit = 200): Relaxation[] {
  const universe = subjectUniverse([before.state, after.state], before.scopes, [...new Set([...before.definitionTypes, ...after.definitionTypes])]);
  const out: Relaxation[] = [];
  for (const subject of universe) {
    const b = resolve(before.state, before.scopes, subject);
    const a = resolve(after.state, after.scopes, subject);
    const aspects = relaxedAspects(b, a);
    if (aspects.length) {
      out.push({ subject, before: b, after: a, aspects });
      if (out.length >= limit) break;
    }
  }
  return out;
}
