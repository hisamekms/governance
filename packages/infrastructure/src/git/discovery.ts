// Trusted change discovery and publication observation over Git repositories, with the DomainTrail model read at
// each commit. The proposer names only commits; which files and model elements changed, in which scopes, is found
// here. Rename detection of model elements is not attempted: a renamed aggregate is a deletion and a creation, and
// the policies bound to the old scope must be carried over explicitly (scope.migrate) or the evaluation is blocked.
import { posix } from 'node:path';
import type { AssessedChange, ExternalCandidate, Observation, ScopeNode, ScopeRef } from '@governance/contracts';
import { scopeKey } from '@governance/contracts';
import type { ChangeManagement } from '@governance/core';
import { GitRepository, globToRegExp, type FileChange } from './git.js';
import { DomainTrailModelReader, type ModelFacet, type ModelSnapshot } from '../domaintrail/model-reader.js';

export interface RepositoryConfig {
  readonly id: string;
  readonly path: string;
  /** The ref that publication moves, e.g. refs/heads/main. */
  readonly ref: string;
  /** Directory of the DomainTrail workspace inside the repository (where domaintrail.jsonc is), or null. */
  readonly modelRoot: string | null;
  /** Parent scope of the model's bounded contexts and default scope of unmatched files. */
  readonly scopeMount: ScopeRef;
  /** First match wins. */
  readonly pathRules: readonly { pattern: string; scope: ScopeRef }[];
  readonly testPatterns: readonly string[];
  /**
   * How file changes are classified, set by an administrator out of band (never by the repository's content):
   * first match on path and operation wins; a file no rule matches is `unknown`. Model files are assessed through
   * the model and are not classified here. Absent in configurations stored before impact rules existed.
   */
  readonly impactRules?: readonly ImpactRule[];
}

export interface ImpactRule {
  readonly pattern: string;
  /** Operations the rule covers; all of them when absent. */
  readonly operations?: readonly AssessedChange['operation'][];
  readonly impact: AssessedChange['impact'];
}

const MODEL_FILE = /(\.dt|\.dtes|domaintrail\.jsonc?)$/;

export class GitChangeDiscovery implements ChangeManagement.ChangeDiscovery, ChangeManagement.PublicationObserver {
  private readonly cache = new Map<string, Promise<ModelSnapshot>>();
  private readonly reader = new DomainTrailModelReader();

  constructor(private readonly repos: readonly RepositoryConfig[]) {}

  private repo(id: string) {
    const config = this.repos.find((r) => r.id === id);
    return config ? { config, git: new GitRepository(config.path, config.ref) } : undefined;
  }

  /** The model at a commit; cached because a commit never changes. */
  modelAt(config: RepositoryConfig, git: GitRepository, sha: string): Promise<ModelSnapshot> {
    const key = `${config.id}@${sha}`;
    let p = this.cache.get(key);
    if (!p) {
      p = (async () => {
        const tree = await git.extract(sha);
        try {
          return await this.reader.snapshot(posix.join(tree.dir, config.modelRoot ?? '.'));
        } finally {
          await tree.dispose();
        }
      })();
      p.catch(() => this.cache.delete(key));
      this.cache.set(key, p);
    }
    return p;
  }

  async checkModel(repositoryId: string, sha: string): Promise<{ passed: boolean; detail: string }> {
    const r = this.repo(repositoryId);
    if (!r || !r.config.modelRoot) return { passed: false, detail: `repository ${repositoryId} has no DomainTrail model` };
    const tree = await r.git.extract(sha);
    try {
      return await this.reader.check(posix.join(tree.dir, r.config.modelRoot));
    } finally {
      await tree.dispose();
    }
  }

