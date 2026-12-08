// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { folderForUrl, joinFolder, validFolderName } from './clone';

describe('folderForUrl', () => {
  it('names the folder as git does', () => {
    const cases: [string, string | null][] = [
      ['https://github.com/you/site.git', 'site'],
      ['https://github.com/you/site', 'site'],
      ['https://github.com/you/site.git/', 'site'],
      ['  https://github.com/you/site.git  ', 'site'],
      ['git@github.com:you/site.git', 'site'],
      ['git@host:repo', 'repo'],
      ['ssh://git@host:2222/team/app.git', 'app'],
      ['/srv/git/tools.git', 'tools'],
      ['C:\\repos\\tools', 'tools'],
      ['file:///srv/git/x.git', 'x'],
      ['https://host/a/b?x=1', 'b'],
      ['https://host', null],
      ['https://host/.git', null],
      ['', null],
    ];
    for (const [url, name] of cases) expect(folderForUrl(url), url).toBe(name);
  });
});

describe('validFolderName', () => {
  it('takes what the core takes', () => {
    for (const ok of ['site', 'my repo', 'a.b', '-dash', 'ünïcode'])
      expect(validFolderName(ok)).toBe(true);
    for (const bad of [
      '',
      '.',
      '..',
      'a/b',
      'a\\b',
      'x.',
      ' x',
      'a:b',
      'a\nb',
      'a|b',
      'x'.repeat(256),
    ])
      expect(validFolderName(bad), JSON.stringify(bad)).toBe(false);
  });
});

describe('joinFolder', () => {
  it('writes paths as the system there does', () => {
    const local = { type: 'local' } as const;
    const host = { type: 'remote', hostId: 'h' } as const;
    expect(joinFolder(local, '/home/me', 'site')).toBe('/home/me/site');
    expect(joinFolder(local, '/home/me/', 'site')).toBe('/home/me/site');
    expect(joinFolder(local, '/', 'site')).toBe('/site');
    expect(joinFolder(local, 'C:\\code\\', 'site')).toBe('C:\\code\\site');
    expect(joinFolder(local, 'C:\\', 'site')).toBe('C:\\site');
    expect(joinFolder(host, '/srv/', 'site')).toBe('/srv/site');
  });
});
