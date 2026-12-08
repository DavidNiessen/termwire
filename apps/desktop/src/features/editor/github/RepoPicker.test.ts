// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import type { GitHubStatus, MyRepo } from '@/lib/ipc';

import { cloneUrl, filterRepos, loggedInHosts, pickHost } from './RepoPicker';

const account = (host: string, protocol: string | null, active = true) => ({
  host,
  login: 'you',
  active,
  ok: true,
  protocol,
});

const status = (accounts: ReturnType<typeof account>[]) =>
  ({ installed: true, version: '2.89.0', tooOld: false, accounts }) as GitHubStatus;

const repo = (owner: string, name: string, description: string | null = null): MyRepo => ({
  owner,
  name,
  description,
  private: false,
  fork: false,
  archived: false,
  pushedAt: null,
});

describe('picking a repository of the account', () => {
  it('lists the hosts logged in to, github.com first', () => {
    expect(
      loggedInHosts(
        status([
          account('ghe.acme.dev', 'https'),
          account('github.com', 'https'),
          account('github.com', 'ssh', false),
        ]),
      ),
    ).toEqual(['github.com', 'ghe.acme.dev']);
    expect(loggedInHosts(undefined)).toEqual([]);
  });

  it('works on the chosen host while it is logged in, else the first one', () => {
    const hosts = ['github.com', 'ghe.acme.dev'];
    expect(pickHost(hosts, null)).toEqual({ host: 'github.com', loggedIn: true });
    expect(pickHost(hosts, 'ghe.acme.dev')).toEqual({ host: 'ghe.acme.dev', loggedIn: true });
    // A host logged out of meanwhile, or one that only contains a logged-in one, is not kept.
    expect(pickHost(hosts, 'gone.example')).toEqual({ host: 'github.com', loggedIn: true });
    expect(pickHost(hosts, 'evil-github.com')).toEqual({ host: 'github.com', loggedIn: true });
    expect(pickHost([], null)).toEqual({ host: 'github.com', loggedIn: false });
  });

  it('clones over the protocol the active account uses for git', () => {
    const r = { host: 'github.com', owner: 'you', name: 'site' };
    expect(cloneUrl(status([account('github.com', 'https')]), r)).toBe(
      'https://github.com/you/site.git',
    );
    expect(
      cloneUrl(status([account('github.com', 'https', false), account('github.com', 'ssh')]), r),
    ).toBe('git@github.com:you/site.git');
    expect(cloneUrl(undefined, r)).toBe('https://github.com/you/site.git');
  });

  it('finds repositories by every word, in their name, owner or description', () => {
    const all = [
      repo('you', 'site', 'My Site'),
      repo('acme', 'api', 'The API'),
      repo('you', 'api'),
    ];
    expect(filterRepos(all, '', null)).toHaveLength(3);
    expect(filterRepos(all, 'API', null).map((r) => r.owner)).toEqual(['acme', 'you']);
    expect(filterRepos(all, 'acme the', null)).toHaveLength(1);
    expect(filterRepos(all, 'you/si', null)).toHaveLength(1);
    expect(filterRepos(all, 'api', 'you')).toEqual([repo('you', 'api')]);
  });
});
