// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Block-based rendering: finished commands show as cards above the live terminal.
 *
 * The terminal (xterm.js) stays the one emulator of the session and its buffer is never
 * changed. When the shell draws a new prompt (OSC 133;A), everything above it that is not a
 * card yet — the finished commands, and output that came before shell integration — is
 * captured as styled lines ([`snapshotLines`]) and handed out as cards. The view then shows
 * the terminal from the first row that is not a card ([`BlockView.window`]), so the rows the
 * cards show are hidden instead of removed: the shell, and Windows' ConPTY, which redraws the
 * screen at absolute positions, see the terminal exactly as before.
 *
 * A program that clears the scrollback (`clear`, `Clear-Host`, `tput reset`) clears the cards
 * as well. Full-screen programs (the alternate screen) take the whole view meanwhile.
 */
import type { IDisposable, IMarker, Terminal } from '@xterm/xterm';

import type { Block, BlockTracker } from '../blocks';
import {
  plainText,
  snapshotLines,
  trimEnd,
  type SnapshotOptions,
  type StyledLine,
} from './snapshot';

export interface Card {
  /** Unique within the terminal. */
  key: number;
  /** The command block it was captured from (`null` for a text card). */
  blockId: number | null;
  /** `command`: a command with its prompt; `text`: output outside commands (a login message). */
  kind: 'command' | 'text';
  command: string;
  cwd: string | null;
  exit: number | null;
  startedAt: number | null;
  finishedAt: number | null;
  /** The prompt and the command line as the terminal showed them. */
  prompt: StyledLine[];
  output: StyledLine[];
  /** The plain text of `output`. */
  outputText: string;
  /** The git branch (or commit) when it was captured (set by the view). */
  branch?: string | null;
}

export type ViewMode = 'classic' | 'blocks' | 'fullscreen';

export interface BlockViewDeps {
  /** Block rendering is on (the setting, and a shell that reports its commands). */
  enabled: () => boolean;
  tracker: BlockTracker;
  options: () => SnapshotOptions;
  onCards: (cards: Card[]) => void;
  onClear: () => void;
  onMode: (mode: ViewMode) => void;
  /** Something in the terminal changed (the rows in view may have). */
  onChange: () => void;
}

/** The part of the terminal's viewport to show in block rendering. */
export interface LiveWindow {
  /** Rows at the top of the viewport that are cards already (hidden). */
  skip: number;
  /** Rows to show after them. */
  rows: number;
}

export interface BlockView {
  mode: () => ViewMode;
  /** What to show of the terminal in block rendering. */
  window: () => LiveWindow;
  /** The first buffer row that is not a card (the terminal does not scroll above it). */
  firstLiveRow: () => number;
  /** The command that runs while its prompt is scrolled out of the terminal's view. */
  runningOutOfView: () => Block | null;
  /** The prompt and command line of a block, as shown. */
  promptOf: (b: Block) => StyledLine[];
  /** A finished command was reported (kept for cards whose prompt left the scrollback). */
  finished: (b: Block) => void;
  /** Clears the cards (the clear action). */
  clearCards: () => void;
  /**
   * The session ended: what it printed becomes cards up to the cursor, so the next session's
   * login message does not count as output of the last command.
   */
  sessionEnded: () => void;
  dispose: () => void;
}

/** Commands that clear the terminal. */
const CLEAR_COMMAND = /^\s*(clear|cls|clear-host|reset|tput\s+(clear|reset))\s*$/i;

