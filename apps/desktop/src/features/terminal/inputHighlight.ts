// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Colours the command line while it is typed (see
 * [`TOKEN_STYLE`]), using xterm decorations over the cells: the shell's own echo is never
 * changed, so line editing, history and the shell's completion keep working. A command that
 * does not exist gets a dashed red underline, but only once its word is finished: the cursor
 * left it, or typing paused.
 *
 * Only input the shell marked as such (OSC 133;B, from shell integration) is coloured. Without
 * that mark there is no telling the command line from program output that looks like one.
 */
import type { IDecoration, ITheme, Terminal } from '@xterm/xterm';

import type { ShellDialect } from '@/lib/ipc';

import type { Autocomplete } from './autocomplete/controller';
import type { BoxStyle } from './inputBox';
import { TOKEN_STYLE, tokenizeLine, type AnsiColor, type Known, type Shapes } from './syntax';

/** Decorations kept for command lines that already ran. */
const MAX_FROZEN = 3000;
/** A pause this long finishes the word being typed (an unknown command is then underlined). */
export const SETTLE_MS = 600;
/** The class of the unknown-command underline (styled in `index.css`). */
const ERROR_CLASS = 'tw-input-error';

/** Disposes a decoration and its marker (xterm keeps a marker alive on its own). */
export function disposeDecoration(d: IDecoration): void {
  d.dispose();
  d.marker.dispose();
}

export interface InputHighlighter {
  /** Call after the user typed something. */
  noteTyping: () => void;
  /** Keeps the colours of the line that was just run (on OSC 133;C). */
  freeze: () => void;
  /** Removes the colours of the line being typed. */
  clear: () => void;
  /** Repaints, e.g. after the subcommand specs loaded. */
  refresh: () => void;
  /**
   * The colours of one line of the command edited in the app (`cursor` in that line, -1: not
   * in it), which the input box draws (see `inputBox.ts`): the terminal's cells are empty there.
   */
  styles: (line: string, cursor: number) => BoxStyle[];
  dispose: () => void;
}

function isWide(ch: string): boolean {
  const c = ch.codePointAt(0) ?? 0;
  return (
    (c >= 0x1100 && c <= 0x115f) ||
    (c >= 0x2e80 && c <= 0xa4cf) ||
    (c >= 0xac00 && c <= 0xd7a3) ||
    (c >= 0xf900 && c <= 0xfaff) ||
    (c >= 0xfe30 && c <= 0xfe4f) ||
    (c >= 0xff00 && c <= 0xff60) ||
    (c >= 0xffe0 && c <= 0xffe6) ||
    (c >= 0x1f300 && c <= 0x1faff) ||
    (c >= 0x20000 && c <= 0x3fffd)
  );
}

/** Terminal columns taken by `s`. */
export function columns(s: string): number {
  let n = 0;
  for (const ch of s) n += isWide(ch) ? 2 : 1;
  return n;
}

/** `#rgb`/`#rrggbbaa` → `#rrggbb` (decorations only take that form). */
export function solidColor(c: string | undefined): string | null {
  if (!c) return null;
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(c.trim());
  if (!m?.[1]) return null;
  const h = m[1];
  if (h.length === 3) return `#${h.replace(/./g, (x) => x + x)}`;
  return `#${h.slice(0, 6)}`;
}

/**
 * Cell segments `(row, col, width)` covering `text[start, end)`, for a line whose first
 * character is at absolute row `row0`, column `col0` in a terminal `cols` wide.
 */
export function segments(
  text: string,
  start: number,
  end: number,
  row0: number,
  col0: number,
  cols: number,
): { row: number; col: number; width: number }[] {
  const out: { row: number; col: number; width: number }[] = [];
  let offset = col0 + columns(text.slice(0, start));
  let remaining = columns(text.slice(start, end));
  while (remaining > 0 && cols > 0) {
    const row = row0 + Math.floor(offset / cols);
    const col = offset % cols;
    const width = Math.min(remaining, cols - col);
    out.push({ row, col, width });
    offset += width;
    remaining -= width;
  }
  return out;
}

