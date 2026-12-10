// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Keyboard shortcuts.
 *
 * A binding is a string such as `Mod+Shift+T`: modifiers (`Mod`, `Ctrl`, `Alt`, `Shift`)
 * followed by one key. `Mod` is ⌘ on Apple platforms and Ctrl elsewhere; `Ctrl` is the
 * Control key everywhere. Keys are either a printable character (`T`, `,`, `[`, `` ` ``) or a
 * named key (`Tab`, `Up`, `PageDown`, `Space`, `F2`, …).
 *
 * Every action has one or more default bindings (which may differ between Apple platforms and
 * the rest) and the user can replace them in Settings → Shortcuts; overrides are stored in the
 * vault settings document `shortcuts`.
 */
import { create } from 'zustand';

import { intellijKeys } from '../editor/keymaps';

export type ShortcutGroup = 'tabs' | 'app' | 'navigation' | 'terminal' | 'workspaces' | 'editor';

/**
 * `global` shortcuts work everywhere; `terminal` ones only while a terminal has focus (they
 * are handled by the terminal so the key is not also sent to the shell); `editor` ones only in
 * an editor pane (a tab of its own or a pane of a split).
 */
export type ShortcutScope = 'global' | 'terminal' | 'editor';

export interface Shortcut {
  id: ShortcutId;
  /** i18n key of the action name. */
  label: string;
  group: ShortcutGroup;
  scope: ShortcutScope;
  /** Default bindings on Apple platforms. */
  apple: string[];
  /** Default bindings elsewhere. */
  other: string[];
}

export type ShortcutId =
  | 'newTab'
  | 'newExplorer'
  | 'connect'
  | 'closeTab'
  | 'reopenTab'
  | 'duplicateTab'
  | 'renameTab'
  | 'nextTab'
  | 'prevTab'
  | 'moveTabLeft'
  | 'moveTabRight'
  | 'palette'
  | 'jump'
  | 'local'
  | 'sidePanel'
  | 'settings'
  | 'lock'
  | 'nextRegion'
  | 'prevRegion'
  | 'focusExplorer'
  | 'search'
  | 'clear'
  | 'historySearch'
  | 'suggest'
  | 'aiCommand'
  | 'composer'
  | 'fileExplorer'
  | 'prevBlock'
  | 'nextBlock'
  | 'copyLastOutput'
  | 'hints'
  | 'copyMode'
  | 'bookmarkBlock'
  | 'zoomIn'
  | 'zoomOut'
  | 'zoomReset'
  | 'paste'
  | 'broadcast'
  | 'splitRight'
  | 'splitDown'
  | 'focusPaneLeft'
  | 'focusPaneRight'
  | 'focusPaneUp'
  | 'focusPaneDown'
  | 'nextPane'
  | 'prevPane'
  | 'resizePaneLeft'
  | 'resizePaneRight'
  | 'resizePaneUp'
  | 'resizePaneDown'
  | 'zoomPane'
  | 'save'
  | 'saveAs'
  | 'saveAll'
  | 'quickOpen'
  | 'newFile'
  | 'openFile'
  | 'toggleSidebar'
  | 'explorer'
  | 'findInFiles'
  | 'splitEditor'
  | 'markdownPreview'
  | 'toggleTerminal'
  | 'runFile'
  | 'runSelection'
  | 'runTask'
  | 'problems'
  | 'sourceControl'
  | 'findUsages'
  | 'renameSymbol'
  | 'askAi';

const both = (...keys: string[]) => ({ apple: keys, other: keys });

export const SHORTCUTS: Shortcut[] = [
  // Tabs. Outside Apple platforms, a key a shell edits with (Ctrl+T, Ctrl+W, Ctrl+K, Ctrl+J…)
  // goes to the terminal when one has focus (see `terminal/shellKeys.ts`), so every action
  // bound to one also has a Ctrl+Shift key, as in other terminal apps.
  {
    id: 'newTab',
    label: 'shortcuts.newTab',
    group: 'tabs',
    scope: 'global',
    apple: ['Mod+T'],
    other: ['Ctrl+T', 'Ctrl+Shift+T'],
  },
  // A file explorer tab on this device (as ⌘⇧H opens the home folder in Finder).
  {
    id: 'newExplorer',
    label: 'shortcuts.newExplorer',
    group: 'tabs',
    scope: 'global',
    ...both('Mod+Shift+H'),
  },
  // Ctrl+O is "operate and get next" in bash and "save" in nano, so only ⌘O on Apple.
  {
    id: 'connect',
    label: 'shortcuts.connect',
    group: 'tabs',
    scope: 'global',
    apple: ['Mod+O', 'Mod+Shift+N'],
    other: ['Ctrl+Shift+N'],
  },
  {
    id: 'closeTab',
    label: 'shortcuts.closeTab',
    group: 'tabs',
    scope: 'global',
    ...both('Mod+W', 'Mod+Shift+W'),
  },
  // Ctrl+Shift+T opens a new tab in terminals outside Apple platforms.
  {
    id: 'reopenTab',
    label: 'shortcuts.reopenTab',
    group: 'tabs',
    scope: 'global',
    apple: ['Mod+Shift+T'],
    other: ['Ctrl+Alt+Shift+T'],
  },
  // In the tab menu and the command palette; Mod+Shift+D is a common split shortcut.
  {
    id: 'duplicateTab',
    label: 'shortcuts.duplicateTab',
    group: 'tabs',
    scope: 'global',
    ...both(),
  },
  {
    id: 'renameTab',
    label: 'shortcuts.renameTab',
    group: 'tabs',
    scope: 'global',
    ...both('Mod+Shift+R'),
  },
  {
    id: 'nextTab',
    label: 'shortcuts.nextTab',
    group: 'tabs',
    scope: 'global',
    // ⌘⌥ + arrows move between split panes, as in iTerm.
    apple: ['Ctrl+Tab', 'Mod+Shift+]'],
    other: ['Ctrl+Tab', 'Ctrl+PageDown'],
  },
  {
    id: 'prevTab',
    label: 'shortcuts.prevTab',
    group: 'tabs',
    scope: 'global',
    apple: ['Ctrl+Shift+Tab', 'Mod+Shift+['],
    other: ['Ctrl+Shift+Tab', 'Ctrl+PageUp'],
  },
  {
    id: 'moveTabLeft',
    label: 'shortcuts.moveTabLeft',
    group: 'tabs',
    scope: 'global',
    apple: ['Mod+Shift+Alt+Left'],
    other: ['Ctrl+Shift+PageUp'],
  },
  {
    id: 'moveTabRight',
    label: 'shortcuts.moveTabRight',
    group: 'tabs',
    scope: 'global',
    apple: ['Mod+Shift+Alt+Right'],
    other: ['Ctrl+Shift+PageDown'],
  },
  // App
  {
    id: 'palette',
    label: 'shortcuts.palette',
    group: 'app',
    scope: 'global',
    ...both('Mod+K', 'Mod+Shift+P'),
  },
  {
    id: 'jump',
    label: 'shortcuts.jump',
    group: 'app',
    scope: 'global',
    apple: ['Mod+J'],
    other: ['Ctrl+J', 'Ctrl+Shift+J'],
  },
  // Mod+T opens a local terminal already, and Ctrl+L is "clear screen" in shells.
  { id: 'local', label: 'shortcuts.local', group: 'app', scope: 'global', ...both() },
  {
    id: 'sidePanel',
    label: 'shortcuts.sidePanel',
    group: 'app',
    scope: 'global',
    ...both('Mod+.'),
  },
  { id: 'settings', label: 'shortcuts.settings', group: 'app', scope: 'global', ...both('Mod+,') },
  { id: 'lock', label: 'shortcuts.lock', group: 'app', scope: 'global', ...both('Mod+Shift+L') },
  // Keyboard navigation: F6 moves between the window's regions (tab bar, project explorer,
  // panes, side panel), as in VS Code and browsers; function keys never reach a shell.
  {
    id: 'nextRegion',
    label: 'shortcuts.nextRegion',
    group: 'navigation',
    scope: 'global',
    ...both('F6'),
  },
  {
    id: 'prevRegion',
    label: 'shortcuts.prevRegion',
    group: 'navigation',
    scope: 'global',
    ...both('Shift+F6'),
  },
  // The keyboard into the project explorer (opened if needed). Its toggle keys leave the
  // keyboard where it is.
  {
    id: 'focusExplorer',
    label: 'shortcuts.focusExplorer',
    group: 'navigation',
    scope: 'global',
    apple: ['Mod+Shift+F6'],
    other: ['Ctrl+Shift+F6'],
  },
  // Terminal
  {
    id: 'search',
    label: 'shortcuts.search',
    group: 'terminal',
    scope: 'terminal',
    // Ctrl+F as in VS Code's terminal (Ctrl+F is no longer the shell's "forward one character").
    // Mod+Shift+F is Find in files (the project explorer's search), from a terminal too.
    apple: ['Mod+F'],
    other: ['Ctrl+F'],
  },
  {
    id: 'clear',
    label: 'shortcuts.clear',
    group: 'terminal',
    scope: 'terminal',
    ...both('Mod+Shift+K'),
  },
  {
    id: 'historySearch',
    label: 'shortcuts.historySearch',
    group: 'terminal',
    scope: 'terminal',
    ...both('Ctrl+R'),
  },
  {
    id: 'suggest',
    label: 'shortcuts.suggest',
    group: 'terminal',
    scope: 'terminal',
    ...both('Ctrl+Space'),
  },
  {
    id: 'aiCommand',
    label: 'shortcuts.aiCommand',
    group: 'terminal',
    scope: 'terminal',
    ...both('Ctrl+`'),
  },
  {
    id: 'composer',
    label: 'shortcuts.composer',
    group: 'terminal',
    scope: 'terminal',
    ...both('Mod+Shift+E'),
  },
  // ⌘\ on macOS. Elsewhere Ctrl+\ is the terminal's quit signal, so with Shift.
  {
    id: 'fileExplorer',
    label: 'shortcuts.fileExplorer',
    group: 'terminal',
    scope: 'terminal',
    apple: ['Mod+\\'],
    other: ['Ctrl+Shift+\\'],
  },
  {
    id: 'prevBlock',
    label: 'shortcuts.prevBlock',
    group: 'terminal',
    scope: 'terminal',
    apple: ['Mod+Up'],
    other: ['Ctrl+Shift+Up'],
  },
  {
    id: 'nextBlock',
    label: 'shortcuts.nextBlock',
    group: 'terminal',
    scope: 'terminal',
    apple: ['Mod+Down'],
    other: ['Ctrl+Shift+Down'],
  },
  {
    id: 'copyLastOutput',
    label: 'shortcuts.copyLastOutput',
    group: 'terminal',
    scope: 'terminal',
    ...both('Mod+Shift+O'),
  },
  {
    id: 'hints',
    label: 'shortcuts.hints',
    group: 'terminal',
    scope: 'terminal',
    ...both('Mod+Shift+Space'),
  },
  {
    id: 'copyMode',
    label: 'shortcuts.copyMode',
    group: 'terminal',
    scope: 'terminal',
    ...both('Mod+Shift+X'),
  },
  {
    id: 'bookmarkBlock',
    label: 'shortcuts.bookmarkBlock',
    group: 'terminal',
    scope: 'terminal',
    // Only with a block selected: otherwise Ctrl+B goes to the shell.
    ...both('Mod+B'),
  },
  {
    id: 'zoomIn',
    label: 'shortcuts.zoomIn',
    group: 'terminal',
    scope: 'terminal',
    ...both('Mod+=', 'Mod++', 'Mod+Shift+='),
  },
  {
    id: 'zoomOut',
    label: 'shortcuts.zoomOut',
    group: 'terminal',
    scope: 'terminal',
    ...both('Mod+-'),
  },
  {
    id: 'zoomReset',
    label: 'shortcuts.zoomReset',
    group: 'terminal',
    scope: 'terminal',
    ...both('Mod+0'),
  },
  {
    id: 'paste',
    label: 'shortcuts.paste',
    group: 'terminal',
    scope: 'terminal',
    apple: [],
    other: ['Ctrl+Shift+V'],
  },
  // Workspaces
  {
    id: 'broadcast',
    label: 'shortcuts.broadcast',
    group: 'workspaces',
    scope: 'global',
    ...both('Mod+Shift+B'),
  },
  // Split panes: iTerm's keys on Apple platforms; elsewhere Ctrl+Shift (which terminals keep
  // for themselves) plus Windows Terminal's Alt+Shift keys. Pane focus and resize keys only
  // act in a split, so outside one Alt+arrows still reach the shell.
  {
    id: 'splitRight',
    label: 'shortcuts.splitRight',
    group: 'workspaces',
    scope: 'global',
    apple: ['Mod+D'],
    other: ['Ctrl+Shift+D', 'Alt+Shift+='],
  },
  {
    id: 'splitDown',
    label: 'shortcuts.splitDown',
    group: 'workspaces',
    scope: 'global',
    apple: ['Mod+Shift+D'],
    other: ['Ctrl+Alt+Shift+D', 'Alt+Shift+-'],
  },
  {
    id: 'focusPaneLeft',
    label: 'shortcuts.focusPaneLeft',
    group: 'workspaces',
    scope: 'global',
    apple: ['Mod+Alt+Left'],
    other: ['Alt+Left'],
  },
  {
    id: 'focusPaneRight',
    label: 'shortcuts.focusPaneRight',
    group: 'workspaces',
    scope: 'global',
    apple: ['Mod+Alt+Right'],
    other: ['Alt+Right'],
  },
  {
    id: 'focusPaneUp',
    label: 'shortcuts.focusPaneUp',
    group: 'workspaces',
    scope: 'global',
    apple: ['Mod+Alt+Up'],
    other: ['Alt+Up'],
  },
  {
    id: 'focusPaneDown',
    label: 'shortcuts.focusPaneDown',
    group: 'workspaces',
    scope: 'global',
    apple: ['Mod+Alt+Down'],
    other: ['Alt+Down'],
  },
  {
    id: 'nextPane',
    label: 'shortcuts.nextPane',
    group: 'workspaces',
    scope: 'global',
    apple: ['Mod+]'],
    other: ['Ctrl+Alt+Right'],
  },
  {
    id: 'prevPane',
    label: 'shortcuts.prevPane',
    group: 'workspaces',
    scope: 'global',
    apple: ['Mod+['],
    other: ['Ctrl+Alt+Left'],
  },
  {
    id: 'resizePaneLeft',
    label: 'shortcuts.resizePaneLeft',
    group: 'workspaces',
    scope: 'global',
    apple: ['Mod+Ctrl+Left'],
    other: ['Alt+Shift+Left'],
  },
  {
    id: 'resizePaneRight',
    label: 'shortcuts.resizePaneRight',
    group: 'workspaces',
    scope: 'global',
    apple: ['Mod+Ctrl+Right'],
    other: ['Alt+Shift+Right'],
  },
  {
    id: 'resizePaneUp',
    label: 'shortcuts.resizePaneUp',
    group: 'workspaces',
    scope: 'global',
    apple: ['Mod+Ctrl+Up'],
    other: ['Alt+Shift+Up'],
  },
  {
    id: 'resizePaneDown',
    label: 'shortcuts.resizePaneDown',
    group: 'workspaces',
    scope: 'global',
    apple: ['Mod+Ctrl+Down'],
    other: ['Alt+Shift+Down'],
  },
  {
    id: 'zoomPane',
    label: 'shortcuts.zoomPane',
    group: 'workspaces',
    scope: 'global',
    ...both('Mod+Shift+Enter'),
  },
  // Editor (only in an editor pane; Mod+W closes the file there, see `editorKeeps` for the keys
  // the code editor keeps).
  // The sidebar, search, source control and problems keys open the project explorer's views.
  { id: 'save', label: 'shortcuts.save', group: 'editor', scope: 'editor', ...both('Mod+S') },
  {
    id: 'saveAs',
    label: 'shortcuts.saveAs',
    group: 'editor',
    scope: 'editor',
    ...both('Mod+Shift+S'),
  },
  {
    id: 'saveAll',
    label: 'shortcuts.saveAll',
    group: 'editor',
    scope: 'editor',
    ...both('Mod+Alt+S'),
  },
  {
    id: 'quickOpen',
    label: 'shortcuts.quickOpen',
    group: 'editor',
    scope: 'editor',
    ...both('Mod+P'),
  },
  { id: 'newFile', label: 'shortcuts.newFile', group: 'editor', scope: 'editor', ...both('Mod+N') },
  // ⌘O connects on Apple platforms.
  {
    id: 'openFile',
    label: 'shortcuts.openFile',
    group: 'editor',
    scope: 'editor',
    apple: [],
    other: ['Ctrl+O'],
  },
  {
    id: 'toggleSidebar',
    label: 'shortcuts.toggleSidebar',
    group: 'editor',
    scope: 'editor',
    ...both('Mod+B'),
  },
  {
    id: 'explorer',
    label: 'shortcuts.explorer',
    group: 'editor',
    scope: 'editor',
    ...both('Mod+Shift+E'),
  },
  {
    id: 'findInFiles',
    label: 'shortcuts.findInFiles',
    group: 'editor',
    scope: 'editor',
    ...both('Mod+Shift+F'),
  },
  {
    id: 'problems',
    label: 'shortcuts.problems',
    group: 'editor',
    scope: 'editor',
    ...both('Mod+Shift+M'),
  },
  {
    id: 'sourceControl',
    label: 'git.shortcut',
    group: 'editor',
    scope: 'editor',
    ...both('Mod+Shift+G'),
  },
  {
    id: 'splitEditor',
    label: 'shortcuts.splitEditor',
    group: 'editor',
    scope: 'editor',
    ...both('Mod+\\'),
  },
  {
    id: 'markdownPreview',
    label: 'shortcuts.markdownPreview',
    group: 'editor',
    scope: 'editor',
    ...both('Mod+Shift+V'),
  },
  // As in VS Code (Ctrl+` on every platform): the terminal of the split, or a new one below.
  {
    id: 'toggleTerminal',
    label: 'shortcuts.toggleTerminal',
    group: 'editor',
    scope: 'editor',
    ...both('Ctrl+`'),
  },
  { id: 'runFile', label: 'shortcuts.runFile', group: 'editor', scope: 'editor', ...both('F5') },
  {
    id: 'runSelection',
    label: 'shortcuts.runSelection',
    group: 'editor',
    scope: 'editor',
    ...both('Shift+F5'),
  },
  {
    id: 'runTask',
    label: 'shortcuts.runTask',
    group: 'editor',
    scope: 'editor',
    ...both('Mod+Shift+F5'),
  },
  // Through the file's language server: Alt+F7 as in IntelliJ; rename on F2 as in VS Code
  // (IntelliJ's Shift+F6 goes to the previous region here).
  {
    id: 'findUsages',
    label: 'refactor.findUsages',
    group: 'editor',
    scope: 'editor',
    ...both('Alt+F7'),
  },
  {
    id: 'renameSymbol',
    label: 'refactor.rename',
    group: 'editor',
    scope: 'editor',
    ...both('F2'),
  },
  // The local AI at the selection (as in VS Code's inline chat).
  { id: 'askAi', label: 'shortcuts.askAi', group: 'editor', scope: 'editor', ...both('Mod+I') },
];

