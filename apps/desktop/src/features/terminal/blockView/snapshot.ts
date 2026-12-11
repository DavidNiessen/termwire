// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Captures rows of the terminal as styled lines, for blocks rendered outside the terminal:
 * each row's cells become runs of text with their colours and attributes (resolved against the
 * theme, so a block keeps how it looked), and rows the terminal wrapped are joined into one
 * logical line, which the block view wraps again at its own width.
 */
import type { IBuffer, IBufferCell, ITheme } from '@xterm/xterm';

import { mix } from '@/features/appearance/color';

import { readableText } from '../contrast';

/**
 * A colour as the terminal holds it, resolved when drawn (so a theme change recolours it): a
 * CSS colour (true colour), an index into the 256-colour palette, or [`DEFAULT_FG`] /
 * [`DEFAULT_BG`] (inverse video swaps the defaults in).
 */
export type Colour = string | number;
export const DEFAULT_FG = -1;
export const DEFAULT_BG = -2;

/** The colours a [`Colour`] is resolved against. */
export interface ColourScheme {
  palette: string[];
  foreground: string;
  background: string;
  /**
   * The minimum contrast the terminal keeps text at (`minimumContrastRatio`), which the cards
   * keep too; 1 draws the colours as they are.
   */
  minimumContrast: number;
  /**
   * What text on the default background is measured against (`#rrggbb`): the background, or
   * about the colour that shows through a see-through one.
   */
  behind: string;
}

/** The CSS colour of `c` in `scheme`. */
export function resolveColour(c: Colour, scheme: ColourScheme): string {
  if (typeof c === 'string') return c;
  if (c === DEFAULT_FG) return scheme.foreground;
  if (c === DEFAULT_BG) return scheme.background;
  return scheme.palette[c] ?? scheme.foreground;
}

const HEX6 = /^#[0-9a-f]{6}$/i;

/**
 * The CSS colour a run's text is drawn in, as the terminal draws it: at the scheme's minimum
 * contrast against the run's background, dim text half-way to it and then at 3:1 (see
 * `../contrast.ts`). `undefined` when it is the default foreground as it is (the card's own
 * colour applies).
 */
export function textColour(s: RunStyle, scheme: ColourScheme): string | undefined {
  const fg = s.fg !== undefined ? resolveColour(s.fg, scheme) : scheme.foreground;
  const bg = s.bg !== undefined ? resolveColour(s.bg, scheme) : scheme.behind;
  const readable =
    HEX6.test(fg) && HEX6.test(bg) ? readableText(fg, bg, scheme.minimumContrast, s.dim) : null;
  if (readable !== null)
    return s.fg === undefined && !s.dim && readable === fg ? undefined : readable;
  // As it is: dim fades the text, not its background (opacity would fade both, and on Windows
  // draws a dark box behind it over the app's translucent panels).
  const own = s.fg !== undefined ? fg : undefined;
  return s.dim ? `color-mix(in srgb, ${own ?? 'currentColor'} 55%, transparent)` : own;
}

/**
 * How much of the text colour, and of the failure colour (red), the cards' states lay over their
 * background: `.vp-card[data-selected]` and `.vp-card-failed` in styles/index.css.
 */
export const CARD_WASH = 0.06;

/**
 * `scheme` for the cards: text measured against a selected failed card's background, the most
 * washed one, so it keeps the minimum contrast in every state of a card and not only on the
 * bare background. Unchanged where the colours are not opaque hex codes.
 */
export function cardColourScheme(scheme: ColourScheme): ColourScheme {
  const red = scheme.palette[1];
  if (!HEX6.test(scheme.behind) || !HEX6.test(scheme.foreground) || !red || !HEX6.test(red)) {
    return scheme;
  }
  const failed = mix(scheme.behind, red, CARD_WASH);
  return { ...scheme, behind: mix(failed, scheme.foreground, CARD_WASH).slice(0, 7) };
}

/** The palette as text colours on the default background (see `textColour`). */
export function textPalette(scheme: ColourScheme): string[] {
  return scheme.palette.map((_, i) => textColour({ fg: i }, scheme) ?? scheme.foreground);
}

export interface RunStyle {
  /** Absent means the default foreground or background. */
  fg?: Colour;
  bg?: Colour;
  bold?: boolean;
  italic?: boolean;
  dim?: boolean;
  underline?: boolean;
  strike?: boolean;
  overline?: boolean;
  /** Drawn in the background colour (concealed text). */
  hidden?: boolean;
}

