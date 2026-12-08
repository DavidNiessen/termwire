// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { GitStatus } from '@/lib/ipc';

const gitOriginal = vi.fn<(source: unknown, path: string, rev: string) => Promise<string | null>>();
const showDiff = vi.fn<(...a: unknown[]) => void>();
const toastInfo = vi.fn<(...a: unknown[]) => void>();

vi.mock('@/lib/ipc', () => ({
  commands: {
    gitOriginal: (source: unknown, path: string, rev: string) => gitOriginal(source, path, rev),
    gitStatus: () => Promise.resolve(null),
  },
  errorMessage: (e: unknown) => String(e),
  sourceKey: (s: { type: string }) => s.type,
}));
vi.mock('sonner', () => ({ toast: { info: toastInfo, error: vi.fn() } }));
vi.mock('../diff', () => ({ showDiff: (...a: unknown[]) => showDiff(...a) }));
vi.mock('../documents', () => ({ ensureDoc: () => 'doc-1', newSnapshot: () => 'snap' }));

const { comparableWithHead, compareWithHead } = await import('./actions');
const { buildRepo, useGit } = await import('./status');

const local = { type: 'local' } as const;
const files: GitStatus['files'] = [
  { path: 'src/app.ts', origPath: null, staged: null, unstaged: 'modified', conflict: null },
  { path: 'both.ts', origPath: null, staged: 'modified', unstaged: 'modified', conflict: null },
  { path: 'css/style.css', origPath: null, staged: 'modified', unstaged: null, conflict: null },
  {
    path: 'src/new-name.ts',
    origPath: 'src/old-name.ts',
    staged: 'renamed',
    unstaged: null,
    conflict: null,
  },
  { path: 'new.md', origPath: null, staged: 'added', unstaged: null, conflict: null },
  { path: 'gone.ts', origPath: null, staged: null, unstaged: 'deleted', conflict: null },
  { path: 'merge.rs', origPath: null, staged: null, unstaged: 'conflicted', conflict: null },
  { path: 'notes/', origPath: null, staged: null, unstaged: 'untracked', conflict: null },
  { path: 'todo.md', origPath: null, staged: null, unstaged: 'untracked', conflict: null },
];
const repo = buildRepo(local, {
  root: '/home/you/site',
  branch: 'main',
  commit: 'abc1234',
  upstream: null,
  ahead: null,
  behind: null,
  files,
  truncated: false,
  operation: null,
});
const file = (path: string) => files.find((f) => f.path === path) ?? null;

beforeEach(() => {
  gitOriginal.mockReset();
  showDiff.mockReset();
  toastInfo.mockReset();
  useGit.setState({ repos: { [repo.key]: repo }, folders: {} });
});

describe('compare with HEAD', () => {
  it('is offered for files with a version in the last commit', () => {
    expect(comparableWithHead(file('src/app.ts'))).toBe(true);
    expect(comparableWithHead(file('both.ts'))).toBe(true);
    expect(comparableWithHead(file('css/style.css'))).toBe(true);
    expect(comparableWithHead(file('src/new-name.ts'))).toBe(true);
    expect(comparableWithHead(file('merge.rs'))).toBe(true);
    // Nothing to compare with, or nothing to compare.
    expect(comparableWithHead(file('new.md'))).toBe(false);
    expect(comparableWithHead(file('gone.ts'))).toBe(false);
    expect(comparableWithHead(file('notes/'))).toBe(false);
    expect(comparableWithHead(file('todo.md'))).toBe(false);
    expect(comparableWithHead(null)).toBe(false);
  });

  it('compares the file with its last commit, all changes at once', async () => {
    gitOriginal.mockResolvedValue('committed');
    await compareWithHead({ source: local, path: '/home/you/site/both.ts' }, 'pane-1');
    expect(gitOriginal).toHaveBeenCalledWith(local, '/home/you/site/both.ts', 'head');
    expect(showDiff).toHaveBeenCalledWith(
      'diff:git-head\nlocal\n/home/you/site/both.ts',
      expect.any(String),
      expect.objectContaining({ kind: 'text', text: 'committed' }),
      'doc-1',
      'pane-1',
    );
  });

  it('compares a renamed file with its version under the old name', async () => {
    gitOriginal.mockResolvedValue('old text');
    await compareWithHead({ source: local, path: '/home/you/site/src/new-name.ts' });
    expect(gitOriginal).toHaveBeenCalledWith(local, '/home/you/site/src/old-name.ts', 'head');
    expect(showDiff).toHaveBeenCalledOnce();
  });

  it('says so when the last commit does not have the file', async () => {
    gitOriginal.mockResolvedValue(null);
    await compareWithHead({ source: local, path: '/home/you/site/new.md' });
    expect(showDiff).not.toHaveBeenCalled();
    expect(toastInfo).toHaveBeenCalledOnce();
  });
});