export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  'tabs',
  'app',
  'navigation',
  'terminal',
  'workspaces',
  'editor',
];

/** User overrides: action id → bindings (an empty list disables the action). */
export type ShortcutOverrides = Partial<Record<ShortcutId, string[]>>;

export const SHORTCUTS_DOC = 'shortcuts';

/** Bindings for every action on this platform, with the user's overrides applied. */
export type Keymap = Record<ShortcutId, string[]>;

/**
 * The default bindings of `s` (`_editorShortcuts`: the terminal's text editor shortcuts, which
 * no longer change any default: Ctrl+F finds in the terminal either way).
 */
export function defaultBindings(s: Shortcut, apple: boolean, _editorShortcuts = false): string[] {
  if (apple) return s.apple;
  return s.other;
}

export function buildKeymap(
  apple: boolean,
  overrides: ShortcutOverrides = {},
  editorShortcuts = false,
): Keymap {
  const map = {} as Keymap;
  for (const s of SHORTCUTS) {
    const custom = overrides[s.id];
    map[s.id] = Array.isArray(custom)
      ? custom.filter((k) => typeof k === 'string' && parseBinding(k) !== null)
      : defaultBindings(s, apple, editorShortcuts);
  }
  return map;
}

interface KeymapState {
  apple: boolean;
  keymap: Keymap;
  overrides: ShortcutOverrides;
  /** The terminal's text editor shortcuts are on (they add Ctrl+F for Find). */
  editorShortcuts: boolean;
  /** A shortcut is being recorded in Settings: no action runs. */
  recording: boolean;
  set: (apple: boolean, overrides: ShortcutOverrides, editorShortcuts?: boolean) => void;
  setRecording: (recording: boolean) => void;
}

