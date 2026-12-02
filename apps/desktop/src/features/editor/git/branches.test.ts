// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import type { GitBranch } from '@/lib/ipc';

import { branchNameProblem, localNameOf, overwrittenFiles, switchTargetOf } from './branches';

const branch = (name: string, remote = false): GitBranch => ({
  name,
  refname: `refs/${remote ? 'remotes' : 'heads'}/${name}`,
  remote,
  current: false,
  upstream: null,
  ahead: null,
  behind: null,
  gone: false,
  time: 0,
});

describe('branch names', () => {
  it('accepts what git accepts', () => {
    for (const ok of ['main', 'feature/x', 'fix-1.2', 'ü/ñ', 'a@b'])
      expect(branchNameProblem(ok, []), ok).toBeNull();
  });

  it('refuses options, revision expressions and reserved characters', () => {
    expect(branchNameProblem('', [])).toBe('branchNameEmpty');
    for (const bad of [
      '-f',
      '@',
      'HEAD',
      'a..b',
      '@{-1}',
      'a b',
      'a\tb',
      'x^',
      'x~1',
      'a:b',
      'a?',
      'a*',
      'a[b',
      'a\\b',
      '/a',
      'a/',
      'a//b',
      '.a',
      'a/.b',
      'a.',
      'a.lock',
    ])
      expect(branchNameProblem(bad, []), bad).toBe('branchNameInvalid');
  });

  it('refuses the name of an existing local branch', () => {
    const all = [branch('main'), branch('origin/next', true)];
    expect(branchNameProblem('main', all)).toBe('branchNameTaken');
    expect(branchNameProblem('origin/next', all)).toBeNull();
  });
});

describe('switch targets', () => {
  it('switches to local branches as they are', () => {
    expect(switchTargetOf(branch('dev'), [])).toEqual({ branch: 'dev', start: null, track: false });
  });

  it('checks remote branches out as tracking branches', () => {
    const remote = branch('origin/release/1.0', true);
    expect(localNameOf(remote)).toBe('release/1.0');
    expect(switchTargetOf(remote, [remote])).toEqual({
      branch: 'release/1.0',
      start: 'refs/remotes/origin/release/1.0',
      track: true,
    });
    // An existing local branch of that name is used instead.
    expect(switchTargetOf(remote, [remote, branch('release/1.0')])).toEqual({
      branch: 'release/1.0',
      start: null,
      track: false,
    });
  });
});

describe('overwritten files', () => {
  it('reads the files out of the error', () => {
    const msg =
      'git switch: error: Your local changes to the following files would be overwritten by checkout:\napp.ts\nsrc/x.ts\nPlease commit your changes or stash them before you switch branches.\nerror: The following untracked working tree files would be overwritten by checkout:\nnew.md\nAborting';
    expect(overwrittenFiles(msg)).toEqual(['app.ts', 'src/x.ts', 'new.md']);
    expect(overwrittenFiles('git switch: fatal: other')).toEqual([]);
  });
});
