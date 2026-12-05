// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Terminal colour codes (ANSI SGR) in program output — notebook tracebacks and streams, what a
 * PowerShell job wrote — as styled segments: the 16 standard colours by index (styled by the
 * `ansi-*` classes in notebooks), 256-colour and true-colour codes as CSS colours, bold, dim,
 * italic and underline. Other escape sequences (cursor movement, titles…) are dropped.
 */

export interface AnsiSegment {
  text: string;
  /** 0–15 for the standard colours, a CSS colour otherwise. */
  fg?: number | string;
  bg?: number | string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  inverse?: boolean;
}

type Style = Omit<AnsiSegment, 'text'>;

const CUBE = [0, 95, 135, 175, 215, 255];

/** The CSS colour (or standard index) of 256-colour code `n`. */
export function color256(n: number): number | string {
  if (n < 16) return n;
  if (n < 232) {
    const i = n - 16;
    const r = CUBE[Math.floor(i / 36)] ?? 0;
    const g = CUBE[Math.floor(i / 6) % 6] ?? 0;
    const b = CUBE[i % 6] ?? 0;
    return `rgb(${String(r)}, ${String(g)}, ${String(b)})`;
  }
  const v = 8 + (n - 232) * 10;
  return `rgb(${String(v)}, ${String(v)}, ${String(v)})`;
}

/** Applies the parameters of one SGR sequence (`1;31`) to `style`. */
function apply(style: Style, params: number[]): Style {
  let s = { ...style };
  if (params.length === 0) params = [0];
  for (let i = 0; i < params.length; i++) {
    const p = params[i] ?? 0;
    if (p === 0) s = {};
    else if (p === 1) s.bold = true;
    else if (p === 2) s.dim = true;
    else if (p === 3) s.italic = true;
    else if (p === 4) s.underline = true;
    else if (p === 7) s.inverse = true;
    else if (p === 22) {
      delete s.bold;
      delete s.dim;
    } else if (p === 23) delete s.italic;
    else if (p === 24) delete s.underline;
    else if (p === 27) delete s.inverse;
    else if (p >= 30 && p <= 37) s.fg = p - 30;
    else if (p >= 90 && p <= 97) s.fg = p - 90 + 8;
    else if (p === 39) delete s.fg;
    else if (p >= 40 && p <= 47) s.bg = p - 40;
    else if (p >= 100 && p <= 107) s.bg = p - 100 + 8;
    else if (p === 49) delete s.bg;
    else if (p === 38 || p === 48) {
      const mode = params[i + 1];
      let c: number | string | undefined;
      if (mode === 5 && params[i + 2] !== undefined) {
        c = color256(Math.min(255, params[i + 2] ?? 0));
        i += 2;
      } else if (mode === 2 && params[i + 4] !== undefined) {
        const [r, g, b] = [params[i + 2], params[i + 3], params[i + 4]].map((v) =>
          Math.min(255, v ?? 0),
        );
        c = `rgb(${String(r)}, ${String(g)}, ${String(b)})`;
        i += 4;
      } else {
        break;
      }
      if (p === 38) s.fg = c;
      else s.bg = c;
    }
    // Unknown codes are ignored.
  }
  return s;
}

// SGR sequences are kept; every other CSI, OSC or two-character escape is removed.
const ESCAPES =
  // eslint-disable-next-line no-control-regex
  /\x1b\[([0-9;:]*)m|\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[@-Z\\-_]?/g;

/** `text` split into styled segments (escape codes removed). */
export function ansiToSegments(text: string): AnsiSegment[] {
  const out: AnsiSegment[] = [];
  let style: Style = {};
  let last = 0;
  const push = (t: string) => {
    if (!t) return;
    const prev = out.at(-1);
    if (prev && sameStyle(prev, style)) prev.text += t;
    else out.push({ text: t, ...style });
  };
  for (const m of text.matchAll(ESCAPES)) {
    push(text.slice(last, m.index));
    last = m.index + m[0].length;
    const params = m[1];
    if (params !== undefined) {
      const nums = params === '' ? [] : params.split(/[;:]/).map((p) => Number(p) || 0);
      style = apply(style, nums);
    }
  }
  push(text.slice(last));
  return out;
}

function sameStyle(a: AnsiSegment, b: Style): boolean {
  return (
    a.fg === b.fg &&
    a.bg === b.bg &&
    a.bold === b.bold &&
    a.dim === b.dim &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.inverse === b.inverse
  );
}

/** `text` without escape codes. */
export function stripAnsi(text: string): string {
  return ansiToSegments(text)
    .map((s) => s.text)
    .join('');
}
