// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import type { GitHubStatus, PullSummary } from '@/lib/ipc';

import type { Repo } from '../git/status';
import { accessOf, loginCommand } from './GitHubGate';
import { resolveLink } from './GitHubMarkdown';
import { checksLook, epochOf, isCurrentPull, pullDocId, pullLook } from './pulls';

const gh = { remote: 'origin', repo: { host: 'github.com', owner: 'you', name: 'site' } };

function pull(more: Partial<PullSummary> = {}): PullSummary {
  return {
    number: 12,
    title: 'Add a dark mode',
    url: 'https://github.com/you/site/pull/12',
    state: 'open',
    draft: false,
    author: 'ana',
    createdAt: '2026-03-01T10:00:00Z',
    updatedAt: '2026-03-02T10:00:00Z',
    headRef: 'feature/dark-mode',
    headOwner: 'you',
    headRepo: 'site',
    crossRepository: false,
    baseRef: 'main',
    comments: 0,
    review: null,
    checks: null,
    labels: [],
    ...more,
  };
}

const repo = (branch: string | null, upstream: string | null) =>
  ({ status: { branch, upstream } }) as unknown as Repo;

describe('pull requests', () => {
  it('names documents and reads times', () => {
    expect(pullDocId(gh.repo, 12)).toBe('pull:github.com/you/site#12');
    expect(epochOf('1970-01-01T00:01:00Z')).toBe(60);
  });

  it('says how a pull request and its checks look', () => {
    expect(pullLook(pull())).toBe('open');
    expect(pullLook(pull({ draft: true }))).toBe('draft');
    expect(pullLook(pull({ state: 'merged' }))).toBe('merged');
    expect(pullLook(pull({ state: 'closed', draft: true }))).toBe('closed');
    expect(checksLook(null)).toBeNull();
    expect(checksLook('skipped')).toBe('success');
    expect(checksLook('cancelled')).toBe('failure');
    expect(checksLook('pending')).toBe('pending');
  });

  it('finds the pull request of the checked-out branch', () => {
    expect(isCurrentPull(pull(), repo('dark', 'origin/feature/dark-mode'), gh)).toBe(true);
    // Not pushed, pushed elsewhere, or a same-named branch of a fork.
    expect(isCurrentPull(pull(), repo('feature/dark-mode', null), gh)).toBe(false);
    expect(isCurrentPull(pull(), repo('x', 'fork/feature/dark-mode'), gh)).toBe(false);
    expect(
      isCurrentPull(pull({ headOwner: 'ana' }), repo('x', 'origin/feature/dark-mode'), gh),
    ).toBe(false);
  });
});

describe('the GitHub CLI', () => {
  const status = (more: Partial<GitHubStatus>): GitHubStatus => ({
    installed: true,
    version: '2.89.0',
    tooOld: false,
    accounts: [],
    ...more,
  });
  const account = (host: string, ok: boolean, active = true) => ({
    host,
    login: 'you',
    active,
    ok,
    protocol: 'https',
  });

  it('says what it allows on a host', () => {
    expect(accessOf(undefined, 'github.com')).toBe('loading');
    expect(accessOf(status({ installed: false }), 'github.com')).toBe('missing');
    expect(accessOf(status({ tooOld: true }), 'github.com')).toBe('ok');
    expect(accessOf(status({ accounts: [account('ghe.io', true)] }), 'github.com')).toBe(
      'loggedOut',
    );
    expect(accessOf(status({ accounts: [account('github.com', false)] }), 'github.com')).toBe(
      'broken',
    );
    expect(
      accessOf(
        status({ accounts: [account('github.com', false, false), account('github.com', true)] }),
        'github.com',
      ),
    ).toBe('ok');
  });

  it('logs in to the host, and only to a host', () => {
    expect(loginCommand('github.com')).toBe('gh auth login');
    expect(loginCommand('ghe.example.com')).toBe('gh auth login --hostname ghe.example.com');
    expect(loginCommand('x; rm -rf ~')).toBe('gh auth login');
  });
});

describe('links in GitHub markdown', () => {
  const base = 'https://github.com/you/site/pull/12';
  it('resolves against the page and keeps to the web', () => {
    expect(resolveLink('files', `${base}/`)?.href).toBe(`${base}/files`);
    expect(resolveLink('/you/site/issues/4', base)?.href).toBe(
      'https://github.com/you/site/issues/4',
    );
    expect(resolveLink('mailto:a@b.c', base)?.protocol).toBe('mailto:');
    expect(resolveLink('javascript:alert(1)', base)).toBeNull();
    expect(resolveLink('file:///etc/passwd', base)).toBeNull();
  });
});
