// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Reopening editor tabs after unlocking (Settings → Editor → "Reopen files"): which folders and
 * files were open is kept in the device-only vault settings document `openFiles` (encrypted,
 * not synced). Only references are kept, never content; files of terminal sessions are left
 * out (sessions do not survive), and files are read when they are first shown.
 */
import { useEffect, useRef, useState } from 'react';

import { commands } from '@/lib/ipc';
import { useApp, type FileRef } from '@/stores/app';

import { ensureDoc } from './documents';
import { openEditorTab } from './open';
import { useEditorSettings } from './settings';
import { docKey, showDoc, useEditor } from './store';

export const OPEN_FILES_DOC = 'openFiles';

interface SavedEditorTab {
  title: string;
  root: FileRef | null;
  /** Files of each group, in tab order. */
  groups: FileRef[][];
  /** The active file of each group (index into its files, or -1). */
  active: number[];
}

export interface SavedFiles {
  tabs: SavedEditorTab[];
  /** Recently opened files, newest first. */
  recent?: FileRef[];
}

const keep = (r: FileRef | null) => r !== null && r.source.type !== 'session';

/** What to save for the open editor tabs. */
export function snapshotFiles(): SavedFiles {
  const { tabs } = useApp.getState();
  const { workspaces, docs } = useEditor.getState();
  const out: SavedEditorTab[] = [];
  for (const tab of tabs) {
    if (tab.kind !== 'editor') continue;
    const w = workspaces[tab.id];
    if (!w) continue;
    const groups = w.groups.map((g) =>
      g.docs.map((d) => docs[d]?.ref ?? null).filter((r): r is FileRef => keep(r)),
    );
    const active = w.groups.map((g, i) => {
      const ref = g.active ? docs[g.active]?.ref : null;
      return ref ? (groups[i]?.findIndex((r) => r.path === ref.path) ?? -1) : -1;
    });
    if (!keep(tab.root) && groups.every((g) => g.length === 0)) continue;
    out.push({ title: tab.title, root: keep(tab.root) ? tab.root : null, groups, active });
  }
  const recent = useEditor
    .getState()
    .recent.filter((r) => keep(r))
    .slice(0, 20);
  return { tabs: out, recent };
}

/** Opens the editor tabs of a snapshot (in the background, files read when shown). */
export function restoreFiles(saved: SavedFiles): void {
  for (const t of saved.tabs) {
    const id = openEditorTab(t.root, t.title, true);
    t.groups.forEach((files, gi) => {
      let groupId = useEditor.getState().workspaces[id]?.groups[gi]?.id;
      if (!groupId && gi > 0) {
        // More groups than one: add them to the right.
        useEditor.setState((s) => {
          const w = s.workspaces[id];
          if (!w) return s;
          const g = {
            id: `group-restored-${String(gi)}-${id}`,
            docs: [],
            active: null,
            preview: null,
          };
          return {
            workspaces: {
              ...s.workspaces,
              [id]: {
                ...w,
                groups: [...w.groups, g],
                sizes: [...w.groups, g].map((_, _i, a) => 1 / a.length),
              },
            },
          };
        });
        groupId = useEditor.getState().workspaces[id]?.groups[gi]?.id;
      }
      if (!groupId) return;
      const ids = files.map((f) => ensureDoc(f, undefined, true));
      for (const d of ids) showDoc(id, d, false, groupId);
      const active = ids[t.active[gi] ?? -1];
      if (active) showDoc(id, active, false, groupId);
    });
  }
}

/** Saves the open files while the option is on, and reopens them once after unlocking. */
export function useEditorRestore(): void {
  const { settings, loading } = useEditorSettings();
  const enabled = settings.restoreFiles;
  const restored = useRef(false);
  // Saving starts once what was saved has been read (else it could overwrite the recents).
  const [read, setRead] = useState(false);

  useEffect(() => {
    if (loading || restored.current) return;
    restored.current = true;
    if (!enabled) return;
    const hasTabs = useApp.getState().tabs.some((t) => t.kind === 'editor');
    void commands
      .getSettings(OPEN_FILES_DOC)
      .then((v) => {
        const saved = v as SavedFiles | null;
        if (Array.isArray(saved?.recent)) {
          const known = new Set(useEditor.getState().recent.map(docKey));
          const add = saved.recent.filter((r) => !known.has(docKey(r)));
          useEditor.setState((st) => ({ recent: [...st.recent, ...add].slice(0, 20) }));
        }
        if (!hasTabs && saved && Array.isArray(saved.tabs) && saved.tabs.length > 0)
          restoreFiles(saved);
      })
      .catch(() => undefined)
      .finally(() => setRead(true));
  }, [loading, enabled]);

  useEffect(() => {
    if (loading || (enabled && !read)) return;
    if (!enabled) {
      void commands.saveSettings(OPEN_FILES_DOC, null, true).catch(() => undefined);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    let last = '';
    const save = () => {
      const snap = snapshotFiles();
      const json = JSON.stringify(snap);
      if (json === last) return;
      last = json;
      void commands.saveSettings(OPEN_FILES_DOC, snap, true).catch(() => undefined);
    };
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(save, 1000);
    };
    const offApp = useApp.subscribe((s, prev) => {
      if (s.tabs !== prev.tabs) schedule();
    });
    const offEditor = useEditor.subscribe((s, prev) => {
      if (s.workspaces !== prev.workspaces || s.recent !== prev.recent) schedule();
    });
    return () => {
      offApp();
      offEditor();
      if (timer) clearTimeout(timer);
    };
  }, [loading, enabled, read]);
}
