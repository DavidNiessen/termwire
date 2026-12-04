// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The command at a bash, zsh, fish or PowerShell prompt is edited by Termwire, not by the shell:
 * what is typed goes into a [`LineEditor`] and is drawn by the app, in the terminal, where the
 * shell would draw it. The shell gets the command only when it runs (Enter): the line it is
 * told to empty (`CLEAR_KEY`), the command as a bracketed paste, then the key that runs it
 * (see `KEYS` for the shells that bind other keys).
 *
 * As the shell sees no keys while a command is edited, whatever it writes meanwhile is not
 * the line being typed: it draws its prompt again (each drawing marked `OSC 133;P;k=i` …
 * `OSC 133;B` by the integration scripts), and anything else that shows is output of a process
 * in the background (`cmd &`, a job's "done" report). That output goes where the prompt was,
 * and the prompt is drawn again under it, as the shell drew it: rows above the prompt are a
 * background block, by what the shell wrote and not by when it wrote it.
 *
 * Each prompt the shell draws after reporting `OSC 633;P;Editor=<nonce>` is edited this way
 * (the scripts do with `TERMWIRE_EDITOR=1`, set when commands show as blocks). The nonce is the
 * session's: output of a program cannot pass itself off as a prompt and take the keys meant
 * for the program (a password). Keys typed while
 * a command runs go to it as before; what is left of them in the shell's line when the next
 * prompt shows is taken into the editor (`TAKE_KEY`, answered with `OSC 633;P;Line=`).
 *
 * Shell output is written to the terminal in order, through `write`; what depends on where
 * the cursor ended up waits until the terminal has parsed what came before it.
 */
import type { IDisposable, IMarker, Terminal } from '@xterm/xterm';

import { unescapeCommand } from './blocks';
import { NEWLINE_KEY } from './keys';
import { drawLine, LineEditor, sanitize } from './lineEditor';

/** The key the scripts bind to reporting the shell's line and emptying it. */
export const TAKE_KEY = '\x1b[2429~';
/** The key the scripts bind to emptying the shell's line. */
export const CLEAR_KEY = '\x1b[2430~';
/**
 * The key the scripts bind to running the shell's line. Enter there only reports the line
 * (`OSC 633;P;Line=<nonce>;<line>;run`), so the shell runs nothing the app did not send:
 * what was typed ahead into it is run from here, and a key the app sends to the shell's line
 * editor (`TAKE_KEY`) never reaches a command instead.
 */
export const ACCEPT_KEY = '\x1b[2432~';

/**
 * The keys a shell's integration binds, by what its `Editor=` report names (`;keys=`). fish 4
 * and PowerShell read keys themselves, and only know keys a keyboard has: there they are
 * Ctrl+Alt+Shift+F9 (take), F10 (empty, or put), F12 (run). PowerShell's line editor has no
 * bracketed paste and may have keys of its own for quotes and brackets: its F10 is followed by
 * the command, escaped (`escapePut`), and BEL, and it is put into the line as is.
 */
const KEYS = {
  csi: { take: TAKE_KEY, clear: CLEAR_KEY, accept: ACCEPT_KEY, put: false },
  f: { take: '\x1b[20;8~', clear: '\x1b[21;8~', accept: '\x1b[24;8~', put: false },
  ps: { take: '\x1b[20;8~', clear: '\x1b[21;8~', accept: '\x1b[24;8~', put: true },
} as const;
type KeySet = (typeof KEYS)[keyof typeof KEYS];

/**
 * `text` escaped for `KEYS.ps`: `\` doubled, every character but printable ASCII as `\u{…}` (its
 * code point in hex), so each key the shell reads is one it shows as it is.
 */
function escapePut(text: string): string {
  return text.replace(/[^\x20-\x5b\x5d-\x7e]/gu, (c) =>
    c === '\\' ? '\\\\' : `\\u{${(c.codePointAt(0) ?? 0).toString(16)}}`,
  );
}

/**
 * What the terminal answers a program with (where the cursor is, what it is), not keys: it goes
 * to the shell even while its line is edited here (PowerShell asks where the cursor is each
 * time it shows its line).
 */
const REPORT =
  // eslint-disable-next-line no-control-regex
  /^(?:\x1b\[[IO]|\x1b\[\d+;\d+R|\x1b\[[?>]?[\d;]*c|\x1b\[\d*n|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1bP[^\x1b]*\x1b\\)+$/;

/**
 * How long the shell's line is waited for after `TAKE_KEY` before the command is edited
 * without it (it is still taken when it comes later).
 */
const TAKE_MS = 5000;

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
  /** Whether this session may have its line edited here (not through ConPTY or Mosh). */
  allowed: () => boolean;
  /**
   * The prompt being typed at was drawn again from absolute row `line`, its input on row
   * `input`; `background`: under output of a process in the background, which is on the rows
   * above it.
   */
  onPromptMoved: (line: number, input: number, background: boolean) => void;
  /**
   * Output of a process in the background is about to be written where the prompt is (it
   * moves under it, then `onPromptMoved` tells).
   */
  onBackground?: () => void;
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
  /** The selected part of the command edited (made with `selectKey`), as offsets. */
  selection: () => { anchor: number; focus: number } | null;
  /** Drops that selection. */
  deselect: () => void;
  state: () => EditorState;
  /** Draws the line again (after a resize). */
  refresh: () => void;
  /** The session ended: the line drawn goes, and nothing is edited until the next prompt. */
  end: () => void;
  dispose: () => void;
}

/** A position in the terminal: its row (a marker) and column. */
interface Spot {
  row: IMarker;
  col: number;
}

/** A piece of shell output: text, or one of the marks this follows. */
type Piece =
  | { text: string }
  | { mark: 'A' | 'B' | 'C' | 'D' | 'P'; raw: string }
  | { mark: 'editor' | 'line'; raw: string; value: string };

// eslint-disable-next-line no-control-regex
const MARK = /\x1b\](133|633);([^\x07\x1b]*)(?:\x07|\x1b\\)/g;

/** Splits shell output at the marks this follows; `rest` is an unfinished sequence at its end. */
export function splitMarks(data: string): { pieces: Piece[]; rest: string } {
  let rest = '';
  let s = data;
  // An OSC sequence cut off at the end waits for the rest of it.
  const esc = s.lastIndexOf('\x1b');
  if (esc >= 0 && esc >= s.length - 512) {
    const tail = s.slice(esc);
    const open =
      tail === '\x1b' ||
      (tail.startsWith('\x1b]') && !tail.includes('\x07') && !tail.includes('\x1b\\'));
    if (open) {
      rest = tail;
      s = s.slice(0, esc);
    }
  }
  const pieces: Piece[] = [];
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
  return { pieces, rest };
}

function markOf(code: string, body: string, raw: string): Piece | null {
  // PowerShell's integration marks prompts and commands with OSC 633, the others with OSC 133.
  const kind = body.split(';')[0];
  if (kind === 'A' || kind === 'B' || kind === 'C' || kind === 'D') return { mark: kind, raw };
  if (code === '133') return body === 'P;k=i' ? { mark: 'P', raw } : null;
  if (body.startsWith('P;Editor=')) return { mark: 'editor', raw, value: body.slice(9) };
  if (body.startsWith('P;Line=')) return { mark: 'line', raw, value: body.slice(7) };
  return null;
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

export function attachPromptEditor(term: Terminal, deps: PromptEditorDeps): PromptEditor {
  const editor = new LineEditor({ history: () => deps.history?.() ?? [] });
  const disposables: IDisposable[] = [];
  let state: EditorState = 'idle';
  /** The shell reported `Editor=` (with the nonce) for the prompt being drawn. */
  let reported = false;
  /** The keys the shell's integration binds (named in its last `Editor=` report). */
  let keys: KeySet = KEYS.csi;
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
  /** The line is drawn in the terminal (and has to be taken away before the shell writes). */
  let drawn = false;
  /** Keys went to the shell since its last prompt (it may have them in its line). */
  let typedAhead = false;
  /** After Enter, the shell drew its prompt again (see the `P` mark). */
  let redrawnAfterSend = false;
  /** The shell's line was not waited for any longer (see `TAKE_MS`): it may still come. */
  let takeLate = false;
  /** `TAKE_KEY` was sent and not answered yet; keys typed meanwhile are held (`queued`). */
  let awaitingTake = false;
  /** Lines typed ahead with Enter after the one sent, held until the line is taken. */
  let heldRuns = '';
  /** Keys typed while the shell's line is waited for. */
  let queued = '';
  let takeTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * The command sent last, and where its prompt started: when the shell asks for more of it
   * (a quote left open, `open`), it is given up, its rows go, and it is edited on.
   */
  let sent: { text: string; from: IMarker | null; open: boolean } | null = null;
  /** What goes into the line when editing starts (a command given up, what was typed ahead). */
  let restore: string | null = null;
  /** A drawing of the line is queued. */
  let drawQueued = false;
  let carry = '';
  let chain: Promise<void> = Promise.resolve();
  let disposed = false;

  /** Writes to the terminal (in order; `settled` waits until it parsed what was written). */
  const write = (data: string) => {
    if (data) term.write(data);
  };
  /** Waits until the terminal parsed everything written so far. */
  const settled = () => new Promise<void>((res) => term.write('', res));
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
  disposables.push(term.parser.registerOscHandler(633, onMark));

  /** Jobs queued and not done yet. */
  let pending = 0;
  const enqueue = (job: () => Promise<void> | void) => {
    pending++;
    chain = chain
      .then(job)
      .catch(() => undefined)
      .finally(() => {
        pending--;
      });
  };

  /** Takes the drawn line away: the terminal shows what the shell believes it shows. */
  const undraw = async () => {
    if (!drawn) return;
    drawn = false;
    await settled();
    const to = goTo(inputAt);
    if (!to) return;
    write(to);
    await eraseBelow();
  };

  /** Draws the line where input starts. */
  const draw = async () => {
    if (state !== 'editing' || disposed) return;
    await settled();
    const to = goTo(inputAt);
    if (!to) return;
    const cols = Math.max(1, term.cols);
    const text = editor.text;
    // The rows it takes (a guess: wide characters count once), and one more.
    const rows = text
      .split('\n')
      .reduce(
        (n, l, i) => n + Math.floor(((i === 0 ? (inputAt?.col ?? 0) : 0) + l.length) / cols) + 1,
        0,
      );
    drawn = true;
    write(to + drawLine(text, editor.cursor, Math.min(term.rows - 1, rows)));
    deps.onChange?.();
  };

  const startEditing = () => {
    state = 'editing';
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

  const atPrompt = () => state === 'editing' || state === 'taking';

  const handle = async (pieces: Piece[]) => {
    // Only marks and reports (nothing that shows or moves the cursor): the line stays.
    const quiet = pieces.every((p) => 'text' in p && !stripOsc(p.text));
    if (state === 'editing' && quiet) {
      for (const p of pieces) if ('text' in p) write(p.text);
      return;
    }
    if (state === 'editing') await undraw();
    for (const p of pieces) {
      if ('text' in p) {
        if (drawing !== null) {
          drawing += p.text;
          write(p.text);
        } else if (state === 'editing' && visible(p.text)) {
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
          if (state === 'prompt' && reported && !typedAhead && visible(p.text) && !bgSinceDraw) {
            await settled();
            deps.onBackground?.();
            bgSinceDraw = true;
          }
          write(p.text);
        }
        continue;
      }
      switch (p.mark) {
        case 'A': {
          // A command sent that the shell asked more of was given up: its rows go, and it is
          // edited on, on a new line.
          if (state === 'submitted' && sent?.open) {
            await settled();
            const to = goTo(sent.from ? { row: sent.from, col: 0 } : null);
            if (to) {
              write(to);
              await eraseBelow();
            }
            restore = `${sent.text}\n`;
          }
          sent?.from?.dispose();
          sent = null;
          state = 'prompt';
          reported = false;
          takeLate = false;
          drop(bgEnd);
          bgEnd = null;
          bgPending = false;
          bgSinceDraw = false;
          write(p.raw);
          break;
        }
        case 'editor': {
          const nonce = deps.nonce();
          const [from, ...opts] = p.value.split(';');
          if (nonce && from === nonce) {
            // Also where the app does not edit the line: Enter in it is reported to be run.
            const named = opts.find((o) => o.startsWith('keys='))?.slice(5);
            keys = named === 'f' || named === 'ps' ? KEYS[named] : KEYS.csi;
            if (state === 'prompt' && deps.allowed()) reported = true;
          }
          write(p.raw);
          break;
        }
        case 'P': {
          if (state === 'idle' || state === 'submitted') {
            // After Enter: the prompt drawn again before the shell read the command (zsh on a
            // resize), not the prompt of a command left open (PS2 has no such mark).
            if (state === 'submitted') redrawnAfterSend = true;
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
              break;
            }
            // The shell asks for more of the command (a quote left open): it is given up.
            if (sent && !sent.open) {
              sent.open = true;
              deps.send('\x03');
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
            if (typedAhead) beginTake();
            else startEditing();
          } else if (atPrompt() && wasDrawing !== null) await afterDrawing(old);
          break;
        }
        case 'C':
          sent?.from?.dispose();
          sent = null;
          state = 'idle';
          write(p.raw);
          deps.onChange?.();
          break;
        case 'D':
          write(p.raw);
          break;
        case 'line': {
          // The shell's line, reported by the scripts (only they know the nonce): answering
          // `TAKE_KEY`, or on Enter in it (`run`).
          const nonce = deps.nonce();
          const [from, escaped, flag] = p.value.split(';');
          if (!nonce || from !== nonce || escaped === undefined) break;
          const taken = sanitize(unescapeCommand(escaped));
          if (flag === 'run') ranInShell(taken);
          else if (flag === 'open') await reopen(taken);
          else if (flag === undefined) await took(taken);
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
    if (state === 'editing') await draw();
  };

  /** Asks for what was typed ahead into the shell's line; editing starts with it. */
  const beginTake = () => {
    typedAhead = false;
    state = 'taking';
    awaitingTake = true;
    deps.send(keys.take);
    takeTimer = setTimeout(() => {
      takeTimer = null;
      enqueue(async () => {
        if (state === 'taking') {
          awaitingTake = false;
          takeLate = true;
          startEditing();
          await draw();
        } else if (awaitingTake) passOn('');
      });
    }, TAKE_MS);
  };

  /** Sends `text` to the shell to run (its line emptied first). */
  const sendCommand = (text: string) => {
    if (keys.put) {
      deps.send(`${keys.clear}${escapePut(text)}\x07${keys.accept}`);
      return;
    }
    const body = term.modes.bracketedPasteMode
      ? `\x1b[200~${text}\x1b[201~`
      : text.replace(/\n/g, NEWLINE_KEY);
    deps.send(`${keys.clear}${body}${keys.accept}`);
  };

  /**
   * The command sent is not complete (PowerShell: a brace left open), and the shell gave it
   * back instead of running it: it is edited on, on a new line, with what was typed into the
   * shell's line meanwhile.
   */
  const reopen = async (text: string) => {
    if (state !== 'submitted') return;
    sent?.from?.dispose();
    sent = null;
    restore = `${text}\n`;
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
    const keys = `${heldRuns}${text}${queued}`;
    heldRuns = '';
    queued = '';
    if (keys) {
      // Typed ahead again, in the order typed, for the prompt after the command sent.
      typedAhead = true;
      deps.send(keys);
    }
  };

  /** The shell's line, answering `TAKE_KEY`. */
  const took = async (text: string) => {
    if (state === 'taking') {
      if (takeTimer) clearTimeout(takeTimer);
      takeTimer = null;
      awaitingTake = false;
      restore = `${restore ?? ''}${text}`;
      startEditing();
    } else if (state === 'editing' && takeLate) {
      // It came after it was given up on: it goes before what was typed since.
      takeLate = false;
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
      // After a command given back (see `reopen`): its next lines.
      const full = state === 'taking' ? `${restore ?? ''}${text}` : text;
      if (full.trim()) {
        if (state === 'taking') restore = null;
        awaitingTake = state === 'taking' || awaitingTake;
        submit(full);
      }
    } else if (awaitingTake) {
      // More lines typed ahead: after the one sent, in turn.
      heldRuns += `${text}\r`;
    } else if (state !== 'editing' && text.trim()) {
      // The app does not edit this prompt (ConPTY, Mosh): the shell runs it as typed.
      sendCommand(text);
    }
  };

  const submit = (raw: string) => {
    // Nothing that could end the bracketed paste, or be read as keys by the shell.
    const text = sanitize(raw);
    if (!text.trim()) return;
    state = 'submitted';
    redrawnAfterSend = false;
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
    // The drawn line goes before anything the shell writes back is shown (queued first), and
    // the command is sent right away, before any key typed after it.
    enqueue(undraw);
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
      if (a.type === 'submit') submit(a.text);
      if (a.type === 'eof') deps.send('\x04');
      else if (a.type === 'clear') deps.send('\x0c');
      if (a.type === 'submit' || a.type === 'eof') {
        // Keys after Enter (several lines run in turn): edited on if the line was empty, else
        // for the command or the next prompt, as typed ahead.
        if (!a.rest) return;
        if (state === 'editing' && a.type === 'submit') handleKeys(a.rest);
        else {
          typedAhead = true;
          deps.send(a.rest);
        }
        return;
      }
    }
  };

  return {
    write: (data, done) => {
      const { pieces, rest } = splitMarks(carry + data);
      // Where the app cannot edit the line (ConPTY, Mosh, no block rendering), output goes to
      // the terminal as it comes, without waiting for anything; only the shell's line is
      // looked at (Enter in it, see `ranInShell`).
      if (
        pending === 0 &&
        !carry &&
        !rest &&
        state === 'idle' &&
        !deps.allowed() &&
        !pieces.some((p) => 'mark' in p && p.mark === 'line')
      ) {
        term.write(data, done);
        return;
      }
      carry = rest;
      enqueue(async () => {
        await handle(pieces);
        // Once the terminal parsed it, without holding up the output after it.
        if (done) void settled().then(done);
      });
    },
    input: (data) => {
      // The terminal answering the shell, not keys.
      if (REPORT.test(data)) return false;
      if (state === 'taking' || awaitingTake) {
        queued += data;
        return true;
      }
      if (state !== 'editing') {
        // For the command running, or ahead into the shell's line (taken at its prompt).
        typedAhead = true;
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
    },
    put: (text, run) => {
      if (state !== 'editing') return false;
      editor.set(text.replace(/\r\n?/g, '\n'));
      if (run) submit(editor.text);
      else redraw();
      deps.onChange?.();
      return true;
    },
    line: () => (state === 'editing' ? { text: editor.text, cursor: editor.cursor } : null),
    selection: () => (state === 'editing' ? editor.selection() : null),
    deselect: () => editor.deselect(),
    state: () => state,
    refresh: redraw,
    end: () => {
      if (takeTimer) clearTimeout(takeTimer);
      takeTimer = null;
      state = 'idle';
      reported = false;
      drawing = null;
      typedAhead = false;
      takeLate = false;
      awaitingTake = false;
      heldRuns = '';
      queued = '';
      restore = null;
      carry = '';
      sent?.from?.dispose();
      sent = null;
      editor.reset();
      enqueue(undraw);
      deps.onChange?.();
    },
    dispose: () => {
      disposed = true;
      if (takeTimer) clearTimeout(takeTimer);
      for (const d of disposables) d.dispose();
      drop(promptAt);
      drop(inputAt);
      drop(bgEnd);
    },
  };
}
