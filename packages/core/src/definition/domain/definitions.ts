// The Definition BC's state and the rules a change to it must satisfy. Pure functions over immutable maps.
import {
  scopeKey,
  type DefinitionInput,
  type DefinitionType,
  type SchemaRecord,
  type TypedDefinition,
} from '@governance/contracts';
import { schemaSafetyProblems } from './schema-safety.js';

export interface DefinitionRecords {
  readonly types: ReadonlyMap<string, DefinitionType & { readonly revision: number }>;
  /** Keyed by `id@version`. A registered version is immutable. */
  readonly schemas: ReadonlyMap<string, SchemaRecord>;
  readonly definitions: ReadonlyMap<string, TypedDefinition>;
}

export const schemaKey = (id: string, version: number) => `${id}@${version}`;

/** Structural validation is delegated: an adapter compiles the (already safety-checked) schema and checks a payload. */
export interface SchemaValidator {
  /** Problems compiling the schema itself (unknown keywords, invalid structure). */
  checkSchema(schema: Record<string, unknown>): string[];
  /** Problems of the payload against the schema (structural validation only). */
  validate(schema: Record<string, unknown>, payload: unknown): string[];
}

export type DefinitionOp =
  | { op: 'definition.put'; definition: DefinitionInput; expectedRevision: number | null }
  | { op: 'definition.retire'; id: string; expectedRevision: number }
  | { op: 'definition_type.put'; definitionType: DefinitionType; expectedRevision: number | null }
  | { op: 'schema.register'; schema: SchemaRecord };

