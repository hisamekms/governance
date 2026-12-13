// Reads a DomainTrail model with the `dt` CLI pinned in Governance's own dependencies (never a binary or script
// from the repository being read). Only documented, machine-readable outputs are used: `dt show --format json`
// (the Typed Model of the overview and of each aggregate) and `dt check --json`.
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';

const require = createRequire(import.meta.url);

export function dtEntry(): string {
  const pkg = require.resolve('domaintrail/package.json');
  return join(dirname(pkg), 'dist', 'dt.js');
}

export interface DtRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export function runDt(cwd: string, args: readonly string[], timeoutMs = 120_000): Promise<DtRun> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', dtEntry(), ...args],
      { cwd, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, env: { PATH: process.env.PATH ?? '', HOME: cwd, NO_COLOR: '1' } },
      (error, stdout, stderr) => {
        const code = error ? (typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : 1) : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });
}

/** One piece of the model whose change is assessed separately. */
export interface ModelFacet {
  /** Stable id, e.g. `Billing.Invoice#structure` or `Billing.InvoicePaid`. */
  readonly id: string;
  readonly definitionType: 'business.structure' | 'business.behavior' | 'business.invariant' | 'business.contract';
  /** The scope it belongs to: an aggregate, or the context for context-level elements. */
  readonly scope: { namespace: 'context' | 'aggregate'; externalId: string };
  /** Digest of its content; `editorialDigest` ignores labels, descriptions, comments, layout and locations. */
  readonly digest: string;
  readonly editorialDigest: string;
  /** `editorialDigest` with the owning aggregate's and context's names replaced, to compare across a rename. */
  readonly shapeDigest: string;
  readonly label: string;
}

export interface ModelSnapshot {
  readonly contexts: readonly { name: string; label?: string }[];
  /**
   * `shape` digests an aggregate's meaning with its own name and its context's name replaced by placeholders, so an
   * aggregate renamed or moved without other changes keeps its shape (used to detect renames, never to skip review).
   */
  readonly aggregates: readonly { id: string; context: string; label?: string; shape: string }[];
  /** `shape` of a context: its aggregates' and context-level elements' meaning without the context's own name. */
  readonly contextShapes?: ReadonlyMap<string, string>;
  readonly facets: readonly ModelFacet[];
}

interface OverviewElement {
  id: string;
  kind: string;
  name: string;
  label?: string;
  location?: { file: string; line: number; endLine: number };
}

const sha = (x: unknown) => createHash('sha256').update(typeof x === 'string' ? x : JSON.stringify(x)).digest('hex');
const EDITORIAL_KEYS = new Set(['label', 'labelSource', 'doc', 'docs', 'description', 'location', 'usedBy', 'ts', 'tsOmittedReason']);

/** Remove what does not change meaning: labels, descriptions and locations. */
function semantic(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(semantic);
  if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).filter(([k]) => !EDITORIAL_KEYS.has(k)).map(([k, v]) => [k, semantic(v)]));
  return x;
}

/** Source text of a declaration without comments and with whitespace collapsed. */
function stripText(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '').replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/\s+/g, ' ').trim();
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Replace a qualified aggregate name, the aggregate name and the context name by placeholders (whole words only). */
function anonymize(text: string, context: string, aggregate: string): string {
  return text
    .replace(new RegExp(`\\b${escape(context)}\\.${escape(aggregate)}\\b`, 'g'), '\u0000AGG')
    .replace(new RegExp(`\\b${escape(aggregate)}\\b`, 'g'), '\u0000AGG')
    .replace(new RegExp(`\\b${escape(context)}\\b`, 'g'), '\u0000CTX');
}

const CONTEXT_LEVEL_TYPE: Record<string, ModelFacet['definitionType']> = {
  event: 'business.contract',
  error: 'business.contract',
  policy: 'business.behavior',
  verified: 'business.invariant',
  function: 'business.invariant',
};

