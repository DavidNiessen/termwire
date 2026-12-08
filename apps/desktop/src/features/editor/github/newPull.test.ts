// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import type { GitStatus } from '@/lib/ipc';

import {
  asPullFile,
  defaultTitle,
  headState,
  messageBody,
  remoteRepo,
  sameRepo,
  upstreamParts,
} from './newPull';

const site = { host: 'github.com', owner: 'you', name: 'site' };

const status = (more: Partial<GitStatus>) => ({
  status: {
    root: '/r',
    branch: 'feature/x',
    commit: 'a'.repeat(40),
    upstream: 'origin/feature/x',
    ahead: 0,
    behind: 0,
    files: [],
    truncated: false,
    operation: null,
    ...more,
  },
});

describe('opening pull requests', () => {
  it('compares repositories regardless of case', () => {
    expect(sameRepo(site, { ...site, owner: 'You', name: 'Site' })).toBe(true);
    expect(sameRepo(site, { ...site, owner: 'ana' })).toBe(false);
    expect(sameRepo(site, { ...site, host: 'ghe.example.com' })).toBe(false);
  });

  it('splits an upstream into its remote and branch', () => {
    const remotes = [{ name: 'origin' }, { name: 'team/fork' }, { name: 'team' }];
    expect(upstreamParts('origin/feature/x', remotes)).toEqual({
      remote: 'origin',
      branch: 'feature/x',
    });
    // The longest remote name that fits.
    expect(upstreamParts('team/fork/main', remotes)).toEqual({
      remote: 'team/fork',
      branch: 'main',
    });
    expect(upstreamParts('elsewhere/main', remotes)).toBeNull();
    expect(upstreamParts(null, remotes)).toBeNull();
  });

  it('finds the GitHub repository of a remote', () => {
    const remotes = [
      { name: 'origin', url: 'git@github.com:ana/site.git', pushUrl: null },
      { name: 'gitlab', url: 'https://gitlab.com/you/site.git', pushUrl: null },
    ];
    expect(remoteRepo(remotes, 'origin', 'github.com')).toMatchObject({
      owner: 'ana',
      name: 'site',
    });
    expect(remoteRepo(remotes, 'gitlab', 'github.com')).toBeNull();
    expect(remoteRepo(remotes, 'missing', 'github.com')).toBeNull();
  });

  it('says where the branch stands', () => {
    expect(headState(status({ upstream: null, ahead: null, behind: null }))).toBe('unpublished');
    expect(headState(status({}))).toBe('pushed');
    expect(headState(status({ ahead: 2 }))).toBe('ahead');
    expect(headState(status({ ahead: 2, behind: 1 }))).toBe('diverged');
    // GitHub has more: the pull request takes those too.
    expect(headState(status({ behind: 3 }))).toBe('pushed');
  });

  it('suggests a title and a description as GitHub does', () => {
    expect(defaultTitle('fix/footer-links', [{ subject: 'Fix the links' }])).toBe('Fix the links');
    expect(defaultTitle('fix/footer-links', [])).toBe('Fix/footer links');
    expect(defaultTitle('add_dark__mode', [{ subject: 'a' }, { subject: 'b' }])).toBe(
      'Add dark mode',
    );
    expect(messageBody('Subject\r\n\r\nThe body\non two lines\n')).toBe('The body\non two lines');
    expect(messageBody('Only a subject')).toBe('');
  });

  it('lists locally compared files as pull request files', () => {
    expect(
      asPullFile({
        path: 'b.txt',
        origPath: 'a.txt',
        change: 'renamed',
        additions: null,
        deletions: 2,
      }),
    ).toEqual({ path: 'b.txt', previous: 'a.txt', change: 'renamed', additions: 0, deletions: 2 });
    expect(
      asPullFile({ path: 'x', origPath: null, change: 'typeChanged', additions: 1, deletions: 1 })
        .change,
    ).toBe('changed');
  });
});