export function attachBlockView(term: Terminal, deps: BlockViewDeps): BlockView {
  const disposables: IDisposable[] = [];
  let promptSeen = false;
  let pendingCapture = false;
  let lastMode: ViewMode = 'classic';
  let nextKey = 1;
  /** Blocks already shown as cards (or cleared away), by id. */
  const carded = new Set<number>();
  /** Finished commands, for a card whose prompt rows left the scrollback. */
  const finishedBlocks = new Map<number, Block>();
  /** The first row that is not a card: rows above it are hidden in block rendering. */
  let floor: IMarker | undefined;

  const mode = (): ViewMode => {
    if (!deps.enabled() || !promptSeen) return 'classic';
    return term.buffer.active.type === 'alternate' ? 'fullscreen' : 'blocks';
  };

  const floorLine = () => (floor && !floor.isDisposed ? floor.line : 0);

  const snap = (from: number, to: number) =>
    snapshotLines(term.buffer.active, from, to, deps.options());

  const meta = (b: Block) => ({
    command: b.command,
    cwd: b.cwd,
    exit: b.exit,
    startedAt: b.startedAt,
    finishedAt: b.finishedAt,
  });

  const textCard = (from: number, to: number): Card | null => {
    const output = trimEnd(snap(from, to));
    if (output.length === 0) return null;
    return {
      key: nextKey++,
      blockId: null,
      kind: 'text',
      command: '',
      cwd: null,
      exit: null,
      startedAt: null,
      finishedAt: null,
      prompt: [],
      output,
      outputText: plainText(output),
    };
  };

  /** The card of block `b`, its rows `b.prompt.line` to `end`. */
  const commandCard = (b: Block, end: number): Card | null => {
    const from = b.prompt.line;
    // Where the output starts: the shell's mark, else the row after the prompt's line.
    let split = b.output && !b.output.isDisposed ? b.output.line : null;
    if (split === null) {
      const rows = trimEnd(snap(from, end));
      // Enter on an empty line, or a line given up with Ctrl+C: just a prompt, no card.
      if (rows.length <= 1) return null;
      split = from + 1;
      while (split < end && term.buffer.active.getLine(split)?.isWrapped) split++;
    }
    const output = trimEnd(snap(split, end));
    // Enter on an empty line where the shell still marks a command (PowerShell): no card.
    if (!b.command.trim() && output.length === 0) return null;
    return {
      key: nextKey++,
      blockId: b.id,
      kind: 'command',
      ...meta(b),
      prompt: trimEnd(snap(from, split)),
      output,
      outputText: plainText(output),
    };
  };

  /** Cards for rows `start` to `top` (the current prompt), in order. */
  const capture = (start: number, top: number): Card[] => {
    const cards: Card[] = [];
    const current = deps.tracker.blocks();
    const above = current
      .filter((b) => !b.prompt.isDisposed && b.prompt.line >= start && b.prompt.line < top)
      .sort((a, b) => a.prompt.line - b.prompt.line);
    let y = start;
    const first = above[0];
    const head = first?.prompt.line ?? top;
    // Rows before the first block: output from before integration, or the rest of a command
    // whose prompt already left the scrollback.
    if (head > start) {
      const lost = [...finishedBlocks.values()].filter(
        (b) => !carded.has(b.id) && !current.includes(b),
      );
      const owner = lost[lost.length - 1];
      const card = textCard(start, head);
      if (card && owner) {
        carded.add(owner.id);
        cards.push({ ...card, kind: 'command', blockId: owner.id, ...meta(owner) });
      } else if (card) cards.push(card);
      y = head;
    }
    above.forEach((b, i) => {
      const end = above[i + 1]?.prompt.line ?? top;
      if (b.prompt.line > y) {
        const gap = textCard(y, b.prompt.line);
        if (gap) cards.push(gap);
      }
      y = end;
      if (carded.has(b.id)) return;
      carded.add(b.id);
      const card = commandCard(b, end);
      if (card) cards.push(card);
    });
    for (const b of finishedBlocks.values()) if (carded.has(b.id)) finishedBlocks.delete(b.id);
    return cards;
  };

  /** Turns everything above the current prompt into cards. */
  const captureNow = () => {
    pendingCapture = false;
    const buf = term.buffer.active;
    if (buf.type !== 'normal' || mode() !== 'blocks') return;
    const blocks = deps.tracker.blocks();
    const current = blocks[blocks.length - 1];
    if (!current || current.prompt.isDisposed) return;
    const top = current.prompt.line;
    const start = floorLine();
    if (top <= start) return;
    const cards = capture(start, top);
    floor?.dispose();
    floor = term.registerMarker(top - (buf.baseY + buf.cursorY));
    if (cards.length > 0) deps.onCards(cards);
  };

  const updateMode = () => {
    const m = mode();
    if (m === lastMode) return;
    lastMode = m;
    deps.onMode(m);
    // Turned on, or back from a full-screen program: what is above the prompt is cards.
    if (m === 'blocks') captureNow();
  };

  /** The cards go, with the scrollback (`clear`) or on request. */
  const clear = () => {
    for (const b of deps.tracker.blocks()) carded.add(b.id);
    finishedBlocks.clear();
    deps.onClear();
  };

  const onMark = (data: string) => {
    if (data.startsWith('A')) {
      promptSeen = true;
      pendingCapture = true;
    }
    return false;
  };
  disposables.push(term.parser.registerOscHandler(133, onMark));
  disposables.push(term.parser.registerOscHandler(633, onMark));
  disposables.push(
    term.parser.registerCsiHandler({ final: 'J' }, (params) => {
      if (params[0] === 3 && mode() === 'blocks') clear();
      return false;
    }),
  );
  // RIS (`ESC c`, `reset`): a full reset clears everything.
  disposables.push(
    term.parser.registerEscHandler({ final: 'c' }, () => {
      if (mode() === 'blocks') clear();
      return false;
    }),
  );
  /**
   * The cursor went above the first row that is not a card (`clear` or Ctrl+L redrawn in
   * place, as ConPTY does, or a program moving to the top): what is drawn there shows.
   */
  const followCursor = () => {
    const buf = term.buffer.active;
    if (buf.type !== 'normal' || !floor || floor.isDisposed) return;
    if (buf.baseY + buf.cursorY >= floor.line) return;
    floor.dispose();
    floor = term.registerMarker(0);
  };
  disposables.push(
    term.onWriteParsed(() => {
      followCursor();
      updateMode();
      if (pendingCapture) captureNow();
      deps.onChange();
    }),
  );
  disposables.push(term.buffer.onBufferChange(() => updateMode()));
  disposables.push(term.onScroll(() => deps.onChange()));

  return {
    mode,
    window: () => {
      const buf = term.buffer.active;
      if (buf.type !== 'normal') return { skip: 0, rows: term.rows };
      const skip = Math.min(term.rows - 1, Math.max(0, floorLine() - buf.viewportY));
      // The last row in use: the cursor's, or one with something on it below it.
      let last = buf.baseY + buf.cursorY - buf.viewportY;
      for (let y = term.rows - 1; y > last; y--) {
        if (
          buf
            .getLine(buf.viewportY + y)
            ?.translateToString(true)
            .trim()
        ) {
          last = y;
          break;
        }
      }
      last = Math.min(term.rows - 1, last);
      return { skip, rows: Math.max(1, last - skip + 1) };
    },
    firstLiveRow: floorLine,
    runningOutOfView: () => {
      const buf = term.buffer.active;
      if (buf.type !== 'normal') return null;
      const blocks = deps.tracker.blocks();
      const b = blocks[blocks.length - 1];
      if (!b?.output || b.finishedAt !== null || b.prompt.isDisposed) return null;
      return b.prompt.line < buf.viewportY ? b : null;
    },
    promptOf: (b) => {
      if (b.prompt.isDisposed) return [];
      const end = b.output && !b.output.isDisposed ? b.output.line : b.prompt.line + 1;
      return trimEnd(snap(b.prompt.line, end));
    },
    finished: (b) => {
      // A clear command clears the cards too, also where the screen is cleared without
      // clearing the scrollback (ConPTY redraws Clear-Host in place).
      if (b.exit === 0 && CLEAR_COMMAND.test(b.command)) {
        clear();
        return;
      }
      if (!carded.has(b.id)) finishedBlocks.set(b.id, b);
    },
    clearCards: clear,
    sessionEnded: () => {
      const buf = term.buffer.active;
      if (buf.type !== 'normal' || mode() !== 'blocks') return;
      const top = buf.baseY + buf.cursorY;
      const start = floorLine();
      if (top <= start) return;
      const cards = capture(start, top);
      floor?.dispose();
      floor = term.registerMarker(0);
      if (cards.length > 0) deps.onCards(cards);
    },
    dispose: () => {
      floor?.dispose();
      for (const d of disposables) d.dispose();
    },
  };
}
