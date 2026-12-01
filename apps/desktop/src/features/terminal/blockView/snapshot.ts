// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Captures rows of the terminal as styled lines, for blocks rendered outside the terminal:
 * each row's cells become runs of text with their colours and attributes (resolved against the
 * theme, so a block keeps how it looked), and rows the terminal wrapped are joined into one
 * logical line, which the block view wraps again at its own width.
 */
import type { IBuffer, IBufferCell, ITheme } from '@xterm/xterm';

export interface RunStyle {
  /** CSS colours; absent means the default foreground or background. */
  fg?: string;
  bg?: string;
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

export interface StyledLine {
  runs: StyledRun[];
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
  palette: string[];
  /** Default colours, for inverse video. */
  foreground: string;
  background: string;
  /** Bold text in the bright variant of the first 8 colours (xterm's `drawBoldTextInBrightColors`). */
  brightBold: boolean;
}

function colour(
  mode: 'fg' | 'bg',
  cell: IBufferCell,
  o: SnapshotOptions,
  bold: boolean,
): string | undefined {
  const isRgb = mode === 'fg' ? cell.isFgRGB() : cell.isBgRGB();
  const isPalette = mode === 'fg' ? cell.isFgPalette() : cell.isBgPalette();
  const value = mode === 'fg' ? cell.getFgColor() : cell.getBgColor();
  if (isRgb) return `#${value.toString(16).padStart(6, '0')}`;
  if (isPalette) {
    const index = mode === 'fg' && bold && o.brightBold && value < 8 ? value + 8 : value;
    return o.palette[index];
  }
  return undefined;
}

function styleOf(cell: IBufferCell, o: SnapshotOptions): RunStyle {
  const bold = cell.isBold() !== 0;
  let fg = colour('fg', cell, o, bold);
  let bg = colour('bg', cell, o, bold);
  if (cell.isInverse()) {
    [fg, bg] = [bg ?? o.background, fg ?? o.foreground];
  }
  const style: RunStyle = {};
  if (fg) style.fg = fg;
  if (bg) style.bg = bg;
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
const blankTail = (run: StyledRun) => !run.style.bg && !run.text.trim();

/**
 * The rows `from` to `to` (exclusive, absolute buffer rows) as logical lines: a row the
 * terminal wrapped continues the line before it. Blank cells at the end of a line are left out.
 */
export function snapshotLines(
  buf: IBuffer,
  from: number,
  to: number,
  o: SnapshotOptions,
): StyledLine[] {
  const lines: StyledLine[] = [];
  const cell = buf.getNullCell();
  for (let y = Math.max(0, from); y < Math.min(to, buf.length); y++) {
    const row = buf.getLine(y);
    if (!row) continue;
    let line = lines[lines.length - 1];
    if (!row.isWrapped || !line) {
      line = { runs: [] };
      lines.push(line);
    }
    for (let x = 0; x < row.length; x++) {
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
  for (const line of lines) {
    // Trailing blanks are padding of the row, not text.
    while (line.runs.length > 0) {
      const last = line.runs[line.runs.length - 1];
      if (!last) break;
      if (blankTail(last)) {
        line.runs.pop();
        continue;
      }
      if (!last.style.bg) last.text = last.text.replace(/\s+$/, '');
      break;
    }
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
  while (n > 0 && !lines[n - 1]?.runs.some((r) => r.text.trim() || r.style.bg)) n--;
  return lines.slice(0, n);
}
