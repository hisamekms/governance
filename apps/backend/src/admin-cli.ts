// Out-of-band administration with direct access to the database: bootstrap, principals, tokens and repositories.
// This is the top trust boundary: it is never exposed through the API that agents (or MCP) reach.
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { IMPACTS, OPERATIONS, PRINCIPAL_KINDS, ROLES, parseScopeKey, type Impact, type Operation, type PrincipalKind, type Role, type ScopeRef } from '@governance/contracts';
import { ChangeManagement, Governance } from '@governance/core';
import { BUILT_IN_CHECKS, SqliteGovernanceRepository, newToken, tokenHash, type RepositoryConfig } from '@governance/infrastructure';

const USAGE = `governance admin <command> --db <path> [options]
  init            --admin <id> [--name <display>] [--policies baseline,policy-protection]
  principal-add   --id <id> --kind human|agent|service --roles r1,r2 [--name <display>]
  token           --id <principal>            (prints a new token once)
  revoke          --id <principal>            (revokes all tokens, deactivates)
  principals
  verifier-assign   --check <name> --id <principal>   (trust a verifier's results for one check)
  verifier-unassign --check <name> --id <principal>
  verifiers
  repo-add        --id <id> --path <dir> [--ref refs/heads/main] [--model-root .] [--mount <scopeKey>]
                  [--rule 'glob=scopeKey']... [--tests 'glob']... [--impact 'glob[:op,op]=impact']...
                  --impact classifies file changes (first match wins; unmatched files are unknown), e.g.
                  --impact 'docs/**=editorial' --impact 'tests/**:create=compatible'`;

