// Publication is proven from the repository: the reviewed content must be on the watched branch exactly.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { Governance } from '@governance/core';
import { GitChangeDiscovery } from './discovery.js';

let repo: string;
const git = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { encoding: 'utf8' }).trim();
const commit = (files: Record<string, string>, msg: string) => {
  for (const [p, c] of Object.entries(files)) writeFileSync(join(repo, p), c);
  git('add', '-A');
  git('commit', '-q', '-m', msg);
  return git('rev-parse', 'HEAD');
};
const observer = () => new GitChangeDiscovery([{ id: 'app', path: repo, ref: 'refs/heads/main', modelRoot: null, scopeMount: Governance.ROOT_SCOPE, pathRules: [], testPatterns: [] }]);
const observe = async (expected: string, base: string) => (await observer().observe([{ target: 'app', expected, base }]))[0]!;

let base: string;
let candidate: string;
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'gov-pub-'));
  git('init', '-q', '-b', 'main');
  base = commit({ 'a.txt': 'a\n', 'b.txt': 'b\n' }, 'base');
  git('checkout', '-q', '-b', 'feature');
  commit({ 'a.txt': 'a1\n' }, 'step 1');
  candidate = commit({ 'a.txt': 'a2\n' }, 'step 2');
  git('checkout', '-q', 'main');
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe('publication proof', () => {
  test('nothing merged yet: not proven, head reported', async () => {
    expect(await observe(candidate, base)).toEqual({ target: 'app', observed: base, head: base, via: null, combined: null });
  });

  test('fast-forward, also with later commits on top', async () => {
    git('merge', '-q', '--ff-only', 'feature');
    expect((await observe(candidate, base)).via).toBe('exact');
    const later = commit({ 'b.txt': 'b2\n' }, 'later');
    expect(await observe(candidate, base)).toMatchObject({ observed: candidate, head: later, via: 'exact', combined: null });
  });

  test('merge commit after main moved on (clean merge): the merge result is reported for verification', async () => {
    commit({ 'b.txt': 'b-main\n' }, 'main moved');
    git('merge', '-q', '--no-ff', '--no-edit', 'feature');
    const merge = git('rev-parse', 'HEAD');
    expect(await observe(candidate, base)).toMatchObject({ observed: candidate, via: 'merge', combined: merge });
    commit({ 'b.txt': 'b-later\n' }, 'later');
    expect(await observe(candidate, base)).toMatchObject({ via: 'merge', combined: merge }); // the merge commit, not the head
  });

  test('merge commit onto an unchanged base: the content is the candidate, nothing more to verify', async () => {
    git('merge', '-q', '--no-ff', '--no-edit', 'feature');
    expect(await observe(candidate, base)).toMatchObject({ observed: candidate, via: 'merge', combined: null });
  });

  test('a merge commit carrying unreviewed edits is not proof', async () => {
    git('merge', '-q', '--no-ff', '--no-commit', 'feature');
    writeFileSync(join(repo, 'b.txt'), 'sneaked in\n');
    git('add', '-A');
    git('commit', '-q', '--no-edit');
    expect((await observe(candidate, base)).via).toBeNull();
  });

  test('squash onto an unchanged base', async () => {
    git('merge', '-q', '--squash', 'feature');
    git('commit', '-q', '-m', 'squashed');
    expect(await observe(candidate, base)).toMatchObject({ observed: candidate, via: 'tree' });
  });

  test('rebase of several commits onto an unchanged base (rewritten ids)', async () => {
    git('cherry-pick', '-x', 'feature~1', 'feature');
    expect(git('rev-parse', 'HEAD')).not.toBe(candidate);
    expect((await observe(candidate, base)).via).toBe('tree');
  });

  test('squash onto a moved main cannot be proven', async () => {
    commit({ 'b.txt': 'b-main\n' }, 'main moved');
    git('merge', '-q', '--squash', 'feature');
    git('commit', '-q', '-m', 'squashed');
    expect((await observe(candidate, base)).via).toBeNull();
  });

  test('the candidate content on a side branch, not on main, is not proof', async () => {
    commit({ 'b.txt': 'other\n' }, 'unrelated');
    expect((await observe(candidate, base)).via).toBeNull();
  });
});