/** The live keymap, kept in sync with the settings document by the app shell. */
export const useKeymap = create<KeymapState>()((set) => ({
  apple: false,
  keymap: buildKeymap(false),
  overrides: {},
  editorShortcuts: false,
  recording: false,
  set: (apple, overrides, editorShortcuts = false) =>
    set({
      apple,
      overrides,
      editorShortcuts,
      keymap: buildKeymap(apple, overrides, editorShortcuts),
    }),
  setRecording: (recording) => set({ recording }),
}));

interface Binding {
  mod: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  /** Normalized key (see `normalizeKey`). */
  key: string;
}

const MODIFIERS = new Set(['mod', 'ctrl', 'alt', 'shift']);

const NAMED: Record<string, string> = {
  up: 'arrowup',
  down: 'arrowdown',
  left: 'arrowleft',
  right: 'arrowright',
  arrowup: 'arrowup',
  arrowdown: 'arrowdown',
  arrowleft: 'arrowleft',
  arrowright: 'arrowright',
  esc: 'escape',
  escape: 'escape',
  space: ' ',
  enter: 'enter',
  return: 'enter',
  tab: 'tab',
  backspace: 'backspace',
  delete: 'delete',
  del: 'delete',
  home: 'home',
  end: 'end',
  pageup: 'pageup',
  pagedown: 'pagedown',
  insert: 'insert',
  plus: '+',
};