export interface StyledRun {
  text: string;
  style: RunStyle;
}

/** An inline image (Sixel, iTerm2) drawn over the cells of a line and the rows below it. */
export interface LineImage {
  /** A data URL. */
  src: string;
  /** Column it starts at, and its size in cells. */
  col: number;
  cols: number;
  rows: number;
}

export interface StyledLine {
  runs: StyledRun[];
  /** Images that start on this line. */
  images?: LineImage[];
  /** A blank line an image above covers (drawn by the image). */
  covered?: boolean;
}

/** The 256-colour palette of `theme`: its 16 ANSI colours, the 6×6×6 cube and the greys. */
export function palette(theme: ITheme): string[] {
  const ansi = [
    theme.black ?? '#000000',
    theme.red ?? '#cd3131',
    theme.green ?? '#0dbc79',
    theme.yellow ?? '#e5e510',
    theme.blue ?? '#2472c8',
    theme.magenta ?? '#bc3fbc',
    theme.cyan ?? '#11a8cd',
    theme.white ?? '#e5e5e5',
    theme.brightBlack ?? '#666666',
    theme.brightRed ?? '#f14c4c',
    theme.brightGreen ?? '#23d18b',
    theme.brightYellow ?? '#f5f543',
    theme.brightBlue ?? '#3b8eea',
    theme.brightMagenta ?? '#d670d6',
    theme.brightCyan ?? '#29b8db',
    theme.brightWhite ?? '#e5e5e5',
  ];
  const out = [...ansi];
  const steps = [0, 95, 135, 175, 215, 255];
  const hex = (n: number) => n.toString(16).padStart(2, '0');
  for (let r = 0; r < 6; r++) {
    for (let g = 0; g < 6; g++) {
      for (let b = 0; b < 6; b++) {
        out.push(`#${hex(steps[r] ?? 0)}${hex(steps[g] ?? 0)}${hex(steps[b] ?? 0)}`);
      }
    }
  }
  for (let i = 0; i < 24; i++) {
    const v = 8 + i * 10;
    out.push(`#${hex(v)}${hex(v)}${hex(v)}`);
  }
  return out;
}

export interface SnapshotOptions {
  /** Bold text in the bright variant of the first 8 colours (xterm's `drawBoldTextInBrightColors`). */
  brightBold: boolean;
  /** The inline image drawn at a cell (absent while the terminal holds none). */
  imageAt?: (x: number, y: number) => HTMLCanvasElement | undefined;
}

function colour(
  mode: 'fg' | 'bg',
  cell: IBufferCell,
  o: SnapshotOptions,
  bold: boolean,
): Colour | undefined {
  const isRgb = mode === 'fg' ? cell.isFgRGB() : cell.isBgRGB();
  const isPalette = mode === 'fg' ? cell.isFgPalette() : cell.isBgPalette();
  const value = mode === 'fg' ? cell.getFgColor() : cell.getBgColor();
  if (isRgb) return `#${value.toString(16).padStart(6, '0')}`;
  if (isPalette) return mode === 'fg' && bold && o.brightBold && value < 8 ? value + 8 : value;
  return undefined;
}

function styleOf(cell: IBufferCell, o: SnapshotOptions): RunStyle {
  const bold = cell.isBold() !== 0;
  let fg = colour('fg', cell, o, bold);
  let bg = colour('bg', cell, o, bold);
  if (cell.isInverse()) {
    [fg, bg] = [bg ?? DEFAULT_BG, fg ?? DEFAULT_FG];
  }
  const style: RunStyle = {};
  if (fg !== undefined) style.fg = fg;
  if (bg !== undefined) style.bg = bg;
  if (bold) style.bold = true;
  if (cell.isItalic()) style.italic = true;
  if (cell.isDim()) style.dim = true;
  if (cell.isUnderline()) style.underline = true;
  if (cell.isStrikethrough()) style.strike = true;
  if (cell.isOverline()) style.overline = true;
  if (cell.isInvisible()) style.hidden = true;
  return style;
}

function sameStyle(a: RunStyle, b: RunStyle): boolean {
  return (
    a.fg === b.fg &&
    a.bg === b.bg &&
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.dim === b.dim &&
    a.underline === b.underline &&
    a.strike === b.strike &&
    a.overline === b.overline &&
    a.hidden === b.hidden
  );
}

