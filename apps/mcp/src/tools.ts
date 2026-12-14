// MCP tools for AI agents. Each tool is a thin call to the Governance HTTP API: no use case is implemented here, and
// no tool takes an identity or role. Who the agent is comes from the token the operator configured for this server.
import {
  ApproveRequest,
  EffectivePolicyQuery,
  EvidenceRequest,
  IntegrationEvidenceRequest,
  ProposeChangeRequest,
  RejectRequest,
  ReviseChangeRequest,
  ScopeRef,
  scopeKey,
  toJsonSchema,
  type TSchema,
} from '@governance/contracts';

export interface ToolDef {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly call: (args: Record<string, unknown>, api: Api) => Promise<unknown>;
}

export interface Api {
  get(path: string): Promise<unknown>;
  post(path: string, body?: unknown): Promise<unknown>;
  put(path: string, body: unknown): Promise<unknown>;
}

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });
const changeSetId = { type: 'string', pattern: '^cs_[0-9a-z]{6,40}$' };
const withId = (schema: TSchema) => {
  const s = toJsonSchema(schema) as { properties: Record<string, unknown>; required?: string[] };
  return obj({ changeSetId, ...s.properties }, ['changeSetId', ...(s.required ?? [])]);
};
const id = (args: Record<string, unknown>) => encodeURIComponent(String(args.changeSetId));
const strip = (args: Record<string, unknown>) => {
  const { changeSetId: _c, ...rest } = args;
  return rest;
};