export function runAdmin(argv: readonly string[], out: (s: string) => void = console.log): number {
  const [command, ...rest] = argv;
  const { values } = parseArgs({
    args: [...rest],
    options: {
      db: { type: 'string' }, admin: { type: 'string' }, name: { type: 'string' }, policies: { type: 'string' },
      id: { type: 'string' }, kind: { type: 'string' }, roles: { type: 'string' }, path: { type: 'string' }, ref: { type: 'string' },
      'model-root': { type: 'string' }, check: { type: 'string' }, mount: { type: 'string' }, rule: { type: 'string', multiple: true }, tests: { type: 'string', multiple: true }, impact: { type: 'string', multiple: true },
    },
  });
  if (!command || !values.db) {
    out(USAGE);
    return 2;
  }
  const repo = new SqliteGovernanceRepository(values.db);
  const audit = (action: string, detail: unknown) => repo.recordAudit({ actor: 'admin-cli', action, changeSetId: null, detail });
  const need = (v: string | undefined, name: string): string => {
    if (!v) throw new Error(`--${name} is required`);
    return v;
  };
  const issue = (id: string) => {
    const token = newToken();
    repo.addToken(tokenHash(token), id, 'admin-cli');
    audit('token-issued', { principal: id });
    return token;
  };
  try {
    switch (command) {
      case 'init': {
        const admin = need(values.admin, 'admin');
        const policies = values.policies?.split(',').map((s) => s.trim()).filter(Boolean);
        ChangeManagement.bootstrap(repo, { actor: admin, ...(policies ? { policies } : {}) });
        repo.putPrincipal({ id: admin, kind: 'human', displayName: values.name ?? admin, roles: ['administrator', 'domain_owner', 'reviewer'], active: true });
        audit('principal-added', { id: admin, kind: 'human', roles: ['administrator', 'domain_owner', 'reviewer'] });
        out(`initialized; administrator ${admin}`);
        out(`token: ${issue(admin)}`);
        return 0;
      }
      case 'principal-add': {
        const id = need(values.id, 'id');
        const kind = need(values.kind, 'kind') as PrincipalKind;
        if (!PRINCIPAL_KINDS.includes(kind)) throw new Error(`--kind must be one of ${PRINCIPAL_KINDS.join(', ')}`);
        const roles = need(values.roles, 'roles').split(',').map((s) => s.trim()) as Role[];
        const bad = roles.filter((r) => !ROLES.includes(r));
        if (bad.length) throw new Error(`unknown roles ${bad.join(', ')}`);
        if (kind !== 'human' && roles.includes('administrator')) throw new Error('only a human principal can be an administrator');
        repo.putPrincipal({ id, kind, displayName: values.name ?? id, roles, active: true });
        audit('principal-added', { id, kind, roles });
        out(`principal ${id} (${kind}: ${roles.join(', ')})`);
        return 0;
      }
      case 'token': {
        const id = need(values.id, 'id');
        if (!repo.getPrincipal(id)) throw new Error(`unknown principal ${id}`);
        out(issue(id));
        return 0;
      }
      case 'revoke': {
        const id = need(values.id, 'id');
        const p = repo.getPrincipal(id);
        if (!p) throw new Error(`unknown principal ${id}`);
        repo.revokeTokens(id);
        repo.putPrincipal({ ...p, active: false });
        audit('principal-revoked', { id });
        out(`revoked ${id}`);
        return 0;
      }
      case 'principals':
        for (const p of repo.listPrincipals()) out(`${p.id}\t${p.kind}\t${p.roles.join(',')}\t${p.active ? 'active' : 'inactive'}`);
        return 0;
      case 'verifier-assign': {
        const check = need(values.check, 'check');
        const id = need(values.id, 'id');
        if (!/^[a-z][a-z0-9-]{0,63}$/.test(check)) throw new Error(`invalid check name ${check}`);
        if (BUILT_IN_CHECKS.includes(check)) throw new Error(`${check} is reported only by Governance's built-in verifier`);
        const p = repo.getPrincipal(id);
        if (!p?.active || !p.roles.includes('verifier')) throw new Error(`${id} is not an active principal with the verifier role`);
        repo.assignVerifier(check, id);
        audit('verifier-assigned', { check, principal: id });
        out(`${id} verifies ${check}`);
        return 0;
      }
      case 'verifier-unassign': {
        const check = need(values.check, 'check');
        const id = need(values.id, 'id');
        repo.unassignVerifier(check, id);
        audit('verifier-unassigned', { check, principal: id });
        out(`${id} no longer verifies ${check}`);
        return 0;
      }
      case 'verifiers':
        for (const a of repo.verifierAssignments()) out(`${a.check}\t${a.principal}`);
        return 0;
      case 'repo-add': {
        const scope = (key: string): ScopeRef => {
          const ref = parseScopeKey(key);
          if (!ref) throw new Error(`invalid scope key ${key}`);
          return ref;
        };
        const config: RepositoryConfig = {
          id: need(values.id, 'id'),
          path: need(values.path, 'path'),
          ref: values.ref ?? 'refs/heads/main',
          modelRoot: values['model-root'] ?? null,
          scopeMount: values.mount ? scope(values.mount) : Governance.ROOT_SCOPE,
          pathRules: (values.rule ?? []).map((r) => {
            const i = r.lastIndexOf('=');
            return { pattern: r.slice(0, i), scope: scope(r.slice(i + 1)) };
          }),
          testPatterns: values.tests ?? ['**/*.test.ts', 'tests/**'],
          impactRules: (values.impact ?? []).map(parseImpactRule),
        };
        repo.db.prepare('INSERT OR REPLACE INTO repositories (id, body) VALUES (?, ?)').run(config.id, JSON.stringify(config));
        audit('repository-configured', config);
        out(`repository ${config.id} → ${config.path} (${config.ref}); restart the backend to apply`);
        return 0;
      }
      default:
        out(USAGE);
        return 2;
    }
  } catch (e) {
    out(`error: ${(e as Error).message}`);
    return 1;
  } finally {
    repo.close();
  }
}

/** `glob[:op,op]=impact`, e.g. `docs/**=editorial` or `tests/**:create=compatible`. */
export function parseImpactRule(text: string): NonNullable<RepositoryConfig['impactRules']>[number] {
  const i = text.lastIndexOf('=');
  if (i <= 0) throw new Error(`invalid impact rule ${text}: expected glob[:op,op]=impact`);
  const impact = text.slice(i + 1) as Impact;
  if (!IMPACTS.includes(impact)) throw new Error(`invalid impact ${impact} in ${text}: one of ${IMPACTS.join(', ')}`);
  const left = text.slice(0, i);
  const c = left.lastIndexOf(':');
  if (c < 0) return { pattern: left, impact };
  const operations = left.slice(c + 1).split(',') as Operation[];
  const bad = operations.filter((o) => !OPERATIONS.includes(o));
  if (!left.slice(0, c) || bad.length) throw new Error(`invalid operations ${bad.join(', ') || '(none)'} in ${text}: of ${OPERATIONS.join(', ')}`);
  return { pattern: left.slice(0, c), operations, impact };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(runAdmin(process.argv.slice(2)));
