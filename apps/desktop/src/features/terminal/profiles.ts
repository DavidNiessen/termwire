// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Terminal profiles: the local shells a new tab can start (PowerShell, cmd, Git Bash, WSL
 * distributions, zsh, …). They are kept in the device-only vault settings document
 * `terminalProfiles` (encrypted like the rest of the vault, never synced: they name programs on
 * this computer), filled by detection on first use and edited in Settings → Terminal. The core
 * reads the same document when it starts a local terminal (`sessions/profiles.rs`).
 */
import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';

import { commands, type ProfileKind, type TerminalProfile } from '@/lib/ipc';
import { queryClient } from '@/lib/queries';
import type { TerminalTab } from '@/stores/app';

export const PROFILES_DOC = 'terminalProfiles';

export interface ProfilesDoc {
  /** In menu order. */
  profiles: TerminalProfile[];
  /** Id of the default profile; `null`: the first visible one. */
  defaultProfile: string | null;
  /** What New tab (Ctrl+T / ⌘T) opens: the default profile, or the profile used last. */
  newTab: 'last' | 'default';
  /**
   * `newTab` was picked by the user. Before the default became `default`, `last` was stored
   * without being chosen: such a document opens the default.
   */
  newTabChosen: boolean;
  /** Id of the profile a local tab was last opened with. */
  lastUsed: string | null;
  /** Detection ran on this device (it runs once by itself, then on request). */
  detected: boolean;
  /**
   * Id of the profile the quick terminal's shell starts with; `null`: the default profile. Kept
   * here, not with the quick terminal's other settings (which work before the vault is
   * unlocked), because profiles belong to the vault.
   */
  quickProfile: string | null;
}

export const DEFAULT_PROFILES_DOC: ProfilesDoc = {
  profiles: [],
  defaultProfile: null,
  newTab: 'default',
  newTabChosen: false,
  lastUsed: null,
  detected: false,
  quickProfile: null,
};

const KEY = ['settings', PROFILES_DOC];

/** A stored profile: id, name and program are required, the rest has defaults. */
type StoredProfile = Pick<TerminalProfile, 'id' | 'name' | 'program'> &
  Partial<Record<Exclude<keyof TerminalProfile, 'id' | 'name' | 'program'>, unknown>>;

function isProfile(p: unknown): p is StoredProfile {
  if (typeof p !== 'object' || p === null) return false;
  const o = p as Record<string, unknown>;
  return typeof o.id === 'string' && typeof o.name === 'string' && typeof o.program === 'string';
}

/** Every profile kind (icon), in the order the profile editor lists them. */
export const PROFILE_KINDS: ProfileKind[] = [
  'windowsPowerShell',
  'powerShell',
  'cmd',
  'gitBash',
  'wsl',
  'devPowerShell',
  'devCmd',
  'bash',
  'zsh',
  'fish',
  'sh',
  'custom',
];

const KINDS = new Set<string>(PROFILE_KINDS);

function isEnvVar(e: unknown): e is TerminalProfile['env'][number] {
  if (typeof e !== 'object' || e === null) return false;
  const o = e as Record<string, unknown>;
  return typeof o.name === 'string' && typeof o.value === 'string';
}

/** The document as stored, with defaults for anything missing or malformed. */
export function normalizeProfiles(value: unknown): ProfilesDoc {
  if (typeof value !== 'object' || value === null) return DEFAULT_PROFILES_DOC;
  const v = value as Partial<Record<keyof ProfilesDoc, unknown>>;
  const str = (x: unknown) => (typeof x === 'string' ? x : null);
  return {
    profiles: Array.isArray(v.profiles)
      ? v.profiles.filter(isProfile).map((p): TerminalProfile => ({
          id: p.id,
          name: p.name,
          program: p.program,
          kind:
            typeof p.kind === 'string' && KINDS.has(p.kind) ? (p.kind as ProfileKind) : 'custom',
          args: Array.isArray(p.args)
            ? p.args.filter((a): a is string => typeof a === 'string')
            : [],
          cwd: typeof p.cwd === 'string' ? p.cwd : null,
          env: Array.isArray(p.env) ? p.env.filter(isEnvVar) : [],
          detected: p.detected === true,
          hidden: p.hidden === true,
          theme: typeof p.theme === 'string' && p.theme ? p.theme : null,
        }))
      : [],
    defaultProfile: str(v.defaultProfile),
    newTab: v.newTab === 'last' && v.newTabChosen === true ? 'last' : 'default',
    newTabChosen: v.newTabChosen === true,
    lastUsed: str(v.lastUsed),
    detected: v.detected === true,
    quickProfile: str(v.quickProfile),
  };
}

