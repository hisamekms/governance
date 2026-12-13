// Read side of the Definition BC. Current definitions and their history are separate queries: an agent gets what is
// in force now, and history only when it asks for it.
import { scopeKey, type DefinitionQuery, type DefinitionType, type SchemaRecord, type TypedDefinition } from '@governance/contracts';
import { activeDefinitions, schemaKey, type DefinitionRecords } from '../domain/definitions.js';

export interface DefinitionReadPort {
  definitions(): { revision: number; records: DefinitionRecords };
  definitionHistory(id: string): unknown[];
  /** Keys of the scope and its descendants, for `includeDescendants`. */
  descendants(scope: string): Promise<string[]>;
}

export class DefinitionQueries {
  constructor(private readonly port: DefinitionReadPort) {}

  definitionTypes(): (DefinitionType & { revision: number })[] {
    return [...this.port.definitions().records.types.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  schema(id: string, version?: number): SchemaRecord | undefined {
    const r = this.port.definitions().records;
    const type = r.types.get(id);
    const ref = version !== undefined ? { id: type?.schema?.id ?? id, version } : type?.schema;
    if (ref) return r.schemas.get(schemaKey(ref.id, ref.version));
    const versions = [...r.schemas.values()].filter((s) => s.id === id).sort((a, b) => b.version - a.version);
    return versions[0];
  }

  schemas(): SchemaRecord[] {
    return [...this.port.definitions().records.schemas.values()].sort((a, b) => a.id.localeCompare(b.id) || a.version - b.version);
  }

  async discover(q: DefinitionQuery): Promise<{ revision: number; definitions: TypedDefinition[] }> {
    const { revision, records } = this.port.definitions();
    const scopes = q.scope ? new Set(q.includeDescendants ? await this.port.descendants(scopeKey(q.scope)) : [scopeKey(q.scope)]) : undefined;
    const definitions = activeDefinitions(records).filter((d) => (!q.type || d.type === q.type) && (!scopes || scopes.has(scopeKey(d.scope))));
    return { revision, definitions };
  }

  get(id: string): TypedDefinition | undefined {
    return this.port.definitions().records.definitions.get(id);
  }

  history(id: string): unknown[] {
    return this.port.definitionHistory(id);
  }
}