function normalizeKey(k: string): string {
  const lower = k.toLowerCase();
  return NAMED[lower] ?? lower;
}

/** Parses a binding string; `null` if it is malformed. */
export function parseBinding(keys: string): Binding | null {
  // `Mod++` ends in the "+" key.
  const parts = keys.endsWith('++') ? [...keys.slice(0, -2).split('+'), '+'] : keys.split('+');
  const key = parts.pop();
  if (!key) return null;
  const mods = parts.map((p) => p.toLowerCase());
  if (mods.some((m) => !MODIFIERS.has(m))) return null;
  const k = normalizeKey(key);
  if (MODIFIERS.has(k)) return null;
  return {
    mod: mods.includes('mod'),
    ctrl: mods.includes('ctrl'),
    alt: mods.includes('alt'),
    shift: mods.includes('shift'),
    key: k,
  };
}

/** Keys the event could stand for: the produced character and the physical key. */
function eventKeys(e: KeyboardEvent): string[] {
  const keys = [normalizeKey(e.key)];
  const code = e.code;
  if (code.startsWith('Key')) keys.push(code.slice(3).toLowerCase());
  else if (code.startsWith('Digit')) keys.push(code.slice(5));
  else if (code.startsWith('Numpad') && /^\d$/.test(code.slice(6))) keys.push(code.slice(6));
  else {
    const byCode: Record<string, string> = {
      Backquote: '`',
      Minus: '-',
      Equal: '=',
      BracketLeft: '[',
      BracketRight: ']',
      Backslash: '\\',
      Semicolon: ';',
      Quote: "'",
      Comma: ',',
      Period: '.',
      Slash: '/',
      Space: ' ',
      NumpadAdd: '+',
      NumpadSubtract: '-',
    };
    const k = byCode[code];
    if (k) keys.push(k);
  }
  return keys;
}

