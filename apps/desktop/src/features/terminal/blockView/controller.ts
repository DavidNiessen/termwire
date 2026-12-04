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
 * Background blocks: output that arrives at the prompt while nothing runs and
 * nothing was typed, most likely from a process left running in the background, becomes a
 * card of its own between the commands. Once it is quiet, the shell is asked to draw its
 * prompt again under it (a key the integration scripts bind, see `REDRAW_KEY`), and the
 * prompt's block starts there; a shell that draws its prompt again by itself (zsh and fish
 * after a job finished) needs no asking. Meanwhile the prompt shows as it was before the output
 * ([`BlockView.held`]), so the output never runs through the line being typed.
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
  /** When a key was last sent to the shell (ms), so output answering it is not background. */
  typedAt?: () => number;
  /**
   * The last row (absolute) of the command being typed, empty lines under the cursor
   * included (they show though only the cursor went there).
   */
  inputEnd?: () => number | null;
  /** Sends a key (`REDRAW_KEY`, `PROMPT_REDRAW_KEY`) to the shell; `false` when it cannot. */
  redraw?: (key: string) => boolean;
  /** The PTY paints the whole screen again after a resize (Windows' ConPTY). */
  repaints?: () => boolean;
  /**
   * The prompt being typed at was put where the PTY painted it (`input`: the row of the line
   * typed on), after the screen was painted again.
   */
  onPromptMoved?: (b: Block, input: number) => void;
}

/**
 * Whether what was typed may make the shell draw under the line typed on (a list of
 * completions after Tab, a search, a menu moved with the arrows), so that output coming right
 * after it answers it. Text typed and Backspace only change the line: output with line breaks
 * meanwhile is a background process's.
 */
export function mayDrawBelow(data: string): boolean {
  if (data === '\x7f' || data === '\b') return false;
  // eslint-disable-next-line no-control-regex
  return /[\x00-\x1f]/.test(data);
}

/**
 * Enter is answered at once (the command's start mark, or the next prompt): output only a
 * moment after it is not its answer. How long it counts, in ms (see `answeredAt`).
 */
const ENTER_MS = 300;

/**
 * When to take `data` as sent for `BlockViewDeps.typedAt`, so that output for the next
 * `TYPED_MS` is its answer: `null` for text typed (see `mayDrawBelow`), and for Enter a time
 * that leaves it only `ENTER_MS` (a dev server started with `&` writes soon after).
 */
export function answeredAt(data: string, now: number): number | null {
  if (!mayDrawBelow(data)) return null;
  return data === '\r' ? now - (TYPED_MS - ENTER_MS) : now;
}

/** The key the integration scripts bind to drawing the prompt again (an unused function key). */
export const REDRAW_KEY = '\x1b[2425~';
/**
 * The key PowerShell's script binds to drawing its prompt again (`full`): Ctrl+Alt+Shift+F12.
 * ConPTY turns only the keys it knows (F1 to F12) into keys for the console; others it drops.
 */
export const PROMPT_REDRAW_KEY = '\x1b[24;8~';
/** Output after a key that was sent this recently answers it (a completion list). */
const TYPED_MS = 1000;
/** Background output is taken as a block once quiet for this long. */
const QUIET_MS = 150;
/** The prompt is held at most this long for the shell to draw it again. */
const HOLD_MS = 1500;
/**
 * Output that came before the prompt was drawn waits this long at most for the shell to draw
 * it (the integration scripts work out what the chips show first: git can take a while).
 */
export const UNDRAWN_MS = 5000;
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

/**
 * How the shell draws its prompt again on `REDRAW_KEY` (`OSC 633;P;Redraw=…`): `line` redraws
 * only the line typed on (bash), `prompt` all of the prompt, from that many rows up (zsh, fish),
 * `full` all of it with its marks, on a line of its own under the output (PowerShell, whose
 * console keeps the cursor itself: the terminal is not to move it).
 */
type RedrawKind = 'line' | 'prompt' | 'full';

