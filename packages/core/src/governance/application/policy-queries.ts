// Read side of the Governance BC: scopes, policies, bindings and effective policies, computed on demand
// (an effective policy is never stored as a source of truth).
import {
  OPERATIONS,
  scopeKey,
  type EffectivePolicy,
  type EffectivePolicyQuery,
  type Policy,
  type PolicyBinding,
  type ScopeNode,
} from '@governance/contracts';
import { resolve } from '../domain/resolver.js';
import { scopeSnapshot } from '../domain/scope.js';
import type { GovernanceRecords } from '../domain/records.js';

export interface PolicyReadPort {
  governance(): { revision: number; records: GovernanceRecords; definitionTypes: readonly { id: string; representation: string }[] };
  /** Scopes of external providers (DomainTrail) at their current published revision. */
  externalScopes(): Promise<ScopeNode[]>;
}

export interface MatrixCell {
  readonly scope: string;
  readonly definitionType: string;
  readonly effective: EffectivePolicy;
}

export class PolicyQueries {
  constructor(private readonly port: PolicyReadPort) {}

  async scopes(): Promise<{ revision: number; scopes: ScopeNode[] }> {
    const g = this.port.governance();
    const nodes = [...g.records.scopes.values(), ...(await this.port.externalScopes())];
    return { revision: g.revision, scopes: nodes.sort((a, b) => scopeKey(a.ref).localeCompare(scopeKey(b.ref))) };
  }

  policies(includeRetired = false): Policy[] {
    return [...this.port.governance().records.policies.values()].filter((p) => includeRetired || p.status === 'active').sort((a, b) => a.id.localeCompare(b.id));
  }

  bindings(): PolicyBinding[] {
    return [...this.port.governance().records.bindings.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  async effectivePolicy(q: EffectivePolicyQuery): Promise<{ revision: number; effective: EffectivePolicy }> {
    const { revision, scopes } = await this.scopes();
    const g = this.port.governance();
    const subject = {
      scope: q.scope,
      target: q.target ?? (q.definitionType ? 'definition' : 'implementation'),
      operation: q.operation ?? 'update',
      impact: q.impact ?? 'unknown',
      ...(q.definitionType ? { definitionType: q.definitionType } : {}),
    } as const;
    return { revision, effective: resolve(g.records, scopeSnapshot(scopes), subject) };
  }

  /** Scope × definition type: what each definition type must satisfy where (for an update of unknown impact). */
  async matrix(): Promise<{ revision: number; scopes: ScopeNode[]; definitionTypes: string[]; cells: MatrixCell[] }> {
    const { revision, scopes } = await this.scopes();
    const g = this.port.governance();
    const snap = scopeSnapshot(scopes);
    const types = g.definitionTypes.map((t) => t.id).sort();
    const cells: MatrixCell[] = [];
    for (const s of scopes)
      for (const t of types) {
        const representation = g.definitionTypes.find((d) => d.id === t)?.representation;
        const target = representation === 'domaintrail' ? 'model' : 'definition';
        cells.push({ scope: scopeKey(s.ref), definitionType: t, effective: resolve(g.records, snap, { scope: s.ref, target, operation: OPERATIONS[1], impact: 'unknown', definitionType: t }) });
      }
    return { revision, scopes, definitionTypes: types, cells };
  }
}
