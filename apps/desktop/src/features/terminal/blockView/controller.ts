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
 *
 * Background blocks: output of a process in the background that comes while a command is
 * edited at the prompt goes where the prompt was, and the prompt is drawn again under it (see
 * `promptEditor.ts`); those rows become a card of their own between the commands
 * ([`BlockView.background`]), one for all such output until the next command runs. Where
 * another program paints the screen, the shell draws its prompt again under such output, and
 * only the output is the card: what showed from where the command started to where the prompt
 * is now, each time (the prompts it came after are hidden).
 *
 * ConPTY answers a resize by painting the whole screen again from its own buffer, at absolute
 * positions: rows of earlier output (cards by now) included, and where its own reflow put
 * them, which need not be where the terminal's reflow did. ConPTY's buffer is only as tall as
 * the screen, so its rows move down when they wrap onto more rows and up when they unwrap,
 * where the terminal pushes rows into its scrollback and pulls them back. Afterwards the
 * prompt is where the cursor is (see `reanchor`), not where the terminal's reflow moved its
 * rows, and what is painted above it stays hidden.
 */
import type { IDisposable, IMarker, Terminal } from '@xterm/xterm';

import type { Block, BlockTracker } from '../blocks';
import { onTyped } from '../deadKeys';
import { overlayLines, type BoxCell } from '../inputBox';
import { isPasswordPrompt } from '../passwordPrompt';
import type { PromptContext } from '../promptContext';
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
  /**
   * `command`: a command with its prompt; `text`: output outside commands (a login message);
   * `background`: output that came at the prompt while nothing ran (a background process).
   */
  kind: 'command' | 'text' | 'background';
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
  /** What Termwire's prompt showed for it (set by the view; see `promptContext.ts`). */
  context?: PromptContext;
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
  /**
   * The last row (absolute) of the command being typed, empty lines under the cursor
   * included (they show though only the cursor went there).
   */
  inputEnd?: () => number | null;
  /**
   * The last row (absolute) of the input box (see `inputBox.ts`) while it shows: it may reach
   * below the terminal's last row, and the rows shown do too.
   */
  boxEnd?: () => number | null;
  /** The input box's characters, shown over the rows in snapshots of the prompt. */
  inputBox?: () => readonly BoxCell[];
  /** The PTY paints the whole screen again after a resize (Windows' ConPTY). */
  repaints?: () => boolean;
  /**
   * The prompt being typed at was put where the PTY painted it (`input`: the row of the line
   * typed on), after the screen was painted again.
   */
  onPromptMoved?: (b: Block, input: number) => void;
}

/**
 * A command that just started, or just began to write, shows only its command line for this
 * long: one that finishes meanwhile goes straight to its block, without its rows showing for a
 * frame or two first (its end mark and the next prompt can come a frame after its output).
 */
const START_MS = 120;
/**
 * After Enter at the prompt, the live part stays as it was for this long (see `starting`): a
 * command that finishes meanwhile goes straight to its block, with no frame of its output, or
 * of the running layout, under the prompt first.
 */