/** Output arriving at the prompt, not answering anything typed. */
interface Background {
  /** Where it started: the row and column of the cursor before it. */
  start: IMarker;
  col: number;
  /** Rows of the prompt above the line typed on. */
  depth: number;
  /** The shell drew its prompt again meanwhile: its prompt (OSC 133;A) or input (B) mark. */
  prompt: IMarker | null;
  input: IMarker | null;
  timer: ReturnType<typeof setTimeout> | null;
  /** When the shell was asked to draw its prompt again (`full`: it is waited for). */
  askedAt: number | null;
  /**
   * Where the output ended (the cursor's row and column after it): keys typed meanwhile are
   * echoed after it, and the shell draws them again with its prompt.
   */
  end: IMarker | null;
  endCol: number;
  /**
   * It came before the prompt's input mark (see `startsBackground`), and when: the shell draws
   * its prompt under it by itself.
   */
  undrawn: number | null;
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
  /**
   * The prompt as it was before background output came through it, shown instead of the
   * terminal until the shell has drawn it again under the output (`null` otherwise).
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
  /** Output at the prompt is settling into a block (see `onCards`). */
  settling: () => boolean;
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
  let redrawKind: RedrawKind | null = null;
  /** Where input starts at the current prompt (OSC 133;B). */
  let inputAt: IMarker | null = null;
  /** At the prompt, where the cursor was after the last write (its row, and column). */
  let lastCursor: IMarker | null = null;
  let lastCol = 0;
  /** Rows of the prompt above the line typed on, after the last write. */
  let lastDepth = 0;
  /**
   * Line feeds, whether a command ran or finished (C, D), and the last prompt (A) and input
   * (B) marks, in the write being parsed.
   */
  let feeds = 0;
  let commandMarked = false;
  let writePrompt: IMarker | null = null;
  let writeInput: IMarker | null = null;
  /** The write being parsed drew the input mark of a prompt asked for (see `redrawUntil`). */
  let redrawnInWrite = false;
  /** The block whose input mark was drawn by the end of the last write (its prompt is there). */
  let drawnFor: Block | null = null;
  /** When the last prompt mark (A) came, and when a key was last sent. */
  let promptMarkAt = 0;
  let keyAt = 0;
  /** A key was sent since the last write (what comes next may be its echo). */
  let keyed = false;
  let background: Background | null = null;
  /** The prompt shown while background output settles (see `held`). */
  let hold: { lines: StyledLine[]; timer: ReturnType<typeof setTimeout> | null } | null = null;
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
  /** The shell was asked to draw its prompt again: the hold ends when it did. */
  let awaitingRedraw = false;
  /**
   * Until when what the shell writes answers the key asking it to draw its prompt again
   * (`REDRAW_KEY`), not output of a background process: until it drew its input mark (the
   * prompt is there), at most `HOLD_MS`. Not longer: a background process writing again a
   * moment later is a block of its own, not part of the prompt.
   */
  let redrawUntil = 0;
  let releaseAfterWrite = false;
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
  let depthKnown = false;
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
  let hides = 0;
  /**
   * The cursor was put at an absolute position since the last write that ended with it shown
   * (as painting the screen again does; output and typing move it relative to where it is).
   */
  let placed = false;
  /** What was shown before ConPTY started painting the screen again (kept meanwhile). */
  let lastWindow: LiveWindow | null = null;
  const repainting = () => repaintsDue > 0 && Date.now() < repaintUntil;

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

  const release = () => {
    if (!hold) return;
    if (hold.timer) clearTimeout(hold.timer);
    hold = null;
    awaitingRedraw = false;
    changed();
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
    snapshotLines(term.buffer.active, from, to, deps.options());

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
    deps.onClear();
  };

  const dropBackground = (keepHold = false) => {
    const b = background;
    if (!keepHold) release();
    if (!b) return;
    background = null;
    if (b.timer) clearTimeout(b.timer);
    b.start.dispose();
    b.prompt?.dispose();
    b.input?.dispose();
    b.end?.dispose();
  };

