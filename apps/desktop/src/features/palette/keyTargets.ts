// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Where a key press lands, for shortcuts that run outside the place's own key handling (key
 * sequences, see `sequences.ts`): the terminal or editor pane it was made in, and running a
 * terminal or editor action there.
 */
import { useApp } from '@/stores/app';

import { terminalRegistry, type TerminalAction, type TerminalHandle } from '../terminal/registry';
import { focusedPane } from '../workspaces/paneFocus';
import type { ShortcutId } from './shortcuts';

/** Runners of the editor actions of each editor pane, by the pane's tab id. */
const editorPanes = new Map<string, (action: ShortcutId) => boolean>();

/** Registers the editor actions of editor pane `id` (until the returned function is called). */
export function registerEditorPane(id: string, run: (action: ShortcutId) => boolean): () => void {
  editorPanes.set(id, run);
  return () => {
    if (editorPanes.get(id) === run) editorPanes.delete(id);
  };
}

export interface KeyPlace {
  /** The terminal the key was pressed in. */
  terminal: TerminalHandle | null;
  /** The tab id of the editor pane the key was pressed in. */
  editor: string | null;
}

const NOWHERE: KeyPlace = { terminal: null, editor: null };

/**
 * The terminal or editor pane `target` (a key press's target) is in. When nothing has the
 * keyboard (the body), the focused pane of the active tab, where typing goes then.
 */
export function placeOf(target: EventTarget | null): KeyPlace {
  const el = target instanceof Element ? target : null;
  const box = el?.closest<HTMLElement>('[data-terminal-box]');
  if (box)
    return { terminal: terminalRegistry.get(box.dataset.terminalBox ?? '') ?? null, editor: null };
  const pane = el?.closest<HTMLElement>('[data-editor-pane]');
  if (pane) return { terminal: null, editor: pane.dataset.editorPane ?? null };
  if (el && el !== document.body && el !== document.documentElement) return NOWHERE;
  const s = useApp.getState();
  const focused = focusedPane(s.tabs, s.activeTab);
  if (focused?.kind === 'terminal') {
    return { terminal: terminalRegistry.get(focused.id) ?? null, editor: null };
  }
  if (focused?.kind === 'editor') return { terminal: null, editor: focused.id };
  return NOWHERE;
}

/** Runs terminal action `action` in the terminal at `place`; whether there was one. */
export function runTerminalAction(place: KeyPlace, action: ShortcutId): boolean {
  if (!place.terminal) return false;
  place.terminal.action(action as TerminalAction);
  return true;
}

/** Runs editor action `action` in the editor pane at `place`; whether it ran. */
export function runEditorAction(place: KeyPlace, action: ShortcutId): boolean {
  const run = place.editor ? editorPanes.get(place.editor) : undefined;
  return run ? run(action) : false;
}
