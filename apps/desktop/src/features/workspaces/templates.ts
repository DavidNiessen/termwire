// SPDX-License-Identifier: GPL-3.0-or-later
/** Saved split layouts ("workspaces" in the vault): saving a split tab and opening one. */
import type { Host, WorkspacePane, WorkspaceTemplate } from '@/lib/ipc';
import { newId } from '@/lib/ipc';
import type { Tab, TerminalTab, WorkspaceTab } from '@/stores/app';

import { protocolFor } from '../terminal/sessions';
import { newWorkspace } from './paneOps';
import { deserializeLayout, leaves, removeLeaf, serializeLayout, type PaneNode } from './paneTree';

/**
 * The template for split tab `ws`: its saved hosts and local shells, in layout order, and the
 * layout. Quick connections and serial ports are not saved (they have no vault entry).
 */
export function templateFor(
  ws: WorkspaceTab,
  tabs: Tab[],
  cwdOf: (t: TerminalTab) => string | undefined,
): WorkspaceTemplate {
  let layout: PaneNode | null = ws.layout;
  const panes: WorkspacePane[] = [];
  const order: string[] = [];
  for (const id of leaves(ws.layout)) {
    const t = tabs.find((x) => x.id === id);
    const saved =
      t?.kind === 'terminal' &&
      (t.protocol === 'local' || t.hostId !== null) &&
      !t.quick &&
      !t.serial;
    if (!saved) {
      layout = layout ? removeLeaf(layout, id) : null;
      continue;
    }
    order.push(id);
    panes.push({
      host: t.protocol === 'local' ? null : t.hostId,
      title: t.customTitle ? t.title : null,
      cwd: t.protocol === 'local' ? (cwdOf(t) ?? null) : null,
      command: null,
    });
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
  const terminals: TerminalTab[] = [];
  let layout = deserializeLayout(w.layout, ids);
  w.panes.forEach((p, i) => {
    const id = ids[i] ?? newId();
    const base = { id, sessionId: null, status: 'connecting' as const, unread: false };
    const host = p.host ? hosts.find((h) => h.id === p.host) : undefined;
    let tab: TerminalTab | null = null;
    if (host) {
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
    if (tab) terminals.push(tab);
    else if (layout) layout = removeLeaf(layout, id);
  });
  if (!layout || terminals.length === 0) return null;
  if (terminals.length === 1 && terminals[0]) return { tabs: terminals, active: terminals[0].id };
  const ws = { ...newWorkspace(wsId, w.label, layout), templateId: w.id };
  return {
    tabs: [ws, ...terminals.map((t) => ({ ...t, workspace: wsId }))],
    active: wsId,
  };
}
