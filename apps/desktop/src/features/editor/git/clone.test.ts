// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The vault's settings documents, with whether each is device-only. */
const docs = new Map<string, { value: unknown; deviceOnly: boolean }>();
vi.mock('@/lib/ipc', () => ({
  commands: {
    getSettings: (name: string) => Promise.resolve(docs.get(name)?.value ?? null),
    saveSettings: (name: string, value: unknown, deviceOnly: boolean) => {
      docs.set(name, { value, deviceOnly });
      return Promise.resolve(null);
    },
  },
}));

const {
  CLONE_DOC,
  LEGACY_PARENT_KEY,
  folderForUrl,
  joinFolder,
  lastCloneParent,
  rememberCloneParent,
  validFolderName,
} = await import('./clone');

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

describe('the folder of the last clone', () => {
  const local = { type: 'local' as const };
  const remote = { type: 'host' as const, hostId: 'h' } as never;

  beforeEach(() => {
    docs.clear();
    localStorage.clear();
  });

  it('is kept in a device-only vault document', async () => {
    expect(await lastCloneParent(local)).toBeNull();
    await rememberCloneParent(local, '/home/me/code');
    expect(docs.get(CLONE_DOC)).toEqual({
      value: { lastParent: '/home/me/code' },
      deviceOnly: true,
    });
    expect(await lastCloneParent(local)).toBe('/home/me/code');
    expect(localStorage.length).toBe(0);
  });

  it('is only remembered for this computer', async () => {
    await rememberCloneParent(remote, '/srv');
    expect(docs.size).toBe(0);
    await rememberCloneParent(local, '/home/me/code');
    expect(await lastCloneParent(remote)).toBeNull();
  });

  it('moves out of the browser storage into the first vault that asks', async () => {
    localStorage.setItem(LEGACY_PARENT_KEY, 'C:\\Users\\me\\src');
    expect(await lastCloneParent(local)).toBe('C:\\Users\\me\\src');
    expect(localStorage.getItem(LEGACY_PARENT_KEY)).toBeNull();
    expect(docs.get(CLONE_DOC)?.deviceOnly).toBe(true);
    // Another vault starts without it.
    docs.clear();
    expect(await lastCloneParent(local)).toBeNull();
  });

  it('prefers what the vault has over an old folder', async () => {
    await rememberCloneParent(local, '/home/me/new');
    localStorage.setItem(LEGACY_PARENT_KEY, '/home/me/old');
    expect(await lastCloneParent(local)).toBe('/home/me/new');
  });
});
