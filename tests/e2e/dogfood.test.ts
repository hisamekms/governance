// Dogfooding: Governance governs a copy of its own repository. Its DomainTrail model (models/) provides the scopes,
// its source tree is mapped onto them, and an agent's change to the ChangeSet model and code goes through the flow.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { compose, runAdmin, type App } from '@governance/backend';
import { ChangeManagement } from '@governance/core';

const ROOT = join(import.meta.dirname, '..', '..');
let dir: string;
let repoPath: string;
let app: App;
const git = (...args: string[]) => execFileSync('git', ['-C', repoPath, ...args], { encoding: 'utf8' }).trim();
const commitAll = (message: string) => {
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', message);
  return git('rev-parse', 'HEAD');
};
const admin = (...args: string[]) => {
  const out: string[] = [];
  if (runAdmin([...args, '--db', join(dir, 'gov.db')], (s) => out.push(s)) !== 0) throw new Error(out.join('\n'));
};
const actor = (id: string, kind: 'human' | 'agent' | 'service', roles: ChangeManagement.Actor['roles']): ChangeManagement.Actor => ({ id, kind, roles });

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'gov-dogfood-'));
  repoPath = join(dir, 'governance');
  const files = execFileSync('git', ['-C', ROOT, 'ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
  for (const f of files) {
    mkdirSync(dirname(join(repoPath, f)), { recursive: true });
    try { copyFileSync(join(ROOT, f), join(repoPath, f)); } catch { /* deleted in the working tree */ }
  }
  execFileSync('git', ['init', '-q', '-b', 'main', repoPath]);
  commitAll('snapshot');
  admin('init', '--admin', 'alice', '--policies', 'baseline,policy-protection,architecture');
  admin('principal-add', '--id', 'ci', '--kind', 'service', '--roles', 'verifier');
  for (const check of ['build', 'unit-tests', 'dependency-rules']) admin('verifier-assign', '--check', check, '--id', 'ci');
  admin('repo-add', '--id', 'governance', '--path', repoPath, '--model-root', '.',
    '--rule', 'packages/core/src/change-management/**=dt:context:ChangeManagement', '--tests', '**/*.test.ts', '--tests', 'tests/**');
  app = compose(join(dir, 'gov.db'));
});
afterAll(() => {
  app.close();
  rmSync(dir, { recursive: true, force: true });
});

test('Governance governs a change to its own ChangeSet model and code', async () => {
  const { scopes } = await app.policies.scopes();
  expect(scopes.map((s) => s.ref.externalId)).toEqual(expect.arrayContaining(['root', 'ChangeManagement', 'ChangeManagement.ChangeSet']));

  const base = git('rev-parse', 'HEAD');
  git('checkout', '-q', '-b', 'agent/work');
  const model = join(repoPath, 'models/change-management/change-set.dt');
  writeFileSync(model, readFileSync(model, 'utf8').replace('/// 内容を変更する。', '/// 内容を変更する（提案者のみ）。'));
  const code = join(repoPath, 'packages/core/src/change-management/domain/change-set.ts');
  writeFileSync(code, readFileSync(code, 'utf8') + '\n// touched by the agent\n');
  const candidate = commitAll('agent change');
  git('checkout', '-q', 'main');

  const agent = actor('agent-a', 'agent', ['agent']);
  const cs = await app.changeSets.propose(agent, { title: 'Clarify revise', items: [], external: [{ repository: 'governance', base, candidate }] });
  const ev = (await app.changeSets.evaluate(agent, cs.id)).evaluation!;
  expect(ev.blockers).toEqual([]);
  const changes = ev.changes.map(({ change: c }) => `${c.target}:${c.operation}:${c.impact}:${c.scope.externalId}`).sort();
  expect(changes).toEqual(expect.arrayContaining([
    'implementation:update:unknown:ChangeManagement',
    'model:update:editorial:ChangeManagement.ChangeSet',
  ]));
  const ob = Object.fromEntries(ev.obligations.map((o) => [o.id, o.satisfied]));
  // The real dt check over Governance's own model ran in the trusted verifier.
  expect(ob['check:dt-check']).toBe(true);
  expect(ob['approval:reviewer']).toBe(false);

  await app.changeSets.approve(actor('agent-b', 'agent', ['reviewer']), cs.id, { fingerprint: ev.fingerprint, role: 'reviewer' });
  for (const check of ['build', 'unit-tests', 'dependency-rules'].filter((c) => `check:${c}` in ob))
    await app.changeSets.recordEvidence(actor('ci', 'service', ['verifier']), cs.id, { fingerprint: ev.fingerprint, check, passed: true, detail: 'ci' });
  const completion = app.changeSets.completion(cs.id);
  expect(completion.unmet).toEqual([]);
  expect((await app.changeSets.authorize(agent, cs.id)).state).toBe('Authorized');
  await app.changeSets.beginPublication(agent, cs.id);
  git('merge', '-q', '--ff-only', 'agent/work');
  expect((await app.changeSets.observePublication(agent, cs.id)).state).toBe('Committed');
});

test('a candidate whose model does not check is blocked, whatever the agent says', async () => {
  const base = git('rev-parse', 'HEAD');
  git('checkout', '-q', '-b', 'agent/broken');
  const model = join(repoPath, 'models/change-management/change-set.dt');
  writeFileSync(model, readFileSync(model, 'utf8').replace('Draft | Evaluated | Stale -> Draft', 'Draft | Evaluated | Nowhere -> Draft'));
  const candidate = commitAll('broken');
  git('checkout', '-q', 'main');
  const agent = actor('agent-a', 'agent', ['agent']);
  const cs = await app.changeSets.propose(agent, { title: 'Broken', items: [], external: [{ repository: 'governance', base, candidate }] });
  const ev = (await app.changeSets.evaluate(agent, cs.id)).evaluation!;
  // Fail closed: an unreadable model is a blocker, not a change that could slip through unassessed.
  expect(ev.blockers).toEqual([expect.stringMatching(/model at the candidate cannot be read: .*dt check/)]);
  expect(ev.obligations).toEqual([]);
  expect(app.changeSets.completion(cs.id).canAuthorize).toBe(false);
});
