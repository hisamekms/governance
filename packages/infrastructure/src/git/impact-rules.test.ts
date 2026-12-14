// Impact rules: an administrator classifies file changes by path and operation, out of band. Anything no rule
// matches stays `unknown`, which the obligations floor never lets through autonomously.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { Governance } from '@governance/core';
import { GitChangeDiscovery, type RepositoryConfig } from './discovery.js';

let repo: string;
const git = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { encoding: 'utf8' }).trim();
const commit = (files: Record<string, string | null>, msg: string) => {
  for (const [p, c] of Object.entries(files)) {
    if (c === null) git('rm', '-q', p);
    else {
      mkdirSync(join(repo, p, '..'), { recursive: true });
      writeFileSync(join(repo, p), c);
    }
  }
  git('add', '-A');
  git('commit', '-q', '-m', msg);
  return git('rev-parse', 'HEAD');
};
const config = (impactRules?: RepositoryConfig['impactRules']): RepositoryConfig => ({
  id: 'app', path: repo, ref: 'refs/heads/main', modelRoot: null, scopeMount: Governance.ROOT_SCOPE, pathRules: [], testPatterns: ['tests/**'],
  ...(impactRules ? { impactRules } : {}),
});

let base: string;
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'gov-impact-'));
  git('init', '-q', '-b', 'main');
  base = commit({ 'docs/guide.md': 'a\n', 'src/app.ts': 'export {};\n', 'tests/app.test.ts': 'export {};\n' }, 'base');
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

const impacts = async (cfg: RepositoryConfig, candidate: string) =>
  Object.fromEntries((await new GitChangeDiscovery([cfg]).assess([{ repository: 'app', base, candidate }])).changes.map((c) => [`${c.operation} ${c.ref}`, c.impact]));

test('file changes match the first impact rule for their path and operation; the rest stay unknown', async () => {
  git('checkout', '-q', '-b', 'work');
  const candidate = commit({
    'docs/guide.md': 'b\n',
    'docs/new.md': 'new\n',
    'src/app.ts': 'export const x = 1;\n',
    'tests/app.test.ts': 'export const weakened = true;\n',
    'tests/more.test.ts': 'export {};\n',
  }, 'change');
  const cfg = config([
    { pattern: 'docs/**', impact: 'editorial' },
    { pattern: 'tests/**', operations: ['create'], impact: 'compatible' },
  ]);
  expect(await impacts(cfg, candidate)).toEqual({
    'update app:docs/guide.md': 'editorial',
    'create app:docs/new.md': 'editorial',
    'update app:src/app.ts': 'unknown',
    'update app:tests/app.test.ts': 'unknown', // changing an existing test can weaken the checks: no rule covers it
    'create app:tests/more.test.ts': 'compatible',
  });
});

test('deleting a test is not covered by a rule for creating tests', async () => {
  git('checkout', '-q', '-b', 'work');
  const candidate = commit({ 'tests/app.test.ts': null }, 'drop a test');
  expect(await impacts(config([{ pattern: 'tests/**', operations: ['create'], impact: 'compatible' }]), candidate)).toEqual({
    'delete app:tests/app.test.ts': 'unknown',
  });
});

test('without impact rules (configurations stored before they existed) every file change is unknown', async () => {
  git('checkout', '-q', '-b', 'work');
  const candidate = commit({ 'docs/guide.md': 'b\n' }, 'doc');
  expect(await impacts(config(), candidate)).toEqual({ 'update app:docs/guide.md': 'unknown' });
});