/** Whether a run shows nothing but blank cells in the default background. */
const blankTail = (run: StyledRun) => run.style.bg === undefined && !run.text.trim();

/**
 * The rows `from` to `to` (exclusive, absolute buffer rows) as logical lines: a row the
 * terminal wrapped continues the line before it. Blank cells at the end of a line are left out.
 * The first row starts at column `fromCol` (output that began after a prompt on the same row),
 * and the last one ends before column `toCol` (where such output began).
 */
export function snapshotLines(
  buf: IBuffer,
  from: number,
  to: number,
  o: SnapshotOptions,
  fromCol = 0,
  toCol?: number,
): StyledLine[] {
  const lines: StyledLine[] = [];
  const cell = buf.getNullCell();
  /**
   * Images: the line each starts on and the cells it covers. The terminal hands out a new
   * canvas per cell, so an image is the run of image cells that starts at the same column on
   * consecutive rows.
   */
  const images: {
    canvas: HTMLCanvasElement;
    line: StyledLine;
    col: number;
    right: number;
    top: number;
    bottom: number;
  }[] = [];
  /** The images that reach the previous row, by start column. */
  let open = new Map<number, (typeof images)[number]>();
  /** The line each row belongs to. */
  const rowLine: StyledLine[] = [];
  for (let y = Math.max(0, from); y < Math.min(to, buf.length); y++) {
    const row = buf.getLine(y);
    if (!row) continue;
    let line = lines[lines.length - 1];
    if (!row.isWrapped || !line) {
      line = { runs: [] };
      lines.push(line);
    }
    rowLine[y] = line;
    if (o.imageAt) {
      const next = new Map<number, (typeof images)[number]>();
      let start = -1;
      for (let x = 0; x <= row.length; x++) {
        const canvas = x < row.length ? o.imageAt(x, y) : undefined;
        if (canvas && start < 0) {
          start = x;
          const above = open.get(x);
          if (above) {
            above.bottom = y;
            next.set(x, above);
          } else {
            const image = { canvas, line, col: x, right: x, top: y, bottom: y };
            images.push(image);
            next.set(x, image);
          }
        }
        if (canvas) {
          const image = next.get(start);
          if (image) image.right = Math.max(image.right, x);
        } else start = -1;
      }
      open = next;
    }
    const end = y === to - 1 && toCol !== undefined ? Math.min(toCol, row.length) : row.length;
    for (let x = y === from ? fromCol : 0; x < end; x++) {
      row.getCell(x, cell);
      // The second cell of a wide character is empty.
      if (cell.getWidth() === 0) continue;
      const text = cell.getChars() || ' ';
      const style = styleOf(cell, o);
      const last = line.runs[line.runs.length - 1];
      if (last && sameStyle(last.style, style)) last.text += text;
      else line.runs.push({ text, style });
    }
  }
  for (const at of images) {
    let src = '';
    try {
      src = at.canvas.toDataURL('image/png');
    } catch {
      continue;
    }
    (at.line.images ??= []).push({
      src,
      col: at.col,
      cols: at.right - at.col + 1,
      rows: at.bottom - at.top + 1,
    });
    for (let y = at.top + 1; y <= at.bottom; y++) {
      const line = rowLine[y];
      if (line && line !== at.line) line.covered = true;
    }
  }
  for (const line of lines) {
    // Trailing blanks are padding of the row, not text.
    while (line.runs.length > 0) {
      const last = line.runs[line.runs.length - 1];
      if (!last) break;
      if (blankTail(last)) {
        line.runs.pop();
        continue;
      }
      if (last.style.bg === undefined) last.text = last.text.replace(/\s+$/, '');
      break;
    }
  }
  // A covered line with text on it (beside the image) is shown after all.
  for (const line of lines) {
    if (line.covered && line.runs.some((r) => r.text.trim())) delete line.covered;
  }
  return lines;
}

/** The plain text of styled lines. */
export function plainText(lines: StyledLine[]): string {
  return lines.map((l) => l.runs.map((r) => r.text).join('')).join('\n');
}

/** Lines with nothing on them at the end are dropped. */
export function trimEnd(lines: StyledLine[]): StyledLine[] {
  let n = lines.length;
  const blank = (l: StyledLine | undefined) =>
    !l?.images?.length && !l?.runs.some((r) => r.text.trim() || r.style.bg !== undefined);
  while (n > 0 && blank(lines[n - 1])) n--;
  return lines.slice(0, n);
}
