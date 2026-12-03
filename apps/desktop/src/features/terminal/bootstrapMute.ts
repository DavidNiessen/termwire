// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Hides loading shell integration into a running shell (over SSH): the loader line Termwire
 * types is echoed by the remote terminal before it can turn echo off, and the shell answers
 * with marks of its own. While integration loads, the session's output is held back here
 * instead of shown; the shell's "ready" mark is reported, and output is shown again from the
 * first prompt the integration draws, which takes the place of the prompt the loader was
 * typed at. What the integration reports just before that prompt (the cwd, the prompt's chips,
 * the title) is kept: without it the prompt and the file tree would wait for the next command.
 */

const READY = '\x1b]633;P;TermwireReady=';
const PROMPTS = ['\x1b]133;A', '\x1b]633;A'];
/** Bytes kept for finding marks split across chunks. */
const CARRY = 64;
/** Output held back at most; beyond it everything is shown (something else is going on). */
const MAX_HELD = 256 * 1024;
/** OSC sequences (`ESC ] … BEL` or `ESC ] … ESC \`). */
// eslint-disable-next-line no-control-regex
const OSC = /\x1b\]([^\x07\x1b]*)(?:\x07|\x1b\\)/g;

/**
 * The reports in `text` that hold state and print nothing: the cwd (OSC 7), the title and the
 * integration's properties (`633;P`). Command marks are left out (the loader is no command).
 */
function reports(text: string): string {
  let out = '';
  for (const m of text.matchAll(OSC)) {
    const body = m[1] ?? '';
    if (/^(?:[0127];|633;P;)/.test(body)) out += m[0];
  }
  return out;
}

/** Erases the line the cursor is on (the prompt the loader was typed at). */
export const ERASE_LINE = '\r\x1b[2K';

export interface MuteResult {
  /** The shell named itself (`bash`, `zsh`, `fish`, `powershell`). */
  ready?: string;
  /** What to show now (output is held back otherwise). */
  show?: Uint8Array;
  /** Done: output goes to the terminal again from here on. */
  done: boolean;
}

/** Byte-for-byte text (marks are ASCII), so string positions are byte positions. */
function latin1(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return s;
}

export class BootstrapMute {
  private phase: 'ready' | 'prompt' | 'done';
  private held: Uint8Array[] = [];
  private heldBytes = 0;
  /** The end of the output seen so far, for marks split across chunks. */
  private tail = '';
  /** Output since the ready mark (before the prompt), for the reports in it. */
  private sinceReady = '';

  /** `expectReady`: the loader reports the shell first (not cmd, which only marks prompts). */
  constructor(expectReady: boolean) {
    this.phase = expectReady ? 'ready' : 'prompt';
  }

  get done(): boolean {
    return this.phase === 'done';
  }

  feed(bytes: Uint8Array): MuteResult {
    if (this.phase === 'done') return { show: bytes, done: true };
    const text = this.tail + latin1(bytes);
    const offset = this.tail.length;
    const result: MuteResult = { done: false };
    let from = 0;
    if (this.phase === 'ready') {
      const at = text.indexOf(READY);
      if (at >= 0) {
        const start = at + READY.length;
        // The mark ends with BEL or ST (`ESC \`).
        const rest = text.slice(start);
        const ends = [rest.indexOf('\x07'), rest.indexOf('\x1b\\')].filter((i) => i >= 0);
        const end = ends.length > 0 ? Math.min(...ends) : -1;
        if (end >= 0) {
          result.ready = text.slice(start, start + end).trim();
          this.phase = 'prompt';
          from = start + end;
        }
      }
    }
    if (this.phase === 'prompt') {
      const hits = PROMPTS.map((p) => text.indexOf(p, from)).filter((i) => i >= 0);
      if (hits.length > 0) {
        // Shown from the integration's first prompt on, in place of the old prompt line, after
        // what the integration reported before it.
        const hit = Math.min(...hits);
        const before = reports(this.sinceReady + text.slice(Math.max(from, offset), hit));
        const at = Math.max(0, hit - offset);
        this.phase = 'done';
        this.held = [];
        this.sinceReady = '';
        return { ...result, show: joinShow(before, bytes.subarray(at)), done: true };
      }
      this.sinceReady += text.slice(Math.max(from, offset));
    }
    this.tail = text.slice(-CARRY);
    this.held.push(bytes);
    this.heldBytes += bytes.length;
    if (this.heldBytes > MAX_HELD) return { ...result, ...this.release() };
    return result;
  }

  /** Gives up: everything held back is shown (the shell did not answer as expected). */
  release(): MuteResult {
    if (this.phase === 'done') return { done: true };
    this.phase = 'done';
    const out = new Uint8Array(this.heldBytes);
    let n = 0;
    for (const b of this.held) {
      out.set(b, n);
      n += b.length;
    }
    this.held = [];
    this.sinceReady = '';
    return { show: out, done: true };
  }
}

/** The old prompt line erased, the reports (byte-for-byte text) and the rest of the output. */
function joinShow(reports: string, rest: Uint8Array): Uint8Array {
  const head = ERASE_LINE + reports;
  const out = new Uint8Array(head.length + rest.length);
  for (let i = 0; i < head.length; i++) out[i] = head.charCodeAt(i);
  out.set(rest, head.length);
  return out;
}

/** Whether the user can be left alone: a prompt with nothing typed and no key for a while. */
export function idleAtPrompt(
  line: string | null,
  lastTypedAt: number,
  now: number,
  quietMs = 1200,
): boolean {
  return line !== null && line.trim() === '' && now - lastTypedAt >= quietMs;
}
