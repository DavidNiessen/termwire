// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Keys read against the output that came before them.
 *
 * Output of the session reaches the terminal some time after it arrives: the command edited at
 * the prompt handles it first (see `promptEditor.ts`), then xterm parses it in a later task.
 * What a key means can depend on that output: at a prompt Ctrl+R searches the history and
 * Shift+Enter puts a new line into the command, while a command runs both go to it; a
 * full-screen program keeps keys the app would take otherwise. When output that changes that
 * (the shell's prompt and command marks, a full-screen program starting or ending) has arrived
 * but is not parsed yet, such a key is decided only once it is, and keys typed after it wait
 * for it, so they still reach the shell in the order they were typed. Other output (a command
 * printing a lot) holds nothing up: Ctrl+C goes at once however far behind the terminal is.
 *
 * Bytes for the session wait in the same way for the terminal's answer to a question asked
 * before them (where the cursor is, what terminal it is; see `toSession`).
 */
import type { Terminal } from '@xterm/xterm';

export class KeyOrder {
  /** Pieces of output that arrived. */
  private arrived = 0;
  /** The last of them that changes what keys mean (see `changesKeys`). */
  private marked = 0;
  /** Pieces of output parsed by the terminal (they are parsed in the order they arrived). */
  private parsed = 0;
  /** The end of the last piece, where a mark may start that the next one ends. */
  private carry = '';
  /** What waits, in the order it came: each once `after` pieces of output are parsed. */
  private queue: { after: number; run: () => void }[] = [];
  /** A job of the queue is running: what it sends goes at once, before what waits after it. */
  private running = false;
  /** The last piece of output that asks the terminal something (see `asksTerminal`). */
  private asked = 0;
  /** The end of the last piece, where a question may start that the next one ends. */
  private askCarry = '';
  /** Data for the session that waits for the terminal's answer, each once `after` is parsed. */
  private held: { after: number; send: () => void }[] = [];

  /** Output arrived: call what this returns once the terminal parsed it. */
  output(data: string | Uint8Array): () => void {
    const n = ++this.arrived;
    const { found, carry } = changesKeys(data, this.carry);
    this.carry = carry;
    if (found) this.marked = n;
    const asks = asksTerminal(data, this.askCarry);
    this.askCarry = asks.carry;
    if (asks.found) this.asked = n;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.parsed = Math.max(this.parsed, n);
      this.flushHeld();
      this.flush();
    };
  }

  /**
   * Sends data for the session (`send`) now, or once the terminal has answered what output
   * that arrived before it asked (it answers as it parses it). A program waiting for the answer
   * reads what comes first as part of it: under PowerShell on Linux and macOS, .NET reads keys
   * sent as escape sequences (a command sent to the shell, see `integrationKeys.ts`) as a
   * cursor position far off the screen, and PSReadLine fails. Data without an escape sequence
   * goes at once, unless something waits: the data keeps its order. The terminal's answers do
   * not come here: they go first.
   */
  toSession(data: string, send: () => void): void {
    if (this.held.length === 0 && (this.parsed >= this.asked || !data.includes('\x1b'))) {
      send();
      return;
    }
    this.held.push({ after: this.asked, send });
  }

  /** Whether data for the session waits for the terminal's answer (see `toSession`). */
  holding(): boolean {
    return this.held.length > 0;
  }

  /** Whether output arrived, not parsed yet, that may change what a key means. */
  pending(): boolean {
    return this.parsed < this.marked;
  }

  /** Whether something waits (keys typed now go after it). */
  waiting(): boolean {
    return this.queue.length > 0;
  }

  /**
   * Runs `job` once the output that arrived so far and changes what keys mean is parsed, after
   * what waits already.
   */
  afterOutput(job: () => void): void {
    this.queue.push({ after: this.marked, run: job });
    this.flush();
  }

  /** Runs `job` (keys typed) now, or after what waits. */
  inOrder(job: () => void): void {
    if (this.running || this.queue.length === 0) job();
    else this.queue.push({ after: 0, run: job });
  }

  /** The terminal goes: what waits is dropped (its session goes with it). */
  dispose(): void {
    this.queue = [];
    this.held = [];
    this.parsed = this.arrived;
  }

  private flushHeld(): void {
    for (let next = this.held[0]; next && next.after <= this.parsed; next = this.held[0]) {
      this.held.shift();
      next.send();
    }
  }

  private flush(): void {
    if (this.running) return;
    this.running = true;
    try {
      for (;;) {
        const next = this.queue[0];
        if (!next || next.after > this.parsed) break;
        this.queue.shift();
        next.run();
      }
    } finally {
      this.running = false;
    }
  }
}

