// Read-only access to a Git repository Governance is configured to watch. Paths and refs come from the
// administrator's configuration, never from a caller; commit ids are validated before they reach git.
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const SHA = /^[0-9a-f]{40}$/;

export interface FileChange {
  readonly status: 'A' | 'M' | 'D' | 'R';
  readonly path: string;
  readonly oldPath?: string;
}

export class GitRepository {
  constructor(
    readonly path: string,
    readonly ref: string,
  ) {
    if (!/^refs\/[A-Za-z0-9._/-]+$/.test(ref)) throw new Error(`invalid ref ${ref}`);
  }

  private async git(args: string[], maxBuffer = 64 * 1024 * 1024): Promise<string> {
    const { stdout } = await run('git', ['-C', this.path, '-c', 'core.quotepath=off', ...args], { maxBuffer, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
    return stdout;
  }

  /** The commit the watched ref points at now (the source of truth for publication), or null when it does not exist. */
  async head(): Promise<string | null> {
    try {
      return (await this.git(['rev-parse', '--verify', '--quiet', `${this.ref}^{commit}`])).trim() || null;
    } catch {
      return null;
    }
  }

  async hasCommit(sha: string): Promise<boolean> {
    if (!SHA.test(sha)) return false;
    try {
      await this.git(['cat-file', '-e', `${sha}^{commit}`]);
      return true;
    } catch {
      return false;
    }
  }

  async isAncestor(ancestor: string, descendant: string): Promise<boolean> {
    if (!SHA.test(ancestor) || !SHA.test(descendant)) return false;
    try {
      await this.git(['merge-base', '--is-ancestor', ancestor, descendant]);
      return true;
    } catch {
      return false;
    }
  }

  /** The tree id of a commit. */
  async tree(sha: string): Promise<string> {
    if (!SHA.test(sha)) throw new Error('invalid commit id');
    return (await this.git(['rev-parse', `${sha}^{tree}`])).trim();
  }

  /** Commits on the first-parent path from `head` back to (excluding) `base`, newest first, with their parents. */
  async firstParentPath(base: string, head: string, limit = 2000): Promise<{ sha: string; parents: string[] }[]> {
    if (!SHA.test(base) || !SHA.test(head)) throw new Error('invalid commit id');
    const out = await this.git(['rev-list', '--first-parent', '--parents', `--max-count=${limit}`, `${base}..${head}`]);
    return out.split('\n').filter(Boolean).map((l) => {
      const [sha, ...parents] = l.trim().split(' ');
      return { sha: sha!, parents };
    });
  }

  /** The tree a clean three-way merge of two commits produces, or null when it conflicts. */
  async mergeTree(ours: string, theirs: string): Promise<string | null> {
    if (!SHA.test(ours) || !SHA.test(theirs)) throw new Error('invalid commit id');
    try {
      return (await this.git(['merge-tree', '--write-tree', '--no-messages', ours, theirs])).split('\n')[0]!.trim();
    } catch {
      return null; // exit status 1: conflicts
    }
  }

  async diff(base: string, candidate: string): Promise<FileChange[]> {
    if (!SHA.test(base) || !SHA.test(candidate)) throw new Error('invalid commit id');
    const out = await this.git(['diff', '--name-status', '-M', '-z', '--no-ext-diff', base, candidate]);
    const parts = out.split('\0').filter((p) => p.length);
    const changes: FileChange[] = [];
    for (let i = 0; i < parts.length; ) {
      const code = parts[i++]!;
      if (code.startsWith('R')) {
        const oldPath = parts[i++]!, path = parts[i++]!;
        changes.push({ status: 'R', path, oldPath });
      } else {
        const status = (code[0] === 'A' ? 'A' : code[0] === 'D' ? 'D' : 'M') as FileChange['status'];
        changes.push({ status, path: parts[i++]! });
      }
    }
    return changes;
  }

  /** Extract the tree of a commit into a fresh temporary directory. The caller removes it with `dispose`. */
  async extract(sha: string): Promise<{ dir: string; dispose: () => Promise<void> }> {
    if (!SHA.test(sha)) throw new Error('invalid commit id');
    const dir = await mkdtemp(join(tmpdir(), 'governance-tree-'));
    await new Promise<void>((resolve, reject) => {
      const archive = spawn('git', ['-C', this.path, 'archive', '--format=tar', sha], { stdio: ['ignore', 'pipe', 'pipe'] });
      const tar = spawn('tar', ['-x', '-C', dir], { stdio: ['pipe', 'ignore', 'pipe'] });
      archive.stdout.pipe(tar.stdin);
      let failed = false;
      const fail = (e: unknown) => {
        if (!failed) (failed = true), reject(e instanceof Error ? e : new Error(String(e)));
      };
      archive.on('error', fail);
      tar.on('error', fail);
      archive.on('close', (code) => code !== 0 && fail(new Error(`git archive exited ${code}`)));
      tar.on('close', (code) => (code === 0 ? !failed && resolve() : fail(new Error(`tar exited ${code}`))));
    });
    return { dir, dispose: () => rm(dir, { recursive: true, force: true }) };
  }
}

/** A minimal glob: `**` any path, `*` within a segment, `?` one character. */
export function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*' && glob[i + 1] === '*') {
      re += glob[i + 2] === '/' ? '(?:.*/)?' : '.*';
      i += glob[i + 2] === '/' ? 2 : 1;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}