export const TOOLS: readonly ToolDef[] = [
  {
    name: 'whoami',
    description: 'The principal and roles this server acts as (from its token).',
    inputSchema: obj({}),
    call: (_a, api) => api.get('/api/me'),
  },
  {
    name: 'list_scopes',
    description: 'The scope hierarchy: Governance scopes and the bounded contexts and aggregates of the DomainTrail model.',
    inputSchema: obj({}),
    call: (_a, api) => api.get('/api/scopes'),
  },
  {
    name: 'list_definition_types',
    description: 'Definition types: what may be defined, its semantics and its representation (typed-json or domaintrail).',
    inputSchema: obj({}),
    call: (_a, api) => api.get('/api/definition-types'),
  },
  {
    name: 'get_definition_schema',
    description: 'The JSON Schema a typed definition of this type must conform to (the current version unless one is given).',
    inputSchema: obj({ type: { type: 'string' }, version: { type: 'integer', minimum: 1 } }, ['type']),
    call: (a, api) => api.get(`/api/definition-types/${encodeURIComponent(String(a.type))}/schema${a.version ? `?version=${Number(a.version)}` : ''}`),
  },
  {
    name: 'get_effective_policy',
    description: 'What a change to a subject in a scope must satisfy: approvals, checks, allowed representations, existence, retention, conflicts. Reuse existing policies rather than proposing new ones.',
    inputSchema: toJsonSchema(EffectivePolicyQuery),
    call: (a, api) => api.post('/api/effective-policy', a),
  },
  {
    name: 'discover_definitions',
    description: 'Typed definitions in force now (retired ones are history). Filter by type and scope.',
    inputSchema: obj({ type: { type: 'string' }, scope: toJsonSchema(ScopeRef), includeDescendants: { type: 'boolean' } }),
    call: (a, api) => {
      const q = new URLSearchParams();
      if (a.type) q.set('type', String(a.type));
      if (a.scope) q.set('scope', scopeKey(a.scope as never));
      if (a.includeDescendants) q.set('descendants', '1');
      return api.get(`/api/definitions?${q.toString()}`);
    },
  },
  {
    name: 'get_definition_history',
    description: 'Past revisions of one definition. Only when the history is needed; current definitions come from discover_definitions.',
    inputSchema: obj({ id: { type: 'string' } }, ['id']),
    call: (a, api) => api.get(`/api/definitions/${encodeURIComponent(String(a.id))}/history`),
  },
  {
    name: 'list_policies',
    description: 'Active policies and their bindings to scopes.',
    inputSchema: obj({}),
    call: async (_a, api) => ({ policies: await api.get('/api/policies'), bindings: await api.get('/api/bindings') }),
  },
  {
    name: 'propose_change',
    description:
      'Propose a change set: Governance items (definitions, policies, bindings, scopes, schemas) and, for code and model changes, the base and candidate commits of a configured repository. Governance computes the diff itself; never describe impact or verification here.',
    inputSchema: toJsonSchema(ProposeChangeRequest),
    call: (a, api) => api.post('/api/change-sets', a),
  },
  {
    name: 'revise_change',
    description: 'Replace the items of a draft change set you proposed.',
    inputSchema: withId(ReviseChangeRequest),
    call: (a, api) => api.put(`/api/change-sets/${id(a)}/items`, strip(a)),
  },
  {
    name: 'evaluate_changes',
    description: 'Evaluate a change set: trusted diff, effective policies before and after, obligations and blockers.',
    inputSchema: obj({ changeSetId }, ['changeSetId']),
    call: (a, api) => api.post(`/api/change-sets/${id(a)}/evaluate`),
  },
  {
    name: 'get_change_set',
    description: 'A change set with its evaluation, approvals and evidence.',
    inputSchema: obj({ changeSetId }, ['changeSetId']),
    call: (a, api) => api.get(`/api/change-sets/${id(a)}`),
  },
  {
    name: 'check_completion',
    description: 'What is still missing before the change set can be committed: unmet obligations, blockers, staleness, next step.',
    inputSchema: obj({ changeSetId }, ['changeSetId']),
    call: (a, api) => api.get(`/api/change-sets/${id(a)}/completion`),
  },
  {
    name: 'approve_change',
    description: 'Approve a change set (independent review). Only works for a principal holding the role, and never for its own change.',
    inputSchema: withId(ApproveRequest),
    call: (a, api) => api.post(`/api/change-sets/${id(a)}/approvals`, strip(a)),
  },
  {
    name: 'withdraw_approval',
    description: "Withdraw the caller's own approvals of a change set that is not yet authorized. Withdrawn approvals stop counting.",
    inputSchema: obj({ changeSetId }, ['changeSetId']),
    call: (a, api) => api.post(`/api/change-sets/${id(a)}/approvals/withdraw`),
  },
  {
    name: 'submit_evidence',
    description: 'Submit a verification result. Only accepted from a trusted verifier principal; an agent token is refused.',
    inputSchema: withId(EvidenceRequest),
    call: (a, api) => api.post(`/api/change-sets/${id(a)}/evidence`, strip(a)),
  },
  {
    name: 'submit_integration_evidence',
    description: 'Submit a verification result for a merge result (a combined revision a change set in Integrating waits on). Only accepted from a trusted verifier principal.',
    inputSchema: withId(IntegrationEvidenceRequest),
    call: (a, api) => api.post(`/api/change-sets/${id(a)}/integration-evidence`, strip(a)),
  },
  {
    name: 'authorize_change',
    description: 'Re-evaluate and authorize a change set whose obligations are met. Without external targets it is committed at once.',
    inputSchema: obj({ changeSetId }, ['changeSetId']),
    call: (a, api) => api.post(`/api/change-sets/${id(a)}/authorize`),
  },
  {
    name: 'start_publication',
    description: 'Mark an authorized change set as being published to its external targets (then move the refs, with compare-and-swap).',
    inputSchema: obj({ changeSetId }, ['changeSetId']),
    call: (a, api) => api.post(`/api/change-sets/${id(a)}/publication/start`),
  },
  {
    name: 'observe_publication',
    description: 'Let Governance read the targets itself; commits only when every target is at its candidate revision.',
    inputSchema: obj({ changeSetId }, ['changeSetId']),
    call: (a, api) => api.post(`/api/change-sets/${id(a)}/publication/observe`),
  },
  {
    name: 'cancel_change',
    description: 'Withdraw your own change set (Draft, Evaluated, Stale or Authorized). Nothing of it is applied.',
    inputSchema: obj({ changeSetId }, ['changeSetId']),
    call: (a, api) => api.post(`/api/change-sets/${id(a)}/cancel`),
  },
  {
    name: 'reject_change',
    description: "Reject someone else's evaluated change set, with a reason (reviewers and owners).",
    inputSchema: withId(RejectRequest),
    call: (a, api) => api.post(`/api/change-sets/${id(a)}/reject`, strip(a)),
  },
];
