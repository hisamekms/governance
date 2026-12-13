#!/usr/bin/env node
// Sets up a Governance instance that governs this repository itself (dogfooding).
// Out of band, as the top trust boundary: run it by hand, once. Nothing it writes goes into the repository:
// the database and the tokens live in GOVERNANCE_HOME (default ~/.governance), outside any agent working tree.
//
//   node scripts/dogfood/setup.mjs --admin <your-id>
//
// It creates: a human administrator (you), the agents `dev-agent` (proposes) and `review-agent` (independent
// AI review), the verifier `ci` (assigned build / unit-tests / dependency-rules), and the repository `governance`
// watched at the current branch, with source paths mapped onto the DomainTrail contexts of models/.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { admin: { type: 'string' }, ref: { type: 'string' } } });
if (!values.admin) {
  console.error('usage: node scripts/dogfood/setup.mjs --admin <your-id> [--ref refs/heads/<branch>]');
  process.exit(2);
}
const ROOT = resolve(import.meta.dirname, '..', '..');
const HOME = process.env.GOVERNANCE_HOME ?? join(homedir(), '.governance');
const DB = join(HOME, 'governance-dev.db');
if (existsSync(DB)) {
  console.error(`${DB} already exists; remove it to start over`);
  process.exit(1);
}
mkdirSync(HOME, { recursive: true, mode: 0o700 });
const ref = values.ref ?? `refs/heads/${execFileSync('git', ['-C', ROOT, 'branch', '--show-current'], { encoding: 'utf8' }).trim()}`;
const admin = (...args) =>
  execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'apps/backend/dist/admin-cli.js'), ...args, '--db', DB], { encoding: 'utf8' }).trim();

const init = admin('init', '--admin', values.admin, '--policies', 'baseline,policy-protection,architecture');
const tokens = { [values.admin]: init.split('\n').find((l) => l.startsWith('token: ')).slice(7) };
admin('principal-add', '--id', 'dev-agent', '--kind', 'agent', '--roles', 'agent');
admin('principal-add', '--id', 'review-agent', '--kind', 'agent', '--roles', 'reviewer');
admin('principal-add', '--id', 'ci', '--kind', 'service', '--roles', 'verifier');
for (const id of ['dev-agent', 'review-agent', 'ci']) tokens[id] = admin('token', '--id', id);
for (const check of ['build', 'unit-tests', 'dependency-rules']) admin('verifier-assign', '--check', check, '--id', 'ci');
admin(
  'repo-add', '--id', 'governance', '--path', ROOT, '--ref', ref, '--model-root', '.',
  '--rule', 'packages/core/src/change-management/**=dt:context:ChangeManagement',
  '--rule', 'packages/core/src/governance/**=dt:context:Governance',
  '--tests', '**/*.test.ts', '--tests', 'tests/**',
);

// One file per principal, readable by the owner only. Hand each to whoever acts as that principal.
for (const [id, token] of Object.entries(tokens)) {
  const file = join(HOME, `${id}.token`);
  writeFileSync(file, `${token}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
}
writeFileSync(join(HOME, 'env'), `GOVERNANCE_DB=${DB}\nGOVERNANCE_URL=http://127.0.0.1:4600\n`, { mode: 0o600 });
console.log(`Governance for this repository is set up in ${HOME} (watching ${ref}).
  start the backend:   GOVERNANCE_DB=${DB} npm run start:backend
  admin UI:            http://127.0.0.1:4600/  (token: ${join(HOME, `${values.admin}.token`)})
  agent tokens:        ${join(HOME, 'dev-agent.token')}, ${join(HOME, 'review-agent.token')}
  verifier token:      ${join(HOME, 'ci.token')} (used by scripts/dogfood/verify.mjs)`);
