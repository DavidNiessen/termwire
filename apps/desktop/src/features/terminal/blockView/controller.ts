// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Block-based rendering: finished commands leave the terminal and become cards.
 *
 * The terminal (xterm.js) stays the one emulator of the session. When the shell draws a new
 * prompt (OSC 133;A), everything above it — the finished commands, and output that came
 * before shell integration — is captured as styled lines ([`snapshotLines`]) and handed out as
 * cards, and those rows are removed from the terminal, so it only holds the prompt and the
 * command that runs. The view shows the cards above it.
 *
 * Removing rows:
 * - `local`: the terminal scrolls them away itself (`CSI S`, the cursor follows with `CSI A`)
 *   and drops its scrollback (`CSI 3 J`). The shell is not involved: it only moves the cursor
 *   relative to where it is.
 * - `shell`: behind Windows' ConPTY, which repaints the screen at absolute positions, the
 *   terminal must stay as ConPTY sees it: the shell clears the screen (Ctrl+L) once the user
 *   is idle at the prompt, and the terminal drops its scrollback.
 * - `off`: classic rendering (cmd.exe has no key to clear with).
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
}

export type ViewMode = 'classic' | 'blocks' | 'fullscreen';
export type TrimStrategy = 'local' | 'shell' | 'off';

export interface BlockViewDeps {
  /** Block rendering is on (setting). */
  enabled: () => boolean;
  tracker: BlockTracker;
  strategy: () => TrimStrategy;
  options: () => SnapshotOptions;
  /** Input for the session (Ctrl+L for the `shell` strategy). */
  send: (data: string) => void;
  /** At the shell's prompt with nothing typed. */
  idleAtPrompt: () => boolean;
  onCards: (cards: Card[]) => void;
  onClear: () => void;
  onMode: (mode: ViewMode) => void;
  /** Something in the terminal changed (its used height may have). */
  onChange: () => void;
}

export interface BlockView {
  mode: () => ViewMode;
  /** Rows of the terminal that hold something, in block mode (the rest is not shown). */
  usedRows: () => number;
  /** A finished command was reported (kept for cards whose prompt left the scrollback). */
  finished: (b: Block) => void;
  /** Clears the cards (the clear action). */
  clearCards: () => void;
  dispose: () => void;
}

/** Marks the terminal's own scrollback clear, so it does not count as a program's `clear`. */
const OWN_CLEAR = 'TermwireOwnClear';
/** How long a scrollback clear after Ctrl+L counts as the shell's answer to it. */
const SHELL_CLEAR_MS = 3000;