  scopesOf(config: RepositoryConfig, model: ModelSnapshot): ScopeNode[] {
    const nodes: ScopeNode[] = [];
    for (const c of model.contexts) nodes.push({ ref: { provider: 'dt', namespace: 'context', externalId: c.name }, parent: config.scopeMount, label: c.label ?? c.name });
    for (const a of model.aggregates)
      nodes.push({ ref: { provider: 'dt', namespace: 'aggregate', externalId: a.id }, parent: { provider: 'dt', namespace: 'context', externalId: a.context }, label: a.label ?? a.id });
    return nodes;
  }

  async currentScopes(): Promise<ScopeNode[]> {
    const out: ScopeNode[] = [];
    for (const config of this.repos) {
      if (!config.modelRoot) continue;
      const git = new GitRepository(config.path, config.ref);
      const head = await git.head();
      if (head) out.push(...this.scopesOf(config, await this.modelAt(config, git, head)));
    }
    return dedupe(out);
  }

  /**
   * Proves publication from the repository itself. Content is accepted as published only when the watched ref's
   * first-parent history since the base holds exactly the reviewed content: the candidate itself (fast-forward),
   * a merge of the candidate whose tree is the clean merge result (no unreviewed edits in the merge), or a commit
   * whose tree equals the candidate's (squash or rebase onto an unchanged base). Anything else is not proven.
   * A clean merge onto a moved base is reported with the merge commit as `combined`: the merge result was never
   * verified, so the change set's checks must pass there before it commits.
   */
  async observe(targets: readonly { target: string; expected: string; base: string | null }[]): Promise<Observation[]> {
    return Promise.all(targets.map(async ({ target, expected, base }): Promise<Observation> => {
      const git = this.repo(target)?.git;
      const head = (await git?.head()) ?? null;
      const found = (via: Observation['via'], combined: string | null = null): Observation => ({ target, observed: expected, head, via, combined });
      const notFound: Observation = { target, observed: head, head, via: null, combined: null };
      if (!git || !head) return notFound;
      if (head === expected) return found('exact');
      if (!base || !(await git.hasCommit(expected)) || !(await git.isAncestor(base, head))) return notFound;
      const path = await git.firstParentPath(base, head);
      if (path.some((c) => c.sha === expected)) return found('exact');
      const expectedTree = await git.tree(expected);
      for (const c of path) {
        const [first, ...merged] = c.parents;
        if (first && merged.includes(expected) && merged.length === 1) {
          const clean = await git.mergeTree(first, expected);
          const tree = await git.tree(c.sha);
          if (clean && clean === tree) return found('merge', tree === expectedTree ? null : c.sha);
        }
      }
      for (const c of path) if ((await git.tree(c.sha)) === expectedTree) return found('tree');
      return notFound;
    }));
  }

  async assess(candidates: readonly ExternalCandidate[]) {
    const changes: AssessedChange[] = [];
    const problems: string[] = [];
    const targets: { target: string; expected: string }[] = [];
    const before: ScopeNode[] = [], after: ScopeNode[] = [];
    const covered = new Set<string>();
    for (const c of candidates) {
      const r = this.repo(c.repository);
      if (!r) {
        problems.push(`unknown repository ${c.repository}`);
        continue;
      }
      covered.add(c.repository);
      const { config, git } = r;
      if (!(await git.hasCommit(c.base))) problems.push(`${c.repository}: base ${c.base} not found`);
      if (!(await git.hasCommit(c.candidate))) {
        problems.push(`${c.repository}: candidate ${c.candidate} not found`);
        continue;
      }
      const head = await git.head();
      if (head !== c.base) problems.push(`${c.repository}: base ${c.base} is not the current head ${head ?? '(none)'} of ${config.ref}`);
      if (!(await git.isAncestor(c.base, c.candidate))) problems.push(`${c.repository}: candidate does not descend from base`);
      targets.push({ target: c.repository, expected: c.candidate });

      const files = await git.diff(c.base, c.candidate);
      changes.push(...this.fileChanges(config, files));

      if (config.modelRoot) {
        const touched = files.some((f) => MODEL_FILE.test(f.path) || (f.oldPath !== undefined && MODEL_FILE.test(f.oldPath)));
        let baseModel: ModelSnapshot | undefined;
        try {
          baseModel = await this.modelAt(config, git, c.base);
          before.push(...this.scopesOf(config, baseModel));
        } catch (e) {
          problems.push(`${c.repository}: the model at base cannot be read: ${(e as Error).message}`);
        }
        try {
          const candidateModel = touched || !baseModel ? await this.modelAt(config, git, c.candidate) : baseModel;
          after.push(...this.scopesOf(config, candidateModel));
          if (baseModel && touched) changes.push(...modelChanges(baseModel, candidateModel, c.repository));
        } catch (e) {
          problems.push(`${c.repository}: the model at the candidate cannot be read: ${(e as Error).message}`);
        }
      }
    }
    // Repositories not in this change set keep their current model scopes on both sides.
    for (const config of this.repos)
      if (config.modelRoot && !covered.has(config.id)) {
        const git = new GitRepository(config.path, config.ref);
        const head = await git.head();
        if (head) {
          const scopes = this.scopesOf(config, await this.modelAt(config, git, head));
          before.push(...scopes);
          after.push(...scopes);
        }
      }
    return { changes, problems, scopesBefore: dedupe(before), scopesAfter: dedupe(after), targets };
  }

