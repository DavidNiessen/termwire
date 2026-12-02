// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Tabs other programs ask for: `termwire -e htop`, a folder's "Open in Termwire", an
 * `ssh://` link, a script opened in Finder. The core queues them and hands them over only
 * while the vault is unlocked (this hook runs inside the unlocked shell), so they wait for the
 * unlock and always open in front of the user.
 */
import { listen } from '@tauri-apps/api/event';
import { useEffect } from 'react';

import { askConfirm } from '@/components/ask';
import { commands, newId, type Host, type Identity } from '@/lib/ipc';
import type { LaunchRequest_Serialize as LaunchRequest } from '@/lib/ipc/bindings';
import i18n from '@/lib/i18n';
import { useApp } from '@/stores/app';

import { openFolder, openInEditor } from '../editor/open';
import { waitForClose } from '../editor/waiters';
import { protocolFor } from '../terminal/sessions';

export const LAUNCH_EVENT = 'launch://request';

type SshRequest = Extract<LaunchRequest, { type: 'ssh' }>;
type LocalRequest = Extract<LaunchRequest, { type: 'local' }>;
type OpenRequest = Extract<LaunchRequest, { type: 'open' }>;

/** A saved host as an `ssh://` link is compared against. */
export interface HostCandidate {
  id: string;
  address: string;
  /** Effective SSH port (after group inheritance). */
  port: number;
  /** Effective user name, if one is configured. */
  username: string | null;
  lastConnectedAt: number | null;
}

function normalizeHost(h: string): string {
  return h
    .trim()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
    .toLowerCase();
}

/**
 * The saved host an `ssh://user@host:port` link means: same address and port and, when the
 * link names a user, the same user. The most recently used one wins; `null` means quick connect.
 */
export function pickHost(
  candidates: HostCandidate[],
  req: { host: string; port: number | null; username: string | null },
): string | null {
  const host = normalizeHost(req.host);
  const port = req.port ?? 22;
  const matches = candidates.filter(
    (c) =>
      normalizeHost(c.address) === host &&
      c.port === port &&
      (req.username === null || c.username === req.username),
  );
  matches.sort((a, b) => (b.lastConnectedAt ?? 0) - (a.lastConnectedAt ?? 0));
  return matches[0]?.id ?? null;
}

/** The tab title for a local request: its `--title`, else the program's file name. */
export function localTitle(req: Pick<LocalRequest, 'program' | 'title'>): string {
  if (req.title) return req.title;
  if (!req.program) return 'Local';
  const base = req.program.split(/[\\/]/).pop() ?? req.program;
  return base.replace(/\.exe$/i, '') || 'Local';
}

async function candidates(host: string): Promise<{ hosts: Host[]; list: HostCandidate[] }> {
  const hosts = (await commands.listHosts()).filter(
    (h) => normalizeHost(h.address) === normalizeHost(host) && protocolFor(h) !== 'telnet',
  );
  if (hosts.length === 0) return { hosts, list: [] };
  let identities: Identity[] = [];
  try {
    identities = await commands.listIdentities();
  } catch {
    // Without identities only inline user names are compared.
  }
  const list = await Promise.all(
    hosts.map(async (h): Promise<HostCandidate> => {
      const resolved = await commands.resolveHost(h.id).catch(() => null);
      const ssh = resolved?.config.ssh ?? h.config.ssh;
      const cred = ssh.credential;
      const username =
        cred?.type === 'inline'
          ? cred.username
          : cred?.type === 'identity'
            ? (identities.find((i) => i.id === cred.id)?.username ?? null)
            : null;
      return {
        id: h.id,
        address: h.address,
        port: ssh.port ?? 22,
        username,
        lastConnectedAt: h.lastConnectedAt,
      };
    }),
  );
  return { hosts, list };
}