async function fetchProfiles(): Promise<ProfilesDoc> {
  return normalizeProfiles(await commands.getSettings(PROFILES_DOC));
}

/** The profiles document (loaded on first use). */
export function useProfiles(): ProfilesDoc {
  return useQuery({ queryKey: KEY, queryFn: fetchProfiles }).data ?? DEFAULT_PROFILES_DOC;
}

/** The profiles document as last loaded, for keyboard shortcuts and other non-React code. */
export function currentProfiles(): ProfilesDoc {
  return queryClient.getQueryData<ProfilesDoc>(KEY) ?? DEFAULT_PROFILES_DOC;
}

/** Stores `doc` (device-only). */
export async function saveProfiles(doc: ProfilesDoc): Promise<void> {
  queryClient.setQueryData(KEY, doc);
  await commands.saveSettings(PROFILES_DOC, doc, true);
}

/** Changes the profiles document. */
export function updateProfiles(change: (doc: ProfilesDoc) => ProfilesDoc): Promise<void> {
  return saveProfiles(change(currentProfiles()));
}

/** Profiles shown in the new-tab menus, in order. */
export function visibleProfiles(doc: ProfilesDoc): TerminalProfile[] {
  return doc.profiles.filter((p) => !p.hidden);
}

/** The default profile: the chosen one if it is visible, else the first visible one. */
export function defaultProfile(doc: ProfilesDoc): TerminalProfile | undefined {
  const visible = visibleProfiles(doc);
  return visible.find((p) => p.id === doc.defaultProfile) ?? visible[0];
}

/** The profile New tab opens: the one used last (unless set to the default) or the default. */
export function newTabProfile(doc: ProfilesDoc): TerminalProfile | undefined {
  if (doc.newTab === 'last') {
    const last = visibleProfiles(doc).find((p) => p.id === doc.lastUsed);
    if (last) return last;
  }
  return defaultProfile(doc);
}

/** Makes profile `id` the default (a hidden profile cannot be: it is left as it is). */
export function setDefault(doc: ProfilesDoc, id: string): ProfilesDoc {
  const p = doc.profiles.find((x) => x.id === id);
  return p && !p.hidden ? { ...doc, defaultProfile: id } : doc;
}

/** Moves profile `id` one place up (`-1`) or down (`1`) in the list. */
export function moveProfile(doc: ProfilesDoc, id: string, delta: -1 | 1): ProfilesDoc {
  const i = doc.profiles.findIndex((p) => p.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= doc.profiles.length) return doc;
  const profiles = [...doc.profiles];
  const [p] = profiles.splice(i, 1);
  if (p) profiles.splice(j, 0, p);
  return { ...doc, profiles };
}

/**
 * Hides profile `id` from the new-tab menus, or shows it again. Hiding the default leaves it
 * chosen: the first visible profile stands in until it is shown again (see `defaultProfile`).
 */
export function toggleHidden(doc: ProfilesDoc, id: string): ProfilesDoc {
  return {
    ...doc,
    profiles: doc.profiles.map((p) => (p.id === id ? { ...p, hidden: !p.hidden } : p)),
  };
}

/** Removes profile `id`, and with it its place as the default or the last used profile. */
export function removeProfile(doc: ProfilesDoc, id: string): ProfilesDoc {
  return {
    ...doc,
    profiles: doc.profiles.filter((p) => p.id !== id),
    defaultProfile: doc.defaultProfile === id ? null : doc.defaultProfile,
    lastUsed: doc.lastUsed === id ? null : doc.lastUsed,
  };
}

/**
 * Adds the `found` profiles that are not in `doc` yet (by id; profiles the user changed or hid
 * stay as they are) and marks detection as done. Returns the new document and how many were
 * added.
 */
export function mergeDetected(
  doc: ProfilesDoc,
  found: TerminalProfile[],
): { doc: ProfilesDoc; added: number } {
  const known = new Set(doc.profiles.map((p) => p.id));
  const fresh = found.filter((p) => !known.has(p.id));
  const profiles = [...doc.profiles, ...fresh];
  return {
    doc: {
      ...doc,
      profiles,
      defaultProfile: doc.defaultProfile ?? profiles.find((p) => !p.hidden)?.id ?? null,
      detected: true,
    },
    added: fresh.length,
  };
}