/** Whether `e` matches the binding `keys` on an Apple (`apple`) or other platform. */
export function matches(e: KeyboardEvent, keys: string, apple: boolean): boolean {
  const b = parseBinding(keys);
  if (!b) return false;
  // On Apple platforms Mod is ⌘ and Ctrl is ⌃; elsewhere both mean Control.
  const wantMeta = apple && b.mod;
  const wantCtrl = apple ? b.ctrl : b.mod || b.ctrl;
  if (e.metaKey !== wantMeta || e.ctrlKey !== wantCtrl || e.altKey !== b.alt) return false;
  const keysOf = eventKeys(e);
  // Shift changes the produced character ("+" is Shift+= on many layouts), so a binding
  // without Shift that names a shifted symbol still matches.
  if (e.shiftKey !== b.shift) {
    // Space is no symbol: Ctrl+Shift+Space is its own binding, not Ctrl+Space.
    const shiftedSymbol =
      e.shiftKey && !b.shift && !/^[a-z0-9 ]$/.test(b.key) && b.key.length === 1;
    if (!shiftedSymbol || normalizeKey(e.key) !== b.key) return false;
  }
  return keysOf.includes(b.key);
}

/** The action bound to `e` in `keymap`, limited to `scope`. */
export function actionFor(
  e: KeyboardEvent,
  keymap: Keymap,
  apple: boolean,
  scope: ShortcutScope,
): ShortcutId | null {
  for (const s of SHORTCUTS) {
    if (s.scope !== scope) continue;
    if (keymap[s.id].some((k) => matches(e, k, apple))) return s.id;
  }
  return null;
}

