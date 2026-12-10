// SPDX-License-Identifier: GPL-3.0-or-later
/** Opening containers: a shell or the logs in a terminal tab, their files in a file explorer. */
import type { ContainerAction } from '@/lib/ipc';
import { newId } from '@/lib/ipc';
import { useApp, type TerminalTab } from '@/stores/app';

import { shellQuote } from '../files/actions';
import { openExplorer } from '../sftp/store';
import { containerTitle, type PlacedContainer } from './model';

/**
 * A new terminal tab (not opened yet) for `action` in container `p`. `cwd`: a folder to change
 * to once the shell runs (the runtimes cannot start a shell in one for every container).
 */
export function containerTab(
  p: PlacedContainer,
  action: ContainerAction = { type: 'shell', shell: null },
  cwd?: string,
): TerminalTab {
  return {
    id: newId(),
    kind: 'terminal',
    title: containerTitle(p.container.label, action),
    hostId: null,
    protocol: 'container',
    sessionId: null,
    status: 'connecting',
    unread: false,
    container: { place: p.place, container: p.container, action },
    initialInput: cwd && action.type === 'shell' ? `cd ${shellQuote(cwd)}\n` : undefined,
  };
}

/** Opens a shell in container `p` (`shell` null: the best one it has). */
export function openContainerShell(p: PlacedContainer, shell: string | null = null): void {
  useApp.getState().openTab(containerTab(p, { type: 'shell', shell }));
}

/** Opens a tab following container `p`'s logs. */
export function openContainerLogs(p: PlacedContainer): void {
  useApp.getState().openTab(containerTab(p, { type: 'logs' }));
}

/** Opens container `p`'s files in a file explorer tab (at `path`, else its home folder). */
export function openContainerFiles(p: PlacedContainer, path: string | null = null): string {
  return openExplorer({ kind: 'container', place: p.place, container: p.container, path });
}