let detecting: Promise<number> | null = null;

/** Detects this computer's shells and adds new ones; resolves to how many were added. */
export function detectProfiles(): Promise<number> {
  detecting ??= commands
    .terminalProfilesDetect()
    .then(async (found) => {
      const { doc, added } = mergeDetected(currentProfiles(), found);
      await saveProfiles(doc);
      return added;
    })
    .finally(() => {
      detecting = null;
    });
  return detecting;
}

/** Loads the profiles and, the first time on this device, detects the installed shells. */
export function useProfileSetup(enabled: boolean): void {
  const query = useQuery({ queryKey: KEY, queryFn: fetchProfiles, enabled });
  const data = query.data;
  useEffect(() => {
    if (enabled && data && !data.detected) void detectProfiles().catch(() => undefined);
  }, [enabled, data]);
}

/** Notes that a local tab was opened with profile `id` (for New tab's "last used"). */
export function rememberProfile(id: string): void {
  const doc = currentProfiles();
  if (doc.lastUsed === id || !doc.profiles.some((p) => p.id === id)) return;
  void saveProfiles({ ...doc, lastUsed: id }).catch(() => undefined);
}

/** File name of a program path, lower case, without `.exe`. */
function baseName(program: string): string {
  const name = program.trim().replace(/^"|"$/g, '').split(/[\\/]/).pop() ?? '';
  return name.toLowerCase().replace(/\.exe$/, '');
}

/** Whether `profile` starts a WSL distribution (its shell runs in Linux). */
export function isWsl(profile: TerminalProfile | undefined): boolean {
  return profile?.kind === 'wsl' || (profile ? baseName(profile.program) === 'wsl' : false);
}

/** The profile a local terminal tab was opened with (as last loaded), if any. */
export function profileOf(
  tab: Pick<TerminalTab, 'protocol' | 'profileId'>,
): TerminalProfile | undefined {
  if (tab.protocol !== 'local' || !tab.profileId) return undefined;
  return currentProfiles().profiles.find((p) => p.id === tab.profileId);
}

/**
 * The profile a local tab runs, in `doc`: the one it was opened with, or (without one, as the
 * core does) the default profile. `undefined` for other tabs.
 */
export function tabProfile(
  doc: ProfilesDoc,
  tab: Pick<TerminalTab, 'protocol' | 'profileId'> | undefined,
): TerminalProfile | undefined {
  if (tab?.protocol !== 'local') return undefined;
  return tab.profileId ? doc.profiles.find((p) => p.id === tab.profileId) : defaultProfile(doc);
}

/** Sets (or with `null` clears) the terminal theme of profile `id`. */
export function setProfileTheme(id: string, theme: string | null): Promise<void> {
  return updateProfiles((doc) => ({
    ...doc,
    profiles: doc.profiles.map((p) => (p.id === id ? { ...p, theme } : p)),
  }));
}

/**
 * Whether shell integration must be typed in at the prompt once the tab connects, as for SSH:
 * a WSL shell runs inside Linux and cannot read the startup files the core writes for local
 * shells.
 */
export function needsIntegrationLoader(tab: Pick<TerminalTab, 'protocol' | 'profileId'>): boolean {
  return isWsl(profileOf(tab));
}

/**
 * Splits an argument line: whitespace separates, `"…"` and `'…'` group (backslashes are kept,
 * for Windows paths).
 */
export function splitArgs(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let started = false;
  for (const ch of line) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
    } else if (/\s/.test(ch)) {
      if (started) out.push(cur);
      cur = '';
      started = false;
    } else {
      cur += ch;
      started = true;
    }
  }
  if (started) out.push(cur);
  return out;
}

/** The argument line for `args` that `splitArgs` reads back. */
export function joinArgs(args: string[]): string {
  return args
    .map((a) => {
      if (a !== '' && !/[\s"']/.test(a)) return a;
      return a.includes('"') ? `'${a}'` : `"${a}"`;
    })
    .join(' ');
}

/** A new, empty profile of the user's. */
export function blankProfile(id: string, name: string): TerminalProfile {
  return {
    id,
    name,
    kind: 'custom',
    program: '',
    args: [],
    cwd: null,
    env: [],
    detected: false,
    hidden: false,
    theme: null,
  };
}
