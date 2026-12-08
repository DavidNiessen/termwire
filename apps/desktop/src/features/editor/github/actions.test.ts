// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import type { PullDetail } from '@/lib/ipc';

import { canDeleteBranch, mergeDefaults } from './actions';

const detail = (more: {
  pull?: Partial<PullDetail['pull']>;
  detail?: Partial<PullDetail>;
}): PullDetail =>
  ({
    pull: {
      number: 12,
      title: 'Add a dark mode',
      headRef: 'feature/dark-mode',
      headOwner: 'you',
      crossRepository: false,
      ...more.pull,
    },
    viewerCanPush: true,
    headRefExists: true,
    commitCount: 2,
    commits: [{ headline: 'Add the colours' }, { headline: 'Follow the system' }],
    ...more.detail,
  }) as PullDetail;

describe('acting on pull requests', () => {
  it('writes the commit GitHub would make for each way of merging', () => {
    const d = detail({});
    expect(mergeDefaults(d, 'squash')).toEqual({
      title: 'Add a dark mode (#12)',
      message: '* Add the colours\n* Follow the system',
    });
    expect(mergeDefaults(d, 'merge')).toEqual({
      title: 'Merge pull request #12 from you/feature/dark-mode',
      message: 'Add a dark mode',
    });
    // One commit squashed: its message is GitHub's to fill in.
    expect(mergeDefaults(detail({ detail: { commitCount: 1 } }), 'squash').message).toBe('');
    expect(mergeDefaults(detail({ pull: { headOwner: null } }), 'merge').title).toBe(
      'Merge pull request #12 from feature/dark-mode',
    );
  });

  it('offers to delete only a branch of the repository that is still there', () => {
    expect(canDeleteBranch(detail({}))).toBe(true);
    expect(canDeleteBranch(detail({ pull: { crossRepository: true } }))).toBe(false);
    expect(canDeleteBranch(detail({ detail: { viewerCanPush: false } }))).toBe(false);
    expect(canDeleteBranch(detail({ detail: { headRefExists: false } }))).toBe(false);
  });
});