  private fileChanges(config: RepositoryConfig, files: readonly FileChange[]): AssessedChange[] {
    const rules = config.pathRules.map((r) => ({ re: globToRegExp(r.pattern), scope: r.scope }));
    const tests = config.testPatterns.map(globToRegExp);
    const impacts = (config.impactRules ?? []).map((r) => ({ ...r, re: globToRegExp(r.pattern) }));
    const out: AssessedChange[] = [];
    for (const f of files) {
      if (MODEL_FILE.test(f.path) && f.status !== 'R') continue; // assessed through the model itself
      const scope = rules.find((r) => r.re.test(f.path))?.scope ?? config.scopeMount;
      const operation = f.status === 'A' ? 'create' : f.status === 'D' ? 'delete' : f.status === 'R' ? (posix.dirname(f.path) === posix.dirname(f.oldPath!) ? 'rename' : 'move') : 'update';
      out.push({
        ref: `${config.id}:${f.path}`,
        target: tests.some((t) => t.test(f.path)) ? 'test' : 'implementation',
        operation,
        impact: impacts.find((r) => r.re.test(f.path) && (!r.operations || r.operations.includes(operation)))?.impact ?? 'unknown',
        scope,
        source: 'git',
        detail: f.status === 'R' ? `${f.oldPath} → ${f.path}` : `${f.status} ${f.path}`,
      });
    }
    return out;
  }
}

function dedupe(nodes: readonly ScopeNode[]): ScopeNode[] {
  const m = new Map<string, ScopeNode>();
  for (const n of nodes) m.set(scopeKey(n.ref), n);
  return [...m.values()];
}

/**
 * Pairs what disappeared with what appeared when exactly one candidate on each side has the same shape (meaning with
 * its own names replaced): a context renamed, or an aggregate renamed within or moved between contexts. Ambiguous or
 * changed ones stay delete + create. A detected rename is still a change to review; it only names the successor.
 */
function uniquePairs<T>(removed: readonly T[], added: readonly T[], key: (x: T) => string): [T, T][] {
  const count = (xs: readonly T[]) => xs.reduce((m, x) => m.set(key(x), (m.get(key(x)) ?? 0) + 1), new Map<string, number>());
  const r = count(removed), a = count(added);
  return removed.filter((x) => r.get(key(x)) === 1 && a.get(key(x)) === 1).map((x) => [x, added.find((y) => key(y) === key(x))!]);
}