export function attachBlockView(term: Terminal, deps: BlockViewDeps): BlockView {
  const disposables: IDisposable[] = [];
  let promptSeen = false;
  let pendingTrim = false;
  let ownClear = false;
  let shellClearUntil = 0;
  let lastMode: ViewMode = 'classic';
  let nextKey = 1;
  /** Blocks already shown as cards (or cleared away), by id. */
  const carded = new Set<number>();
  /** Finished commands, for a card whose prompt rows were trimmed from the scrollback. */
  const finishedBlocks = new Map<number, Block>();
  /**
   * The first row not captured yet: rows above it are cards already (they stay in the terminal
   * until the shell clears them, with the `shell` strategy).
   */
  let floor: IMarker | undefined;

  const mode = (): ViewMode => {
    if (!deps.enabled() || !promptSeen || deps.strategy() === 'off') return 'classic';
    return term.buffer.active.type === 'alternate' ? 'fullscreen' : 'blocks';
  };

  const updateMode = () => {
    const m = mode();
    if (m !== lastMode) {
      lastMode = m;
      deps.onMode(m);
    }
  };

  const snap = (from: number, to: number) =>
    snapshotLines(term.buffer.active, from, to, deps.options());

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

  /** Cards for everything above row `top` (the current prompt), in order. */
  const capture = (top: number): Card[] => {
    const cards: Card[] = [];
    const start = floor && !floor.isDisposed ? Math.min(floor.line, top) : 0;
    const current = deps.tracker.blocks();
    const above = current
      .filter((b) => !b.prompt.isDisposed && b.prompt.line < top && b.prompt.line >= start)
      .sort((a, b) => a.prompt.line - b.prompt.line);
    let y = start;
    const first = above[0];
    // Rows before the first block: output from before integration, or a command whose
    // prompt already left the scrollback.
    if (first && first.prompt.line > start) {
      const lost = [...finishedBlocks.values()].filter(
        (b) => !carded.has(b.id) && !current.includes(b) && b.id < first.id,
      );
      const head = lost[lost.length - 1];
      const card = textCard(start, first.prompt.line);
      if (card && head) {
        carded.add(head.id);
        cards.push({ ...card, kind: 'command', blockId: head.id, ...meta(head) });
      } else if (card) cards.push(card);
      y = first.prompt.line;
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
      // Enter on an empty line, or a line given up with Ctrl+C: just a prompt, no card.
      if (!b.output || b.output.isDisposed) return;
      const output = trimEnd(snap(b.output.line, end));
      cards.push({
        key: nextKey++,
        blockId: b.id,
        kind: 'command',
        ...meta(b),
        prompt: trimEnd(snap(b.prompt.line, b.output.line)),
        output,
        outputText: plainText(output),
      });
    });
    if (above.length === 0 && top > start) {
      const card = textCard(start, top);
      if (card) cards.push(card);
    }
    for (const b of finishedBlocks.values()) if (carded.has(b.id)) finishedBlocks.delete(b.id);
    return cards;
  };

  const meta = (b: Block) => ({
    command: b.command,
    cwd: b.cwd,
    exit: b.exit,
    startedAt: b.startedAt,
    finishedAt: b.finishedAt,
  });

  /** Moves everything above the current prompt into cards. */
  const trim = () => {
    const buf = term.buffer.active;
    if (buf.type !== 'normal' || mode() !== 'blocks') return;
    const blocks = deps.tracker.blocks();
    const current = blocks[blocks.length - 1];
    // Only while the shell shows its prompt: not while a command runs.
    if (!current || current.prompt.isDisposed || current.output) {
      pendingTrim = false;
      return;
    }
    const top = current.prompt.line;
    // Nothing new above it (already captured), or a prompt taller than the screen.
    if (top <= 0 || top < buf.baseY || (floor && !floor.isDisposed && top <= floor.line)) {
      pendingTrim = false;
      return;
    }
    const strategy = deps.strategy();
    if (strategy === 'shell' && !deps.idleAtPrompt()) return;
    pendingTrim = false;
    const cards = capture(top);
    if (cards.length > 0) deps.onCards(cards);
    const k = top - buf.baseY;
    floor?.dispose();
    floor = term.registerMarker(top - (buf.baseY + buf.cursorY));
    if (strategy === 'shell') {
      shellClearUntil = Date.now() + SHELL_CLEAR_MS;
      deps.send('\x0c');
      term.write(`\x1b]633;P;${OWN_CLEAR}\x07\x1b[3J`, () => deps.onChange());
      return;
    }
    term.write(
      `\x1b]633;P;${OWN_CLEAR}\x07${k > 0 ? `\x1b[${String(k)}S\x1b[${String(k)}A` : ''}\x1b[3J`,
      () => deps.onChange(),
    );
  };

  /** A program cleared the scrollback (`clear`): the cards go too. */
  const programClear = () => {
    for (const b of deps.tracker.blocks()) carded.add(b.id);
    finishedBlocks.clear();
    deps.onClear();
  };

  const onMark = (data: string) => {
    if (data.startsWith('A')) {
      promptSeen = true;
      pendingTrim = true;
    } else if (data.startsWith(`P;${OWN_CLEAR}`)) {
      ownClear = true;
      return true;
    }
    return false;
  };
  disposables.push(term.parser.registerOscHandler(133, onMark));
  disposables.push(term.parser.registerOscHandler(633, onMark));
  disposables.push(
    term.parser.registerCsiHandler({ final: 'J' }, (params) => {
      if (params[0] !== 3) return false;
      if (ownClear) {
        ownClear = false;
        return false;
      }
      if (Date.now() < shellClearUntil) return false;
      if (mode() === 'blocks') programClear();
      return false;
    }),
  );
  // RIS (`ESC c`, `reset`): a full reset clears everything.
  disposables.push(
    term.parser.registerEscHandler({ final: 'c' }, () => {
      if (mode() === 'blocks') programClear();
      return false;
    }),
  );
  disposables.push(
    term.onWriteParsed(() => {
      updateMode();
      if (pendingTrim) trim();
      deps.onChange();
    }),
  );
  disposables.push(term.buffer.onBufferChange(() => updateMode()));

  return {
    mode,
    usedRows: () => {
      const buf = term.buffer.active;
      if (buf.type !== 'normal' || buf.baseY > 0) return term.rows;
      let last = buf.cursorY;
      for (let y = term.rows - 1; y > last; y--) {
        if (buf.getLine(y)?.translateToString(true).trim()) {
          last = y;
          break;
        }
      }
      return Math.min(term.rows, last + 1);
    },
    finished: (b) => {
      if (!carded.has(b.id)) finishedBlocks.set(b.id, b);
    },
    clearCards: () => {
      for (const b of deps.tracker.blocks()) carded.add(b.id);
      finishedBlocks.clear();
      deps.onClear();
    },
    dispose: () => {
      floor?.dispose();
      for (const d of disposables) d.dispose();
    },
  };
}
