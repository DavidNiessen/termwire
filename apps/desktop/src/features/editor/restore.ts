// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Reopening editor tabs after unlocking (Settings → Editor → "Reopen files"): which folders and
 * files were open is kept in the device-only vault settings document `openFiles` (encrypted,
 * not synced). Only references are kept, never content; files of terminal sessions are left
 * out (sessions do not survive), and files are read when they are first shown. Editor panes of
 * splits are saved with their split (see `features/terminal/restore.ts`).
 */
import { useEffect, useRef, useState } from 'react';

import { commands } from '@/lib/ipc';
import { deleteSettings, saveSettings } from '@/lib/settingsWrites';
import { useApp, type EditorTab, type FileRef } from '@/stores/app';

import { ensureDoc } from './documents';
import { openEditorTab } from './open';
import { useEditorSettings } from './settings';
import { docKey, ensurePane, showDoc, useEditor } from './store';

export const OPEN_FILES_DOC = 'openFiles';

/** An editor pane: its folder, its files in tab order, and which one shows. */
export interface SavedEditor {
  title: string;
  root: FileRef | null;
  files: FileRef[];
  /** Index of the file shown (-1: none). */
  active: number;
  /** Index of the preview file (-1: none). */
  preview?: number | undefined;
}

export interface SavedFiles {
  /** Editor tabs (older versions saved editor groups instead, see `migrateEditor`). */
  tabs: unknown[];
  /** Recently opened files, newest first. */
  recent?: FileRef[];
}

const keep = (r: FileRef | null | undefined): r is FileRef =>
  Boolean(r) && r?.source.type !== 'session';

/** What to save for editor pane `tab` (`null` when it shows no file worth keeping). */
export function saveEditor(tab: EditorTab): SavedEditor | null {
  const { panes, docs } = useEditor.getState();
  const p = panes[tab.id];
  if (!p) return null;
  const ids = p.docs.filter((d) => keep(docs[d]?.ref));
  const files = ids.map((d) => docs[d]?.ref).filter(keep);
  if (files.length === 0) return null;
  const root = p.root ?? tab.root;
  return {
    title: tab.title,
    root: keep(root) ? root : null,
    files,
    active: p.active ? ids.indexOf(p.active) : -1,
    preview: p.preview ? ids.indexOf(p.preview) : -1,
  };
}

function isRef(r: unknown): r is FileRef {
  if (typeof r !== 'object' || r === null) return false;
  const v = r as Record<string, unknown>;
  const s = v.source as Record<string, unknown> | undefined;
  return typeof v.path === 'string' && typeof s?.type === 'string';
}

/**
 * A saved editor as this version knows it. Older versions saved editor tabs with groups side
 * by side (`groups`, `active` per group): their files are merged into one pane, the first
 * group's shown file stays shown.
 */
export function migrateEditor(saved: unknown): SavedEditor | null {
  if (typeof saved !== 'object' || saved === null) return null;
  const s = saved as Record<string, unknown>;
  const title = typeof s.title === 'string' ? s.title : '';
  const root = isRef(s.root) ? s.root : null;
  if (Array.isArray(s.files)) {
    const files = (s.files as unknown[]).filter(isRef);
    return {
      title,
      root,
      files,
      active: typeof s.active === 'number' ? s.active : -1,
      preview: typeof s.preview === 'number' ? s.preview : -1,
    };
  }
  if (!Array.isArray(s.groups)) return null;
  const groups = (s.groups as unknown[]).map((g) => (Array.isArray(g) ? g.filter(isRef) : []));
  const actives = Array.isArray(s.active) ? (s.active as unknown[]) : [];
  const files: FileRef[] = [];
  for (const g of groups) {
    for (const f of g) if (!files.some((x) => docKey(x) === docKey(f))) files.push(f);
  }
  const first = groups[0];
  const index = typeof actives[0] === 'number' ? actives[0] : -1;
  const shown = first?.[index];
  const active = shown ? files.findIndex((f) => docKey(f) === docKey(shown)) : -1;
  return { title, root, files, active, preview: -1 };
}

/** Opens the files of saved editor `saved` in editor pane `id` (read when they show). */
export function restoreEditor(id: string, saved: SavedEditor): void {
  ensurePane(id, saved.root);
  const ids = saved.files.map((f) => ensureDoc(f, undefined, true));
  const preview = ids[saved.preview ?? -1];
  for (const d of ids) showDoc(id, d, d === preview);
  const active = ids[saved.active] ?? ids[0];
  if (active) showDoc(id, active, active === preview);
}

/** What to save for the open editor tabs (editor panes of splits are saved with the split). */
export function snapshotFiles(): SavedFiles {
  const { tabs } = useApp.getState();
  const out: SavedEditor[] = [];
  for (const tab of tabs) {
    if (tab.kind !== 'editor' || tab.workspace) continue;
    const saved = saveEditor(tab);
    if (saved) out.push(saved);
  }
  const recent = useEditor
    .getState()
    .recent.filter((r) => keep(r))
    .slice(0, 20);
  return { tabs: out, recent };
}

/** Opens the editor tabs of a snapshot (in the background, files read when shown). */
export function restoreFiles(saved: SavedFiles): void {
  for (const raw of saved.tabs) {
    const t = migrateEditor(raw);
    if (!t || t.files.length === 0) continue;
    const id = openEditorTab(t.root, [], { title: t.title || undefined, background: true });
    restoreEditor(id, t);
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
    const hasTabs = useApp.getState().tabs.some((t) => t.kind === 'editor' && !t.workspace);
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
      void deleteSettings(OPEN_FILES_DOC).catch(() => undefined);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    let last = '';
    const save = () => {
      const snap = snapshotFiles();
      const json = JSON.stringify(snap);
      if (json === last) return;
      last = json;
      void saveSettings(OPEN_FILES_DOC, snap, true).catch(() => undefined);
    };
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(save, 1000);
    };
    const offApp = useApp.subscribe((s, prev) => {
      if (s.tabs !== prev.tabs) schedule();
    });
    const offEditor = useEditor.subscribe((s, prev) => {
      if (s.panes !== prev.panes || s.recent !== prev.recent) schedule();
    });
    return () => {
      offApp();
      offEditor();
      if (timer) clearTimeout(timer);
    };
  }, [loading, enabled, read]);
}