const ENTER_HOLD_MS = 150;
/** After a resize, the PTY painting the screen again is waited for at most this long. */
const REPAINT_MS = 5000;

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
  /**
   * The prompt as it was when Enter was pressed, shown instead of the terminal while what came
   * since scrolled it out of the terminal's view (`null` otherwise; see `starting`).
   */
  held: () => StyledLine[] | null;
  /** The command that runs while its prompt is scrolled out of the terminal's view. */
  runningOutOfView: () => Block | null;
  /**
   * The block Enter was just pressed on, while its prompt still shows as it was (`null`
   * otherwise; `onChange` tells when that ends).
   */
  starting: () => Block | null;
  /**
   * The terminal's caret is not to be drawn now (see `hideCaretWhen`): from Enter at the prompt
   * until the command's rows show (the shell's line break and ConPTY's repainting move it down
   * a row meanwhile), and wherever it is outside the rows shown (the empty line a running
   * command's next output goes to), so it never shows in the live part's padding.
   */
  caretHidden: () => boolean;
  /** The prompt and command line of a block, as shown. */
  promptOf: (b: Block) => StyledLine[];
  /**
   * The rows of the shell's own prompt, from absolute row `from` up to where the command
   * starts (`to`), one line per row: `null` while the screen is being painted (its cursor
   * hidden), when its rows are not all there yet.
   */
  promptRows: (from: number, to: { line: number; col: number }) => StyledLine[] | null;
  /**
   * The prompt was drawn again under output of a process in the background (the tracker's
   * block moved there already): the rows above it are a background card. More of it before the
   * next command replaces that card (`onCards` with the same key). Where another program paints
   * the screen, the output starts at `at.from` (absolute row, column; the rows above it are
   * prompts, hidden) and the line typed on is row `at.input`; the same `from` again (while the
   * prompt is being painted) replaces what came of it.
   */
  background: (at?: { from: { line: number; col: number }; input: number }) => void;
  /**
   * The shell is about to draw its prompt again under output of a process in the background,
   * which shows from `from` (absolute row, column) to the cursor: as it is now, for its card
   * (bash clears the cursor's row before it draws the prompt there).
   */
  noteBackground: (from: { line: number; col: number }) => void;
  /**
   * Output of a process in the background is about to be written where the prompt is: the
   * live part shows the prompt as it is now (`held`) until it is a card (`background`).
   */
  holdForBackground: () => void;
  /**
   * A line was run at the current prompt, an empty one too (it is a card of its own then):
   * also one typed ahead before the prompt was there.
   */
  entered: () => void;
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
  /** Where input starts at the current prompt (OSC 133;B). */
  let inputAt: IMarker | null = null;
  /**
   * Enter was pressed at the prompt a moment ago (`ENTER_HOLD_MS`): the live part shows the
   * prompt as it was (its rows `floor` to `end`), whatever comes meanwhile, until the next
   * prompt is there or the time is up. Through ConPTY the output can come before the command's
   * start mark, and the end mark and the next prompt in a later frame, so this goes by time
   * from the key, not by the marks. `lines`: the rows as they were, shown instead of the
   * terminal should they scroll out of its view.
   */
  let starting: {
    block: Block;
    end: IMarker;
    lines: StyledLine[];
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
  let startTimer: ReturnType<typeof setTimeout> | null = null;
  /** The command asks for a password: its output shows right away, not after `START_MS`. */
  let asking: Block | null = null;
  /** When the running command's first output came (see `START_MS`). */
  let firstOutput: { block: Block; at: number; timer: ReturnType<typeof setTimeout> } | null = null;
  /**
   * The prompt being typed at, as last drawn: rows from its first to the line typed on, and
   * cells from that line's start to the cursor (the same at any width).
   */
  let shape: { block: Block; depth: number; offset: number } | null = null;
  /** Rows from the last prompt drawn to its line typed on (`shape.depth`, kept). */
  let promptDepth = 0;
  /** Blocks Enter was pressed on at their prompt (an empty line is a card of its own). */
  const entered = new Set<number>();
  /**
   * Resizes the PTY has yet to answer by painting the screen again (`repaints`), and until
   * when that is waited for.
   */
  let repaintsDue = 0;
  let repaintUntil = 0;
  /** The cursor is hidden (ConPTY hides it while it paints), and how often it was hidden. */
  let cursorHidden = false;
  /** The screen was cleared at the prompt through ConPTY: the prompt is where the cursor ends. */
  let clearedAtPrompt = false;
  /**
   * How tall the last prompt was when the next one was marked (its marks can come before its
   * rows are drawn, see `clearedAtPrompt`).
   */
  let depthAtMark = 0;
  let hides = 0;
  /**
   * The cursor was put at an absolute position since the last write that ended with it shown
   * (as painting the screen again does; output and typing move it relative to where it is).
   */
  let placed = false;
  /** What was shown before ConPTY started painting the screen again (kept meanwhile). */
  let lastWindow: LiveWindow | null = null;
  const repainting = () => repaintsDue > 0 && Date.now() < repaintUntil;

  /**
   * Where the cursor was when the last command's end was marked, until it moves or the next
   * prompt's input is marked: the shell writes the end, the next prompt's marks and its text
   * separately, and they can come apart (over SSH in packets of their own). Meanwhile the
   * cursor waits at the start of the row the prompt goes to, which is not where the caret goes.
   */
  let endedAt: { row: IMarker; col: number } | null = null;
  const dropEnded = () => {
    endedAt?.row.dispose();
    endedAt = null;
  };
  /** The cursor is where the last command's end was marked (see `endedAt`). */
  const atEnd = () => {
    if (!endedAt || endedAt.row.isDisposed) return false;
    const buf = term.buffer.active;
    return endedAt.row.line === buf.baseY + buf.cursorY && endedAt.col === buf.cursorX;
  };

  /** What `caretHidden` says, worked out when something changed (renderers ask it often). */
  let caretOff = false;
  const refreshCaret = () => {
    const off = hideCaret();
    if (off === caretOff) return;
    caretOff = off;
    // The caret's row is drawn again (nothing else may have changed on it).
    const buf = term.buffer.active;
    const row = buf.baseY + buf.cursorY - buf.viewportY;
    if (row >= 0 && row < term.rows) term.refresh(row, row);
  };
  /** Something changed that the view shows. */
  const changed = () => {
    refreshCaret();
    deps.onChange();
  };

  /** The Enter hold ends: the terminal shows what came (`starting`). */
  const started = () => {
    if (!starting) return;
    clearTimeout(starting.timer);
    starting.end.dispose();
    starting = null;
    changed();
  };

  const mode = (): ViewMode => {
    if (!deps.enabled() || !promptSeen) return 'classic';
    return term.buffer.active.type === 'alternate' ? 'fullscreen' : 'blocks';
  };

  const floorLine = () => (floor && !floor.isDisposed ? floor.line : 0);

  const snap = (from: number, to: number) =>
    overlayLines(
      snapshotLines(term.buffer.active, from, to, deps.options()),
      from,
      to,
      deps.inputBox?.() ?? [],
      term.cols,
      (y) => term.buffer.active.getLine(y)?.isWrapped ?? false,
    );

  const meta = (b: Block) => ({
    command: b.command,
    cwd: b.cwd,
    exit: b.exit,
    startedAt: b.startedAt,
    finishedAt: b.finishedAt,
  });

  const textCard = (
    from: number,
    to: number,
    kind: Card['kind'] = 'text',
    col = 0,
  ): Card | null => {
    const lines = trimEnd(snapshotLines(term.buffer.active, from, to, deps.options(), col));
    // Background output that starts with a line break: not an empty first line.
    const first = lines.findIndex(
      (l) => (l.images?.length ?? 0) > 0 || l.runs.some((r) => r.text.trim()),
    );
    const output = kind === 'background' && first > 0 ? lines.slice(first) : lines;
    if (output.length === 0) return null;
    return {
      key: nextKey++,
      blockId: null,
      kind,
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
      // Enter on an empty line, or a line given up with Ctrl+C, is a card of its prompt alone
      // (as a classic terminal keeps the line). Termwire's prompt has no text there: Enter on
      // it still makes a card.
      if (trimEnd(snap(from, end)).length === 0) {
        if (!entered.has(b.id)) return null;
        return {
          key: nextKey++,
          blockId: b.id,
          kind: 'command',
          ...meta(b),
          prompt: [],
          output: [],
          outputText: '',
        };
      }
      split = from + 1;
      while (split < end && term.buffer.active.getLine(split)?.isWrapped) split++;
    }
    const output = trimEnd(snap(split, end));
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
      entered.delete(b.id);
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
    // A full-screen program shows right away.
    started();
    deps.onMode(m);
    // Turned on, or back from a full-screen program: what is above the prompt is cards.
    if (m === 'blocks') captureNow();
  };

  /** The cards go, with the scrollback (`clear`) or on request. */
  const clear = () => {
    for (const b of deps.tracker.blocks()) carded.add(b.id);
    finishedBlocks.clear();
    closeBackground();
    hold = null;
    deps.onClear();
  };

  /** The live part as it was before background output came (see `holdForBackground`). */
  let hold: StyledLine[] | null = null;
  const release = () => {
    if (!hold) return;
    hold = null;
    changed();
  };

  /**
   * The background card open at the prompt (more output there replaces it), and where its rows
   * start.
   */
  let openBackground: { key: number; start: IMarker; col: number } | null = null;
  /**
   * Where another program paints the screen: the output of the open background card, from where
   * it started to the prompt drawn under it each time (`done`), and the part the prompt was
   * drawn under last (`last`, from row `start` and column `col`), as it shows.
   */
  let segments: {
    done: StyledLine[];
    last: { start: IMarker; col: number; lines: StyledLine[] } | null;
  } = { done: [], last: null };
  /**
   * The output as it was when the shell was asked to draw its prompt under it (see
   * `noteBackground`): each of its rows, and whether the terminal wrapped it from the one before.
   */
  let noted: {
    start: IMarker;
    col: number;
    rows: { line: StyledLine; wrapped: boolean }[];
  } | null = null;
  const dropNoted = () => {
    noted?.start.dispose();
    noted = null;
  };
  const closeBackground = () => {
    openBackground?.start.dispose();
    openBackground = null;
    segments.last?.start.dispose();
    segments = { done: [], last: null };
    dropNoted();
  };

  /**
   * `lines` without blank lines at their start (the rest of the row the output came on after a
   * prompt) and end (the row the cursor went to after it).
   */
  const trimBlank = (lines: StyledLine[]): StyledLine[] => {
    const shown = trimEnd(lines);
    const first = shown.findIndex(
      (l) => (l.images?.length ?? 0) > 0 || l.runs.some((r) => r.text.trim()),
    );
    return first < 0 ? [] : shown.slice(first);
  };

  /** A background card of `lines` (`null` if they show nothing). */
  const backgroundCard = (lines: StyledLine[]): Card | null => {
    const output = trimBlank(lines);
    if (output.length === 0) return null;
    return {
      key: nextKey++,
      blockId: null,
      kind: 'background',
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

  /**
   * Where another program paints the screen: the prompt was drawn at row `top` under output from
   * `from` (see `BlockView.background`). Its rows as they show now; those the prompt is on now
   * as they were when the shell was asked to draw it (`noted`: bash clears the cursor's row
   * first, and draws the prompt there).
   */
  const segmentLines = (from: { line: number; col: number }, top: number): StyledLine[] => {
    const buf = term.buffer.active;
    const o = deps.options();
    const lines = from.line < top ? snapshotLines(buf, from.line, top, o, from.col) : [];
    if (
      !noted ||
      noted.start.isDisposed ||
      noted.start.line !== from.line ||
      noted.col !== from.col
    ) {
      return trimBlank(lines);
    }
    for (const row of noted.rows.slice(Math.max(0, top - from.line))) {
      const last = lines[lines.length - 1];
      // Copies: the rows are placed again while the prompt is being painted.
      if (row.wrapped && last) last.runs = [...last.runs, ...row.line.runs];
      else lines.push({ ...row.line, runs: [...row.line.runs] });
    }
    return trimBlank(lines);
  };

  const onMark = (data: string) => {
    if (data.startsWith('A')) {
      promptSeen = true;
      depthAtMark = promptDepth;
      pendingCapture = true;
      closeBackground();
      release();
    } else if (data.startsWith('B')) {
      inputAt?.dispose();
      inputAt = term.registerMarker(0);
      dropEnded();
    } else if (data.startsWith('D')) {
      dropEnded();
      endedAt = { row: term.registerMarker(0), col: term.buffer.active.cursorX };
    } else if (data.startsWith('C')) {
      dropEnded();
      release();
      // Shown in full once it has run for a moment (see `START_MS`).
      if (startTimer) clearTimeout(startTimer);
      startTimer = setTimeout(() => {
        startTimer = null;
        changed();
      }, START_MS);
      // A command runs: output in the background is a card of its own from now on.
      closeBackground();
    }
    return false;
  };
  // PowerShell's integration marks its prompts with OSC 633, bash's and zsh's with OSC 133.
  disposables.push(term.parser.registerOscHandler(133, onMark));
  disposables.push(term.parser.registerOscHandler(633, onMark));
  disposables.push(
    term.parser.registerCsiHandler({ final: 'J' }, (params) => {
      if (params[0] === 3 && mode() === 'blocks') clear();
      // ConPTY passes the prompt's marks on at once and paints the screen in its next frame:
      // after Clear-Host the marks come first, on rows the clear then empties.
      if (params[0] === 2 && deps.repaints?.()) {
        const b = deps.tracker.blocks().at(-1);
        if (b && !b.output && !b.prompt.isDisposed) clearedAtPrompt = true;
      }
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
    // Halfway through ConPTY painting the screen again after a resize (see `reanchor`).
    if (repainting() && cursorHidden) return;
    if (buf.baseY + buf.cursorY >= floor.line) return;
    floor.dispose();
    floor = term.registerMarker(0);
  };
  /** At the prompt: where it is, relative to the cursor, as the shell drew it (see `shape`). */
  const noteShape = () => {
    const blocks = deps.tracker.blocks();
    const b = blocks[blocks.length - 1];
    const buf = term.buffer.active;
    if (
      buf.type !== 'normal' ||
      !b ||
      b.output ||
      b.prompt.isDisposed ||
      !inputAt ||
      inputAt.isDisposed ||
      inputAt.line < b.prompt.line
    ) {
      shape = null;
      return;
    }
    const row = buf.baseY + buf.cursorY;
    if (row < inputAt.line) {
      shape = null;
      return;
    }
    shape = {
      block: b,
      depth: inputAt.line - b.prompt.line,
      offset: (row - inputAt.line) * term.cols + buf.cursorX,
    };
    promptDepth = shape.depth;
  };
  /**
   * The prompt is marked but its lines are not drawn yet (bash draws them after it reported
   * what the chips show): the live part keeps the height of the last prompt meanwhile.
   */
  const promptUndrawn = (b: Block | undefined) =>
    !!b &&
    !b.output &&
    !b.prompt.isDisposed &&
    promptDepth > 0 &&
    (!inputAt || inputAt.isDisposed || inputAt.line < b.prompt.line);

  /**
   * ConPTY painted the screen again after a resize: the prompt is where the cursor is now
   * (rows of its shape above it), and everything above it is cards as before. Also without
   * block rendering: the prompt's marks and Termwire's chips go where ConPTY painted it.
   */
  const reanchor = () => {
    const buf = term.buffer.active;
    const blocks = deps.tracker.blocks();
    const b = blocks[blocks.length - 1];
    if (!shape || shape.block !== b || b.output || b.prompt.isDisposed) return;
    if (buf.type !== 'normal') return;
    const row = buf.baseY + buf.cursorY;
    const input = row - Math.floor(shape.offset / term.cols);
    const top = input - shape.depth;
    if (top < 0) return;
    const moved = b.prompt.line !== top || !inputAt || inputAt.isDisposed || inputAt.line !== input;
    if (moved) {
      deps.tracker.movePrompt(top, input);
      if (b.prompt.line !== top) return;
      inputAt?.dispose();
      inputAt = term.registerMarker(input - row);
    }
    if (mode() === 'blocks' && (!floor || floor.isDisposed || floor.line !== top)) {
      floor?.dispose();
      floor = term.registerMarker(top - row);
    }
    if (moved) deps.onPromptMoved?.(b, input);
  };

  disposables.push(
    term.parser.registerCsiHandler({ prefix: '?', final: 'l' }, (params) => {
      if (params.includes(25)) {
        cursorHidden = true;
        hides++;
      }
      return false;
    }),
  );
  disposables.push(
    term.parser.registerCsiHandler({ prefix: '?', final: 'h' }, (params) => {
      if (params.includes(25)) cursorHidden = false;
      return false;
    }),
  );
  for (const final of ['H', 'f', 'd']) {
    disposables.push(
      term.parser.registerCsiHandler({ final }, () => {
        placed = true;
        return false;
      }),
    );
  }
  disposables.push(
    term.onResize(() => {
      if (!deps.repaints?.()) return;
      repaintsDue = repainting() ? repaintsDue + 1 : 1;
      repaintUntil = Date.now() + REPAINT_MS;
      // A frame painted before the resize (its rest still to be parsed) is not the screen
      // painted again: that hides the cursor after it.
      hides = 0;
    }),
  );

  disposables.push(
    term.onWriteParsed(() => {
      // Something was drawn after the command's end (the next prompt, or a shell's without its
      // input mark): the caret shows where it is again.
      if (endedAt && !atEnd()) dropEnded();
      followCursor();
      updateMode();
      const buf = term.buffer.active;
      const blocks = deps.tracker.blocks();
      const current = blocks[blocks.length - 1];
      const row = buf.baseY + buf.cursorY;
      // A new prompt: what is above it is cards.
      if (pendingCapture) captureNow();
      // The next prompt is there: the command went to its block.
      if (starting && deps.tracker.blocks().at(-1) !== starting.block) started();
      // The running command wrote its first output: it shows after a moment (see `START_MS`).
      if (
        current?.output &&
        !current.output.isDisposed &&
        current.finishedAt === null &&
        firstOutput?.block !== current &&
        (row > current.output.line || buf.cursorX > 0)
      ) {
        if (firstOutput) clearTimeout(firstOutput.timer);
        firstOutput = { block: current, at: Date.now(), timer: setTimeout(changed, START_MS + 10) };
      }
      // A password prompt the command asks with shows right away.
      if (
        current?.output &&
        current.finishedAt === null &&
        asking !== current &&
        (starting || Date.now() - (current.startedAt ?? 0) < START_MS) &&
        row > current.prompt.line &&
        isPasswordPrompt(buf.getLine(row)?.translateToString(true, 0, buf.cursorX) ?? '')
      ) {
        asking = current;
        started();
      }
      // Not halfway through ConPTY painting the screen (it hides the cursor meanwhile).
      if (!cursorHidden) {
        if (clearedAtPrompt) {
          clearedAtPrompt = false;
          // The line typed on is the cursor's, the rows of the prompt's shape above it.
          if (current && !current.output && !starting) {
            shape = { block: current, depth: depthAtMark, offset: buf.cursorX };
            reanchor();
          }
        }
        if (repainting() && placed && hides > 0) {
          // Not the line break after Enter (ConPTY passes it on as a frame of its own, the
          // cursor put on the next line): the prompt has not moved.
          if (!starting) reanchor();
          // Each painting hides the cursor while it lasts.
          repaintsDue = Math.max(0, repaintsDue - hides);
        }
        // While the screen is yet to be painted again after a resize, the prompt's shape is
        // kept: the terminal's reflow moved its rows, not ConPTY (an empty write the app waits
        // on can come before the painting). Unless it is of a prompt before this one.
        if (!starting && (!repainting() || shape?.block !== current)) noteShape();
        placed = false;
        hides = 0;
      }
      changed();
    }),
  );
  disposables.push(term.buffer.onBufferChange(() => updateMode()));
  // xterm reports every line scrolled while it parses output: the view follows once a frame.
  let scrollFrame = 0;
  disposables.push(
    term.onScroll(() => {
      scrollFrame ||= requestAnimationFrame(() => {
        scrollFrame = 0;
        changed();
      });
    }),
  );
  disposables.push({ dispose: () => cancelAnimationFrame(scrollFrame) });

  const view: BlockView = {
    mode,
    window: () => {
      const buf = term.buffer.active;
      if (buf.type !== 'normal') return { skip: 0, rows: term.rows };
      // Halfway through ConPTY painting the screen again: as it was.
      if (lastWindow && repainting() && cursorHidden) return lastWindow;
      let skip = Math.min(term.rows - 1, Math.max(0, floorLine() - buf.viewportY));
      // At the prompt, blank rows above it are not shown either (a screen ConPTY cleared above
      // a prompt it drew lower): the live part is the prompt and the command.
      const shown = deps.tracker.blocks().at(-1);
      if (shown && !shown.output && !shown.prompt.isDisposed) {
        const blank = (y: number) => !(buf.getLine(y)?.translateToString(true).trim() ?? '');
        while (
          skip < term.rows - 1 &&
          buf.viewportY + skip < shown.prompt.line &&
          buf.viewportY + skip < buf.baseY + buf.cursorY &&
          blank(buf.viewportY + skip)
        ) {
          skip++;
        }
      }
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
      // At the prompt: down to the command's last line, also empty lines under the cursor.
      const end = shown && !shown.output ? (deps.inputEnd?.() ?? null) : null;
      if (end !== null) last = Math.max(last, end - buf.viewportY);
      last = Math.min(term.rows - 1, last);
      // The input box past the terminal's last row.
      const boxEnd = shown && !shown.output ? (deps.boxEnd?.() ?? null) : null;
      if (boxEnd !== null) last = Math.max(last, boxEnd - buf.viewportY);
      const blocks = deps.tracker.blocks();
      const b = blocks[blocks.length - 1];
      // A running command: not the empty line its next output goes to, with only the cursor
      // on it (the live part would grow by a row, the lines above moving up, for nothing).
      const cursorRow = buf.baseY + buf.cursorY - buf.viewportY;
      if (
        b?.output &&
        !b.output.isDisposed &&
        b.finishedAt === null &&
        buf.cursorX === 0 &&
        last === cursorRow &&
        last > skip &&
        !buf
          .getLine(buf.viewportY + last)
          ?.translateToString(true)
          .trim()
      ) {
        last -= 1;
      }
      if (
        b?.output &&
        !b.output.isDisposed &&
        b.finishedAt === null &&
        b !== asking &&
        ((b.startedAt !== null && Date.now() - b.startedAt < START_MS) ||
          (firstOutput?.block === b && Date.now() - firstOutput.at < START_MS))
      ) {
        last = Math.min(last, Math.max(skip, b.output.line - 1 - buf.viewportY));
      }
      // Just after Enter: the prompt as it was, not what came under it (see `starting`).
      if (starting && !starting.end.isDisposed) {
        last = Math.min(last, Math.max(skip, starting.end.line - buf.viewportY));
      }
      // The prompt's lines not drawn yet: as tall as they will be (rows the terminal may not
      // have yet, the prompt on its last row), not a row for a moment.
      const undrawn =
        shown && promptUndrawn(shown)
          ? shown.prompt.line + promptDepth - buf.viewportY - skip + 1
          : 0;
      lastWindow = { skip, rows: Math.max(1, last - skip + 1, undrawn) };
      return lastWindow;
    },
    firstLiveRow: floorLine,
    held: () => {
      if (hold) return hold;
      // Just after Enter, with the prompt scrolled out of the terminal's view by what came.
      const buf = term.buffer.active;
      if (starting && buf.type === 'normal' && floorLine() < buf.viewportY) return starting.lines;
      return null;
    },
    caretHidden: () => caretOff,
    runningOutOfView: () => {
      const buf = term.buffer.active;
      if (buf.type !== 'normal') return null;
      const blocks = deps.tracker.blocks();
      const b = blocks[blocks.length - 1];
      if (!b?.output || b.finishedAt !== null || b.prompt.isDisposed) return null;
      // Just after Enter, the prompt shows as it was (see `starting`).
      if (starting) return null;
      return b.prompt.line < buf.viewportY ? b : null;
    },
    starting: () => starting?.block ?? null,
    background: (at) => {
      release();
      const buf = term.buffer.active;
      const current = deps.tracker.blocks().at(-1);
      if (buf.type !== 'normal' || mode() !== 'blocks') return;
      if (!current || current.output || current.prompt.isDisposed) return;
      const top = current.prompt.line;
      if (at) {
        paintedBackground(at, top);
        return;
      }
      const open = openBackground && !openBackground.start.isDisposed ? openBackground : null;
      const from = open ? open.start.line : floorLine();
      if (top <= from) return;
      const col = open ? open.col : 0;
      const card = textCard(from, top, 'background', col);
      const cursor = buf.baseY + buf.cursorY;
      if (!open) {
        closeBackground();
        openBackground = { key: 0, start: term.registerMarker(from - cursor), col };
      }
      floor?.dispose();
      floor = term.registerMarker(top - cursor);
      pendingCapture = false;
      if (card && openBackground) {
        // The card it was before, with what came since.
        if (openBackground.key) card.key = openBackground.key;
        else openBackground.key = card.key;
        deps.onCards([card]);
      }
      changed();
    },
    noteBackground: (from) => {
      const buf = term.buffer.active;
      dropNoted();
      if (buf.type !== 'normal' || mode() !== 'blocks') return;
      const cursor = buf.baseY + buf.cursorY;
      if (from.line > cursor) return;
      const o = deps.options();
      const rows: { line: StyledLine; wrapped: boolean }[] = [];
      for (let y = from.line; y <= cursor; y++) {
        rows.push({
          line: snapshotLines(buf, y, y + 1, o, y === from.line ? from.col : 0)[0] ?? { runs: [] },
          wrapped: y > from.line && (buf.getLine(y)?.isWrapped ?? false),
        });
      }
      noted = { start: term.registerMarker(from.line - cursor), col: from.col, rows };
    },
    promptOf: (b) => {
      if (b.prompt.isDisposed) return [];
      const end = b.output && !b.output.isDisposed ? b.output.line : b.prompt.line + 1;
      return trimEnd(snap(b.prompt.line, end));
    },
    promptRows: (from, to) => {
      const buf = term.buffer.active;
      if (cursorHidden || buf.type !== 'normal' || from > to.line || to.line >= buf.length) {
        return null;
      }
      const o = deps.options();
      const out: StyledLine[] = [];
      for (let y = from; y <= to.line; y++) {
        // A row each: a prompt wider than the terminal stays on the rows it takes.
        const end = y === to.line ? to.col : undefined;
        out.push(snapshotLines(buf, y, y + 1, o, 0, end)[0] ?? { runs: [] });
      }
      return out;
    },
    entered: () => {
      const at = deps.tracker.blocks().at(-1);
      if (at && !at.output) entered.add(at.id);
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
    holdForBackground: () => {
      const buf = term.buffer.active;
      if (hold || buf.type !== 'normal' || mode() !== 'blocks') return;
      const cursor = buf.baseY + buf.cursorY;
      hold = trimEnd(snap(Math.min(floorLine(), cursor), cursor + 1));
      changed();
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
      if (startTimer) clearTimeout(startTimer);
      if (firstOutput) clearTimeout(firstOutput.timer);
      if (starting) clearTimeout(starting.timer);
      closeBackground();
      inputAt?.dispose();
      dropEnded();
      floor?.dispose();
      for (const d of disposables) d.dispose();
    },
  };

  /**
   * Where another program paints the screen: the prompt is at row `top` now, under output from
   * `at.from` (see `BlockView.background`).
   */
  function paintedBackground(
    at: { from: { line: number; col: number }; input: number },
    top: number,
  ) {
    const buf = term.buffer.active;
    const cursor = buf.baseY + buf.cursorY;
    const lines = segmentLines(at.from, top);
    const last = segments.last;
    // The same output, the prompt painted elsewhere since: what came of it is replaced.
    const same =
      last &&
      !last.start.isDisposed &&
      last.start.line === at.from.line &&
      last.col === at.from.col;
    if (last && !same) {
      segments.done.push(...last.lines);
      last.start.dispose();
    }
    if (same) last.lines = lines;
    else {
      segments.last = {
        start: term.registerMarker(at.from.line - cursor),
        col: at.from.col,
        lines,
      };
    }
    // The rows above the prompt are hidden: the prompts the output came after as well.
    if (top > floorLine()) {
      floor?.dispose();
      floor = term.registerMarker(top - cursor);
    }
    inputAt?.dispose();
    inputAt = term.registerMarker(at.input - cursor);
    pendingCapture = false;
    const card = backgroundCard([...segments.done, ...(segments.last?.lines ?? [])]);
    if (card) {
      if (openBackground && !openBackground.start.isDisposed && openBackground.key) {
        card.key = openBackground.key;
      } else {
        openBackground?.start.dispose();
        openBackground = {
          key: card.key,
          start: term.registerMarker(at.from.line - cursor),
          col: at.from.col,
        };
      }
      deps.onCards([card]);
    }
    changed();
  }

  /** Whether the caret is not to be drawn now (see `BlockView.caretHidden`). */
  function hideCaret(): boolean {
    const buf = term.buffer.active;
    if (buf.type !== 'normal' || mode() !== 'blocks') return false;
    // Just after Enter: the prompt stays as it was, without the caret going down a row in it.
    if (starting || hold) return true;
    // Not on the chips' row before the prompt's lines are drawn.
    if (promptUndrawn(deps.tracker.blocks().at(-1))) return true;
    // Not at the start of the row the next prompt goes to before it is drawn there.
    if (atEnd()) return true;
    const { skip, rows } = view.window();
    const row = buf.baseY + buf.cursorY - buf.viewportY;
    return row < skip || row >= skip + rows;
  }

  // Enter at the prompt: the live part stays as it is for a moment (see `starting`).
  disposables.push(
    onTyped(term, (data) => {
      // Not Alt+Enter (a new line in the command) or a key sequence with a CR in it.
      if (!data.endsWith('\r') || data.includes('\x1b')) return;
      const at = deps.tracker.blocks().at(-1);
      if (at && !at.output) entered.add(at.id);
      if (starting) return;
      const buf = term.buffer.active;
      if (buf.type !== 'normal' || mode() !== 'blocks') return;
      const blocks = deps.tracker.blocks();
      const current = blocks[blocks.length - 1];
      if (!current || current.output || current.prompt.isDisposed) return;
      const { skip, rows } = view.window();
      const from = buf.viewportY + skip;
      const end = from + rows - 1;
      const cursor = buf.baseY + buf.cursorY;
      starting = {
        block: current,
        // Not past the terminal's last row (the input box may reach below it).
        end: term.registerMarker(Math.min(end, buf.baseY + term.rows - 1) - cursor),
        lines: trimEnd(snap(Math.max(floorLine(), from), end + 1)),
        timer: setTimeout(started, ENTER_HOLD_MS),
      };
      refreshCaret();
    }),
  );

  return view;
}
