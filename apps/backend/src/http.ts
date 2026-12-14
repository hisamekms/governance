// The HTTP API: thin adapters from requests to the application services. Every request body is validated against
// the public contract (JSON Schema, Ajv strict, no unknown properties) before it reaches a use case.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve as resolvePath, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';
import {
  ApproveRequest,
  EffectivePolicyQuery,
  EvidenceRequest,
  IntegrationEvidenceRequest,
  ProposeChangeRequest,
  RejectRequest,
  ReviseChangeRequest,
  parseScopeKey,
  toJsonSchema,
  type TSchema,
} from '@governance/contracts';
import { Governance, GovernanceError, type ChangeManagement } from '@governance/core';
import { authenticate } from './auth.js';
import type { App } from './composition.js';

const ajv = new Ajv2020({ strict: true, allErrors: true });
const validators = new Map<TSchema, ValidateFunction>();
function parseBody<T>(schema: TSchema, body: unknown): T {
  let v = validators.get(schema);
  if (!v) validators.set(schema, (v = ajv.compile(toJsonSchema(schema))));
  if (!v(body)) throw new GovernanceError('invalid', 'the request does not match the contract', v.errors?.map((e) => `${e.instancePath || '/'} ${e.message}`));
  return body as T;
}

const STATUS: Record<GovernanceError['code'], number> = { invalid: 400, unauthenticated: 401, forbidden: 403, not_found: 404, conflict: 409, unavailable: 503 };
const MAX_BODY = 1024 * 1024;

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new GovernanceError('invalid', 'request body too large');
    chunks.push(c as Buffer);
  }
  if (!size) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new GovernanceError('invalid', 'the request body is not JSON');
  }
}

type Handler = (ctx: { actor: ChangeManagement.Actor; params: string[]; query: URLSearchParams; body: () => Promise<unknown> }) => unknown;
interface Route {
  method: string;
  pattern: RegExp;
  handler: Handler;
}

