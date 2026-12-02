// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Saved split layouts ("workspaces" in the vault): saving a split tab (its terminals and file
 * explorers) and opening one.
 */
import type { Host, WorkspacePane, WorkspaceTemplate } from '@/lib/ipc';
import { newId } from '@/lib/ipc';
import type { ExplorerTab, PaneTab, Tab, TerminalTab, WorkspaceTab } from '@/stores/app';

import { explorerTab, type PaneSource } from '../sftp/store';
import { protocolFor } from '../terminal/sessions';
import { newWorkspace } from './paneOps';
import { deserializeLayout, leaves, removeLeaf, serializeLayout, type PaneNode } from './paneTree';

/**
 * The template for split tab `ws`: its saved hosts and local shells and its file explorers, in
 * layout order, and the layout. Quick connections and serial ports are not saved (they have no
 * vault entry). `cwdOf` is a local terminal's working directory, `dirOf` the folder a file
 * explorer shows.
 */
export function templateFor(
  ws: WorkspaceTab,
  tabs: Tab[],
  cwdOf: (t: TerminalTab) => string | undefined,
  dirOf: (t: ExplorerTab) => string | null = (t) => t.place.path,
): WorkspaceTemplate {
  let layout: PaneNode | null = ws.layout;
  const panes: WorkspacePane[] = [];
  const order: string[] = [];
  for (const id of leaves(ws.layout)) {
    const t = tabs.find((x) => x.id === id);
    const pane = t ? savedPane(t, cwdOf, dirOf) : null;
    if (!pane) {
      layout = layout ? removeLeaf(layout, id) : null;
      continue;
    }
    order.push(id);
    panes.push(pane);
  }
  return {
    id: ws.templateId ?? ws.id,
    label: ws.title,
    panes,
    layout: layout ? serializeLayout(layout, order) : null,
    createdAt: 0,
    updatedAt: 0,
  };
}

/** What template pane `t` is saved as, if it can be saved. */
function savedPane(
  t: Tab,
  cwdOf: (t: TerminalTab) => string | undefined,
  dirOf: (t: ExplorerTab) => string | null,
): WorkspacePane | null {
  const title = (t.kind === 'terminal' || t.kind === 'explorer') && t.customTitle ? t.title : null;
  if (t.kind === 'explorer') {
    return {
      host: t.place.kind === 'remote' ? t.place.hostId : null,
      title,
      cwd: dirOf(t),
      command: null,
      kind: 'explorer',
    };
  }
  if (t.kind !== 'terminal' || t.quick || t.serial) return null;
  if (t.protocol !== 'local' && t.hostId === null) return null;
  return {
    host: t.protocol === 'local' ? null : t.hostId,
    title,
    cwd: t.protocol === 'local' ? (cwdOf(t) ?? null) : null,
    command: null,
    kind: 'terminal',
  };
}

/**
 * New, unconnected tabs for template `w`: a split tab and its panes, or a plain tab if only
 * one pane can be opened. Panes of deleted hosts (and local shells where there are none) are
 * left out. `null` if nothing can be opened.
 */
export function tabsForTemplate(
  w: WorkspaceTemplate,
  hosts: Host[],
  localTerminal: boolean,
): { tabs: Tab[]; active: string } | null {
  const wsId = newId();
  const ids = w.panes.map(() => newId());
  const opened: PaneTab[] = [];
  let layout = deserializeLayout(w.layout, ids);
  w.panes.forEach((p, i) => {
    const id = ids[i] ?? newId();
    const base = { id, sessionId: null, status: 'connecting' as const, unread: false };
    const host = p.host ? hosts.find((h) => h.id === p.host) : undefined;
    let tab: PaneTab | null = null;
    if (p.kind === 'explorer') {
      // This device, or a host that still exists.
      const place: PaneSource | null = !p.host
        ? { kind: 'local', path: p.cwd ?? null }
        : host
          ? { kind: 'remote', hostId: host.id, path: p.cwd ?? null }
          : null;
      if (place) {
        tab = {
          ...explorerTab(place),
          id,
          ...(p.title ? { title: p.title, customTitle: true } : {}),
        };
      }
    } else if (host) {
      tab = {
        ...base,
        kind: 'terminal',
        title: p.title ?? (host.label || host.address),
        hostId: host.id,
        protocol: protocolFor(host),
        customTitle: Boolean(p.title),
      };
    } else if (!p.host && localTerminal) {
      tab = {
        ...base,
        kind: 'terminal',
        title: p.title ?? 'Local',
        hostId: null,
        protocol: 'local',
        cwd: p.cwd ?? undefined,
        customTitle: Boolean(p.title),
      };
    }
    if (tab) opened.push(tab);
    else if (layout) layout = removeLeaf(layout, id);
  });
  if (!layout || opened.length === 0) return null;
  if (opened.length === 1 && opened[0]) return { tabs: opened, active: opened[0].id };
  const ws = { ...newWorkspace(wsId, w.label, layout), templateId: w.id };
  return {
    tabs: [ws, ...opened.map((t) => ({ ...t, workspace: wsId }))],
    active: wsId,
  };
}
