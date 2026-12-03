// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * What a terminal tab (and a pane header) is called, by the "Tab title" setting: the host or
 * profile name, the working directory, the title the shell sets or the program running. A tab
 * the user renamed keeps its name. A split tab follows its focused terminal unless renamed.
 */
import { useEffect } from 'react';

import type { Host } from '@/lib/ipc';
import { useHosts, useSettings } from '@/lib/queries';
import { useApp, type Tab, type TerminalTab, type WorkspaceTab } from '@/stores/app';

import { useTerminalCwd } from './cwdStore';
import { tabProfile, useProfiles } from './profiles';
import { DEFAULT_TERMINAL_SETTINGS, type TerminalSettings, type TabTitleMode } from './settings';

/** What a terminal tab's title can be made of. */
export interface TitleSources {
  /** The saved host the tab connects to (`undefined`: not known, e.g. not loaded yet). */
  host?: Pick<Host, 'label' | 'address'> | undefined;
  /** The terminal profile a local tab runs (its own, or the default one). */
  profile?: { name: string } | undefined;
  /** The working directory the shell reported last. */
  cwd?: string | null | undefined;
}

type TitledTab = Pick<
  TerminalTab,
  | 'title'
  | 'hostId'
  | 'protocol'
  | 'quick'
  | 'serial'
  | 'command'
  | 'profileId'
  | 'customTitle'
  | 'shellTitle'
  | 'running'
>;

/** File name of a program path, without `.exe`. */
function programBase(program: string): string {
  const base = program.trim().replace(/^"|"$/g, '').split(/[\\/]/).pop() ?? '';
  return base.replace(/\.exe$/i, '');
}

/**
 * The tab's name: the saved host's label (or address), `user@host` for a quick connection, the
 * profile's name (or the program a launched tab runs) for a local shell, the port for serial.
 * `null` when it is not known (the host is not loaded).
 */
export function terminalName(tab: TitledTab, src: TitleSources): string | null {
  switch (tab.protocol) {
    case 'serial':
      return tab.serial?.path ?? null;
    case 'local': {
      if (tab.command) return programBase(tab.command.program) || 'Local';
      const name = src.profile?.name.trim() ?? '';
      if (name) return name;
      // A profile that is not loaded (yet): the name it was opened with stays.
      return tab.profileId && !src.profile ? null : 'Local';
    }
    default:
      if (tab.hostId) return src.host ? src.host.label || src.host.address : null;
      if (tab.quick)
        return `${tab.quick.username ? `${tab.quick.username}@` : ''}${tab.quick.host}`;
      return null;
  }
}

/** A home directory: `/home/me`, `/Users/me`, `/root`, `C:\Users\me`. */
const HOME = /^(?:\/home\/[^/]+|\/Users\/[^/]+|\/root|[A-Za-z]:[\\/]Users[\\/][^\\/]+)[\\/]?$/;

/** The last segment of a working directory: `~` for a home directory, `/` for the root. */
export function cwdLabel(cwd: string): string {
  const path = cwd.trim();
  if (path === '~' || HOME.test(path)) return '~';
  const parts = path.split(/[\\/]+/).filter(Boolean);
  const last = parts.at(-1);
  if (!last) return path.startsWith('/') ? '/' : path;
  // A drive's root keeps its backslash (`C:\`).
  return parts.length === 1 && /^[A-Za-z]:$/.test(last) ? `${last}\\` : last;
}

/** Words before the program in a command line: variable assignments and wrappers. */
const PREFIX = /^(?:[A-Za-z_][A-Za-z0-9_]*=\S*|sudo|doas|nohup|time|exec|env|command|builtin)$/;