  /** Background output is quiet: it becomes a card, and the prompt starts under it. */
  const settleBackground = () => {
    const b = background;
    if (!b) return;
    b.timer = null;
    const buf = term.buffer.active;
    const blocks = deps.tracker.blocks();
    const current = blocks[blocks.length - 1];
    if (
      buf.type !== 'normal' ||
      mode() !== 'blocks' ||
      b.start.isDisposed ||
      !current ||
      current.output ||
      current.prompt.isDisposed
    ) {
      dropBackground();
      return;
    }
    const cursor = () => term.buffer.active.baseY + term.buffer.active.cursorY;
    /** The prompt starts at `top` now: what came before it is the background block. */
    const settle = (top: number, redrawn: boolean) => {
      const from = b.start.line;
      const col = b.col;
      // Not the keys typed after it (the shell draws them again with its prompt).
      const end =
        b.end && !b.end.isDisposed ? Math.min(top, b.end.line + (b.endCol > 0 ? 1 : 0)) : top;
      dropBackground(!redrawn);
      const card = end > from ? textCard(from, end, 'background', col) : null;
      deps.tracker.movePrompt(top);
      floor?.dispose();
      floor = term.registerMarker(top - cursor());
      pendingCapture = false;
      if (card) deps.onCards([card]);
      changed();
    };
    // The shell drew its prompt again by itself.
    if (b.prompt && !b.prompt.isDisposed) {
      settle(b.prompt.line, true);
      return;
    }
    if (b.input && !b.input.isDisposed) {
      settle(Math.max(b.start.line, b.input.line - b.depth), true);
      return;
    }
    // The prompt is still to come (the shell reads no keys meanwhile): it is waited for.
    if (b.undrawn !== null) {
      if (Date.now() - b.undrawn >= UNDRAWN_MS) dropBackground();
      else b.timer = setTimeout(settleBackground, QUIET_MS);
      return;
    }
    // The shell draws all of its prompt where it likes: it is waited for (see `onWriteParsed`).
    if (redrawKind === 'full') {
      if (b.askedAt === null) {
        if (!deps.redraw?.(PROMPT_REDRAW_KEY)) {
          dropBackground();
          return;
        }
        b.askedAt = Date.now();
        awaitingRedraw = true;
        if (hold) {
          if (hold.timer) clearTimeout(hold.timer);
          hold.timer = setTimeout(release, HOLD_MS);
        }
      } else if (Date.now() - b.askedAt >= HOLD_MS) {
        // It did not: the output stays where it is.
        dropBackground();
        return;
      }
      b.timer = setTimeout(settleBackground, b.askedAt + HOLD_MS - Date.now());
      return;
    }
    // Room for the prompt under the output, on a line of its own: a shell that draws all of
    // its prompt goes up to its first row from the line typed on.
    const depth = redrawKind === 'prompt' ? b.depth : 0;
    const room = (buf.cursorX > 0 ? '\r\n' : '') + '\n'.repeat(depth);
    const made = () => {
      if (background === b) settle(cursor() - depth, false);
    };
    // The room goes first (the answer is written after it, the mock's at once), then the shell
    // is asked right away: a key typed next (Enter) goes after it.
    if (room) term.write(room, made);
    if (!deps.redraw?.(REDRAW_KEY)) {
      dropBackground();
      return;
    }
    awaitingRedraw = true;
    redrawUntil = Date.now() + HOLD_MS;
    if (hold) {
      if (hold.timer) clearTimeout(hold.timer);
      hold.timer = setTimeout(release, HOLD_MS);
    }
    if (!room) made();
  };

  /** Whether the write just parsed is output at the prompt that nothing typed asked for. */
  const startsBackground = (): 'drawn' | 'undrawn' | null => {
    if (!redrawKind || !deps.redraw || feeds === 0 || commandMarked) return null;
    // The shell drawing its prompt again, as asked.
    if (Date.now() < redrawUntil) return null;
    if (!lastCursor || lastCursor.isDisposed) return null;
    if (term.buffer.active.type !== 'normal' || mode() !== 'blocks') return null;
    const blocks = deps.tracker.blocks();
    const current = blocks[blocks.length - 1];
    if (!current || current.output || current.prompt.isDisposed) return null;
    // The prompt was drawn before this write (its input mark): not the rest of it drawn now,
    // after what its chips show was worked out.
    if (drawnFor === current) {
      // Not an answer to a key that a new prompt answered since (`pnpm dev &`, Enter: the
      // job writes at the prompt drawn after it, soon).
      const typed = deps.typedAt?.() ?? 0;
      const answered = promptMarkAt > keyAt && promptMarkAt > typed;
      return !answered && Date.now() - typed < TYPED_MS ? null : 'drawn';
    }
    // Between the prompt's mark and its input mark (the scripts work out what the chips show
    // in between, git can take a while): output of a process in the background, unless keys
    // were typed since the mark (echoed meanwhile). PowerShell's prompt comes through ConPTY,
    // which passes its lines on as it likes.
    if (redrawKind === 'full' || writePrompt || keyAt > promptMarkAt) return null;
    if (!writeInput) return 'undrawn';
    // The prompt is drawn in this write too: output came before it if there is text above it
    // (where the prompt starts if it is as tall as the last one; Termwire's has empty rows).
    if (!depthKnown || writeInput.isDisposed) return null;
    const buf = term.buffer.active;
    for (let y = lastCursor.line; y < writeInput.line - promptDepth; y++) {
      const from = y === lastCursor.line ? lastCol : 0;
      if (buf.getLine(y)?.translateToString(true, from).trim()) return 'undrawn';
    }
    return null;
  };

