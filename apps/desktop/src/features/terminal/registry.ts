// SPDX-License-Identifier: GPL-3.0-or-later
/** Live terminal instances by tab id, used by snippets, broadcast input and workspaces. */
import type { Terminal } from '@xterm/xterm';

import { caretHidden } from './blockView/caret';
import { overlayRow, type BoxCell } from './inputBox';
import { textKeys } from './sanitize';

export interface TerminalHandle {
  term: Terminal;
  write: (data: string) => void;
  /**
   * Whether a paste reaches it whole (the command edited at its prompt takes it, or its program
   * uses bracketed paste), not line by line.
   */
  pastesWhole?: () => boolean;
  focus: () => void;
  sessionId: () => string | null;
  /** The shell's working directory, when it reports one (OSC 7). */
  cwd: () => string | null;
  /** Runs a terminal action (from the command palette or a menu). */
  action: (action: TerminalAction) => void;
  /** Text of the finished commands shown as cards (block rendering), above the terminal's. */
  cardsText?: () => string;
  /** Whether key `e` goes to the shell or program in the terminal, not to an app shortcut. */
  keepsKey?: (e: KeyboardEvent) => boolean;
  /**
   * The input box over the terminal (see `inputBox.ts`): its characters and its caret (absolute
   * rows), or `null` when it shows nothing.
   */
  inputBox?: () => { cells: BoxCell[]; caret: { row: number; col: number } | null } | null;
  /** Resolves once the output written so far is handled (see `PromptEditor.handled`). */
  handled?: () => Promise<void>;
}

/** Row `y` of the buffer as it shows, with the input box's cells over it. */
function shownRow(term: Terminal, y: number, cells: readonly BoxCell[]): string {
  const line = term.buffer.active.getLine(y);
  const over = cells.filter((c) => c.row === y);
  if (over.length === 0) return line?.translateToString(true) ?? '';
  const chars: (string | null)[] = [];
  for (let x = 0; x < term.cols; x++) {
    const cell = line?.getCell(x);
    const ch = cell?.getChars() ?? '';
    chars.push(ch !== '' ? ch : cell?.getWidth() === 0 ? '' : null);
  }
  return overlayRow(chars, over, term.cols);
}

/** Actions a terminal pane performs itself. */
export type TerminalAction =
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
  | 'zoomIn'
  | 'zoomOut'
  | 'zoomReset'
  | 'paste'
  | 'installIntegration'
  | 'hints'
  | 'copyMode'
  | 'bookmarkBlock';

export const terminalRegistry = new Map<string, TerminalHandle>();

/** The terminal element `el` is in, if any. */
export function terminalAt(el: Element): TerminalHandle | undefined {
  for (const h of terminalRegistry.values()) if (h.term.element?.contains(el)) return h;
  return undefined;
}

/** Sends input to one or many terminals (broadcast). */
export function sendInput(tabIds: string[], data: string): void {
  for (const id of tabIds) terminalRegistry.get(id)?.write(data);
}

/**
 * Types `text` (a snippet, a command from the history or an answer) into terminals `tabIds`, and
 * runs it with `run`. Several lines stay one command (see `textKeys`): the command edited at a
 * prompt takes them whole, as a shell with bracketed paste does; elsewhere they run in turn.
 */
export function typeText(tabIds: string[], text: string, run = false): void {
  sendInput(tabIds, `${textKeys(text)}${run ? '\r' : ''}`);
}

/**
 * Plain text of a terminal buffer (used by end-to-end tests in mock builds), with the input box
 * over it unless `grid` (the terminal's own cells only).
 */
export function terminalText(tabId?: string, grid = false): string {
  const handles = tabId ? [terminalRegistry.get(tabId)] : [...terminalRegistry.values()];
  return handles
    .map((h) => {
      if (!h) return '';
      const buf = h.term.buffer.active;
      const cards = h.cardsText?.() ?? '';
      const lines: string[] = cards ? [cards] : [];
      const cells = grid ? [] : (h.inputBox?.()?.cells ?? []);
      const last = cells.reduce((n, c) => Math.max(n, c.row), buf.length - 1);
      for (let i = 0; i <= last; i++) lines.push(shownRow(h.term, i, cells));
      return lines.join('\n');
    })
    .join('\n');
}

/** The rows on a terminal's screen and where its cursor is on it (end-to-end tests). */
export function terminalScreen(tabId?: string): {
  rows: string[];
  /** Rows of the input box below the terminal's last one. */
  below: string[];
  cursor: number;
  cursorX: number;
  cols: number;
  /** The caret is not drawn (hidden by the program or by block rendering). */
  caretHidden: boolean;
} | null {
  const h = tabId ? terminalRegistry.get(tabId) : [...terminalRegistry.values()][0];
  if (!h) return null;
  const { term } = h;
  const buf = term.buffer.active;
  const box = h.inputBox?.() ?? null;
  const cells = box?.cells ?? [];
  const rows: string[] = [];
  for (let y = 0; y < term.rows; y++) rows.push(shownRow(term, buf.viewportY + y, cells));
  // Rows of the input box past the terminal's last one.
  const last = cells.reduce((n, c) => Math.max(n, c.row - buf.viewportY), term.rows - 1);
  const below: string[] = [];
  for (let y = term.rows; y <= last; y++) below.push(shownRow(term, buf.viewportY + y, cells));
  // The input box draws its own caret (the terminal's is hidden meanwhile).
  if (box) {
    return {
      rows,
      below,
      cursor: (box.caret?.row ?? buf.baseY + buf.cursorY) - buf.viewportY,
      cursorX: box.caret?.col ?? buf.cursorX,
      cols: term.cols,
      caretHidden: box.caret === null,
    };
  }
  return {
    rows,
    below,
    cursor: buf.baseY + buf.cursorY - buf.viewportY,
    cursorX: buf.cursorX,
    cols: term.cols,
    caretHidden: caretHidden(term),
  };
}

if (import.meta.env.DEV || import.meta.env.VITE_MOCK_IPC === '1') {
  Object.assign(window, {
    __terminalText: terminalText,
    __terminalGrid: (tabId?: string) => terminalText(tabId, true),
    __terminalScreen: terminalScreen,
    __terminalHandled: (tabId?: string) =>
      (tabId ? terminalRegistry.get(tabId) : [...terminalRegistry.values()][0])?.handled?.() ??
      Promise.resolve(),
  });
}
