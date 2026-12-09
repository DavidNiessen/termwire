// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Language servers Termwire installs itself (`lsp_install`): into its own folder, from a pinned
 * catalog, never globally and only on a click. Node-based servers come with a managed Node.js,
 * installed with the first of them. A managed install is started before one on the PATH; a
 * command set in the server's settings always wins.
 */
import { Channel } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { create } from 'zustand';

import {
  commands,
  errorMessage,
  type LspInstallProgress,
  type LspInstallStep,
  type LspServerInfo,
} from '@/lib/ipc';
import i18n from '@/lib/i18n';
import { queryClient } from '@/lib/queries';

import { without } from '../store';
import { refreshServers, startWhenInstalled } from './manager';

export interface InstallState {
  step: LspInstallStep;
  /** How far the whole install is, `0..=1`. */
  fraction: number;
}

/** Running installs by server id. */
export const useLspInstalls = create<Record<string, InstallState>>()(() => ({}));

/** What Termwire knows about a server's install, as shown in the status line and settings. */
export type ServerStatus =
  /** Started with the command the user set. */
  | 'custom'
  /** Installed by Termwire (the catalog's version). */
  | 'managed'
  /** Installed by Termwire, and the catalog has a newer version. */
  | 'update'
  /** Found on the PATH. */
  | 'path'
  /**
   * An older program found on the PATH in place of the known server (one of its alternatives,
   * such as fwcd's kotlin-language-server for Kotlin), while that is not installed.
   */
  | 'fallback'
  /** Needs a toolchain Termwire does not install (Go, Java…). */
  | 'needs'
  /** Termwire installs it, but not on this system. */
  | 'unsupported'
  /** Termwire can install it. */
  | 'available'
  /** Not installed, and Termwire does not install it. */
  | 'missing';

export function serverStatus(s: LspServerInfo): ServerStatus {
  if (s.source === 'custom') return 'custom';
  const m = s.managed;
  if (m?.installed) return m.installed === m.version ? 'managed' : 'update';
  if (s.source === 'path') return s.fallback ? 'fallback' : 'path';
  if (s.path) return 'custom';
  if (s.needs) return 'needs';
  if (m) return m.available ? 'available' : 'unsupported';
  return 'missing';
}

/**
 * Whether Termwire can install the known server of `s` in place of the older program it runs
 * now (`'fallback'`): offered in the status line and the settings.
 */
export function offersReplacement(s: LspServerInfo | undefined): s is LspServerInfo & {
  managed: NonNullable<LspServerInfo['managed']>;
} {
  return !!s && serverStatus(s) === 'fallback' && !!s.managed?.available && !s.managed.installed;
}

/** Display names of Monaco language ids (for "Enable <Language> support"). */
const LANGUAGE_NAMES: Record<string, string> = {
  typescript: 'TypeScript',
  javascript: 'JavaScript',
  python: 'Python',
  rust: 'Rust',
  c: 'C',
  cpp: 'C++',
  'objective-c': 'Objective-C',
  shell: 'Shell',
  yaml: 'YAML',
  lua: 'Lua',
  markdown: 'Markdown',
  toml: 'TOML',
  php: 'PHP',
  hcl: 'Terraform',
  dockerfile: 'Dockerfile',
  go: 'Go',
  java: 'Java',
  kotlin: 'Kotlin',
  csharp: 'C#',
  ruby: 'Ruby',
  zig: 'Zig',
};

export function languageName(id: string): string {
  return LANGUAGE_NAMES[id] ?? (id ? id.charAt(0).toUpperCase() + id.slice(1) : id);
}

/** The progress as a whole percentage. */
export function percent(p: InstallState | undefined): number {
  return Math.max(0, Math.min(100, Math.round((p?.fraction ?? 0) * 100)));
}

function setProgress(id: string, p: InstallState | null): void {
  useLspInstalls.setState((s) => (p ? { ...s, [id]: p } : without(s, id)), true);
}

/** Reads the servers and Termwire's folder again (status line, settings). */
export async function refreshManaged(): Promise<void> {
  await Promise.all([
    refreshServers(),
    queryClient.invalidateQueries({ queryKey: ['lspServers'] }),
    queryClient.invalidateQueries({ queryKey: ['lspManaged'] }),
  ]);
}

/**
 * Installs (or updates) server `server` into Termwire's folder, with progress in
 * [`useLspInstalls`]. `label` names it in messages (the language, or the server); with `uri`, the
 * server starts for that document once installed. Failures show a toast with the reason and
 * Retry; resolves whether it is installed.
 */
export async function installServer(
  server: LspServerInfo,
  { label = server.name, uri }: { label?: string; uri?: string } = {},
): Promise<boolean> {
  if (useLspInstalls.getState()[server.id]) return false;
  if (uri) startWhenInstalled(uri);
  setProgress(server.id, { step: server.managed?.needsNode ? 'runtime' : 'download', fraction: 0 });
  const channel = new Channel<LspInstallProgress>();
  channel.onmessage = (p) => {
    if (!useLspInstalls.getState()[server.id]) return;
    setProgress(server.id, { step: p.step, fraction: p.fraction ?? 0 });
  };
  let ok = false;
  try {
    await commands.lspInstall(server.id, channel);
    ok = true;
  } catch (e) {
    const cancelled =
      typeof e === 'object' && e !== null && (e as { code?: string }).code === 'cancelled';
    if (!cancelled)
      toast.error(i18n.t('lsp.installFailed', { name: label }), {
        description: errorMessage(e),
        duration: 15_000,
        action: {
          label: i18n.t('lsp.retry'),
          onClick: () => void installServer(server, { label, ...(uri ? { uri } : {}) }),
        },
      });
  }
  if (!ok && uri) startWhenInstalled(uri, false);
  setProgress(server.id, null);
  await refreshManaged();
  return ok;
}

/** Stops installing server `id` (what was downloaded is kept and resumed next time). */
export function cancelInstall(id: string): void {
  void commands.lspInstallCancel(id);
}

/** Removes Termwire's install of server `id` (or the Node.js runtime, `node`). */
export async function uninstallServer(id: string): Promise<void> {
  try {
    await commands.lspUninstall(id);
  } catch (e) {
    toast.error(errorMessage(e));
  }
  await refreshManaged();
}

/** Removes every server Termwire installed, and the Node.js runtime. */
export async function uninstallAll(): Promise<void> {
  try {
    await commands.lspUninstallAll();
  } catch (e) {
    toast.error(errorMessage(e));
  }
  await refreshManaged();
}

export function formatBytes(n: number | null | undefined): string {
  const b = n ?? 0;
  if (b < 1024) return `${String(b)} B`;
  const units = ['KB', 'MB', 'GB'];
  let v = b / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i] ?? 'GB'}`;
}
