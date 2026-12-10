// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The command at a bash, zsh, fish or PowerShell prompt is edited by Termwire, not by the shell:
 * what is typed goes into a [`LineEditor`] and is shown by the app (`view`, drawn by
 * `inputBox.ts` over the terminal, where the shell's cursor waits), never written into the
 * terminal's grid. The shell gets the command only when it runs (Enter): the key that empties
 * its line, the command (a bracketed paste, or data keys), then the key that runs it, with the
 * keys its integration binds and reports (`OSC 633;P;Keys=`, see `integrationKeys.ts`).
 *
 * As the shell sees no keys while a command is edited, whatever it writes meanwhile is not
 * the line being typed: it draws its prompt again (each drawing marked `OSC 133;P;k=i` …
 * `OSC 133;B` by the integration scripts), and anything else that shows is output of a process
 * in the background (`cmd &`, a job's "done" report). That output goes where the prompt was,
 * and the prompt is drawn again under it, as the shell drew it: rows above the prompt are a
 * background block, by what the shell wrote and not by when it wrote it. Where another program
 * paints the screen between the shell and the app (`repaints`: ConPTY on Windows, Mosh), the
 * app writes nothing of its own into the terminal: output shows where that program put it. Where
 * the shell binds the key that draws its prompt again (`Editor=<nonce>;redraw`), output that
 * shows after the command's start (nothing else can: the shell sees no keys) has the shell draw
 * the prompt again under it, and the rows from there to the prompt are a background block (see
 * `lookForBackground`).
 *
 * Each prompt the shell draws after reporting `OSC 633;P;Editor=<nonce>` is edited this way
 * (the scripts do with `TERMWIRE_EDITOR=1`, set when commands show as blocks). The nonce is the
 * session's: output of a program cannot pass itself off as a prompt and take the keys meant
 * for the program (a password). Keys typed while
 * a command runs go to it as before; what is left of them in the shell's line when the next
 * prompt shows is taken into the editor (the take key, answered with `OSC 633;P;Line=`).
 *
 * Shell output is written to the terminal in order, through `write`; what depends on where
 * the cursor ended up waits until the terminal has parsed what came before it.
 */
import type { IDisposable, IMarker, Terminal } from '@xterm/xterm';

import { programHidesCaret } from './blockView/caret';
import { commandParts, parseKeys, PUT_PART, type IntegrationKeys } from './integrationKeys';
import { LineEditor, sanitize } from './lineEditor';
import { unescape633 } from './shellDialect';

/**
 * What the terminal answers a program with (where the cursor is, what it is), not keys: it goes
 * to the shell even while its line is edited here (PowerShell asks where the cursor is each
 * time it shows its line).
 */
const REPORT =
  // eslint-disable-next-line no-control-regex
  /^(?:\x1b\[[IO]|\x1b\[\d+;\d+R|\x1b\[[?>]?[\d;]*c|\x1b\[\d*n|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1bP[^\x1b]*\x1b\\)+$/;

/**
 * How long the shell's line is waited for after the take key before the command is edited
 * without it (it is still taken when it comes later).
 */
const TAKE_MS = 5000;

/**
 * How long the shell's acknowledgement of a part of a command is waited for (see
 * `commandParts`): without it, the command is given back to edit, and nothing is run.
 */
const PART_MS = 5000;

/**
 * Where the shell is:
 * - `idle`: no prompt (a command runs, or nothing was marked yet);
 * - `prompt`: drawing a prompt (OSC 133;A seen, its input mark not yet);
 * - `taking`: at a prompt, waiting for what was typed ahead into the shell's line;
 * - `editing`: at a prompt, the command edited here;
 * - `submitted`: the command was sent, its start mark (OSC 133;C) not seen yet.
 */
export type EditorState = 'idle' | 'prompt' | 'taking' | 'editing' | 'submitted';

export interface PromptEditorDeps {
  /** Sends to the shell. */
  send: (data: string) => void;
  /** The session's integration nonce (reported lines carry it). */
  nonce: () => string | null;
  /** Commands run before, oldest first (↑ steps through them). */
  history?: () => readonly string[];
  /** Whether this session may have its line edited here (commands show as blocks). */
  allowed: () => boolean;
  /**
   * Another program paints the screen between the shell and the app (ConPTY, Mosh): nothing
   * but the session's output is written into the terminal, and the prompt is not moved.
   */
  repaints?: () => boolean;
  /**
   * The prompt being typed at was drawn again from absolute row `line`, its input on row
   * `input`; `background`: under output of a process in the background, which is on the rows
   * above it. Where another program paints the screen, that output starts at `from` (absolute
   * row, column): the rows above it, the prompt it came after, are not its.
   */
  onPromptMoved: (
    line: number,
    input: number,
    background: boolean,
    from?: { line: number; col: number },
  ) => void;
  /** The shell's integration reported the keys it binds (`OSC 633;P;Keys=`). */
  onKeys?: (keys: IntegrationKeys) => void;
  /**
   * Output of a process in the background is about to be written where the prompt is (it
   * moves under it, then `onPromptMoved` tells).
   */
  onBackground?: () => void;
  /**
   * Where another program paints the screen: the shell is asked to draw its prompt again under
   * output of a process in the background, which shows from `from` (absolute row, column) to the
   * cursor. bash clears the cursor's row before it draws the prompt there: what is on it is kept
   * now.
   */
  onRedraw?: (from: { line: number; col: number }) => void;
  /** Tab: the shell sees no keys, so completing is the app's. */
  onComplete?: () => void;
  /** A command was sent to the shell. */
  onSubmit?: (text: string) => void;
  /** Editing started or ended, or the line changed. */
  onChange?: () => void;
}

export interface PromptEditor {
  /** Output of the session, for the terminal (`done` once it is written). */
  write: (data: string, done?: () => void) => void;
  /**
   * Keys for the shell. While a command is edited here they are kept (`true`); otherwise the
   * caller sends them on (`false`).
   */
  input: (data: string) => boolean;
  /** Replaces the command being edited (and runs it); `false` when none is. */
  put: (text: string, run: boolean) => boolean;
  /** The command being edited here, or `null` when the shell has the keys. */
  line: () => { text: string; cursor: number } | null;
  /**
   * What the input box shows: the command edited and where it starts (where the shell's cursor
   * waits); after Enter, the command sent (without a caret) until the shell shows it itself.
   */
  view: () => EditorView | null;
  /**
   * What the prompt shows, wherever it is drawn (block rendering draws it on its own, not on
   * the terminal's cells): the command edited, its caret and selection; while the prompt is
   * being drawn, an empty command; after Enter, the command sent (`sent`, without a caret)
   * until the next prompt.
   */
  surface: () => SurfaceView | null;
  /**
   * Where the command started at this prompt (absolute row, column): on a screen another
   * program paints, where it was first placed once the prompt was painted (the prompt is not
   * moved there: output from the background comes after it); elsewhere where it is now.
   */
  inputStart: () => { line: number; col: number } | null;
  /**
   * Where output of a process in the background starts (absolute row, column) that shows after
   * the command's start on a screen another program paints, until the shell drew the prompt
   * again under it: it is not the command's, nor the prompt's. `null` when there is none.
   */
  backgroundFrom: () => { line: number; col: number } | null;
  /** Selects from offset `anchor` to `focus` (a click or a drag); `false` when nothing is edited. */
  selectRange: (anchor: number, focus: number) => boolean;
  /** The selected part of the command edited (made with `selectKey`), as offsets. */
  selection: () => { anchor: number; focus: number } | null;
  /** Drops that selection. */
  deselect: () => void;
  state: () => EditorState;
  /**
   * The keys the shell's integration binds, as it reported them last (`null`: none reported):
   * everything the app sends to the shell's line editor goes with them.
   */
  keys: () => IntegrationKeys | null;
  /**
   * Whether the shell asks the terminal where the cursor is after each prompt, as it starts
   * reading keys: PowerShell (its keys, `ps`) where the terminal sees its questions, .NET on
   * Linux and macOS (on Windows the console knows where the cursor is; Mosh answers itself).
   */
  asksAfterPrompt: () => boolean;
  /** Resolves once the output written so far is handled (end-to-end tests). */
  handled: () => Promise<void>;
  /** Draws the line again (after a resize). */
  refresh: () => void;
  /** The session ended: the line drawn goes, and nothing is edited until the next prompt. */
  end: () => void;
  dispose: () => void;
}

/** What the prompt shows (see `PromptEditor.surface`). */
export interface SurfaceView {
  text: string;
  /** `null` once the command was sent. */
  cursor: number | null;
  selection: { anchor: number; focus: number } | null;
  /** The command was sent (it shows until the next prompt, or until its output does). */
  sent: boolean;
}

/** What the input box shows (see `PromptEditor.view`). */
export interface EditorView {
  text: string;
  /** `null` once the command was sent. */
  cursor: number | null;
  /** Absolute buffer row and column where the command starts. */
  anchor: { line: number; col: number };
}

/**
 * How long the command sent stays in the input box at most, where the screen is painted by
 * another program (see `repaints`) and the shell's own drawing of it may come late.
 */
const ECHO_MS = 1000;
/**
 * For this long after the command is first placed at a prompt, the prompt counts as still being
 * painted (see `inputStart`): where the command is placed meanwhile is where it starts.
 */
const PAINT_MS = 250;
/**
 * Where another program paints the screen, the shell is asked to draw its prompt again under
 * output of a process in the background once none came for this long (several writes at once
 * go under one prompt)...
 */
const BATCH_MS = 30;
/** ...or for this long while its last line is not through (it would be cut in two)... */
const LINE_MS = 300;
/** ...but at the latest this long after it started (a process that keeps writing). */
const ASK_MAX_MS = 1000;
/**
 * How long the shell is given to draw its prompt again: then the output stays where it is, as
 * where the shell binds no such key.
 */
const REDRAW_MS = 3000;

/** A position in the terminal: its row (a marker) and column. */
interface Spot {
  row: IMarker;
  col: number;
}

/** A piece of shell output: text, or one of the marks this follows. */
type Piece =
  /**
   * `hidden`: the rest of an OSC sequence that began in an earlier write (a long report): it
   * goes to the terminal as it comes, and shows nothing.
   */
  | { text: string; hidden?: boolean }
  | { mark: 'A' | 'B' | 'C' | 'D' | 'P'; raw: string }
  | { mark: 'editor' | 'line' | 'keys' | 'got'; raw: string; value: string };

// eslint-disable-next-line no-control-regex
const MARK = /\x1b\](133|633);([^\x07\x1b]*)(?:\x07|\x1b\\)/g;

/**
 * Splits shell output at the marks this follows; `rest` is an unfinished sequence at its end,
 * kept for the next write. An OSC sequence too long to keep that way (a report of hundreds of
 * names) goes on as it comes: `open` says the output ended inside it, and the next write
 * (`inOsc`) starts with the rest of it, up to its end (a hidden piece).
 */
export function splitMarks(
  data: string,
  inOsc = false,
): { pieces: Piece[]; rest: string; open: boolean } {
  const pieces: Piece[] = [];
  let rest = '';
  let open = false;
  let s = data;
  if (inOsc) {
    // It ends at BEL or ST, which are part of it; any other escape ends it too, and starts what
    // comes next (so does the ESC of an ST cut off at the end, kept for the next write below).
    const bel = s.indexOf('\x07');
    const esc = s.indexOf('\x1b');
    const end = bel < 0 ? esc : esc < 0 ? bel : Math.min(bel, esc);
    if (end < 0) return { pieces: s ? [{ text: s, hidden: true }] : [], rest, open: true };
    const cut = s[end] === '\x07' ? end + 1 : s[end + 1] === '\\' ? end + 2 : end;
    if (cut > 0) pieces.push({ text: s.slice(0, cut), hidden: true });
    s = s.slice(cut);
  }
  // An OSC sequence cut off at the end waits for the rest of it.
  let tail = '';
  const esc = s.lastIndexOf('\x1b');
  if (esc >= 0) {
    const t = s.slice(esc);
    if (t === '\x1b' || (t.startsWith('\x1b]') && !t.includes('\x07') && !t.includes('\x1b\\'))) {
      if (esc >= s.length - 512) rest = t;
      else {
        tail = t;
        open = true;
      }
      s = s.slice(0, esc);
    }
  }
  let at = 0;
  for (const m of s.matchAll(MARK)) {
    const [raw, code, body = ''] = m;
    const piece = markOf(code ?? '', body, raw);
    if (!piece) continue;
    if (m.index > at) pieces.push({ text: s.slice(at, m.index) });
    pieces.push(piece);
    at = m.index + raw.length;
  }
  if (at < s.length) pieces.push({ text: s.slice(at) });
  // Where it starts: an OSC sequence as any other, hidden by `visible`.
  if (tail) pieces.push({ text: tail });
  return { pieces, rest, open };
}

function markOf(code: string, body: string, raw: string): Piece | null {
  // PowerShell's integration marks prompts and commands with OSC 633, the others with OSC 133.
  const kind = body.split(';')[0];
  if (kind === 'A' || kind === 'B' || kind === 'C' || kind === 'D') return { mark: kind, raw };
  if (code === '133') return body === 'P;k=i' ? { mark: 'P', raw } : null;
  if (body.startsWith('P;Editor=')) return { mark: 'editor', raw, value: body.slice(9) };
  if (body.startsWith('P;Line=')) return { mark: 'line', raw, value: body.slice(7) };
  if (body.startsWith('P;Keys=')) return { mark: 'keys', raw, value: body.slice(7) };
  if (body.startsWith('P;Got=')) return { mark: 'got', raw, value: body.slice(6) };
  return null;
}

/** Whether a piece of output shows anything (see `visible`). */
function shows(p: { text: string; hidden?: boolean }): boolean {
  return !p.hidden && visible(p.text);
}

/** `text` without OSC sequences (titles, reports, marks). */
function stripOsc(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '');
}

/** Whether `text` shows anything (more than control sequences and white space). */
export function visible(text: string): boolean {
  const bare = text
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\[[\d;?>=!]*[ -/]*[@-~]/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b[()][\dA-Za-z]|\x1b[@-~]/g, '');
  return /\S/.test(bare.replace(/\p{Cc}/gu, ' '));
}

/**
 * Whether keys that went to the shell while a command ran can be in its line at its next
 * prompt, after `data` (`before`: they could before it). Ctrl+C is not one of them: it
 * interrupts the command and puts nothing into a line, so after Ctrl+C alone the next prompt is
 * edited at once, without asking the shell for its line (which a program still reading keys
 * could answer in its place, as `cmd.exe` asking whether to end a batch job).
 */
function typedIntoLine(data: string, before: boolean): boolean {
  return before || data.replaceAll('\x03', '') !== '';
}

export function attachPromptEditor(term: Terminal, deps: PromptEditorDeps): PromptEditor {
  const editor = new LineEditor({ history: () => deps.history?.() ?? [] });
  const disposables: IDisposable[] = [];
  let state: EditorState = 'idle';
  /** The shell reported `Editor=` (with the nonce) for the prompt being drawn. */
  let reported = false;
  /** The keys the shell's integration binds (its last `Keys=` report). */
  let keys: IntegrationKeys | null = null;
  /** Where the prompt starts (its last drawing) and where its input starts. */
  let promptAt: Spot | null = null;
  let inputAt: Spot | null = null;
  /** What drew the prompt last (`OSC 133;P;k=i` up to its input mark), drawn again as is. */
  let promptBytes = '';
  /** Between a prompt's start and input marks, and what came of it so far. */
  let drawing: string | null = null;
  /** Where background output ended (more continues there), and whether the prompt is over it. */
  let bgEnd: Spot | null = null;
  let bgPending = false;
  /** Background output came since the prompt was last drawn. */
  let bgSinceDraw = false;
  /** Where the command edited starts: where the shell's cursor waits (see `pin`). */
  let anchor: Spot | null = null;
  /** The command sent, shown where it was edited until the shell shows it (see `view`). */
  let echo: { text: string; at: Spot; timer: ReturnType<typeof setTimeout> | null } | null = null;
  /** Keys went to the shell since its last prompt (it may have them in its line). */
  let typedAhead = false;
  /** A command runs: between its start and end marks (`OSC 133;C` and `133;D`). */
  let running = false;
  /** After Enter, the shell drew its prompt again (see the `P` mark). */
  let redrawnAfterSend = false;
  /**
   * What the shell wrote after Enter, before it drew its prompt again or ran the command (see
   * the `P` mark).
   */
  let sinceSend = '';
  /**
   * The command sent was edited here, with nothing typed ahead into the shell's line: what the
   * shell writes until it reads it can be no echo of keys. Not for a line run from the shell's
   * (typed ahead): more lines typed ahead may follow it there.
   */
  let sentAlone = false;
  /** The shell's line was not waited for any longer (see `TAKE_MS`): it may still come. */
  let takeLate = false;
  /** The take key was sent and not answered yet; keys typed meanwhile are held (`queued`). */
  let awaitingTake = false;
  /** Lines typed ahead with Enter after the one sent, held until the line is taken. */
  let heldRuns = '';
  /** Keys typed while the shell's line is waited for. */
  let queued = '';
  let takeTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * A command going to the shell in parts (see `commandParts`): the parts still to send, the
   * data keys the shell acknowledges next, and what is held for the shell meanwhile (keys typed
   * go after the command, as they would after one sent at once).
   */
  let sending: {
    text: string;
    parts: string[];
    next: number;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
  let sendHeld = '';
  /** Commands sent while one still goes in parts: they follow it. */
  let nextCommands: string[] = [];
  const toShell = (data: string) => {
    if (sending) sendHeld += data;
    else deps.send(data);
  };
  const endSending = () => {
    if (!sending) return;
    clearTimeout(sending.timer);
    sending = null;
    const held = sendHeld;
    sendHeld = '';
    if (held) toShell(held);
    const next = nextCommands.shift();
    if (next !== undefined) sendCommand(next);
  };
  /**
   * The command sent last, and where its prompt started: when the shell asks for more of it
   * (a quote left open, `open`), it is given up, its rows go, and it is edited on.
   */
  let sent: { text: string; from: IMarker | null; open: boolean } | null = null;
  /** What goes into the line when editing starts (a command given up, what was typed ahead). */
  let restore: string | null = null;
  /** Where the command was first placed at this prompt (see `inputStart`), and when. */
  let firstPin: Spot | null = null;
  let firstPinAt = 0;
  /**
   * The shell's line was just taken (see `took`): until when the shell counts as drawing it
   * again, empty (see `afterTake`).
   */
  let retaking: number | null = null;
  /** The command sent last, until the next prompt (see `surface`). */
  let lastSent: string | null = null;
  /** Where the command sent last started (see `bgAfterSend`). */
  let sentFrom: { line: number; col: number } | null = null;
  /** A drawing of the line is queued. */
  let drawQueued = false;
  /** The shell's integration said that its console paints the screen (`;paints`). */
  let painted = false;
  const repaints = () => painted || (deps.repaints?.() ?? false);
  /** The shell binds the key that draws its prompt again (`;redraw`). */
  let redraws = false;
  /**
   * Where another program paints the screen: output of a process in the background shows after
   * the command's start (see `lookForBackground`), from `from`, since `at`, the last of it at
   * `last`; whether the shell was asked to draw the prompt under it (`asked`), and the timer of
   * that (or of giving up on it).
   */
  let bgOut: {
    from: Spot;
    at: number;
    last: number;
    asked: boolean;
    timer: ReturnType<typeof setTimeout> | null;
  } | null = null;
  /** The shell did not draw its prompt again when asked: not asked again at this prompt. */
  let redrawFailed = false;
  /**
   * Where the output starts that the shell was asked to draw its prompt under and did not (a
   * program still reading keys took the key, as `cmd.exe` asking whether to end a batch job):
   * it is asked once more before a command runs, else the shell shows the command where its
   * prompt still is, over that output.
   */
  let unanswered: Spot | null = null;
  /** What shows on the row the command starts on after it, as the prompt was painted. */
  let besideInput = '';
  /** Where another program paints the screen: the prompt's first row, as shown. */
  let shownTop: IMarker | null = null;
  /**
   * The shell drew its prompt again under output of a process in the background (from `from`),
   * `depth` rows over the line typed on: it is placed where it is painted (see `pin`).
   */
  let placing: { from: { line: number; col: number }; depth: number; at: number } | null = null;
  /** A look for output after the command's start once the prompt is painted. */
  let lookTimer: ReturnType<typeof setTimeout> | null = null;
  /** Output came before the prompt was drawn, from where its start mark is (see the `P` mark). */
  let bgBeforeDraw: { line: number; col: number } | null = null;
  /** After Enter, the shell drew its prompt again under such output (see the `B` mark). */
  let bgAfterSend: { line: number; col: number } | null = null;
  let carry = '';
  /** The output so far ended inside a long OSC sequence (see `splitMarks`). */
  let inOsc = false;
  let chain: Promise<void> = Promise.resolve();
  let disposed = false;

  /** Writes to the terminal (in order; `settled` waits until it parsed what was written). */
  /**
   * What is written in one go, the pieces of output (and what the editor adds) handled until
   * the editor waits for something: the terminal parses it in one go and so never draws part of
   * it (separate writes it may parse in turns, drawing a frame between them when it is busy: a
   * prompt marked but not drawn yet, the caret where it is on the way).
   */
  let unwritten = '';
  const flush = () => {
    if (!unwritten) return;
    const data = unwritten;
    unwritten = '';
    term.write(data);
  };
  const write = (data: string) => {
    if (!data) return;
    // Written at the latest when the editor waits (the end of this task's synchronous part,
    // before anything else can write to the terminal).
    if (!unwritten) queueMicrotask(flush);
    unwritten += data;
  };
  /** Waits until the terminal parsed everything written so far. */
  const settled = () =>
    new Promise<void>((res) => {
      flush();
      term.write('', res);
    });
  const spotHere = (): Spot => ({ row: term.registerMarker(0), col: term.buffer.active.cursorX });
  const drop = (s: Spot | null) => s?.row.dispose();
  /** Moves the cursor to `s` (`null` when it is not on the screen). */
  const goTo = (s: Spot | null): string | null => {
    if (!s || s.row.isDisposed) return null;
    const buf = term.buffer.active;
    const row = s.row.line - buf.baseY;
    if (row < 0 || row >= term.rows) return null;
    return `\x1b[${String(row + 1)};${String(s.col + 1)}H`;
  };

  /**
   * Clears the screen from the cursor down, once the terminal parsed what came before. Not with
   * `ESC [ J`: the terminal drops the markers of rows it clears that way (a block's prompt).
   */
  const eraseBelow = async () => {
    await settled();
    const buf = term.buffer.active;
    let out = '\x1b7\x1b[K';
    for (let row = buf.cursorY + 1; row < term.rows; row++) {
      out += `\x1b[${String(row + 1)};1H\x1b[2K`;
    }
    write(`${out}\x1b8`);
  };

  // Where the prompt and its input start, as the terminal parses them.
  const onMark = (data: string) => {
    if (data === 'P;k=i' || data === 'A') {
      drop(promptAt);
      promptAt = spotHere();
    } else if (data === 'B' || data.startsWith('B;')) {
      drop(inputAt);
      inputAt = spotHere();
    }
    return false;
  };
  disposables.push(term.parser.registerOscHandler(133, onMark));
  // The screen is painted again after a resize (where another program paints it): where the
  // command is then counts as where it started.
  disposables.push(
    term.onResize(() => {
      drop(firstPin);
      firstPin = null;
      retaking = null;
      // The screen is painted again: the block view puts the prompt where it is then.
      placing = null;
    }),
  );
  disposables.push(term.parser.registerOscHandler(633, onMark));

  /** Jobs queued and not done yet. */
  let pending = 0;
  /** Output of the session queued and not handled yet (see `write`). */
  let outputPending = 0;
  /**
   * Keys (and commands put in) queued to follow output that came before them (see `afterOutput`).
   */
  let inputPending = 0;
  /**
   * Text the shell wrote (no marks, nor any other OSC sequence), queued as the last job and not
   * handled yet: text that comes meanwhile joins it, so a shell writing a little at a time (echoing keys typed ahead
   * one by one) is handled in one go once the app gets to it, not a wait for the terminal per
   * piece (see `write`).
   */
  let batch: { pieces: Piece[]; dones: (() => void)[] } | null = null;
  const enqueue = (job: () => Promise<void> | void) => {
    // Anything queued after it comes after its text: what comes next is not part of it.
    batch = null;
    pending++;
    chain = chain
      .then(job)
      .catch(() => undefined)
      .finally(() => {
        pending--;
      });
  };

  /**
   * The command edited starts where the shell's cursor is: it waits after the prompt, as the
   * shell sees no keys. Not while the program hides the cursor (ConPTY does while it paints a
   * frame, which can come in several writes): then it is not where it will be.
   */
  const pin = () => {
    if (disposed || programHidesCaret(term)) return;
    const buf = term.buffer.active;
    const here = { line: buf.baseY + buf.cursorY, col: buf.cursorX };
    const { line, col } = afterTake(here) ?? here;
    const beside = () => buf.getLine(line)?.translateToString(true, col).trim() ?? '';
    if (anchor && !anchor.row.isDisposed && anchor.row.line === line && anchor.col === col) {
      // What the prompt paints beside the command (a right prompt), while it is painted.
      if (!bgOut && firstPin && Date.now() - firstPinAt < PAINT_MS) besideInput = beside();
      return;
    }
    // Not after output of a process in the background that is still to go above the prompt:
    // the command starts where it did.
    if (bgOut) return;
    drop(anchor);
    anchor = { row: markerAt(line), col };
    // While the prompt is being painted (ConPTY paints it in a frame after its marks), it
    // follows the command; then it stays.
    if (!firstPin || firstPin.row.isDisposed) firstPinAt = Date.now();
    if (!firstPin || firstPin.row.isDisposed || Date.now() - firstPinAt < PAINT_MS) {
      drop(firstPin);
      firstPin = { row: markerAt(line), col };
      besideInput = beside();
      place();
    }
  };

  /**
   * Where the command starts just after the shell's line was taken, while the shell draws it
   * again, empty: where the prompt's input starts, not where the cursor is on the way (bash
   * clears the row and draws the prompt's last line again, zsh and fish report the line where
   * their cursor is and then empty it, in writes that can come apart). `null` once the cursor
   * is back there (or the prompt drawn again elsewhere is), or the shell took too long.
   */
  const afterTake = (here: { line: number; col: number }) => {
    if (retaking === null) return null;
    const input = at(inputAt);
    const prompt = at(promptAt);
    if (
      !input ||
      !prompt ||
      input.line < prompt.line ||
      (input.line === here.line && input.col === here.col) ||
      Date.now() >= retaking
    ) {
      retaking = null;
      return null;
    }
    return input;
  };

  /** A spot as an absolute row and column (`null` once its row left the scrollback). */
  const at = (s: Spot | null) => (s && !s.row.isDisposed ? { line: s.row.line, col: s.col } : null);
  /** A marker for absolute row `line`. */
  const markerAt = (line: number) => {
    const buf = term.buffer.active;
    return term.registerMarker(line - (buf.baseY + buf.cursorY));
  };

  /**
   * Where another program paints the screen, the prompt drawn again under output of a process in
   * the background (see `placing`) is where the command is placed: its rows over the line typed
   * on are the prompt's, the rows above them from where the output started are a background
   * block. While the prompt is being painted, each time the command moves with it.
   */
  const place = () => {
    const input = at(firstPin);
    if (!placing || !input) return;
    if (Date.now() - placing.at > 2 * PAINT_MS) {
      placing = null;
      return;
    }
    const top = Math.max(0, input.line - placing.depth);
    shownTop?.dispose();
    shownTop = markerAt(top);
    // Not above the prompt it came after (the screen was cleared meanwhile).
    const from = placing.from.line <= top ? placing.from : { line: top, col: 0 };
    deps.onPromptMoved(top, input.line, true, from);
  };

  /**
   * Where another program paints the screen and the shell binds the key that draws its prompt
   * again: is there output after where the command starts? The shell sees no keys, so it is
   * output of a process in the background (written where the shell's cursor waits), and the
   * shell is asked to draw the prompt again under it (see `askRedraw`). Not while the prompt is
   * still being painted (see `PAINT_MS`): once it is.
   */
  const lookForBackground = () => {
    if (!keys || !redraws || redrawFailed || !repaints() || state !== 'editing') return;
    if (disposed || programHidesCaret(term) || !firstPin || firstPin.row.isDisposed) return;
    const settle = firstPinAt + PAINT_MS - Date.now();
    if (settle > 0) {
      lookTimer ??= setTimeout(() => {
        lookTimer = null;
        enqueue(async () => {
          await settled();
          lookForBackground();
          if (!atPrompt()) return;
          pin();
          deps.onChange?.();
        });
      }, settle);
      return;
    }
    const buf = term.buffer.active;
    const start = firstPin;
    const last = Math.max(start.row.line, buf.baseY + buf.cursorY);
    let found = false;
    for (let y = start.row.line; y <= last && !found; y++) {
      const text = buf.getLine(y)?.translateToString(true, y === start.row.line ? start.col : 0);
      const shown = text?.trim() ?? '';
      // What the prompt shows to the right of the command (zsh's or fish's right prompt).
      found = y === start.row.line ? shown !== '' && shown !== besideInput : shown !== '';
    }
    const now = Date.now();
    if (!found) return;
    if (!bgOut) {
      placing = null;
      bgOut = {
        from: { row: markerAt(start.row.line), col: start.col },
        at: now,
        last: now,
        asked: false,
        timer: null,
      };
    } else bgOut.last = now;
    if (!bgOut.asked) scheduleAsk();
  };

  /** When the shell is asked to draw its prompt again (see `BATCH_MS` to `ASK_MAX_MS`). */
  const askDue = () => {
    if (!bgOut) return 0;
    const open = term.buffer.active.cursorX > 0;
    return Math.min(bgOut.last + (open ? LINE_MS : BATCH_MS), bgOut.at + ASK_MAX_MS);
  };
  const scheduleAsk = () => {
    if (!bgOut || bgOut.asked) return;
    if (bgOut.timer) clearTimeout(bgOut.timer);
    bgOut.timer = setTimeout(
      () => {
        if (bgOut) bgOut.timer = null;
        enqueue(askRedraw);
      },
      Math.max(0, askDue() - Date.now()),
    );
  };
  /** The key that has the shell draw its prompt again (where its cursor is: under the output). */
  const sendRedraw = () => {
    const from = at(bgOut?.from ?? null);
    if (!bgOut || !keys || !from) return;
    bgOut.asked = true;
    deps.onRedraw?.(from);
    toShell(keys.redraw);
    if (bgOut.timer) clearTimeout(bgOut.timer);
    // No answer: the output stays where it is, as where the shell binds no such key (the
    // command edited goes under it), until a command runs (see `submit`).
    const asked = bgOut;
    asked.timer = setTimeout(() => {
      enqueue(() => {
        if (bgOut !== asked) return;
        redrawFailed = true;
        if (state === 'editing') {
          drop(unanswered);
          unanswered = { row: markerAt(asked.from.row.line), col: asked.from.col };
        }
        dropBackground();
        deps.onChange?.();
      });
    }, REDRAW_MS);
  };
  const askRedraw = async () => {
    if (!bgOut || bgOut.asked || state !== 'editing') return;
    await settled();
    // More came meanwhile, or halfway through a frame being painted: a moment later.
    if (programHidesCaret(term) || Date.now() < askDue()) {
      scheduleAsk();
      return;
    }
    sendRedraw();
  };
  /** The output after the command's start is through with (see `bgOut`). */
  const dropBackground = () => {
    if (bgOut?.timer) clearTimeout(bgOut.timer);
    bgOut?.from.row.dispose();
    bgOut = null;
  };

  /** The line changed or may show elsewhere: once the terminal parsed what came before. */
  const draw = async () => {
    if (state !== 'editing' || disposed) return;
    await settled();
    pin();
    deps.onChange?.();
  };

  /** The command sent no longer shows in the input box. */
  const dropEcho = () => {
    if (!echo) return;
    if (echo.timer) clearTimeout(echo.timer);
    echo.at.row.dispose();
    echo = null;
    deps.onChange?.();
  };
  /** The terminal shows the command sent where it was edited (the shell drew it). */
  const echoed = (): boolean => {
    if (!echo || echo.at.row.isDisposed) return true;
    const first = echo.text.split('\n')[0]?.trimEnd() ?? '';
    const shown = term.buffer.active
      .getLine(echo.at.row.line)
      ?.translateToString(true, echo.at.col);
    return Boolean(shown?.startsWith(first.slice(0, Math.max(1, term.cols - echo.at.col))));
  };

  const startEditing = () => {
    state = 'editing';
    pin();
    // After what is in the line already (typed before the shell started this prompt): what
    // was typed since, or a command given up.
    if (restore !== null) {
      editor.set(editor.text + restore);
      restore = null;
    }
    if (queued) {
      const keys = queued;
      queued = '';
      handleKeys(keys);
    }
    deps.onChange?.();
  };

  /** Output of a background process is about to be written: where it goes. */
  const placeBackground = async () => {
    await settled();
    const to = goTo(bgEnd ?? promptAt);
    if (!to) return;
    write(to);
    await eraseBelow();
  };

  /** The prompt goes under the background output. */
  const placePrompt = async () => {
    await settled();
    const to = goTo(bgEnd);
    if (!to) return;
    write(`${to}${bgEnd && bgEnd.col > 0 ? '\r\n' : ''}`);
    await eraseBelow();
  };

  /** A drawing of the prompt is through (its input mark): it may be elsewhere now. */
  const afterDrawing = async (old: { prompt: number; input: number } | null) => {
    await settled();
    if (!promptAt || !inputAt) return;
    const line = promptAt.row.line;
    // Drawn again lower down (not over the old one): the old rows are blanked.
    if (old && !bgSinceDraw && old.prompt < line) {
      const keep = spotHere();
      let out = '';
      const buf = term.buffer.active;
      for (let y = old.prompt; y <= Math.min(old.input, line - 1); y++) {
        const row = y - buf.baseY;
        if (row >= 0 && row < term.rows) out += `\x1b[${String(row + 1)};1H\x1b[2K`;
      }
      const back = goTo(keep);
      drop(keep);
      if (out && back) write(out + back);
    }
    const background = bgSinceDraw;
    bgSinceDraw = false;
    if (old?.prompt !== line || background) {
      deps.onPromptMoved(line, inputAt.row.line, background);
    }
  };

  /**
   * After Enter, the shell drew its prompt again before it read the command: what it wrote
   * since Enter is output of a background process (a job's report), not of the command. It
   * goes where the prompt was, as it would have before Enter (see `placeBackground`), and the
   * prompt is drawn again under it.
   */
  const backgroundAfterSend = async () => {
    await settled();
    deps.onBackground?.();
    const to = goTo(bgEnd ?? promptAt);
    if (to) {
      write(to);
      await eraseBelow();
      write(sinceSend);
    }
    await settled();
    drop(bgEnd);
    bgEnd = spotHere();
    bgSinceDraw = true;
  };

  /** The command sent shows at the prompt drawn again, and starts there. */
  const movedSent = () => {
    if (!promptAt || promptAt.row.isDisposed) return;
    const buf = term.buffer.active;
    const cursor = buf.baseY + buf.cursorY;
    if (sent) {
      sent.from?.dispose();
      sent.from = term.registerMarker(promptAt.row.line - cursor);
    }
    if (echo) {
      echo.at.row.dispose();
      echo.at = spotHere();
    }
    deps.onChange?.();
  };

  const atPrompt = () => state === 'editing' || state === 'taking';

  /**
   * Where another program paints the screen, the shell drew its prompt (at its marks) under
   * output of a process in the background that starts at `from`: before it read the command
   * sent, or before it drew the prompt the first time.
   */
  const drawnUnder = (from: { line: number; col: number }) => {
    const top = at(promptAt);
    const input = at(inputAt);
    if (!top || !input) return;
    deps.onPromptMoved(top.line, input.line, true, from.line <= top.line ? from : top);
  };

  /**
   * Where another program paints the screen, the shell drew its prompt again while the command
   * was edited: when asked to (see `askRedraw`), or on its own (zsh and fish when a job ended,
   * after their report of it). It is placed where it is painted (see `place`), under what showed
   * after the command's start.
   */
  const redrawn = () => {
    const input = at(firstPin);
    const top = shownTop && !shownTop.isDisposed ? shownTop.line : null;
    const from = at(bgOut?.from ?? null) ?? input;
    dropBackground();
    if (!from) return;
    // As many rows over the line typed on as it had (its marks can come before it is painted).
    const depth =
      input && top !== null
        ? Math.max(0, input.line - top)
        : promptAt && inputAt && !promptAt.row.isDisposed && !inputAt.row.isDisposed
          ? Math.max(0, inputAt.row.line - promptAt.row.line)
          : 0;
    placing = { from, depth, at: Date.now() };
    // The command starts where the prompt is painted now (see `pin`).
    drop(firstPin);
    firstPin = null;
    retaking = null;
    drop(anchor);
    anchor = null;
  };

  /** A new prompt, or the session ended: nothing is under way about background output. */
  const resetBackground = () => {
    dropBackground();
    if (lookTimer) clearTimeout(lookTimer);
    lookTimer = null;
    redrawFailed = false;
    drop(unanswered);
    unanswered = null;
    placing = null;
    bgBeforeDraw = null;
    bgAfterSend = null;
    shownTop?.dispose();
    shownTop = null;
  };

  const handle = async (pieces: Piece[]) => {
    // Only marks and reports (nothing that shows or moves the cursor): the line stays.
    const quiet = pieces.every((p) => 'text' in p && (p.hidden === true || !stripOsc(p.text)));
    if (state === 'editing' && quiet) {
      for (const p of pieces) if ('text' in p) write(p.text);
      return;
    }
    const own = !repaints();
    for (const p of pieces) {
      if ('text' in p) {
        if (drawing !== null) {
          drawing += p.text;
          write(p.text);
        } else if (own && state === 'editing' && shows(p)) {
          if (!bgSinceDraw) {
            await settled();
            deps.onBackground?.();
          }
          await placeBackground();
          write(p.text);
          await settled();
          drop(bgEnd);
          bgEnd = spotHere();
          bgPending = true;
          bgSinceDraw = true;
        } else {
          // Before the prompt is drawn (after its start mark, while the scripts work out what
          // it shows): output of a background process too, unless keys typed meanwhile may be
          // its echo. The prompt is drawn under it.
          if (own && state === 'prompt' && reported && !typedAhead && shows(p) && !bgSinceDraw) {
            await settled();
            deps.onBackground?.();
            bgSinceDraw = true;
          } else if (
            !own &&
            redraws &&
            state === 'prompt' &&
            reported &&
            !typedAhead &&
            shows(p) &&
            !bgBeforeDraw
          ) {
            // Where another program paints the screen, the prompt is drawn under it as well.
            await settled();
            bgBeforeDraw = at(promptAt);
          }
          if (state === 'submitted') sinceSend += p.text;
          write(p.text);
        }
        continue;
      }
      switch (p.mark) {
        case 'A': {
          // A command sent that the shell asked more of was given up: its rows go, and it is
          // edited on, on a new line.
          if (state === 'submitted' && sent?.open) {
            if (own) {
              await settled();
              const to = goTo(sent.from ? { row: sent.from, col: 0 } : null);
              if (to) {
                write(to);
                await eraseBelow();
              }
            }
            restore = `${sent.text}\n`;
          }
          dropEcho();
          running = false;
          // The command is edited where the shell's cursor waits after this prompt, not after
          // the last one (through ConPTY it shows there once the frame is painted).
          drop(anchor);
          anchor = null;
          drop(firstPin);
          firstPin = null;
          retaking = null;
          sent?.from?.dispose();
          sent = null;
          lastSent = null;
          state = 'prompt';
          sinceSend = '';
          reported = false;
          takeLate = false;
          drop(bgEnd);
          bgEnd = null;
          bgPending = false;
          bgSinceDraw = false;
          resetBackground();
          write(p.raw);
          break;
        }
        case 'editor': {
          const nonce = deps.nonce();
          const [from, ...opts] = p.value.split(';');
          // Only with the keys the shell binds, which its script reports first.
          if (nonce && from === nonce && keys) {
            // Also where the app does not edit the line: Enter in it is reported to be run.
            // The console paints the screen where the shell runs (Windows, over SSH too).
            painted = opts.includes('paints');
            redraws = opts.includes('redraw');
            if (state === 'prompt' && deps.allowed()) reported = true;
          }
          write(p.raw);
          break;
        }
        case 'P': {
          if (state === 'idle' || state === 'submitted') {
            // After Enter: the prompt drawn again before the shell read the command (zsh on a
            // resize), not the prompt of a command left open (PS2 has no such mark).
            if (state === 'submitted') {
              redrawnAfterSend = true;
              // Unless keys went to the shell: what it wrote may be their echo.
              if (own && sentAlone && !typedAhead && visible(sinceSend)) {
                await backgroundAfterSend();
              } else if (
                !own &&
                redraws &&
                sentAlone &&
                !typedAhead &&
                (bgOut?.asked || visible(sinceSend))
              ) {
                // Where another program paints the screen: under output of a process in the
                // background (asked for before the command, or a job's report).
                bgAfterSend = at(bgOut?.from ?? null) ?? sentFrom;
              }
              sinceSend = '';
            }
            write(p.raw);
            break;
          }
          if (state === 'editing' && bgPending) {
            await placePrompt();
            bgPending = false;
          }
          drawing = p.raw;
          write(p.raw);
          break;
        }
        case 'B': {
          if (state === 'submitted') {
            write(p.raw);
            if (redrawnAfterSend) {
              redrawnAfterSend = false;
              // Under output of a background process: the command shows under it.
              if (bgSinceDraw) {
                await afterDrawing(null);
                movedSent();
              } else if (bgAfterSend) {
                const from = bgAfterSend;
                bgAfterSend = null;
                dropBackground();
                await settled();
                drawnUnder(from);
                movedSent();
              }
              break;
            }
            // The shell asks for more of the command (a quote left open): it is given up.
            if (sent && !sent.open) {
              sent.open = true;
              toShell('\x03');
            }
            break;
          }
          const old =
            promptAt && inputAt && !promptAt.row.isDisposed && !inputAt.row.isDisposed
              ? { prompt: promptAt.row.line, input: inputAt.row.line }
              : null;
          const wasDrawing = drawing;
          drawing = null;
          write(p.raw);
          if (wasDrawing !== null) promptBytes = wasDrawing + p.raw;
          if (state === 'prompt') {
            await settled();
            if (!reported || wasDrawing === null) {
              state = 'idle';
              break;
            }
            // Under output that came first: the rows above it are a background block.
            if (bgSinceDraw) await afterDrawing(null);
            else if (bgBeforeDraw) drawnUnder(bgBeforeDraw);
            bgBeforeDraw = null;
            shownTop?.dispose();
            shownTop = promptAt && !promptAt.row.isDisposed ? markerAt(promptAt.row.line) : null;
            if (typedAhead) beginTake();
            else startEditing();
          } else if (own && atPrompt() && wasDrawing !== null) await afterDrawing(old);
          else if (atPrompt() && wasDrawing !== null) redrawn();
          break;
        }
        case 'C':
          running = true;
          sinceSend = '';
          dropBackground();
          bgAfterSend = null;
          sent?.from?.dispose();
          sent = null;
          state = 'idle';
          write(p.raw);
          // The shell drew the command before it started it: once the terminal parsed that far
          // (through ConPTY or Mosh maybe not yet: there, once the terminal shows it, see the
          // end of `handle`).
          if (own && echo) {
            const shown = echo;
            void settled().then(() => {
              if (echo === shown) dropEcho();
            });
          }
          deps.onChange?.();
          break;
        case 'D':
          running = false;
          write(p.raw);
          break;
        case 'keys': {
          // Reported with the nonce at each prompt (a shell started in this one reports its own).
          const reported = parseKeys(p.value, deps.nonce());
          if (reported && reported !== keys) {
            keys = reported;
            deps.onKeys?.(reported);
          }
          write(p.raw);
          break;
        }
        case 'line': {
          // The shell's line, reported by the scripts (only they know the nonce): answering
          // the take key, or on Enter in it (`run`). `open`: the command sent is not complete
          // (edited on, on a new line); `lost`: it did not all come (PowerShell), and ran
          // nothing: it is edited again as it was.
          const nonce = deps.nonce();
          const [from, escaped, flag] = p.value.split(';');
          if (!nonce || from !== nonce || escaped === undefined) break;
          const taken = sanitize(unescape633(escaped));
          if (flag === 'run') ranInShell(taken);
          else if (flag === 'open') await reopen(`${taken}\n`);
          else if (flag === 'lost') await reopen(sent?.text ?? '');
          else if (flag === undefined) await took(taken);
          break;
        }
        case 'got': {
          // A part of the command came (`commandParts`), with the nonce.
          const nonce = deps.nonce();
          const [from, count] = p.value.split(';');
          if (nonce && from === nonce && count && /^\d{1,9}$/.test(count)) gotPart(Number(count));
          break;
        }
      }
    }
    if (state === 'editing' && bgPending && drawing === null) {
      // The prompt as it was drawn, under the background output.
      await placePrompt();
      bgPending = false;
      const old =
        promptAt && inputAt ? { prompt: promptAt.row.line, input: inputAt.row.line } : null;
      write(promptBytes);
      await afterDrawing(old);
    }
    if (atPrompt()) {
      await settled();
      // Before the command is placed after it.
      lookForBackground();
      pin();
      deps.onChange?.();
    } else if (echo && state === 'idle') {
      await settled();
      if (echoed()) dropEcho();
    }
  };

  /** Asks for what was typed ahead into the shell's line; editing starts with it. */
  const beginTake = () => {
    // Editing starts only after the `Editor=` report, which needs the keys reported.
    if (!keys) return;
    typedAhead = false;
    state = 'taking';
    awaitingTake = true;
    toShell(keys.take);
    takeTimer = setTimeout(() => {
      takeTimer = null;
      enqueue(async () => {
        if (state === 'taking') {
          awaitingTake = false;
          takeLate = true;
          startEditing();
          // Output that came meanwhile, after the command's start, was not looked at (the shell
          // was to draw its line again): now it is.
          await settled();
          lookForBackground();
          await draw();
        } else if (awaitingTake) passOn('');
      });
    }, TAKE_MS);
  };

  /** Sends `text` to the shell to run (its line emptied first), in parts where it needs them. */
  const sendCommand = (text: string) => {
    if (!keys) return;
    if (sending) {
      nextCommands.push(text);
      return;
    }
    const [first = '', ...parts] = commandParts(keys, text, term.modes.bracketedPasteMode);
    toShell(first);
    if (parts.length > 0) sending = { text, parts, next: PUT_PART, timer: partTimer() };
  };

  /**
   * The shell did not acknowledge a part of the command: what came of it is dropped (the line
   * emptied), and the command is edited again; nothing runs. Handled in turn with the output: an
   * acknowledgement that came in time but was not handled yet (the app busy) goes first, and
   * then this timer is no longer the part's (nor is it once the command went, for the next).
   */
  const partTimer = () => {
    const timer = setTimeout(() => {
      enqueue(async () => {
        if (sending?.timer !== timer) return;
        const { text } = sending;
        // Nothing runs after a command that did not.
        nextCommands = [];
        if (keys) deps.send(keys.clear);
        endSending();
        await reopen(text);
      });
    }, PART_MS);
    return timer;
  };

  /** The shell acknowledged `count` data keys of the command: the next part goes. */
  const gotPart = (count: number) => {
    if (sending?.next !== count) return;
    const part = sending.parts.shift();
    if (part !== undefined) deps.send(part);
    if (sending.parts.length === 0) {
      endSending();
      return;
    }
    clearTimeout(sending.timer);
    sending.next += PUT_PART;
    sending.timer = partTimer();
  };

  /**
   * The shell gave the command sent back instead of running it (PowerShell: a brace left open,
   * or not all of it came): `text` is edited on, with what was typed into the shell's line
   * meanwhile.
   */
  const reopen = async (text: string) => {
    if (state !== 'submitted') return;
    sent?.from?.dispose();
    sent = null;
    restore = text;
    if (typedAhead) {
      beginTake();
      return;
    }
    startEditing();
    await draw();
  };

  /** The keys held while the shell's line is taken, and what came before them, go on. */
  const passOn = (text: string) => {
    if (takeTimer) clearTimeout(takeTimer);
    takeTimer = null;
    awaitingTake = false;
    const held = `${heldRuns}${text}${queued}`;
    heldRuns = '';
    queued = '';
    if (held) {
      // Typed ahead again, in the order typed, for the prompt after the command sent.
      typedAhead = true;
      toShell(held);
    }
  };

  /** The shell's line, answering the take key. */
  const took = async (text: string) => {
    if (state === 'taking') {
      if (takeTimer) clearTimeout(takeTimer);
      takeTimer = null;
      awaitingTake = false;
      restore = `${restore ?? ''}${text}`;
      retaking = Date.now() + TAKE_MS;
      startEditing();
    } else if (state === 'editing' && takeLate) {
      // It came after it was given up on: it goes before what was typed since.
      takeLate = false;
      retaking = Date.now() + TAKE_MS;
      editor.set(text + editor.text, text.length + editor.cursor);
      await draw();
    } else if (awaitingTake) {
      // A line run from what was typed ahead went first (see `ranInShell`).
      passOn(text);
    }
  };

  /** Enter in the shell's own line: what was typed ahead into it, or typed where it edits. */
  const ranInShell = (text: string) => {
    if (state === 'taking' || (state === 'editing' && takeLate)) {
      // Typed ahead with Enter: it runs now. The rest of the shell's line, and the keys held
      // since, follow once the line is taken (`took`).
      if (state === 'editing') takeLate = false;
      // After what the app had for this prompt (typed before it started, see `startEditing`),
      // and after a command given back (see `reopen`): its next lines.
      const full = state === 'taking' ? `${editor.text}${restore ?? ''}${text}` : text;
      // An empty line too: a block of its own.
      if (state === 'taking') restore = null;
      awaitingTake = state === 'taking' || awaitingTake;
      submit(full);
      sentAlone = false;
    } else if (awaitingTake) {
      // More lines typed ahead: after the one sent, in turn.
      heldRuns += `${text}\r`;
    } else if (state !== 'editing' && text.trim()) {
      // The app does not edit this prompt (no block rendering): the shell runs it as typed.
      sendCommand(text);
    }
  };

  const submit = (raw: string) => {
    // Nothing that could end the bracketed paste, or be read as keys by the shell. An empty
    // line goes to the shell too, as in a terminal: it draws its prompt again, and the empty
    // line is a block of its own.
    const typed = sanitize(raw);
    const text = typed.trim() ? typed : '';
    state = 'submitted';
    redrawnAfterSend = false;
    sinceSend = '';
    sentAlone = true;
    typedAhead = false;
    editor.reset();
    sent?.from?.dispose();
    sent = {
      text,
      from:
        promptAt && !promptAt.row.isDisposed
          ? term.registerMarker(
              promptAt.row.line - (term.buffer.active.baseY + term.buffer.active.cursorY),
            )
          : null,
      open: false,
    };
    // Shown where it was edited until the shell shows it, and sent right away, before any key
    // typed after it.
    dropEcho();
    if (text && anchor && !anchor.row.isDisposed) {
      echo = {
        text,
        at: {
          row: term.registerMarker(
            anchor.row.line - (term.buffer.active.baseY + term.buffer.active.cursorY),
          ),
          col: anchor.col,
        },
        timer: setTimeout(() => dropEcho(), ECHO_MS),
      };
    }
    lastSent = text;
    sentFrom = at(firstPin);
    // Output of a process in the background shows after the command's start (see `bgOut`): the
    // prompt goes under it first, and the command shows there. Asked once more if the shell did
    // not answer before: whatever read the keys in its place may be gone.
    const retry = at(unanswered);
    drop(unanswered);
    unanswered = null;
    if (!bgOut && retry) {
      const now = Date.now();
      bgOut = {
        from: { row: markerAt(retry.line), col: retry.col },
        at: now,
        last: now,
        asked: false,
        timer: null,
      };
    }
    if (bgOut && !bgOut.asked) sendRedraw();
    sendCommand(text);
    deps.onSubmit?.(text);
    deps.onChange?.();
  };

  /** Draws the line again once what is queued before it is through (once for many keys). */
  function redraw() {
    if (state !== 'editing' || drawQueued) return;
    drawQueued = true;
    enqueue(async () => {
      drawQueued = false;
      await draw();
    });
  }

  const handleKeys = (data: string) => {
    if (data === '\x03') {
      // Ctrl+C: the line goes, the shell is not bothered.
      editor.reset();
      return;
    }
    for (const a of editor.feed(data)) {
      if (a.type === 'submit') {
        // Not before the output that came before Enter (see `runsLater`).
        if (runsLater()) later(() => run(a.text, a.rest));
        else run(a.text, a.rest);
        return;
      }
      if (a.type === 'eof') {
        toShell('\x04');
        if (a.rest) {
          typedAhead = true;
          toShell(a.rest);
        }
        return;
      }
      if (a.type === 'clear') toShell('\x0c');
    }
  };

  /**
   * Runs the command edited (Enter); the keys typed after Enter (`rest`, several lines run in
   * turn) are for the command or the next prompt, as typed ahead. Where the app edits no command any more (it waited, see `runsLater`, and the
   * shell went on meanwhile), the command and Enter go to the shell as keys.
   */
  const run = (text: string, rest: string) => {
    if (state !== 'editing') {
      editor.reset();
      if (!takeKeys(`${text}\r${rest}`)) toShell(`${text}\r${rest}`);
      return;
    }
    submit(text);
    if (!rest) return;
    typedAhead = true;
    toShell(rest);
  };

  /**
   * Keys for the shell: the command edited takes them (`true`), or they go to it (`false`, sent
   * by the caller), see `PromptEditor.input`.
   */
  const takeKeys = (data: string): boolean => {
    if (state === 'taking' || awaitingTake) {
      queued += data;
      return true;
    }
    if (state !== 'editing') {
      // For the command running, or ahead into the shell's line (taken at its prompt); after
      // the command, while it still goes in parts.
      typedAhead = running ? typedIntoLine(data, typedAhead) : true;
      if (sending) {
        sendHeld += data;
        return true;
      }
      return false;
    }
    if (data === '\t') {
      deps.onComplete?.();
      return true;
    }
    handleKeys(data);
    redraw();
    deps.onChange?.();
    return true;
  };

  /** Replaces the command edited with `text`, and runs it with `go`. */
  const putLine = (text: string, go: boolean) => {
    editor.set(text.replace(/\r\n?/g, '\n'));
    if (!go) redraw();
    else if (runsLater()) later(() => run(editor.text, ''));
    else submit(editor.text);
    deps.onChange?.();
  };

  /**
   * Called from `input` or `put`, not from the queue (what is queued then came before).
   */
  let direct = false;
  /**
   * A command runs after the output that came before Enter, as the shell wrote it first:
   * until that is handled it is not known whether it goes above the prompt (output of a
   * background process, a job's report) nor where the prompt is, and the command would be run
   * at the prompt as it was, with that output in its rows. Keys typed after Enter wait for the
   * command (see `later`), and so come after it, as they would without the wait. Keys that
   * only edit the line do not wait: what the line is is read as they are typed (↑ at an empty
   * prompt), and the output does not depend on it.
   */
  const runsLater = () => direct && (outputPending > 0 || inputPending > 0);
  const later = (job: () => void) => {
    inputPending++;
    enqueue(() => {
      inputPending--;
      if (!disposed) job();
    });
  };

  return {
    keys: () => keys,
    asksAfterPrompt: () => keys?.name === 'ps' && !repaints(),
    handled: () => chain,
    write: (data, done) => {
      const { pieces, rest, open } = splitMarks(carry + data, inOsc);
      inOsc = open;
      // Where the app does not edit the line (no block rendering), output goes to
      // the terminal as it comes, without waiting for anything; only the shell's line is
      // looked at (Enter in it, see `ranInShell`).
      if (
        pending === 0 &&
        !carry &&
        !rest &&
        state === 'idle' &&
        !deps.allowed() &&
        !pieces.some((p) => 'mark' in p && (p.mark === 'line' || p.mark === 'keys'))
      ) {
        flush();
        term.write(data, done);
        return;
      }
      carry = rest;
      // Only text with no OSC sequence in it: a report the app reads as the terminal parses it
      // (the shell's jobs, its directory) keeps its place among what is handled.
      const plain = pieces.every((p) => 'text' in p && !p.hidden && !p.text.includes('\x1b]'));
      if (plain && batch) {
        // One text, as if it had come at once.
        const last = batch.pieces.at(-1);
        const text = pieces.map((p) => ('text' in p ? p.text : '')).join('');
        if (last && 'text' in last) last.text += text;
        else if (text) batch.pieces.push({ text });
        if (done) batch.dones.push(done);
        return;
      }
      const job = { pieces, dones: done ? [done] : [] };
      outputPending++;
      enqueue(async () => {
        // Handled from now on: text that comes next is a job of its own.
        if (batch === job) batch = null;
        try {
          await handle(job.pieces);
        } finally {
          outputPending--;
          // Once the terminal parsed it, without holding up the output after it (also when
          // handling it failed: what waits for it still goes).
          const { dones } = job;
          if (dones.length > 0) {
            void settled().then(() => {
              for (const d of dones) d();
            });
          }
        }
      });
      if (plain) batch = job;
    },
    input: (data) => {
      // The terminal answering the shell, not keys.
      if (REPORT.test(data)) return false;
      // After a command waiting to run: after it.
      if (inputPending > 0) {
        later(() => {
          if (!takeKeys(data)) toShell(data);
        });
        return true;
      }
      direct = true;
      try {
        return takeKeys(data);
      } finally {
        direct = false;
      }
    },
    put: (text, go) => {
      if (inputPending > 0) {
        later(() => {
          if (state === 'editing') putLine(text, go);
          // The shell went on meanwhile: the command is edited at its next prompt.
          else restore = `${restore ?? ''}${text}`;
        });
        return true;
      }
      if (state !== 'editing') return false;
      direct = true;
      try {
        putLine(text, go);
      } finally {
        direct = false;
      }
      return true;
    },
    line: () => (state === 'editing' ? { text: editor.text, cursor: editor.cursor } : null),
    view: () => {
      if (state === 'editing' && anchor && !anchor.row.isDisposed) {
        return {
          text: editor.text,
          cursor: editor.cursor,
          anchor: { line: anchor.row.line, col: anchor.col },
        };
      }
      if (echo && !echo.at.row.isDisposed && echo.text) {
        return {
          text: echo.text,
          cursor: null,
          anchor: { line: echo.at.row.line, col: echo.at.col },
        };
      }
      return null;
    },
    surface: () => {
      if (state === 'editing' || state === 'taking') {
        return {
          text: editor.text,
          cursor: editor.cursor,
          selection: state === 'editing' ? editor.selection() : null,
          sent: false,
        };
      }
      // The prompt is being drawn (its editor was reported): what is restored comes into it.
      if (state === 'prompt' && reported) {
        const text = `${editor.text}${restore ?? ''}`;
        return { text, cursor: text.length, selection: null, sent: false };
      }
      if (lastSent !== null) return { text: lastSent, cursor: null, selection: null, sent: true };
      return null;
    },
    inputStart: () => {
      const at = repaints() ? firstPin : anchor;
      return at && !at.row.isDisposed ? { line: at.row.line, col: at.col } : null;
    },
    backgroundFrom: () => at(bgOut?.from ?? null),
    selectRange: (a, f) => {
      if (state !== 'editing') return false;
      editor.selectRange(a, f);
      deps.onChange?.();
      return true;
    },
    selection: () => (state === 'editing' ? editor.selection() : null),
    deselect: () => {
      if (!editor.selection()) return;
      editor.deselect();
      deps.onChange?.();
    },
    state: () => state,
    refresh: redraw,
    end: () => {
      if (takeTimer) clearTimeout(takeTimer);
      takeTimer = null;
      if (sending) clearTimeout(sending.timer);
      sending = null;
      sendHeld = '';
      nextCommands = [];
      state = 'idle';
      reported = false;
      // The next session's shell reports its own.
      keys = null;
      drawing = null;
      typedAhead = false;
      running = false;
      takeLate = false;
      awaitingTake = false;
      heldRuns = '';
      queued = '';
      restore = null;
      carry = '';
      inOsc = false;
      sent?.from?.dispose();
      sent = null;
      lastSent = null;
      editor.reset();
      dropEcho();
      drop(anchor);
      anchor = null;
      drop(firstPin);
      firstPin = null;
      retaking = null;
      resetBackground();
      sentFrom = null;
      deps.onChange?.();
    },
    dispose: () => {
      disposed = true;
      if (takeTimer) clearTimeout(takeTimer);
      if (sending) clearTimeout(sending.timer);
      for (const d of disposables) d.dispose();
      drop(promptAt);
      drop(inputAt);
      drop(bgEnd);
      drop(anchor);
      drop(firstPin);
      resetBackground();
      if (echo?.timer) clearTimeout(echo.timer);
    },
  };
}