async function openSsh(req: SshRequest): Promise<void> {
  const { hosts, list } = await candidates(req.host);
  const id = pickHost(list, req);
  const host = hosts.find((h) => h.id === id);
  const { openTab } = useApp.getState();
  if (host) {
    openTab({
      id: newId(),
      kind: 'terminal',
      title: host.label || host.address,
      hostId: host.id,
      protocol: protocolFor(host),
      sessionId: null,
      status: 'connecting',
      unread: false,
    });
    return;
  }
  // Not saved: a quick connection, with the usual host key check.
  openTab({
    id: newId(),
    kind: 'terminal',
    title: `${req.username ? `${req.username}@` : ''}${req.host}`,
    hostId: null,
    protocol: 'ssh',
    sessionId: null,
    status: 'connecting',
    unread: false,
    quick: { host: req.host, port: req.port, username: req.username },
  });
}

function confirmRun(program: string): Promise<boolean> {
  return askConfirm({
    title: i18n.t('defaultTerminal.confirmScriptTitle'),
    description: i18n.t('defaultTerminal.confirmScript', { program }),
    confirm: i18n.t('defaultTerminal.run'),
    danger: true,
  });
}

async function openLocal(req: LocalRequest): Promise<void> {
  if (req.program && req.confirm && !(await confirmRun(req.program))) return;
  useApp.getState().openTab({
    id: newId(),
    kind: 'terminal',
    title: localTitle(req),
    customTitle: req.title ? true : undefined,
    hostId: null,
    protocol: 'local',
    sessionId: null,
    status: 'connecting',
    unread: false,
    cwd: req.cwd ?? undefined,
    command: req.program ? { program: req.program, args: req.args } : undefined,
  });
}

/**
 * `termwire open <file>`: the file in an editor tab of its own, a folder in the project
 * explorer (or a file explorer tab). Returns whether a file opened (a waiting program then
 * waits for it).
 */
async function openFile(req: OpenRequest): Promise<boolean> {
  const source = { type: 'local' as const };
  const entry = await commands.fsStat(source, req.path).catch(() => null);
  if (!entry || entry.kind === 'dir') {
    if (entry) openFolder(source, req.path);
    return false;
  }
  openInEditor({
    source,
    path: req.path,
    alone: true,
    ...(req.line !== null ? { line: req.line } : {}),
    ...(req.column !== null ? { column: req.column } : {}),
  });
  if (req.wait) waitForClose(source, req.wait, [req.path]);
  return true;
}

/** Opens the tab for one request; `true` when it opened a file. */
export async function handleLaunchRequest(req: LaunchRequest): Promise<boolean> {
  switch (req.type) {
    case 'ssh':
      await openSsh(req);
      return false;
    case 'open':
      return openFile(req);
    case 'local':
      await openLocal(req);
      return false;
  }
}

/** Opens queued requests now and whenever new ones arrive (while the vault is unlocked). */
export function useLaunchRequests(): void {
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    // One at a time, so tabs open in the order they were asked for.
    let chain = Promise.resolve();
    const drain = () => {
      chain = chain
        .then(() => commands.launchTakePending())
        .then(async (reqs) => {
          // Taken requests are gone from the queue: open them even if this hook unmounted
          // meanwhile (tabs live in the global store).
          // `termwire --wait` markers whose requests opened no file: nothing to wait for.
          const markers = new Map<string, boolean>();
          for (const r of reqs) {
            const opened = await handleLaunchRequest(r).catch((e: unknown) => {
              console.warn('could not open a requested tab', e);
              return false;
            });
            if (r.type === 'open' && r.wait)
              markers.set(r.wait, (markers.get(r.wait) ?? false) || opened);
          }
          for (const [marker, opened] of markers)
            if (!opened) waitForClose({ type: 'local' }, marker, []);
        })
        .catch(() => undefined);
    };
    drain();
    void listen(LAUNCH_EVENT, drain).then((u) => {
      if (cancelled) u();
      else unlisten = u;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);
}