  /** The shell drew its prompt again under background output: its marks in this write. */
  const takeRedrawn = (b: Background) => {
    const start = b.start.line;
    if (writePrompt && writePrompt.line > start) {
      b.prompt?.dispose();
      b.prompt = writePrompt;
      writePrompt = null;
    }
    if (writeInput && writeInput.line > start) {
      b.input?.dispose();
      b.input = writeInput;
      writeInput = null;
    }
  };

  const onMark = (data: string) => {
    if (data.startsWith('A')) {
      promptSeen = true;
      promptMarkAt = Date.now();
      pendingCapture = true;
      writePrompt?.dispose();
      writePrompt = term.registerMarker(0);
    } else if (data.startsWith('B')) {
      if (awaitingRedraw) releaseAfterWrite = true;
      if (redrawUntil) redrawnInWrite = true;
      inputAt?.dispose();
      inputAt = term.registerMarker(0);
      writeInput?.dispose();
      writeInput = term.registerMarker(0);
    } else if (data.startsWith('C') || data.startsWith('D')) {
      // Shown in full once it has run for a moment (see `START_MS`).
      if (data.startsWith('C')) {
        if (startTimer) clearTimeout(startTimer);
        startTimer = setTimeout(() => {
          startTimer = null;
          changed();
        }, START_MS);
      }
      // A command started: what came at the prompt stays with it. Unless the shell drew its
      // prompt again under it first, as asked on Enter, in this same write (see `onData`).
      commandMarked = true;
      if (data.startsWith('C') && background && background.askedAt !== null) {
        takeRedrawn(background);
        if (background.input) {
          if (background.timer) clearTimeout(background.timer);
          settleBackground();
        }
      }
      if (data.startsWith('C')) dropBackground();
    } else if (data.startsWith('P;Redraw=')) {
      const kind = data.slice('P;Redraw='.length);
      redrawKind = kind === 'line' || kind === 'prompt' || kind === 'full' ? kind : null;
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
    depthKnown = true;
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
   * (rows of its shape above it), and everything above it is cards as before.
   */
  const reanchor = () => {
    const buf = term.buffer.active;
    const blocks = deps.tracker.blocks();
    const b = blocks[blocks.length - 1];
    if (!shape || shape.block !== b || b.output || b.prompt.isDisposed) return;
    if (buf.type !== 'normal' || mode() !== 'blocks' || background || hold) return;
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
    if (!floor || floor.isDisposed || floor.line !== top) {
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
    }),
  );

  disposables.push(
    term.onWriteParsed(() => {
      followCursor();
      updateMode();
      const buf = term.buffer.active;
      const blocks = deps.tracker.blocks();
      const current = blocks[blocks.length - 1];
      const starts = background || !lastCursor ? null : startsBackground();
      if (background) {
        // Keys typed meanwhile, echoed after the output, are not more of it: they do not keep
        // it from settling (Enter would run the line with the output in it).
        if (feeds > 0 || !keyed) {
          if (background.timer) clearTimeout(background.timer);
          background.timer = setTimeout(settleBackground, QUIET_MS);
          background.end?.dispose();
          background.end = term.registerMarker(0);
          background.endCol = buf.cursorX;
        }
      } else if (lastCursor && starts) {
        background = {
          start: lastCursor,
          col: lastCol,
          depth: lastDepth,
          prompt: null,
          input: null,
          timer: setTimeout(settleBackground, QUIET_MS),
          askedAt: null,
          end: term.registerMarker(0),
          endCol: buf.cursorX,
          undrawn: starts === 'undrawn' ? Date.now() : null,
        };
        // The prompt as it was: its rows up to where the output began.
        if (current) {
          const lines = trimEnd(
            snapshotLines(
              buf,
              current.prompt.line,
              lastCursor.line + 1,
              deps.options(),
              0,
              lastCol,
            ),
          );
          hold = { lines, timer: null };
        }
        lastCursor = null;
      }
      // The shell drew its prompt again after background output (zsh and fish do when a job
      // finished), in this write or a later one.
      if (background) {
        takeRedrawn(background);
        // Drawn as asked (`full`), or for the first time under output that came before it: the
        // output is a block now, before the prompt shows under it.
        if ((background.askedAt !== null || background.undrawn !== null) && background.input) {
          if (background.timer) clearTimeout(background.timer);
          settleBackground();
        }
      }
      writePrompt?.dispose();
      writePrompt = null;
      writeInput?.dispose();
      writeInput = null;
      // Where background output would start: kept at the prompt only.
      const row = buf.baseY + buf.cursorY;
      if (current && !current.output && redrawKind) {
        if (!lastCursor || lastCursor.isDisposed || lastCursor.line !== row) {
          lastCursor?.dispose();
          lastCursor = term.registerMarker(0);
        }
        lastCol = buf.cursorX;
        // Not drawn yet: as tall as the last prompt (its input mark is still the one before).
        lastDepth =
          inputAt && !inputAt.isDisposed && inputAt.line >= current.prompt.line
            ? inputAt.line - current.prompt.line
            : promptDepth;
      } else {
        lastCursor?.dispose();
        lastCursor = null;
      }
      drawnFor =
        current && inputAt && !inputAt.isDisposed && inputAt.line >= current.prompt.line
          ? current
          : null;
      feeds = 0;
      commandMarked = false;
      keyed = false;
      if (redrawnInWrite) {
        redrawnInWrite = false;
        redrawUntil = 0;
      }
      if (releaseAfterWrite) {
        releaseAfterWrite = false;
        release();
      }
      // The prompt is drawn again under background output: it is captured once settled.
      if (pendingCapture && !background) captureNow();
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
        if (repainting() && placed) {
          // Not the line break after Enter (ConPTY passes it on as a frame of its own, the
          // cursor put on the next line): the prompt has not moved.
          if (!starting) reanchor();
          // Each painting hides the cursor while it lasts.
          repaintsDue = Math.max(0, repaintsDue - Math.max(1, hides));
        }
        if (!starting) noteShape();
        placed = false;
        hides = 0;
      }
      changed();
    }),
  );
  disposables.push(term.buffer.onBufferChange(() => updateMode()));
  disposables.push(
    term.onLineFeed(() => {
      feeds++;
    }),
  );
  disposables.push(term.onScroll(() => changed()));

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
      if (hold) return hold.lines;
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
    settling: () => background !== null,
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
      if (startTimer) clearTimeout(startTimer);
      if (firstOutput) clearTimeout(firstOutput.timer);
      if (starting) clearTimeout(starting.timer);
      dropBackground();
      inputAt?.dispose();
      lastCursor?.dispose();
      floor?.dispose();
      for (const d of disposables) d.dispose();
    },
  };

  /** Whether the caret is not to be drawn now (see `BlockView.caretHidden`). */
  function hideCaret(): boolean {
    const buf = term.buffer.active;
    if (buf.type !== 'normal' || mode() !== 'blocks') return false;
    // Just after Enter: the prompt stays as it was, without the caret going down a row in it.
    if (starting || hold) return true;
    // Not on the chips' row before the prompt's lines are drawn.
    if (promptUndrawn(deps.tracker.blocks().at(-1))) return true;
    const { skip, rows } = view.window();
    const row = buf.baseY + buf.cursorY - buf.viewportY;
    return row < skip || row >= skip + rows;
  }

  // Enter at the prompt: the live part stays as it is for a moment (see `starting`).
  disposables.push(
    term.onData((data) => {
      keyAt = Date.now();
      keyed = true;
      // Not Alt+Enter (a new line in the command) or a key sequence with a CR in it.
      if (!data.endsWith('\r') || data.includes('\x1b')) return;
      const at = deps.tracker.blocks().at(-1);
      if (at && !at.output) entered.add(at.id);
      // Enter while background output settles: the shell is asked to draw its line again under
      // the output first, so the output is a block of its own and not in the command's. (This
      // runs before the view sends the key: it listens from before.)
      const b = background;
      if (b?.timer && b.undrawn === null && b.askedAt === null && !b.prompt && !b.input) {
        clearTimeout(b.timer);
        settleBackground();
      }
      if (starting || hold || background) return;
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
        end: term.registerMarker(end - cursor),
        lines: trimEnd(snap(Math.max(floorLine(), from), end + 1)),
        timer: setTimeout(started, ENTER_HOLD_MS),
      };
      refreshCaret();
    }),
  );

  return view;
}
