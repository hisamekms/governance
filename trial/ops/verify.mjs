#!/usr/bin/env node
// Trial copy of scripts/dogfood/verify.mjs for the Tatekae value-validation instance (port 4601).
// The trusted verifier of the dogfooding setup. Given a change set, it runs the checks the verifier is assigned on a
// clean checkout of each candidate commit (never on a working tree an agent edits) and submits the results as
// evidence bound to the change set's current fingerprint. For a change set merged onto a moved base (Integrating),
// it runs the unmet checks on the merge result and submits them as integration evidence. In a real deployment this runs in CI, and the `ci` token
// is available only there; an agent must not hold it.
//
//   GOVERNANCE_TOKEN=$(cat ~/.governance/ci.token) node trial/ops/verify.mjs cs_...   (TATEKAE_DIR, GOVERNANCE_URL で上書き可)
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const CHECKS = {
  build: ['npm', ['run', 'build']],
  'unit-tests': ['npm', ['test']],
};
const [id] = process.argv.slice(2);
const token = process.env.GOVERNANCE_TOKEN;
const url = process.env.GOVERNANCE_URL ?? 'http://127.0.0.1:4601';
if (!id || !token) {
  console.error('usage: GOVERNANCE_TOKEN=<verifier token> node scripts/dogfood/verify.mjs <change-set-id>');
  process.exit(2);
}
const api = async (method, path, body) => {
  // A keep-alive connection can be closed by the server while a long check runs: retry once on a fresh one.
  // Re-sending is safe here: a duplicate evidence record for the same fingerprint changes nothing.
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await fetch(url + path, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      const json = await r.json();
      if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${json.message}`);
      return json;
    } catch (e) {
      if (attempt >= 2 || !(e instanceof TypeError)) throw e;
    }
  }
};

const ROOT = resolve(process.env.TATEKAE_DIR ?? join(homedir(), '.governance-trial', 'tatekae'));
const cs = await api('GET', `/api/change-sets/${encodeURIComponent(id)}`);
const path = `/api/change-sets/${encodeURIComponent(id)}`;
// What to check, on which commit, and where the result goes: the candidate while the change set is Evaluated; the
// merge result (combined revision) while it is Integrating, after a merge onto a moved base.
let jobs;
if (cs.state === 'Evaluated' && cs.evaluation) {
  const wanted = cs.evaluation.obligations.filter((o) => o.kind === 'verification' && !o.satisfied && CHECKS[o.check]).map((o) => o.check);
  jobs = cs.external.filter((e) => e.repository === 'tatekae').map((c) => ({
    revision: c.candidate, checks: wanted,
    submit: (check, passed, detail) => api('POST', `${path}/evidence`, { fingerprint: cs.evaluation.fingerprint, check, passed, detail }),
  }));
} else if (cs.state === 'Integrating') {
  const report = await api('GET', `${path}/completion`);
  jobs = report.integration.filter((i) => i.target === 'tatekae').map((i) => ({
    revision: i.revision, checks: i.unmet.filter((check) => CHECKS[check]),
    submit: (check, passed, detail) => api('POST', `${path}/integration-evidence`, { revision: i.revision, check, passed, detail }),
  }));
} else throw new Error(`${id} is ${cs.state}; evaluate it first`);
jobs = jobs.filter((j) => j.checks.length);
if (!jobs.length) {
  console.log('nothing to verify here');
  process.exit(0);
}
for (const job of jobs) {
  const dir = mkdtempSync(join(tmpdir(), 'gov-verify-'));
  const run = (cmd, args) => spawnSync(cmd, args, { cwd: dir, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: { ...process.env, GOVERNANCE_TOKEN: '' } });
  try {
    // A clean, detached copy of exactly that commit, with dependencies from its own lockfile.
    const add = spawnSync('git', ['-C', ROOT, 'worktree', 'add', '--detach', dir, job.revision], { encoding: 'utf8' });
    if (add.status !== 0) throw new Error(add.stderr);
    const install = run('npm', ['ci', '--prefer-offline', '--no-audit', '--no-fund']);
    for (const check of job.checks) {
      const [cmd, args] = CHECKS[check];
      const r = install.status === 0 ? run(cmd, args) : install;
      const passed = r.status === 0;
      const tail = `${r.stdout}\n${r.stderr}`.trim().split('\n').filter((l) => !l.includes('ExperimentalWarning') && !l.includes('trace-warnings')).filter((l) => /Tests |Test Files|error|FAIL/.test(l) || false).slice(-3).join(' | ') || `${r.stdout}\n${r.stderr}`.trim().split('\n').slice(-2).join(' | ');
      const detail = `${check} on ${job.revision.slice(0, 12)}: exit ${r.status}${install.status === 0 ? '' : ' (npm ci failed)'}; ${tail}`.slice(0, 1900);
      await job.submit(check, passed, detail);
      console.log(`${passed ? 'passed' : 'FAILED'}  ${check}  ${detail}`);
    }
  } finally {
    spawnSync('git', ['-C', ROOT, 'worktree', 'remove', '--force', dir]);
    rmSync(dir, { recursive: true, force: true });
  }
}
