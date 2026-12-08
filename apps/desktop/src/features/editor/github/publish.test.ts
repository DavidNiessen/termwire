// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { remoteNameFor, repoNameFor, validRepoName } from './publish';

describe('publishing to GitHub', () => {
  it('names the repository after its folder, as GitHub would', () => {
    expect(repoNameFor('site')).toBe('site');
    expect(repoNameFor('My Site (old)')).toBe('My-Site-old');
    expect(repoNameFor('  über-projekt ')).toBe('ber-projekt');
    expect(repoNameFor('tools.git')).toBe('tools');
    expect(repoNameFor('..')).toBe('');
    expect(repoNameFor('x'.repeat(150))).toHaveLength(100);
  });

  it('takes only names GitHub takes', () => {
    expect(validRepoName('site')).toBe(true);
    expect(validRepoName('my.site_2-x')).toBe(true);
    expect(validRepoName('my site')).toBe(false);
    expect(validRepoName('site.GIT')).toBe(false);
    expect(validRepoName('.')).toBe(false);
    expect(validRepoName('')).toBe(false);
    expect(validRepoName('x'.repeat(101))).toBe(false);
  });

  it('adds the new remote as origin, or beside it', () => {
    expect(remoteNameFor([])).toBe('origin');
    expect(remoteNameFor(['origin'])).toBe('github');
    expect(remoteNameFor(['origin', 'github', 'github-2'])).toBe('github-3');
  });
});