/**
 * Keys the code editor (Monaco) keeps although an app shortcut uses them by default, because
 * they are part of editing text there. Every other app shortcut also works in the editor and
 * wins over Monaco's own key for it (Mod+K opens the command palette, not one of Monaco's
 * Mod+K chords; tab and pane keys move between tabs and panes).
 */
const EDITOR_KEYS = {
  // ⌘D adds the next match to the selection, ⌘⇧L selects all matches, ⌘. shows the quick
  // fixes, ⌘] and ⌘[ indent and outdent the lines.
  apple: ['Mod+D', 'Mod+Shift+L', 'Mod+.', 'Mod+]', 'Mod+['],
  // Ctrl+Shift+L and Ctrl+. as above; Alt+↑/↓ move the lines, Alt+Shift+↑/↓ copy them (add
  // cursors on Linux) and Alt+Shift+←/→ shrink and expand the selection.
  other: [
    'Mod+Shift+L',
    'Mod+.',
    'Alt+Up',
    'Alt+Down',
    'Alt+Shift+Up',
    'Alt+Shift+Down',
    'Alt+Shift+Left',
    'Alt+Shift+Right',
  ],
};

/**
 * Control keys Vim needs in the code editor (Settings → Editor → Key bindings): redo, the jump
 * list (Ctrl+O, Ctrl+I), visual block, scrolling, increment and decrement, and Esc.
 */