export class DomainTrailModelReader {
  /** Snapshot of the model in a directory (an extracted commit). Throws when the model cannot be read. */
  async snapshot(dir: string): Promise<ModelSnapshot> {
    const overview = await runDt(dir, ['show', '--format', 'json']);
    if (overview.code !== 0 && !overview.stdout.trim().startsWith('{')) throw new Error(`dt show failed: ${overview.stderr.trim().split('\n').slice(-3).join(' ')}`);
    const doc = JSON.parse(overview.stdout) as { contexts?: { name: string; label?: string; elements: OverviewElement[] }[]; modelErrors?: number };
    if (doc.modelErrors) throw new Error(`the model has ${doc.modelErrors} error(s) (dt check)`);
    const contexts = (doc.contexts ?? []).map((c) => ({ name: c.name, ...(c.label ? { label: c.label } : {}) }));
    const aggregates: ModelSnapshot['aggregates'][number][] = [];
    const facets: ModelFacet[] = [];
    const files = new Map<string, string[]>();
    const sourceOf = async (loc: OverviewElement['location']) => {
      if (!loc) return '';
      if (!files.has(loc.file)) files.set(loc.file, (await readFile(join(dir, loc.file), 'utf8')).split('\n'));
      return files.get(loc.file)!.slice(loc.line - 1, loc.endLine).join('\n');
    };
    for (const c of doc.contexts ?? []) {
      for (const e of c.elements) {
        if (e.kind === 'aggregate') {
          const shown = await runDt(dir, ['show', e.id, '--format', 'json']);
          const el = (JSON.parse(shown.stdout) as { element: Record<string, unknown> }).element;
          aggregates.push({ id: e.id, context: c.name, ...(e.label ? { label: e.label } : {}), shape: sha(anonymize(JSON.stringify(semantic(el)), c.name, e.name)) });
          const commands = (el.commands as Record<string, unknown>[] | undefined) ?? [];
          const parts: [ModelFacet['definitionType'], string, unknown][] = [
            ['business.structure', 'structure', { fields: el.fields, fieldSets: el.fieldSets, states: (el.states as Record<string, unknown>[] | undefined)?.map(({ invariants: _i, ...s }) => s), kinds: el.kinds, initials: el.initials }],
            ['business.behavior', 'behavior', commands.map(({ requires: _r, ...cmd }) => cmd)],
            ['business.invariant', 'invariants', { invariants: el.invariants, states: (el.states as Record<string, unknown>[] | undefined)?.map((s) => ({ name: s.name, invariants: s.invariants })), requires: commands.map((cmd) => ({ name: cmd.name, requires: cmd.requires })) }],
          ];
          for (const [definitionType, part, content] of parts)
            facets.push({
              id: `${e.id}#${part}`,
              definitionType,
              scope: { namespace: 'aggregate', externalId: e.id },
              digest: sha(content),
              editorialDigest: sha(semantic(content)),
              shapeDigest: sha(anonymize(JSON.stringify(semantic(content)), c.name, e.name)),
              label: `${e.label ?? e.name} (${part})`,
            });
        } else {
          const text = await sourceOf(e.location);
          facets.push({
            id: e.id,
            definitionType: CONTEXT_LEVEL_TYPE[e.kind] ?? 'business.structure',
            scope: { namespace: 'context', externalId: c.name },
            digest: sha(text),
            editorialDigest: sha(stripText(text)),
            shapeDigest: sha(stripText(text)),
            label: `${e.kind} ${e.label ?? e.name}`,
          });
        }
      }
    }
    const contextShapes = new Map<string, string>();
    for (const c of contexts) {
      const own = facets.filter((f) => f.scope.namespace === 'context' && f.scope.externalId === c.name).map((f) => `${f.id.slice(c.name.length + 1)}:${f.editorialDigest}`);
      const aggs = aggregates.filter((a) => a.context === c.name).map((a) => `${a.id.slice(c.name.length + 1)}:${a.shape}`);
      contextShapes.set(c.name, sha([...own.sort(), ...aggs.sort()]));
    }
    return { contexts, aggregates, facets, contextShapes };
  }

  async check(dir: string): Promise<{ passed: boolean; detail: string }> {
    const r = await runDt(dir, ['check', '--json']);
    try {
      const doc = JSON.parse(r.stdout) as { summary?: { files: number; errors: number; warnings: number }; error?: string };
      if (doc.error) return { passed: false, detail: `dt check: ${doc.error}` };
      return { passed: r.code === 0, detail: `dt check exit ${r.code}: ${doc.summary?.files ?? 0} files, ${doc.summary?.errors ?? '?'} errors, ${doc.summary?.warnings ?? '?'} warnings` };
    } catch {
      return { passed: false, detail: `dt check exit ${r.code}: ${r.stderr.trim().slice(0, 500)}` };
    }
  }
}
