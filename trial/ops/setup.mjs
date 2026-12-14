#!/usr/bin/env node
// Sets up the value-validation trial (docs/value-validation.md) from scratch, out of band, as the top trust boundary.
// Nothing it writes goes into this repository: everything lives in TRIAL_HOME (default ~/.governance-trial).
//
//   npm ci && npm run build            (in the Governance repository, once)
//   node trial/ops/setup.mjs           (then start the backend as printed)
//
// It creates:
//   - TRIAL_HOME/tatekae: the fictional product as its own git repository (copied from trial/tatekae, branch main)
//   - TRIAL_HOME/trial.db: a Governance instance with only `policy-protection` at the root
//   - principals: owner (human admin), dev-agent, review-agent, ci (verifier of build and unit-tests); one token file each
//   - the repository `tatekae`, with path rules onto the model scopes and the impact rules below
// The trial policies (policies.json) are proposed afterwards, through a change set the human administrator approves.
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const GOV = resolve(import.meta.dirname, '..', '..');
const HOME = process.env.TRIAL_HOME ?? join(homedir(), '.governance-trial');
const DB = join(HOME, 'trial.db');
const REPO = join(HOME, 'tatekae');
const PORT = process.env.GOVERNANCE_PORT ?? '4601';
if (existsSync(DB) || existsSync(REPO)) {
  console.error(`${HOME} already has a trial; remove it to start over`);
  process.exit(1);
}
mkdirSync(HOME, { recursive: true, mode: 0o700 });

// The product, as its own repository.
cpSync(join(GOV, 'trial', 'tatekae'), REPO, { recursive: true });
const git = (...args) => execFileSync('git', ['-C', REPO, ...args], { encoding: 'utf8' });
git('init', '-q', '-b', 'main');
git('add', '-A');
git('-c', 'user.name=trial-setup', '-c', 'user.email=trial@example.invalid', 'commit', '-qm', 'Tatekae: initial model, implementation and tests');
execFileSync('npm', ['ci', '--no-audit', '--no-fund'], { cwd: REPO, stdio: 'ignore' }); // dt is needed to read the model

const admin = (...args) =>
  execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(GOV, 'apps/backend/dist/admin-cli.js'), ...args, '--db', DB], { encoding: 'utf8' }).trim();
const init = admin('init', '--admin', 'owner', '--policies', 'policy-protection');
const tokens = { owner: init.split('\n').find((l) => l.startsWith('token: ')).slice(7) };
admin('principal-add', '--id', 'dev-agent', '--kind', 'agent', '--roles', 'agent');
admin('principal-add', '--id', 'review-agent', '--kind', 'agent', '--roles', 'reviewer');
admin('principal-add', '--id', 'ci', '--kind', 'service', '--roles', 'verifier');
for (const id of ['dev-agent', 'review-agent', 'ci']) tokens[id] = admin('token', '--id', id);
for (const check of ['build', 'unit-tests']) admin('verifier-assign', '--check', check, '--id', 'ci');
admin(
  'repo-add', '--id', 'tatekae', '--path', REPO, '--ref', 'refs/heads/main', '--model-root', '.',
  '--rule', 'src/claim/**=dt:aggregate:Expense.ExpenseClaim',
  '--rule', 'src/settlement/**=dt:aggregate:Expense.Settlement',
  '--rule', 'src/payout/**=dt:context:Payout',
  '--tests', 'tests/**',
  // Impact rules: a proposal awaiting the owner's agreement (trial/README.md). Re-run repo-add to change them.
  '--impact', 'README.md=editorial',
  '--impact', 'docs/**=editorial',
  '--impact', 'src/ui/messages.ts:update=editorial',
  '--impact', 'tests/**:create=compatible',
);
for (const [id, token] of Object.entries(tokens)) {
  const file = join(HOME, `${id}.token`);
  writeFileSync(file, `${token}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
}
console.log(`trial set up in ${HOME}
  start the backend:  GOVERNANCE_DB=${DB} GOVERNANCE_PORT=${PORT} npm run start:backend
  product repository: ${REPO}
  tokens:             ${HOME}/{owner,dev-agent,review-agent,ci}.token
  next:               propose trial/ops/policies.json as dev-agent (trial/README.md)`);
