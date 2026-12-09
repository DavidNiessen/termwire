// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import type { GitStatus } from '@/lib/ipc';

import {
  buildRepo,
  decorationFor,
  fileStatus,
  joinRepoPath,
  normPath,
  refsMoved,
  repoFor,
} from './status';

const local = { type: 'local' } as const;

function status(root: string, files: GitStatus['files']): GitStatus {
  return {
    root,
    branch: 'main',
    commit: 'abc1234',
    upstream: null,
    ahead: null,
    behind: null,
    files,
    truncated: false,
    operation: null,
  };
}

const repo = buildRepo(
  local,
  status('/home/you/site', [
    { path: 'src/app.ts', origPath: null, staged: null, unstaged: 'modified', conflict: null },
    { path: 'src/deep/gone.ts', origPath: null, staged: null, unstaged: 'deleted', conflict: null },
    { path: 'new.md', origPath: null, staged: 'added', unstaged: null, conflict: null },
    { path: 'both.ts', origPath: null, staged: 'modified', unstaged: 'modified', conflict: null },
    { path: 'merge.rs', origPath: null, staged: null, unstaged: 'conflicted', conflict: null },
    { path: 'notes/', origPath: null, staged: null, unstaged: 'untracked', conflict: null },
  ]),
);

describe('git status', () => {
  it('decorates changed files like VS Code', () => {
    expect(decorationFor(repo, '/home/you/site/src/app.ts', false)).toEqual({
      letter: 'M',
      tone: 'warning',
      change: 'modified',
    });
    expect(decorationFor(repo, '/home/you/site/new.md', false)?.letter).toBe('A');
    expect(decorationFor(repo, '/home/you/site/merge.rs', false)).toMatchObject({
      letter: 'C',
      tone: 'danger',
    });
    expect(decorationFor(repo, '/home/you/site/notes/todo.txt', false)?.letter).toBe('U');
    expect(decorationFor(repo, '/home/you/site/index.html', false)).toBeNull();
    expect(decorationFor(null, '/home/you/site/src/app.ts', false)).toBeNull();
  });

  it('marks folders with changes inside, with the strongest colour', () => {
    expect(decorationFor(repo, '/home/you/site/src', true)).toMatchObject({
      letter: null,
      tone: 'danger',
    });
    expect(decorationFor(repo, '/home/you/site/src/deep', true)?.tone).toBe('danger');
    expect(decorationFor(repo, '/home/you/site', true)?.tone).toBe('danger');
    expect(decorationFor(repo, '/home/you/site/notes', true)).toMatchObject({ tone: 'success' });
    expect(decorationFor(repo, '/home/you/site/assets', true)).toBeNull();
    expect(decorationFor(repo, '/home/you', true)).toBeNull();
  });

  it('finds the innermost repository of a path', () => {
    const inner = buildRepo(local, status('/home/you/site/vendor/lib', []));
    const host = buildRepo({ type: 'remote', hostId: 'h' }, status('/home/you/site', []));
    const repos = { [repo.key]: repo, [inner.key]: inner, [host.key]: host };
    expect(repoFor(local, '/home/you/site/src/app.ts', repos)).toBe(repo);
    expect(repoFor(local, '/home/you/site/vendor/lib/x.c', repos)).toBe(inner);
    expect(repoFor(local, '/home/you/other.txt', repos)).toBeNull();
    expect(repoFor({ type: 'remote', hostId: 'h' }, '/home/you/site/a', repos)).toBe(host);
    expect(repoFor(local, '/home/you/sitewide/a', repos)).toBeNull();
  });

  it('gives a file its staged and unstaged change', () => {
    expect(fileStatus(repo, '/home/you/site/both.ts')).toMatchObject({
      staged: 'modified',
      unstaged: 'modified',
    });
    expect(fileStatus(repo, '/home/you/site/notes/a/b.txt')).toMatchObject({
      path: 'notes/a/b.txt',
      unstaged: 'untracked',
    });
  });

  it('handles Windows paths', () => {
    const win = buildRepo(
      local,
      status('C:\\code\\repo', [
        { path: 'src/main.rs', origPath: null, staged: null, unstaged: 'modified', conflict: null },
      ]),
    );
    expect(decorationFor(win, 'C:\\code\\repo\\src\\main.rs', false)?.letter).toBe('M');
    expect(decorationFor(win, 'C:\\code\\repo\\src', true)?.tone).toBe('warning');
    expect(joinRepoPath('C:\\code\\repo', 'src/main.rs')).toBe('C:\\code\\repo\\src\\main.rs');
    expect(joinRepoPath('/', 'a/b')).toBe('/a/b');
    expect(joinRepoPath('/srv/x', 'dir/')).toBe('/srv/x/dir');
    expect(normPath('C:\\a\\')).toBe('C:/a');
  });
});

describe('refs moving', () => {
  const base = status('/home/you/site', []);
  it('moves with a commit, a checkout, a fetch or a new upstream', () => {
    expect(refsMoved(base, { ...base, commit: 'def5678' })).toBe(true);
    expect(refsMoved(base, { ...base, branch: 'feature' })).toBe(true);
    expect(refsMoved(base, { ...base, behind: 2 })).toBe(true);
    expect(refsMoved(base, { ...base, ahead: 1 })).toBe(true);
    expect(refsMoved(base, { ...base, upstream: 'origin/main' })).toBe(true);
  });
  it('stays when only files changed', () => {
    expect(
      refsMoved(base, {
        ...base,
        files: [
          { path: 'a.ts', origPath: null, staged: null, unstaged: 'modified', conflict: null },
        ],
      }),
    ).toBe(false);
  });
});