/** Model element changes between two snapshots, each in the scope it belongs to (the old scope for deletions). */
export function modelChanges(before: ModelSnapshot, after: ModelSnapshot, repository: string): AssessedChange[] {
  const out: AssessedChange[] = [];
  const dt = (namespace: 'context' | 'aggregate', externalId: string) => ({ provider: 'dt', namespace, externalId });

  // Contexts renamed as a whole.
  const ctxNames = (s: ModelSnapshot) => new Set(s.contexts.map((c) => c.name));
  const ctxBefore = ctxNames(before), ctxAfter = ctxNames(after);
  const ctxShape = (s: ModelSnapshot) => (name: string) => s.contextShapes?.get(name) ?? `unknown:${name}`;
  const contextRenames = new Map(
    uniquePairs(
      [...ctxBefore].filter((c) => !ctxAfter.has(c)).map((c) => ({ c, shape: ctxShape(before)(c) })),
      [...ctxAfter].filter((c) => !ctxBefore.has(c)).map((c) => ({ c, shape: ctxShape(after)(c) })),
      (x) => x.shape,
    ).map(([x, y]) => [x.c, y.c]),
  );
  for (const [from, to] of contextRenames)
    out.push({ ref: `${repository}:dt:${from}`, target: 'model', operation: 'rename', impact: 'unknown', scope: dt('context', from), successor: dt('context', to), source: 'domaintrail', detail: `context ${from} renamed to ${to}` });

  // Aggregates renamed or moved (including those carried along by a renamed context).
  const aggBefore = new Map(before.aggregates.map((x) => [x.id, x]));
  const aggAfter = new Map(after.aggregates.map((x) => [x.id, x]));
  const aggregateMoves = new Map(
    uniquePairs(
      [...aggBefore.values()].filter((x) => !aggAfter.has(x.id)),
      [...aggAfter.values()].filter((x) => !aggBefore.has(x.id)),
      (x) => x.shape,
    ).map(([x, y]) => [x.id, y]),
  );
  for (const [from, to] of aggregateMoves) {
    const old = aggBefore.get(from)!;
    const operation = old.context === to.context || contextRenames.get(old.context) === to.context ? 'rename' : 'move';
    out.push({ ref: `${repository}:dt:${from}`, target: 'model', operation, impact: 'unknown', scope: dt('aggregate', from), successor: dt('aggregate', to.id), source: 'domaintrail', detail: `aggregate ${from} ${operation === 'rename' ? 'renamed' : 'moved'} to ${to.id}` });
  }

  // Facets, with the ids of renamed things mapped to their successors before comparing.
  const successorOf = (f: ModelFacet): string => {
    const [agg, part] = f.id.split('#');
    if (part !== undefined) return aggregateMoves.has(agg!) ? `${aggregateMoves.get(agg!)!.id}#${part}` : f.id;
    const ctx = f.scope.externalId;
    return contextRenames.has(ctx) ? `${contextRenames.get(ctx)}${f.id.slice(ctx.length)}` : f.id;
  };
  const b = new Map(before.facets.map((f) => [successorOf(f), f]));
  const a = new Map(after.facets.map((f) => [f.id, f]));
  const push = (f: ModelFacet, operation: AssessedChange['operation'], impact: AssessedChange['impact'], detail: string) =>
    out.push({ ref: `${repository}:dt:${f.id}`, target: 'model', operation, impact, scope: { provider: 'dt', ...f.scope }, definitionType: f.definitionType, source: 'domaintrail', detail });
  for (const [id, f] of a) {
    const old = b.get(id);
    if (!old) push(f, 'create', 'compatible', `added ${f.label}`);
    else if (old.id !== f.id) {
      // Carried over by a rename: only a change beyond the names is a change of the element itself.
      if (old.shapeDigest !== f.shapeDigest) push(f, 'update', 'unknown', `changed ${f.label} (and renamed from ${old.id})`);
    } else if (old.digest !== f.digest) push(f, 'update', old.editorialDigest === f.editorialDigest ? 'editorial' : 'unknown', `changed ${f.label}`);
  }
  for (const [id, f] of b) if (!a.has(id)) push(f, 'delete', 'breaking', `removed ${f.label}`);
  return out.sort((x, y) => x.ref.localeCompare(y.ref));
}
