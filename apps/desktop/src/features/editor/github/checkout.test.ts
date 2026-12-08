// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { checkoutPlan, isCheckedOut, type PullHead, remoteOf } from './checkout';

const gh = { host: 'github.com', owner: 'you', name: 'site' };

function pull(more: Partial<PullHead> = {}): PullHead {
  return {
    number: 12,
    state: 'open',
    headRef: 'feature/dark-mode',
    headOwner: 'you',
    headRepo: 'site',
    crossRepository: false,
    ...more,
  };
}

const fork = pull({ number: 7, headRef: 'main', headOwner: 'bot', crossRepository: true });

const local = (name: string, upstream: string | null = null, current = false) => ({
  name,
  remote: false,
  upstream,
  current,
});
const status = (branch: string | null, upstream: string | null = null) => ({ branch, upstream });

describe('checking out pull requests', () => {
  it('finds the remote that is the repository', () => {
    const remotes = [
      { name: 'fork', url: 'git@github.com:me/site.git', pushUrl: null },
      { name: 'upstream', url: 'https://github.com/You/Site.git', pushUrl: null },
    ];
    expect(remoteOf(remotes, gh)).toBe('upstream');
    expect(remoteOf(remotes.slice(0, 1), gh)).toBeNull();
  });

  it('checks a branch of the repository out as that branch, following it', () => {
    expect(checkoutPlan(pull(), gh, 'origin', [])).toEqual({
      fetchHead: 'feature/dark-mode',
      branch: 'feature/dark-mode',
      target: 'refs/remotes/origin/feature/dark-mode',
      exists: false,
      track: true,
    });
    // A branch that already follows it, the current one first.
    const branches = [
      local('feature/dark-mode', 'origin/feature/dark-mode'),
      local('dark', 'origin/feature/dark-mode', true),
    ];
    expect(checkoutPlan(pull(), gh, 'origin', branches)).toMatchObject({
      branch: 'dark',
      exists: true,
    });
    expect(checkoutPlan(pull(), gh, 'origin', branches.slice(0, 1))).toMatchObject({
      branch: 'feature/dark-mode',
      exists: true,
    });
  });

  it('leaves a same-named branch of something else alone', () => {
    const plan = checkoutPlan(pull(), gh, 'origin', [local('feature/dark-mode', 'mine/x')]);
    expect(plan).toEqual({
      fetchHead: null,
      branch: 'pr/12',
      target: 'refs/remotes/origin/pull/12',
      exists: false,
      track: false,
    });
  });

  it('checks forks and closed pull requests out as pr/<n>', () => {
    expect(checkoutPlan(fork, gh, 'origin', [local('main', 'origin/main', true)])).toEqual({
      fetchHead: null,
      branch: 'pr/7',
      target: 'refs/remotes/origin/pull/7',
      exists: false,
      track: false,
    });
    expect(checkoutPlan(fork, gh, 'origin', [local('pr/7')])).toMatchObject({ exists: true });
    // Once merged, its branch may be gone: a branch following it moves to the pull request's ref.
    const merged = pull({ state: 'merged' });
    expect(checkoutPlan(merged, gh, 'origin', [])).toMatchObject({ branch: 'pr/12' });
    expect(
      checkoutPlan(merged, gh, 'origin', [local('feature/dark-mode', 'origin/feature/dark-mode')]),
    ).toEqual({
      fetchHead: null,
      branch: 'feature/dark-mode',
      target: 'refs/remotes/origin/pull/12',
      exists: true,
      track: true,
    });
  });

  it('knows whether the current branch is the pull request', () => {
    expect(isCheckedOut(status('dark', 'origin/feature/dark-mode'), pull(), gh, 'origin')).toBe(
      true,
    );
    expect(isCheckedOut(status('pr/12'), pull(), gh, null)).toBe(true);
    // Not pushed, pushed elsewhere, detached, or a branch of a fork.
    expect(isCheckedOut(status('feature/dark-mode'), pull(), gh, 'origin')).toBe(false);
    expect(isCheckedOut(status('x', 'fork/feature/dark-mode'), pull(), gh, 'origin')).toBe(false);
    expect(isCheckedOut(status(null), pull(), gh, 'origin')).toBe(false);
    expect(
      isCheckedOut(
        status('x', 'origin/feature/dark-mode'),
        pull({ headOwner: 'ana' }),
        gh,
        'origin',
      ),
    ).toBe(false);
    expect(isCheckedOut(status('main', 'origin/main'), fork, gh, 'origin')).toBe(false);
  });
});
