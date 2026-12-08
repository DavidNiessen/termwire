// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import {
  blobUrl,
  commitUrl,
  isGitHubHost,
  linkRef,
  parseGitHubRemote,
  pickGitHubRemote,
  pullUrl,
  repoUrl,
  selectedLines,
  treeUrl,
} from './remote';

const site = { host: 'github.com', owner: 'you', name: 'site' };

describe('parseGitHubRemote', () => {
  it('reads the ways git writes a GitHub remote', () => {
    for (const url of [
      'https://github.com/you/site.git',
      'https://github.com/you/site',
      'https://you@github.com/you/site.git/',
      'http://github.com/you/site.git',
      'git@github.com:you/site.git',
      'github.com:you/site',
      'ssh://git@github.com/you/site.git',
      'ssh://git@ssh.github.com:443/you/site.git',
      'git://github.com/you/site.git',
      'git+ssh://git@github.com/you/site',
      ' https://GitHub.com/you/site.git\n',
    ]) {
      expect(parseGitHubRemote(url), url).toEqual(site);
    }
  });

  it('knows Enterprise hosts', () => {
    expect(parseGitHubRemote('git@acme.ghe.com:team/app.git')).toEqual({
      host: 'acme.ghe.com',
      owner: 'team',
      name: 'app',
    });
    expect(parseGitHubRemote('https://git.acme.dev/team/app.git')).toBeNull();
    expect(parseGitHubRemote('https://git.acme.dev/team/app.git', ['git.acme.dev'])).toEqual({
      host: 'git.acme.dev',
      owner: 'team',
      name: 'app',
    });
    expect(isGitHubHost('GITHUB.COM')).toBe(true);
  });

  it('refuses what is not a GitHub repository', () => {
    for (const url of [
      'https://gitlab.com/you/site.git',
      'https://github.com/you',
      'https://github.com/you/site/extra',
      '/home/you/repos/site.git',
      'C:\\repos\\site',
      '../site.git',
      'https://github.com/you/si te.git',
    ]) {
      expect(parseGitHubRemote(url), url).toBeNull();
    }
  });
});

describe('pickGitHubRemote', () => {
  const remotes = [
    { name: 'mirror', url: 'https://gitlab.com/you/site.git' },
    { name: 'fork', url: 'git@github.com:me/site.git' },
    { name: 'origin', url: 'https://github.com/you/site.git' },
  ];
  it("prefers the upstream's remote, then origin, then any on GitHub", () => {
    expect(pickGitHubRemote(remotes, 'fork/main')?.remote).toBe('fork');
    expect(pickGitHubRemote(remotes, 'mirror/main')?.remote).toBe('origin');
    expect(pickGitHubRemote(remotes, null)?.repo).toEqual(site);
    expect(pickGitHubRemote([remotes[0]!, remotes[1]!], null)?.remote).toBe('fork');
    expect(pickGitHubRemote([remotes[0]!], null)).toBeNull();
  });
});

describe('links', () => {
  it('builds the pages of a repository', () => {
    expect(repoUrl(site)).toBe('https://github.com/you/site');
    expect(treeUrl(site, 'feature/dark mode')).toBe(
      'https://github.com/you/site/tree/feature/dark%20mode',
    );
    expect(treeUrl(site, 'main', 'src/lib/')).toBe('https://github.com/you/site/tree/main/src/lib');
    expect(blobUrl(site, 'main', 'src/a#b.ts')).toBe(
      'https://github.com/you/site/blob/main/src/a%23b.ts',
    );
    expect(blobUrl(site, 'main', 'app.ts', { start: 4, end: 4 })).toBe(
      'https://github.com/you/site/blob/main/app.ts#L4',
    );
    expect(blobUrl(site, 'abc1234', 'app.ts', { start: 4, end: 9 })).toBe(
      'https://github.com/you/site/blob/abc1234/app.ts#L4-L9',
    );
    expect(commitUrl(site, 'abc1234')).toBe('https://github.com/you/site/commit/abc1234');
    expect(pullUrl(site, 12)).toBe('https://github.com/you/site/pull/12');
  });

  it('links to the branch on GitHub, and to the commit once it is pushed', () => {
    const s = { branch: 'main', commit: 'abc1234', upstream: 'origin/main', ahead: 0 };
    expect(linkRef(s, 'origin')).toEqual({ branch: 'main', permalink: 'abc1234' });
    expect(linkRef({ ...s, ahead: 2 }, 'origin')).toEqual({ branch: 'main', permalink: 'main' });
    expect(linkRef({ ...s, upstream: 'fork/main' }, 'origin')).toEqual({
      branch: 'abc1234',
      permalink: 'abc1234',
    });
    expect(linkRef({ ...s, branch: null, upstream: null }, 'origin').branch).toBe('abc1234');
  });
});

describe('selectedLines', () => {
  it('leaves out the line a selection ends at the start of', () => {
    expect(selectedLines({ startLineNumber: 2, endLineNumber: 2, endColumn: 5 })).toEqual({
      start: 2,
      end: 2,
    });
    expect(selectedLines({ startLineNumber: 2, endLineNumber: 5, endColumn: 1 })).toEqual({
      start: 2,
      end: 4,
    });
    expect(selectedLines({ startLineNumber: 2, endLineNumber: 5, endColumn: 3 })).toEqual({
      start: 2,
      end: 5,
    });
  });
});
