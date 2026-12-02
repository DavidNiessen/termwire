// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Session orchestration: opening tabs for hosts, quick connections, local shells and file
 * explorers.
 * The actual connection is established by the TerminalView when it mounts (it owns the xterm
 * instance and the output channel).
 */
import { useMemo } from 'react';

import type { Host } from '@/lib/ipc';
import { newId } from '@/lib/ipc';
import { useApp, type TerminalTab } from '@/stores/app';

import type { QuickConnect } from '../hosts/quickConnect';
import { openExplorer } from '../sftp/store';
import { openLocalTerminal } from './tabActions';

export interface SessionActions {
  connectHost: (h: Host) => void;
  connectQuick: (q: QuickConnect) => void;
  openLocal: () => void;
  /** Opens a file explorer tab on the host (over SFTP). */
  openExplorer: (h: Host) => void;
  openSerialPicker: () => void;
}

export function protocolFor(h: Host): TerminalTab['protocol'] {
  if (h.config.mosh.enabled) return 'mosh';
  if (h.config.telnet.enabled && h.config.ssh.enabled === false) return 'telnet';
  return 'ssh';
}

export function useSessions(): SessionActions {
  const openTab = useApp((s) => s.openTab);
  return useMemo(
    () => ({
      connectHost: (h) => {
        openTab({
          id: newId(),
          kind: 'terminal',
          title: h.label || h.address,
          hostId: h.id,
          protocol: protocolFor(h),
          sessionId: null,
          status: 'connecting',
          unread: false,
        });
      },
      connectQuick: (q) => {
        openTab({
          id: newId(),
          kind: 'terminal',
          title: `${q.username ? `${q.username}@` : ''}${q.host}`,
          hostId: null,
          protocol: 'ssh',
          sessionId: null,
          status: 'connecting',
          unread: false,
          quick: { host: q.host, port: q.port, username: q.username },
        });
      },
      openLocal: () => openLocalTerminal(),
      openExplorer: (h) => {
        openExplorer({ kind: 'remote', hostId: h.id, path: null });
      },
      openSerialPicker: () => {
        window.dispatchEvent(new CustomEvent('termwire:serial-picker'));
      },
    }),
    [openTab],
  );
}