function routes(app: App): Route[] {
  const r: Route[] = [];
  const add = (method: string, path: string, handler: Handler) =>
    r.push({ method, pattern: new RegExp(`^${path.replace(/:[a-zA-Z]+/g, '([^/]+)')}$`), handler });
  const requireAdmin = (actor: ChangeManagement.Actor) => {
    if (actor.kind !== 'human' || !actor.roles.includes('administrator')) throw new GovernanceError('forbidden', 'a human administrator is required');
  };
  const scopeParam = (q: URLSearchParams) => {
    const s = q.get('scope');
    if (!s) return undefined;
    const ref = parseScopeKey(s);
    if (!ref) throw new GovernanceError('invalid', `invalid scope key ${s}`);
    return ref;
  };
  const found = <T>(x: T | undefined, what: string): T => {
    if (x === undefined) throw new GovernanceError('not_found', `${what} not found`);
    return x;
  };

  add('GET', '/api/me', ({ actor }) => actor);
  add('GET', '/api/scopes', () => app.policies.scopes());
  add('GET', '/api/definition-types', () => app.definitions.definitionTypes());
  add('GET', '/api/definition-types/([^/]+)/schema', ({ params, query }) =>
    found(app.definitions.schema(params[0]!, query.get('version') ? Number(query.get('version')) : undefined), 'schema'));
  add('GET', '/api/schemas', () => app.definitions.schemas());
  add('GET', '/api/definitions', ({ query }) => {
    const scope = scopeParam(query);
    return app.definitions.discover({ ...(query.get('type') ? { type: query.get('type')! } : {}), ...(scope ? { scope } : {}), includeDescendants: query.get('descendants') === '1' });
  });
  add('GET', '/api/definitions/([^/]+)', ({ params }) => found(app.definitions.get(params[0]!), 'definition'));
  add('GET', '/api/definitions/([^/]+)/history', ({ params }) => app.definitions.history(params[0]!));
  add('GET', '/api/policies', ({ query }) => app.policies.policies(query.get('retired') === '1'));
  add('GET', '/api/policies/([^/]+)/history', ({ params }) => app.repo.policyHistory(params[0]!));
  add('GET', '/api/standard-policies', () => Governance.STANDARD_POLICIES);
  add('GET', '/api/bindings', () => app.policies.bindings());
  add('POST', '/api/effective-policy', async ({ body }) => app.policies.effectivePolicy(parseBody(EffectivePolicyQuery, await body())));
  add('GET', '/api/matrix', () => app.policies.matrix());
  add('GET', '/api/history', ({ query }) => app.repo.history({ ...(query.get('changeSet') ? { changeSetId: query.get('changeSet')! } : {}), limit: Number(query.get('limit') ?? 200) }));
  add('GET', '/api/principals', ({ actor }) => (requireAdmin(actor), app.repo.listPrincipals()));

  add('GET', '/api/change-sets', ({ query }) => app.changeSets.list({ ...(query.get('state') ? { state: query.get('state')! } : {}), limit: Number(query.get('limit') ?? 100) }));
  add('POST', '/api/change-sets', async ({ actor, body }) => app.changeSets.propose(actor, parseBody(ProposeChangeRequest, await body())));
  add('GET', '/api/change-sets/:id', ({ params }) => app.changeSets.get(params[0]!));
  add('PUT', '/api/change-sets/:id/items', async ({ actor, params, body }) => app.changeSets.revise(actor, params[0]!, parseBody(ReviseChangeRequest, await body())));
  add('POST', '/api/change-sets/:id/evaluate', ({ actor, params }) => app.changeSets.evaluate(actor, params[0]!));
  add('GET', '/api/change-sets/:id/completion', ({ params }) => app.changeSets.completion(params[0]!));
  add('POST', '/api/change-sets/:id/approvals', async ({ actor, params, body }) => app.changeSets.approve(actor, params[0]!, parseBody(ApproveRequest, await body())));
  add('POST', '/api/change-sets/:id/approvals/withdraw', ({ actor, params }) => app.changeSets.withdrawApproval(actor, params[0]!));
  add('POST', '/api/change-sets/:id/evidence', async ({ actor, params, body }) => app.changeSets.recordEvidence(actor, params[0]!, parseBody(EvidenceRequest, await body())));
  add('POST', '/api/change-sets/:id/integration-evidence', async ({ actor, params, body }) => app.changeSets.recordIntegrationEvidence(actor, params[0]!, parseBody(IntegrationEvidenceRequest, await body())));
  add('POST', '/api/change-sets/:id/reject', async ({ actor, params, body }) => app.changeSets.reject(actor, params[0]!, parseBody<{ reason: string }>(RejectRequest, await body()).reason));
  add('POST', '/api/change-sets/:id/cancel', ({ actor, params }) => app.changeSets.cancel(actor, params[0]!));
  add('POST', '/api/change-sets/:id/authorize', ({ actor, params }) => app.changeSets.authorize(actor, params[0]!));
  add('POST', '/api/change-sets/:id/publication/start', ({ actor, params }) => app.changeSets.beginPublication(actor, params[0]!));
  add('POST', '/api/change-sets/:id/publication/observe', ({ actor, params }) => app.changeSets.observePublication(actor, params[0]!));
  add('POST', '/api/change-sets/:id/recover', ({ actor, params }) => app.changeSets.recover(actor, params[0]!));
  add('POST', '/api/change-sets/:id/recovery/require', async ({ actor, params, body }) => app.changeSets.requireRecovery(actor, params[0]!, parseBody<{ reason: string }>(RejectRequest, await body()).reason));
  add('POST', '/api/change-sets/:id/abandon', async ({ actor, params, body }) => app.changeSets.abandon(actor, params[0]!, parseBody<{ reason: string }>(RejectRequest, await body()).reason));
  return r;
}

const WEB_ROOT = resolvePath(fileURLToPath(new URL('../../web/public', import.meta.url)));
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

async function serveStatic(path: string, res: ServerResponse) {
  const file = normalize(join(WEB_ROOT, path === '/' ? 'index.html' : path));
  if (file !== WEB_ROOT && !file.startsWith(WEB_ROOT + sep)) return send(res, 404, { error: 'not_found', message: 'not found' });
  try {
    const body = await readFile(file);
    res.writeHead(200, {
      'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
      'content-security-policy': "default-src 'self'; style-src 'self'; script-src 'self'; frame-ancestors 'none'",
      'x-content-type-options': 'nosniff',
    });
    res.end(body);
  } catch {
    send(res, 404, { error: 'not_found', message: 'not found' });
  }
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(body));
}

export function createApiServer(app: App): Server {
  const table = routes(app);
  return createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    try {
      if (!url.pathname.startsWith('/api/')) {
        if (req.method !== 'GET') return send(res, 405, { error: 'method_not_allowed', message: 'GET only' });
        return await serveStatic(url.pathname, res);
      }
      const route = table.find((r) => r.method === req.method && r.pattern.test(url.pathname));
      if (!route) return send(res, 404, { error: 'not_found', message: `${req.method} ${url.pathname} not found` });
      const actor = authenticate(app.repo, req);
      const params = route.pattern.exec(url.pathname)!.slice(1).map(decodeURIComponent);
      const result = await route.handler({ actor, params, query: url.searchParams, body: () => readJson(req) });
      send(res, 200, result ?? {});
    } catch (e) {
      if (e instanceof GovernanceError) return send(res, STATUS[e.code], { error: e.code, message: e.message, ...(e.details !== undefined ? { details: e.details } : {}) });
      console.error(e);
      send(res, 500, { error: 'internal', message: 'internal error' });
    }
  });
}
