// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The tmux control mode protocol (`tmux -CC`), as far as Termwire speaks it.
 *
 * tmux starts control mode with `ESC P 1000 p` and then writes lines: replies to commands
 * between `%begin` and `%end` / `%error`, and notifications such as `%output %1 …`,
 * `%layout-change @1 …` or `%window-add @2`. It ends with `%exit` and `ESC \`. Commands are
 * sent back as lines of text.
 *
 * See tmux(1), CONTROL MODE.
 */

const ENTER = [0x1b, 0x50, 0x31, 0x30, 0x30, 0x30, 0x70]; // ESC P 1000 p
const ST = [0x1b, 0x5c]; // ESC \
/** A control line longer than this is cut (tmux lines are bounded by pane output chunks). */
const MAX_LINE = 1024 * 1024;

export type SplitPart =
  | { kind: 'terminal'; data: Uint8Array }
  | { kind: 'enter' }
  | { kind: 'line'; line: Uint8Array }
  | { kind: 'exit' };

function indexOf(hay: Uint8Array, needle: number[], from: number): number {
  outer: for (let i = from; i <= hay.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

/**
 * Splits a session's output into what the terminal shows and the lines of tmux control mode.
 * Sequences split across chunks are handled: an incomplete start marker is held back.
 */
export class ControlSplitter {
  private control = false;
  /** Bytes held back: a possible start of the marker, or the current control line. */
  private pending = new Uint8Array(0);
  /** `%exit` was read: the next `ESC \` ends control mode. */
  private exiting = false;

  get active(): boolean {
    return this.control;
  }

  feed(chunk: Uint8Array): SplitPart[] {
    const data = concat(this.pending, chunk);
    this.pending = new Uint8Array(0);
    const out: SplitPart[] = [];
    let pos = 0;
    while (pos < data.length) {
      if (!this.control) {
        const at = indexOf(data, ENTER, pos);
        if (at < 0) {
          // Keep a possible beginning of the marker for the next chunk.
          const keep = partialSuffix(data, ENTER);
          const end = data.length - keep;
          if (end > pos) out.push({ kind: 'terminal', data: data.subarray(pos, end) });
          this.pending = data.slice(end);
          return out;
        }
        if (at > pos) out.push({ kind: 'terminal', data: data.subarray(pos, at) });
        out.push({ kind: 'enter' });
        this.control = true;
        this.exiting = false;
        pos = at + ENTER.length;
        continue;
      }
      if (this.exiting) {
        const st = indexOf(data, ST, pos);
        if (st < 0) {
          // Whatever tmux still prints before `ESC \` is not shown.
          this.pending =
            data.length - pos >= 1 && data[data.length - 1] === 0x1b
              ? data.slice(-1)
              : new Uint8Array(0);
          return out;
        }
        out.push({ kind: 'exit' });
        this.control = false;
        this.exiting = false;
        pos = st + ST.length;
        continue;
      }
      const nl = data.indexOf(0x0a, pos);
      if (nl < 0) {
        this.pending =
          data.length - pos > MAX_LINE ? data.slice(pos, pos + MAX_LINE) : data.slice(pos);
        return out;
      }
      let end = nl;
      if (end > pos && data[end - 1] === 0x0d) end--;
      const line = data.subarray(pos, end);
      pos = nl + 1;
      // `%exit` (with or without a reason) is the last line; `ESC \` follows.
      if (startsWithAscii(line, '%exit')) this.exiting = true;
      out.push({ kind: 'line', line });
    }
    return out;
  }
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b;
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

/** How many bytes at the end of `data` are the start of `needle`. */
function partialSuffix(data: Uint8Array, needle: number[]): number {
  for (let n = Math.min(needle.length - 1, data.length); n > 0; n--) {
    let ok = true;
    for (let j = 0; j < n; j++) {
      if (data[data.length - n + j] !== needle[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return n;
  }
  return 0;
}

function startsWithAscii(line: Uint8Array, prefix: string): boolean {
  if (line.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) if (line[i] !== prefix.charCodeAt(i)) return false;
  return true;
}

/** The ASCII text of a line (control lines other than `%output` are plain text). */
export function lineText(line: Uint8Array): string {
  return new TextDecoder().decode(line);
}

/** Decodes the data of `%output`: `\ooo` octal escapes stand for bytes. */
export function decodeOutput(data: Uint8Array): Uint8Array {
  const out = new Uint8Array(data.length);
  let n = 0;
  for (let i = 0; i < data.length; i++) {
    const b = data[i] ?? 0;
    if (
      b === 0x5c &&
      i + 3 < data.length &&
      isOctal(data[i + 1]) &&
      isOctal(data[i + 2]) &&
      isOctal(data[i + 3])
    ) {
      out[n++] =
        ((data[i + 1] ?? 0) - 48) * 64 + ((data[i + 2] ?? 0) - 48) * 8 + ((data[i + 3] ?? 0) - 48);
      i += 3;
    } else {
      out[n++] = b;
    }
  }
  return out.subarray(0, n);
}

function isOctal(b: number | undefined): boolean {
  return b !== undefined && b >= 0x30 && b <= 0x37;
}

export type Notification =
  | { kind: 'begin'; flags: number }
  | { kind: 'end'; error: boolean }
  | { kind: 'output'; pane: string; data: Uint8Array }
  | { kind: 'windowAdd'; window: string }
  | { kind: 'windowClose'; window: string }
  | { kind: 'windowRenamed'; window: string; name: string }
  | { kind: 'layoutChange'; window: string; layout: string }
  | { kind: 'windowPaneChanged'; window: string; pane: string }
  | { kind: 'sessionWindowChanged'; window: string }
  | { kind: 'sessionChanged'; name: string }
  | { kind: 'exit'; reason: string }
  | { kind: 'other'; text: string };

/** What a control line says (a line inside a reply is `other`). */
export function parseLine(line: Uint8Array): Notification {
  if (startsWithAscii(line, '%output ')) {
    // `%output %<pane> <data>`: the data are bytes, not text.
    const space = line.indexOf(0x20, 8);
    const pane = lineText(line.subarray(8, space < 0 ? line.length : space));
    return {
      kind: 'output',
      pane,
      data: decodeOutput(space < 0 ? new Uint8Array(0) : line.subarray(space + 1)),
    };
  }
  const text = lineText(line);
  const [word = '', ...args] = text.split(' ');
  switch (word) {
    case '%begin':
      return { kind: 'begin', flags: Number(args[2] ?? 0) };
    case '%end':
      return { kind: 'end', error: false };
    case '%error':
      return { kind: 'end', error: true };
    case '%window-add':
      return { kind: 'windowAdd', window: args[0] ?? '' };
    case '%window-close':
    case '%unlinked-window-close':
      return { kind: 'windowClose', window: args[0] ?? '' };
    case '%window-renamed':
      return { kind: 'windowRenamed', window: args[0] ?? '', name: args.slice(1).join(' ') };
    case '%layout-change':
      return { kind: 'layoutChange', window: args[0] ?? '', layout: args[1] ?? '' };
    case '%window-pane-changed':
      return { kind: 'windowPaneChanged', window: args[0] ?? '', pane: args[1] ?? '' };
    case '%session-window-changed':
      return { kind: 'sessionWindowChanged', window: args[1] ?? '' };
    case '%session-changed':
      return { kind: 'sessionChanged', name: args.slice(1).join(' ') };
    case '%exit':
      return { kind: 'exit', reason: args.join(' ') };
    default:
      return { kind: 'other', text };
  }
}

/** A pane in a window layout, in cells. */
export interface LayoutPane {
  pane: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The panes of a tmux layout string, e.g. `b25d,80x24,0,0{40x24,0,0,1,39x24,41,0,2}`:
 * `WxH,X,Y` cells, then a pane number, or `{…}` (side by side) or `[…]` (stacked) children.
 */
export function parseLayout(layout: string): LayoutPane[] {
  // The checksum comes first.
  const body = layout.replace(/^[0-9a-f]{4},/, '');
  const panes: LayoutPane[] = [];
  let i = 0;
  const num = () => {
    const start = i;
    while (i < body.length && /\d/.test(body.charAt(i))) i++;
    return Number(body.slice(start, i));
  };
  const cell = (): void => {
    const width = num();
    i++; // x
    const height = num();
    i++; // ,
    const x = num();
    i++; // ,
    const y = num();
    const c = body.charAt(i);
    if (c === ',') {
      i++;
      panes.push({ pane: `%${String(num())}`, x, y, width, height });
    } else if (c === '{' || c === '[') {
      const close = c === '{' ? '}' : ']';
      i++;
      for (;;) {
        cell();
        if (body.charAt(i) === ',') i++;
        else if (body.charAt(i) === close) {
          i++;
          break;
        } else break;
      }
    }
  };
  if (body) cell();
  return panes.filter((p) => Number.isFinite(p.width) && p.width > 0 && p.height > 0);
}

/** A command argument quoted for tmux (single quotes; `'` itself escaped). */
export function quote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

/** Bytes per `send-keys` command (hex doubles them; tmux reads lines of up to 16 KiB). */
const KEYS_PER_COMMAND = 1024;

/** `send-keys` commands that type `data` (UTF-8) into `pane`, as hex so any byte goes. */
export function sendKeysCommands(pane: string, data: string): string[] {
  const bytes = new TextEncoder().encode(data);
  const out: string[] = [];
  for (let i = 0; i < bytes.length; i += KEYS_PER_COMMAND) {
    const hex = [...bytes.subarray(i, i + KEYS_PER_COMMAND)]
      .map((b) => b.toString(16).padStart(2, '0'))
      .join(' ');
    out.push(`send-keys -t ${pane} -H ${hex}`);
  }
  return out;
}
