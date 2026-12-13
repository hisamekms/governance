// Authentication: a bearer token identifies a principal registered by a human administrator out of band (admin CLI).
// Identity and roles come only from here; no request body or MCP argument can state who the caller is.
import type { IncomingMessage } from 'node:http';
import { GovernanceError, type ChangeManagement } from '@governance/core';
import { tokenHash, type SqliteGovernanceRepository } from '@governance/infrastructure';

export function authenticate(repo: SqliteGovernanceRepository, req: IncomingMessage): ChangeManagement.Actor {
  const header = req.headers.authorization ?? '';
  const m = /^Bearer\s+(gov_[A-Za-z0-9_-]{20,})$/.exec(header);
  if (!m) throw new GovernanceError('unauthenticated', 'a bearer token is required');
  const p = repo.principalByTokenHash(tokenHash(m[1]!));
  if (!p) throw new GovernanceError('unauthenticated', 'unknown or revoked token');
  return { id: p.id, kind: p.kind, roles: p.roles };
}