export function attachInputHighlight(
  term: Terminal,
  deps: {
    enabled: () => boolean;
    ac: Autocomplete;
    known: Known;
    /** The shell's quoting rules. */
    dialect?: () => ShellDialect;
    /** Subcommand specs (may be empty until they load). */
    shapes?: Shapes;
    /** Whether `# …` asks the AI (otherwise it is a shell comment). */
    aiPrompt?: () => boolean;
    /** The input box shows the command (it is coloured there, see `styles`). */
    boxed?: () => boolean;
    /** The colours of the input box changed (a word was finished, the specs loaded). */
    onBoxStyles?: () => void;
  },
): InputHighlighter {
  /** A decoration with the text it covers, to tell when that text is gone. */
  interface Kept {
    deco: IDecoration;
    x: number;
    width: number;
    text: string;
  }
  let live: Kept[] = [];
  let frozen: Kept[] = [];
  /** The text in `width` cells from column `x` of buffer row `line`. */
  const cellsAt = (line: number, x: number, width: number) =>
    term.buffer.active.getLine(line)?.translateToString(true, x, x + width) ?? '';
  /**
   * Drops decorations whose text is no longer there: the screen was cleared (`clear`, `cls`,
   * Ctrl+L) or the line redrawn in place, which keeps the rows (and their markers) but not
   * what was on them. Only rows of the screen can change that way; scrollback stays.
   */
  const prune = (list: Kept[]): Kept[] => {
    const top = term.buffer.active.baseY;
    return list.filter((k) => {
      const line = k.deco.marker.line;
      if (k.deco.isDisposed || k.deco.marker.isDisposed) return false;
      if (line < top || cellsAt(line, k.x, k.width) === k.text) return true;
      disposeDecoration(k.deco);
      return false;
    });
  };
  let lastKey = '';
  let frame = 0;
  /** The word being typed counts as finished (paused, or the line runs). */
  let settled = true;
  let settleTimer: ReturnType<typeof setTimeout> | null = null;

  const clear = () => {
    for (const k of live) disposeDecoration(k.deco);
    live = [];
    lastKey = '';
  };

  const paint = () => {
    frame = 0;
    if (!deps.enabled()) {
      clear();
      return;
    }
    if (deps.boxed?.()) {
      clear();
      deps.onBoxStyles?.();
      return;
    }
    // Only a line the shell marked as input; anything else may be program output.
    const mark = deps.ac.inputMark();
    if (!mark) return;
    const input = deps.ac.layout();
    // No readable line (e.g. the cursor just left it on Enter): keep the colours as they are.
    if (!input) return;
    if (!input.line.trim()) {
      clear();
      return;
    }
    const buf = term.buffer.active;
    const cursorRow = buf.baseY + buf.cursorY;
    const theme: ITheme = term.options.theme ?? {};
    const color = (name: AnsiColor | null) => (name ? solidColor(theme[name]) : null);
    const dialect = deps.dialect?.() ?? 'posix';
    const aiPrompt = deps.aiPrompt?.() ?? false;
    const palette = [
      theme.green,
      theme.blue,
      theme.magenta,
      theme.cyan,
      theme.red,
      theme.brightBlack,
    ].join();
    const starts = input.starts.map((p) => `${String(p.row)},${String(p.col)}`).join(' ');
    const key = [starts, input.line, input.cursor, settled, dialect, aiPrompt, palette]
      .map(String)
      .join('\u0000');
    if (key === lastKey) return;
    clear();
    lastKey = key;
    const red = color('red') ?? '#e05561';
    // The whole command read at once (a line continued by the escape character goes on in the
    // next one), each of its lines painted where it starts on screen.
    const all = tokenizeLine(input.line, deps.known, settled ? -1 : input.cursor, dialect, {
      shapes: deps.shapes,
      aiPrompt,
    });
    let at = 0;
    for (const [i, text] of input.line.split('\n').entries()) {
      const start = input.starts[i];
      const end = at + text.length;
      if (start) {
        const tokens = all
          .filter((t) => t.start < end && t.end > at)
          .map((t) => ({
            ...t,
            start: Math.max(t.start, at) - at,
            end: Math.min(t.end, end) - at,
          }));
        paintTokens(text, tokens, start.row, start.col, cursorRow, red, color);
      }
      at = end + 1;
    }
  };

  const paintTokens = (
    text: string,
    tokens: ReturnType<typeof tokenizeLine>,
    row0: number,
    col0: number,
    cursorRow: number,
    red: string,
    color: (name: AnsiColor | null) => string | null,
  ) => {
    for (const t of tokens) {
      const style = TOKEN_STYLE[t.kind];
      const fg = color(style.color);
      if (!fg && !style.error) continue;
      for (const seg of segments(text, t.start, t.end, row0, col0, term.cols)) {
        const marker = term.registerMarker(seg.row - cursorRow);
        const deco = term.registerDecoration({
          marker,
          x: seg.col,
          width: seg.width,
          ...(fg ? { foregroundColor: fg } : {}),
          layer: 'top',
        });
        if (!deco) {
          marker.dispose();
          continue;
        }
        if (style.error) {
          deco.onRender((el) => {
            el.classList.add(ERROR_CLASS);
            el.style.setProperty('--tw-input-error', red);
          });
        }
        live.push({
          deco,
          x: seg.col,
          width: seg.width,
          text: cellsAt(marker.line, seg.col, seg.width),
        });
      }
    }
  };

  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(paint);
  };
  const sub = term.onWriteParsed(() => {
    if (frozen.length > 0) frozen = prune(frozen);
    schedule();
  });
  const stopSettling = () => {
    if (settleTimer) clearTimeout(settleTimer);
    settleTimer = null;
  };

  return {
    noteTyping: () => {
      settled = false;
      stopSettling();
      settleTimer = setTimeout(() => {
        settleTimer = null;
        settled = true;
        schedule();
      }, SETTLE_MS);
      schedule();
    },
    freeze: () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      stopSettling();
      // The line is complete now: paint it as such (while the shell still shows it as input),
      // then keep those colours.
      settled = true;
      paint();
      frozen.push(...live);
      live = [];
      lastKey = '';
      if (frozen.length > MAX_FROZEN) {
        for (const k of frozen.splice(0, frozen.length - MAX_FROZEN)) disposeDecoration(k.deco);
      }
    },
    clear,
    refresh: () => {
      lastKey = '';
      schedule();
    },
    styles: (line, cursor) => {
      if (!deps.enabled() || !line.trim()) return [];
      const theme: ITheme = term.options.theme ?? {};
      const color = (name: AnsiColor | null) => (name ? solidColor(theme[name]) : null);
      const tokens = tokenizeLine(
        line,
        deps.known,
        settled ? -1 : cursor,
        deps.dialect?.() ?? 'posix',
        { shapes: deps.shapes, aiPrompt: deps.aiPrompt?.() ?? false },
      );
      return tokens.flatMap((t) => {
        const style = TOKEN_STYLE[t.kind];
        const fg = color(style.color);
        return fg || style.error
          ? [{ start: t.start, end: t.end, color: fg, error: Boolean(style.error) }]
          : [];
      });
    },
    dispose: () => {
      if (frame) cancelAnimationFrame(frame);
      stopSettling();
      sub.dispose();
      clear();
      for (const k of frozen) disposeDecoration(k.deco);
      frozen = [];
    },
  };
}
