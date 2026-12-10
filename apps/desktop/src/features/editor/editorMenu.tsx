// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The editor's right-click menu, drawn with the app's own menus instead of Monaco's (whose
 * menu lives outside the editor and so misses its colours). It lists Monaco's usual entries —
 * navigation, rename, formatting, the clipboard, the command palette — and Termwire's (run in
 * the terminal, file history, the local AI), each only where it applies to the editor at hand.
 * Shift+F10 and the context-menu key open it at the cursor.
 */
import type { editor as MonacoEditor } from 'monaco-editor';
import { create } from 'zustand';

import { PointMenu, type MenuItemDef } from '@/components/ui/overlay';
import type { PlatformInfo } from '@/lib/ipc';
import { formatShortcut } from '@/lib/platform';
import { queryClient } from '@/lib/queries';

import { primaryBinding, useKeymap, type ShortcutId } from '../palette/shortcuts';

/** Termwire's entries whose keys are app shortcuts (the editor pane takes them, not Monaco). */
const APP_KEYS: Record<string, ShortcutId> = {
  'termwire.runFile': 'runFile',
  'termwire.runSelection': 'runSelection',
  'termwire.findUsages': 'findUsages',
  'termwire.rename': 'renameSymbol',
};

/** The app shortcut of entry `id`, as menus show keys. */
function appKey(id: string): string | undefined {
  const shortcut = APP_KEYS[id];
  if (!shortcut) return undefined;
  const { keymap, apple } = useKeymap.getState();
  const key = primaryBinding(keymap, shortcut);
  const platform =
    queryClient.getQueryData<PlatformInfo>(['platform']) ??
    ({ kind: apple ? 'macos' : 'linux' } as PlatformInfo);
  return key ? formatShortcut(platform, key) : undefined;
}

/** Monaco action ids, by group (separators between groups), in the order Monaco shows them. */
const GROUPS: string[][] = [
  [
    'termwire.gotoDeclaration',
    'termwire.gotoImplementation',
    'termwire.gotoTypeDeclaration',
    'termwire.showUsages',
    'termwire.findUsages',
    'editor.action.quickOutline',
  ],
  [
    'termwire.rename',
    'editor.action.changeAll',
    'editor.action.formatDocument',
    'editor.action.formatSelection',
  ],
  [
    'editor.action.clipboardCutAction',
    'editor.action.clipboardCopyAction',
    'editor.action.clipboardPasteAction',
  ],
  ['termwire.runFile', 'termwire.runSelection', 'termwire.fileHistory', 'termwire.compareWithHead'],
  ['termwire.openOnGitHub', 'termwire.copyGitHubLink'],
  ['termwire.askAi', 'termwire.explainAi'],
  ['editor.action.quickCommand'],
];

interface MenuState {
  open: { x: number; y: number; items: MenuItemDef[]; ed: MonacoEditor.ICodeEditor } | null;
}

const useEditorMenu = create<MenuState>()(() => ({ open: null }));

/** The key that runs action `id` in `ed`, as Monaco would show it (if it knows one). */
function keyLabel(ed: MonacoEditor.ICodeEditor, id: string): string | undefined {
  try {
    const service = (
      ed as unknown as {
        _standaloneKeybindingService?: {
          lookupKeybinding: (id: string) => { getLabel: () => string | null } | undefined;
        };
      }
    )._standaloneKeybindingService;
    return service?.lookupKeybinding(id)?.getLabel() ?? undefined;
  } catch {
    return undefined;
  }
}

/** The entries of `ed`'s menu: the actions that exist and apply now, grouped. */
export function editorMenuItems(ed: MonacoEditor.ICodeEditor): MenuItemDef[] {
  const out: MenuItemDef[] = [];
  for (const group of GROUPS) {
    const entries: MenuItemDef[] = [];
    for (const id of group) {
      const action = ed.getAction(id);
      if (!action?.isSupported()) continue;
      entries.push({
        label: action.label,
        shortcut: keyLabel(ed, id) ?? appKey(id),
        onSelect: () => {
          // After the menu has closed and given the keyboard back.
          setTimeout(() => {
            ed.focus();
            void action.run();
          }, 0);
        },
      });
    }
    if (entries.length === 0) continue;
    if (out.length > 0) out.push({ separator: true });
    out.push(...entries);
  }
  return out;
}

/** Opens `ed`'s menu at viewport point `x`, `y`. */
export function openEditorMenu(ed: MonacoEditor.ICodeEditor, x: number, y: number): void {
  const items = editorMenuItems(ed);
  if (items.length > 0) useEditorMenu.setState({ open: { x, y, items, ed } });
}

/** Opens `ed`'s menu at its cursor (from the keyboard). */
export function openEditorMenuAtCursor(ed: MonacoEditor.ICodeEditor): void {
  const pos = ed.getPosition();
  const at = pos ? ed.getScrolledVisiblePosition(pos) : null;
  const box = ed.getDomNode()?.getBoundingClientRect();
  if (!at || !box) return;
  openEditorMenu(ed, box.left + at.left, box.top + at.top + at.height);
}

/** Wires the menu into editor `ed` (Monaco's own is turned off in its options). */
export function installEditorMenu(
  monaco: { KeyMod: { Shift: number }; KeyCode: { F10: number; ContextMenu: number } },
  ed: MonacoEditor.IStandaloneCodeEditor,
): void {
  ed.onContextMenu((e) => {
    e.event.preventDefault();
    e.event.stopPropagation();
    openEditorMenu(ed, e.event.posx, e.event.posy);
  });
  ed.addCommand(monaco.KeyMod.Shift | monaco.KeyCode.F10, () => openEditorMenuAtCursor(ed));
  ed.addCommand(monaco.KeyCode.ContextMenu, () => openEditorMenuAtCursor(ed));
}

/** Draws the open editor menu (mounted once by the shell). */
export function EditorMenuHost() {
  const open = useEditorMenu((s) => s.open);
  if (!open) return null;
  return (
    <PointMenu
      x={open.x}
      y={open.y}
      items={open.items}
      dense
      onClose={() => {
        useEditorMenu.setState({ open: null });
        // The keyboard goes back to the editor (an entry that was chosen focuses it too).
        open.ed.focus();
      }}
    />
  );
}
