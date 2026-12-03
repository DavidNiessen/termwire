// SPDX-License-Identifier: GPL-3.0-or-later
/** Live terminal instances by tab id, used by snippets, broadcast input and workspaces. */
import type { Terminal } from '@xterm/xterm';

import { caretHidden } from './blockView/caret';

export interface TerminalHandle {
  term: Terminal;
  write: (data: string) => void;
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

/** Plain text of a terminal buffer (used by end-to-end tests in mock builds). */
export function terminalText(tabId?: string): string {
  const handles = tabId ? [terminalRegistry.get(tabId)] : [...terminalRegistry.values()];
  return handles
    .map((h) => {
      if (!h) return '';
      const buf = h.term.buffer.active;
      const cards = h.cardsText?.() ?? '';
      const lines: string[] = cards ? [cards] : [];
      for (let i = 0; i < buf.length; i++)
        lines.push(buf.getLine(i)?.translateToString(true) ?? '');
      return lines.join('\n');
    })
    .join('\n');
}

/** The rows on a terminal's screen and where its cursor is on it (end-to-end tests). */
export function terminalScreen(tabId?: string): {
  rows: string[];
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
  const rows: string[] = [];
  for (let y = 0; y < term.rows; y++)
    rows.push(buf.getLine(buf.viewportY + y)?.translateToString(true) ?? '');
  return {
    rows,
    cursor: buf.baseY + buf.cursorY - buf.viewportY,
    cursorX: buf.cursorX,
    cols: term.cols,
    caretHidden: caretHidden(term),
  };
}

if (import.meta.env.DEV || import.meta.env.VITE_MOCK_IPC === '1') {
  Object.assign(window, { __terminalText: terminalText, __terminalScreen: terminalScreen });
}