const VIM_KEYS = [
  'Ctrl+R',
  'Ctrl+O',
  'Ctrl+I',
  'Ctrl+V',
  'Ctrl+D',
  'Ctrl+U',
  'Ctrl+F',
  'Ctrl+B',
  'Ctrl+E',
  'Ctrl+Y',
  'Ctrl+A',
  'Ctrl+X',
  'Ctrl+[',
];

/**
 * Whether key `e` stays with the code editor it was pressed in (see `EDITOR_KEYS`), instead of
 * running the app shortcut bound to it. An editor with Vim key bindings (`data-vim`) also
 * keeps Vim's control keys, and one with IntelliJ's (`data-keymap="intellij"`) every key
 * IntelliJ's keymap uses there (⌘B goes to the declaration rather than toggling the sidebar);
 * those actions keep their keys everywhere else and stay in the command palette.
 */
export function editorKeeps(e: KeyboardEvent, apple: boolean): boolean {
  const el = e.target instanceof Element ? e.target : null;
  if (!el?.closest('.monaco-editor')) return false;
  if ((apple ? EDITOR_KEYS.apple : EDITOR_KEYS.other).some((k) => matches(e, k, apple))) {
    return true;
  }
  if (el.closest('[data-keymap="intellij"]')) {
    return intellijKeys(apple).some((k) => matches(e, k, apple));
  }
  return el.closest('[data-vim]') !== null && VIM_KEYS.some((k) => matches(e, k, apple));
}