/** The program a command line runs (`sudo -E vim x` → `vim`), or `null`. */
export function programOf(commandLine: string): string | null {
  const words = commandLine.trim().split(/\s+/);
  let wrapped = false;
  for (const w of words) {
    if (!w) continue;
    if (PREFIX.test(w)) {
      wrapped = true;
      continue;
    }
    // Options of a wrapper (`sudo -E`).
    if (wrapped && w.startsWith('-')) continue;
    return programBase(w.replace(/^['"]|['"]$/g, '')) || null;
  }
  return null;
}

/**
 * The title terminal `tab` shows with tab title `mode`; `null` keeps the one it has (a renamed
 * tab, or a name that is not known yet). Every mode falls back to the tab's name.
 */
export function terminalTitle(
  tab: TitledTab,
  mode: TabTitleMode,
  src: TitleSources,
): string | null {
  if (tab.customTitle) return null;
  const name = terminalName(tab, src);
  switch (mode) {
    case 'cwd':
      return src.cwd ? cwdLabel(src.cwd) : name;
    case 'shell':
      return tab.shellTitle?.trim() ? tab.shellTitle : name;
    case 'program':
      return (tab.running ? programOf(tab.running) : null) ?? name;
    default:
      return name;
  }
}

/**
 * The terminal a split tab is called after: the focused pane if it is one, else the first
 * terminal (a file explorer or editor beside a terminal leaves the tab named after it).
 */
export function titlePane(ws: WorkspaceTab, tabs: Tab[]): TerminalTab | undefined {
  const terminals = ws.panes
    .map((id) => tabs.find((t) => t.id === id))
    .filter((t): t is TerminalTab => t?.kind === 'terminal');
  return terminals.find((t) => t.id === ws.focused) ?? terminals[0];
}

/**
 * The tooltip of a tab: what the shell set as the title, else the working directory, else the
 * title. A split tab shows that of the terminal it is called after.
 */
export function tabTooltip(tab: Tab, tabs: Tab[], cwds: Record<string, string>): string {
  const pane = tab.kind === 'workspace' ? titlePane(tab, tabs) : tab;
  if (pane?.kind !== 'terminal') return tab.title;
  const detail = [pane.shellTitle?.trim(), cwds[pane.id], pane.cwd].find(Boolean);
  return detail && detail !== tab.title ? `${tab.title} — ${detail}` : tab.title;
}

/** The tooltip of `tab` (see `tabTooltip`), kept up to date. */
export function useTabTooltip(tab: Tab): string {
  const tabs = useApp((s) => s.tabs);
  const cwds = useTerminalCwd((s) => s.byTab);
  return tabTooltip(tab, tabs, cwds);
}

/**
 * The titles `tabs` should have: terminals by `mode` (see `terminalTitle`), split tabs after
 * their focused terminal (see `titlePane`). Returns `tabs` itself when nothing changes.
 */
export function retitle(
  tabs: Tab[],
  mode: TabTitleMode,
  sources: (tab: TerminalTab) => TitleSources,
): Tab[] {
  const next = tabs.map((t) => {
    if (t.kind !== 'terminal') return t;
    const title = terminalTitle(t, mode, sources(t));
    return title === null || title === t.title ? t : { ...t, title };
  });
  const out = next.map((t) => {
    if (t.kind !== 'workspace' || t.customTitle) return t;
    const title = titlePane(t, next)?.title;
    return !title || title === t.title ? t : { ...t, title };
  });
  return out.some((t, i) => t !== tabs[i]) ? out : tabs;
}

/**
 * Keeps the titles of terminal tabs, pane headers and split tabs in line with the "Tab title"
 * setting and what they are made of (hosts, profiles, working directories, shell titles).
 */
export function useTabTitles(): void {
  const { settings } = useSettings<TerminalSettings>('terminal', DEFAULT_TERMINAL_SETTINGS);
  const mode = settings.tabTitle;
  const hosts = useHosts().data;
  const profiles = useProfiles();
  const cwds = useTerminalCwd((s) => s.byTab);
  const tabs = useApp((s) => s.tabs);
  useEffect(() => {
    const byId = new Map((hosts ?? []).map((h) => [h.id, h]));
    const current = useApp.getState().tabs;
    const next = retitle(current, mode, (t) => ({
      host: t.hostId ? byId.get(t.hostId) : undefined,
      profile: tabProfile(profiles, t),
      cwd: cwds[t.id] ?? t.cwd,
    }));
    if (next !== current) useApp.setState({ tabs: next });
  }, [tabs, mode, hosts, profiles, cwds]);
}