/**
 * What changes what keys mean: a mark or report of shell integration (`OSC 133;…` and
 * `OSC 633;…`: a prompt, a command starting or ending), or a full-screen program starting or
 * ending (the alternate screen, `CSI ?1049h` and the older `?1047`, `?47`).
 */
// eslint-disable-next-line no-control-regex
const CHANGES_KEYS = /\x1b(?:\](?:133|633);|\[\?(?:1049|1047|47)[hl])/g;
/** The longest of them, less one: what a piece keeps of its end for the next. */
const CARRY = 7;

/**
 * Whether `data` (after `carry`, the end of the piece before it) has something that changes
 * what keys mean, and what to carry to the next piece.
 */
export function changesKeys(
  data: string | Uint8Array,
  carry: string,
): { found: boolean; carry: string } {
  const text = typeof data === 'string' ? data : ascii(data);
  const all = carry + text;
  let found = false;
  CHANGES_KEYS.lastIndex = 0;
  for (let m = CHANGES_KEYS.exec(all); m; m = CHANGES_KEYS.exec(all)) {
    // Not one the piece before had whole (it counted there).
    if (m.index + m[0].length > carry.length) {
      found = true;
      break;
    }
  }
  return { found, carry: all.slice(-CARRY) };
}

/** The bytes as characters, one each (the marks are ASCII; other bytes only need to stay apart). */
function ascii(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    out += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + 8192)));
  }
  return out;
}

/**
 * A question to the terminal, which it answers with bytes for the session: where the cursor is
 * (`CSI 6n`, `CSI ?6n`), its status (`CSI 5n`), what terminal it is (`CSI c`, `CSI >c`).
 */
// eslint-disable-next-line no-control-regex
const ASKS_TERMINAL = /\x1b\[(?:[56]n|\?6n|>?0?c)/g;
/** The longest of them, less one. */
const ASK_CARRY = 4;

/** Whether `data` (after `carry`) asks the terminal something, and what to carry to the next. */
export function asksTerminal(
  data: string | Uint8Array,
  carry: string,
): { found: boolean; carry: string } {
  const text = typeof data === 'string' ? data : ascii(data);
  const all = carry + text;
  let found = false;
  ASKS_TERMINAL.lastIndex = 0;
  for (let m = ASKS_TERMINAL.exec(all); m; m = ASKS_TERMINAL.exec(all)) {
    if (m.index + m[0].length > carry.length) {
      found = true;
      break;
    }
  }
  return { found, carry: all.slice(-ASK_CARRY) };
}

/**
 * Tells the terminal's answers (see `asksTerminal`) from keys typed: they come from its data
 * event as keys do, each at once as it parses the question (right after the handler here, in
 * its own). `answer` says whether data from that event is the answer to a question parsed
 * just before, and counts it: a key that waited for the output (see `KeyOrder.afterOutput`)
 * can be sent while the same piece is parsed, after the answer.
 */
export function watchAnswers(term: Terminal): { answer: () => boolean; dispose: () => void } {
  let due = 0;
  const asked = (answered: boolean) => {
    if (answered) {
      due++;
      // Anything left unanswered by the end of the parse is not answered.
      if (due === 1) {
        queueMicrotask(() => {
          due = 0;
        });
      }
    }
    // The terminal answers it as before.
    return false;
  };
  /** The status (`5`) and where the cursor is (`6`): what the terminal answers of `CSI n`. */
  const status = (params: (number | number[])[]) => params[0] === 5 || params[0] === 6;
  const handlers = [
    term.parser.registerCsiHandler({ final: 'n' }, (p) => asked(status(p))),
    term.parser.registerCsiHandler({ prefix: '?', final: 'n' }, (p) => asked(p[0] === 6)),
    // What terminal it is: answered for no parameter or 0.
    term.parser.registerCsiHandler({ final: 'c' }, (p) => asked(!p[0])),
    term.parser.registerCsiHandler({ prefix: '>', final: 'c' }, (p) => asked(!p[0])),
  ];
  return {
    answer: () => {
      if (due === 0) return false;
      due--;
      return true;
    },
    dispose: () => {
      for (const h of handlers) h.dispose();
    },
  };
}