/** Whether bindings `a` and `b` are the same key on an Apple (`apple`) or other platform. */
export function sameBinding(a: string, b: string, apple: boolean): boolean {
  const x = parseBinding(a);
  const y = parseBinding(b);
  if (!x || !y) return false;
  // Outside Apple platforms Mod and Ctrl are both the Control key.
  const control = (p: Binding) => (apple ? [p.mod, p.ctrl] : [p.mod || p.ctrl]);
  return (
    x.key === y.key &&
    x.alt === y.alt &&
    x.shift === y.shift &&
    control(x).join() === control(y).join()
  );
}

/**
 * Whether the code editor takes app binding `keys` with IntelliJ's key bindings on (Settings →
 * Shortcuts marks such keys).
 */
export function intellijTakes(keys: string, apple: boolean): boolean {
  return intellijKeys(apple).some((k) => sameBinding(k, keys, apple));
}

/** The binding string for a key press (for recording a new shortcut), or `null` while only
 * modifiers are held. */
export function bindingFromEvent(e: KeyboardEvent, apple: boolean): string | null {
  const k = e.key;
  if (['Control', 'Meta', 'Alt', 'Shift', 'OS', 'AltGraph', 'CapsLock', 'Dead'].includes(k)) {
    return null;
  }
  const parts: string[] = [];
  if (apple ? e.metaKey : e.ctrlKey) parts.push('Mod');
  if (apple && e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  let key: string;
  if (e.code.startsWith('Key')) key = e.code.slice(3);
  else if (e.code.startsWith('Digit')) key = e.code.slice(5);
  else {
    const named: Record<string, string> = {
      ArrowUp: 'Up',
      ArrowDown: 'Down',
      ArrowLeft: 'Left',
      ArrowRight: 'Right',
      ' ': 'Space',
      Escape: 'Esc',
    };
    key = named[k] ?? (k.length === 1 ? k.toUpperCase() : k);
  }
  parts.push(key);
  return parts.join('+');
}

/** The first binding of `id` (for menus and tooltips), if any. */
export function primaryBinding(keymap: Keymap, id: ShortcutId): string | undefined {
  return keymap[id][0];
}

/**
 * Which actions share a binding with another action in the same or global scope (terminal and
 * editor shortcuts never compete: a key goes to one or the other).
 */
export function conflicts(keymap: Keymap): Map<string, ShortcutId[]> {
  const byKey = new Map<string, Shortcut[]>();
  for (const s of SHORTCUTS) {
    for (const k of keymap[s.id]) {
      const norm = k.toLowerCase();
      byKey.set(norm, [...(byKey.get(norm) ?? []), s]);
    }
  }
  const clash = (a: Shortcut, b: Shortcut) =>
    a.scope === b.scope || a.scope === 'global' || b.scope === 'global';
  const out = new Map<string, ShortcutId[]>();
  for (const [k, list] of byKey) {
    const ids = list.filter((a) => list.some((b) => b !== a && clash(a, b))).map((s) => s.id);
    if (ids.length > 1) out.set(k, ids);
  }
  return out;
}