export interface Applied<S> {
  readonly state: S;
  readonly problems: readonly string[];
  /** What the change does, as Governance itself observed it in its own store. */
  readonly effects: readonly { operation: 'create' | 'update' | 'delete'; impact: 'compatible' | 'equivalent' | 'breaking' | 'unknown'; detail: string }[];
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function applyDefinitionOp(s: DefinitionRecords, item: DefinitionOp, validator: SchemaValidator): Applied<DefinitionRecords> {
  const problems: string[] = [];
  switch (item.op) {
    case 'schema.register': {
      const key = schemaKey(item.schema.id, item.schema.version);
      const existing = s.schemas.get(key);
      if (existing) {
        if (!same(existing, item.schema)) problems.push(`schema ${key} is already registered; a registered version is immutable`);
        return { state: s, problems, effects: [] };
      }
      const prev = [...s.schemas.values()].filter((x) => x.id === item.schema.id).map((x) => x.version);
      const next = prev.length ? Math.max(...prev) + 1 : 1;
      if (item.schema.version !== next) problems.push(`schema ${item.schema.id} must be registered as version ${next}`);
      const safety = schemaSafetyProblems(item.schema.schema);
      problems.push(...safety.map((p) => `schema ${key}: ${p}`));
      if (!safety.length) problems.push(...validator.checkSchema(item.schema.schema).map((p) => `schema ${key}: ${p}`));
      const schemas = new Map(s.schemas).set(key, item.schema);
      return { state: { ...s, schemas }, problems, effects: [{ operation: 'create', impact: 'compatible', detail: `register schema ${key}` }] };
    }
    case 'definition_type.put': {
      const t = item.definitionType;
      const current = s.types.get(t.id);
      if ((current?.revision ?? null) !== item.expectedRevision)
        problems.push(`definition type ${t.id}: expected revision ${item.expectedRevision}, current ${current?.revision ?? null}`);
      if (t.representation === 'typed-json' && !t.schema) problems.push(`definition type ${t.id}: typed-json needs a schema`);
      if (t.representation !== 'typed-json' && t.schema) problems.push(`definition type ${t.id}: only typed-json types have a schema`);
      if (t.schema && !s.schemas.has(schemaKey(t.schema.id, t.schema.version))) problems.push(`definition type ${t.id}: unknown schema ${schemaKey(t.schema.id, t.schema.version)}`);
      if (current && current.representation !== t.representation) {
        const live = [...s.definitions.values()].filter((d) => d.type === t.id && d.state === 'active');
        if (live.length) problems.push(`definition type ${t.id}: cannot change representation while ${live.length} definitions are active`);
      }
      const revision = (current?.revision ?? 0) + 1;
      const types = new Map(s.types).set(t.id, { ...t, revision });
      const impact = !current ? 'compatible' : same({ ...current, revision: 0 }, { ...t, revision: 0 }) ? 'equivalent' : 'breaking';
      return { state: { ...s, types }, problems, effects: [{ operation: current ? 'update' : 'create', impact, detail: `definition type ${t.id}` }] };
    }
    case 'definition.put': {
      const d = item.definition;
      const current = s.definitions.get(d.id);
      if ((current?.revision ?? null) !== item.expectedRevision)
        problems.push(`definition ${d.id}: expected revision ${item.expectedRevision}, current ${current?.revision ?? null}`);
      if (current && current.type !== d.type) problems.push(`definition ${d.id}: its type cannot change (retire it and create another)`);
      if (current?.state === 'retired') problems.push(`definition ${d.id} is retired`);
      if (d.retention === 'transient' && !d.expiresWhen) problems.push(`definition ${d.id}: a transient definition states when it expires`);
      const next: TypedDefinition = { ...d, state: 'active', revision: (current?.revision ?? 0) + 1 };
      const definitions = new Map(s.definitions).set(d.id, next);
      const impact = !current ? 'compatible' : same({ ...current, revision: 0 }, { ...next, revision: 0 }) ? 'equivalent' : 'unknown';
      return { state: { ...s, definitions }, problems, effects: [{ operation: current ? 'update' : 'create', impact, detail: `definition ${d.id} (${d.type})` }] };
    }
    case 'definition.retire': {
      const current = s.definitions.get(item.id);
      if (!current) return { state: s, problems: [`definition ${item.id} does not exist`], effects: [] };
      if (current.revision !== item.expectedRevision) problems.push(`definition ${item.id}: expected revision ${item.expectedRevision}, current ${current.revision}`);
      if (current.state === 'retired') problems.push(`definition ${item.id} is already retired`);
      const definitions = new Map(s.definitions).set(item.id, { ...current, state: 'retired', revision: current.revision + 1 });
      return { state: { ...s, definitions }, problems, effects: [{ operation: 'delete', impact: 'breaking', detail: `retire definition ${item.id}` }] };
    }
  }
}

/**
 * Whole-state integrity, checked on every candidate state before it can be committed: referential validation
 * (types, schemas, scopes exist), structural validation of every active definition against its schema version, the
 * uniqueness of the canonical definition per (type, scope, key), and that only typed-json definitions are stored here
 * (other representations are canonical in their own provider and never duplicated).
 */
export function definitionIntegrity(s: DefinitionRecords, scopeExists: (key: string) => boolean, validator: SchemaValidator): string[] {
  const problems: string[] = [];
  const canonical = new Map<string, string>();
  for (const d of [...s.definitions.values()].sort((a, b) => a.id.localeCompare(b.id))) {
    if (d.state !== 'active') continue;
    const t = s.types.get(d.type);
    if (!t) {
      problems.push(`definition ${d.id}: unknown definition type ${d.type}`);
      continue;
    }
    if (t.representation !== 'typed-json') problems.push(`definition ${d.id}: ${d.type} is canonical in ${t.representation}; it cannot be stored as typed JSON`);
    if (!scopeExists(scopeKey(d.scope))) problems.push(`definition ${d.id}: unknown scope ${scopeKey(d.scope)}`);
    const key = `${d.type}|${scopeKey(d.scope)}|${d.key}`;
    const other = canonical.get(key);
    if (other) problems.push(`definitions ${other} and ${d.id} are both canonical for ${d.type} '${d.key}' in ${scopeKey(d.scope)}`);
    else canonical.set(key, d.id);
    if (t.schema && d.schemaVersion !== t.schema.version)
      problems.push(`definition ${d.id}: schema version ${d.schemaVersion} is not the current version ${t.schema.version} of ${d.type} (migrate it in this change set)`);
    const schema = s.schemas.get(schemaKey(t.schema?.id ?? d.type, d.schemaVersion));
    if (!schema) problems.push(`definition ${d.id}: unknown schema ${schemaKey(t.schema?.id ?? d.type, d.schemaVersion)}`);
    else problems.push(...validator.validate(schema.schema, d.payload).map((p) => `definition ${d.id}: ${p}`));
  }
  return problems;
}

/** Current definitions only (retired ones are history): what an agent is given by default. */
export const activeDefinitions = (s: DefinitionRecords): TypedDefinition[] =>
  [...s.definitions.values()].filter((d) => d.state === 'active').sort((a, b) => a.id.localeCompare(b.id));
