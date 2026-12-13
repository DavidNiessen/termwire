// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import type { TerminalProfile } from '@/lib/ipc';

import {
  DEFAULT_PROFILES_DOC,
  blankProfile,
  defaultProfile,
  isWsl,
  joinArgs,
  mergeDetected,
  moveProfile,
  newTabProfile,
  normalizeProfiles,
  removeProfile,
  setDefault,
  splitArgs,
  tabProfile,
  toggleHidden,
  visibleProfiles,
  type ProfilesDoc,
} from './profiles';

function profile(id: string, patch: Partial<TerminalProfile> = {}): TerminalProfile {
  return { ...blankProfile(id, id.toUpperCase()), program: `/bin/${id}`, ...patch };
}

const doc = (patch: Partial<ProfilesDoc>): ProfilesDoc => ({ ...DEFAULT_PROFILES_DOC, ...patch });

describe('terminal profiles', () => {
  it('picks the default: the chosen visible one, else the first visible one', () => {
    const profiles = [profile('a', { hidden: true }), profile('b'), profile('c')];
    expect(defaultProfile(doc({ profiles, defaultProfile: 'c' }))?.id).toBe('c');
    expect(defaultProfile(doc({ profiles, defaultProfile: 'a' }))?.id).toBe('b');
    expect(defaultProfile(doc({ profiles, defaultProfile: null }))?.id).toBe('b');
    expect(defaultProfile(DEFAULT_PROFILES_DOC)).toBeUndefined();
    expect(visibleProfiles(doc({ profiles })).map((p) => p.id)).toEqual(['b', 'c']);
  });

  it('opens the default profile, or the last used one when New tab is set to it', () => {
    const profiles = [profile('a'), profile('b'), profile('c', { hidden: true })];
    const d = doc({ profiles, defaultProfile: 'a', lastUsed: 'b', newTab: 'last' });
    expect(newTabProfile(d)?.id).toBe('b');
    expect(newTabProfile({ ...d, newTab: 'default' })?.id).toBe('a');
    expect(newTabProfile(doc({ profiles, defaultProfile: 'a', lastUsed: 'b' }))?.id).toBe('a');
    // A profile that was hidden or removed since falls back to the default.
    expect(newTabProfile({ ...d, lastUsed: 'c' })?.id).toBe('a');
    expect(newTabProfile({ ...d, lastUsed: 'gone' })?.id).toBe('a');
  });

  it('adds only new detected profiles and keeps the user’s changes', () => {
    const mine = profile('pwsh', { name: 'My pwsh', hidden: true, detected: true });
    const custom = profile('x');
    const found = [profile('cmd', { detected: true }), profile('pwsh', { detected: true })];
    const first = mergeDetected(DEFAULT_PROFILES_DOC, found);
    expect(first.added).toBe(2);
    expect(first.doc.detected).toBe(true);
    expect(first.doc.defaultProfile).toBe('cmd');
    const again = mergeDetected(doc({ profiles: [custom, mine], defaultProfile: 'x' }), found);
    expect(again.added).toBe(1);
    expect(again.doc.profiles.map((p) => p.id)).toEqual(['x', 'pwsh', 'cmd']);
    expect(again.doc.profiles[1]).toBe(mine);
    expect(again.doc.defaultProfile).toBe('x');
  });

  it('reads stored documents leniently', () => {
    expect(normalizeProfiles(null)).toEqual(DEFAULT_PROFILES_DOC);
    const d = normalizeProfiles({
      profiles: [{ id: 'a', name: 'A', program: 'zsh' }, { id: 'broken' }, 'nope'],
      defaultProfile: 7,
      newTab: 'default',
      detected: true,
    });
    expect(d.profiles).toEqual([
      {
        id: 'a',
        name: 'A',
        program: 'zsh',
        kind: 'custom',
        args: [],
        cwd: null,
        env: [],
        detected: false,
        hidden: false,
        theme: null,
      },
    ]);
    expect(d.defaultProfile).toBeNull();
    expect(d.newTab).toBe('default');
    expect(d.detected).toBe(true);
    expect(normalizeProfiles({ newTab: 'other' }).newTab).toBe('default');
    // `last` was stored by itself before the default changed: only a chosen one is kept.
    expect(normalizeProfiles({ newTab: 'last' }).newTab).toBe('default');
    expect(normalizeProfiles({ newTab: 'last', newTabChosen: true }).newTab).toBe('last');
    const themed = normalizeProfiles({
      profiles: [{ id: 'a', name: 'A', program: 'zsh', theme: 'dracula' }],
    });
    expect(themed.profiles[0]?.theme).toBe('dracula');
  });

  it("keeps the quick terminal's profile, which the core may have moved in", () => {
    expect(DEFAULT_PROFILES_DOC.quickProfile).toBeNull();
    expect(normalizeProfiles({ quickProfile: 'pwsh' }).quickProfile).toBe('pwsh');
    expect(normalizeProfiles({ quickProfile: 3 }).quickProfile).toBeNull();
  });

  it('finds the profile of a local tab', () => {
    const doc = normalizeProfiles({
      profiles: [
        { id: 'a', name: 'A', program: 'zsh' },
        { id: 'b', name: 'B', program: 'bash', theme: 'nord' },
      ],
      defaultProfile: 'b',
    });
    expect(tabProfile(doc, { protocol: 'local', profileId: 'a' })?.id).toBe('a');
    // Without a profile id, the core starts the default profile.
    expect(tabProfile(doc, { protocol: 'local', profileId: undefined })?.theme).toBe('nord');
    expect(tabProfile(doc, { protocol: 'ssh', profileId: 'a' })).toBeUndefined();
    expect(tabProfile(doc, undefined)).toBeUndefined();
  });

  it('splits and joins argument lines', () => {
    expect(splitArgs('  --login   -i ')).toEqual(['--login', '-i']);
    expect(splitArgs('/k call "C:\\Program Files (x86)\\VsDevCmd.bat"')).toEqual([
      '/k',
      'call',
      'C:\\Program Files (x86)\\VsDevCmd.bat',
    ]);
    expect(splitArgs(`-Command 'Write-Host "hi"' ""`)).toEqual(['-Command', 'Write-Host "hi"', '']);
    for (const args of [
      ['-d', 'Ubuntu'],
      ['-NoExit', '-Command', "& { Import-Module 'C:\\a b\\x.dll' }"],
      ['say "hi"', '', 'C:\\x\\'],
    ]) {
      expect(splitArgs(joinArgs(args))).toEqual(args);
    }
  });

  it('recognises WSL profiles', () => {
    expect(isWsl(profile('u', { kind: 'wsl' }))).toBe(true);
    expect(isWsl(profile('u', { program: 'C:\\WINDOWS\\System32\\WSL.EXE' }))).toBe(true);
    expect(isWsl(profile('bash'))).toBe(false);
    expect(isWsl(undefined)).toBe(false);
  });

  it('makes a visible profile the default, never a hidden one', () => {
    const profiles = [profile('a'), profile('b'), profile('c', { hidden: true })];
    const d = doc({ profiles, defaultProfile: 'a' });
    expect(defaultProfile(setDefault(d, 'b'))?.id).toBe('b');
    expect(setDefault(d, 'c')).toBe(d);
    expect(setDefault(d, 'missing')).toBe(d);
  });

  it('keeps the chosen default while it is hidden and restores it when shown', () => {
    const profiles = [profile('a'), profile('b')];
    const hidden = toggleHidden(doc({ profiles, defaultProfile: 'b' }), 'b');
    expect(hidden.defaultProfile).toBe('b');
    expect(defaultProfile(hidden)?.id).toBe('a');
    expect(defaultProfile(toggleHidden(hidden, 'b'))?.id).toBe('b');
  });

  it('moves profiles within the list', () => {
    const d = doc({ profiles: [profile('a'), profile('b'), profile('c')] });
    const ids = (x: ProfilesDoc) => x.profiles.map((p) => p.id);
    expect(ids(moveProfile(d, 'b', -1))).toEqual(['b', 'a', 'c']);
    expect(ids(moveProfile(d, 'b', 1))).toEqual(['a', 'c', 'b']);
    expect(moveProfile(d, 'a', -1)).toBe(d);
    expect(moveProfile(d, 'c', 1)).toBe(d);
  });

  it('forgets a removed profile as the default and the last used one', () => {
    const d = doc({ profiles: [profile('a'), profile('b')], defaultProfile: 'b', lastUsed: 'b' });
    const after = removeProfile(d, 'b');
    expect(after.profiles.map((p) => p.id)).toEqual(['a']);
    expect(after.defaultProfile).toBeNull();
    expect(after.lastUsed).toBeNull();
    expect(removeProfile(d, 'a').defaultProfile).toBe('b');
  });
});
