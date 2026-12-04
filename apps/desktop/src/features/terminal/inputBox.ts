// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The command edited in the app (see `promptEditor.ts`), shown in a layer of its own over the
 * terminal: never written into the terminal's grid, whose cells under it stay as the shell left
 * them (empty, as the shell's own line is). So nothing in the grid has to be taken back before
 * the shell writes, and a screen another program paints (ConPTY on Windows, Mosh) never differs
 * from what that program believes it shows.
 *
 * The box starts where the shell's cursor waits (after its prompt), is laid out on the
 * terminal's cells (the same columns and rows the shell would have used), and may reach below
 * the terminal's last row: those rows are shown under it (see `BlockView.window`). It draws the
 * command's colours, the unknown-command underline and its own caret; the terminal's caret is
 * hidden meanwhile. It takes no pointer events: clicks and selections go to the terminal under
 * it, which places them on the same cells.
 */
import type { ITheme, Terminal } from '@xterm/xterm';

import { cellWidth, layOut } from './keys';

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** What the box shows. */
export interface BoxContent {
  text: string;
  /** Where the caret is (an offset in `text`); `null`: no caret (the command was sent). */
  cursor: number | null;
  /** Where the command starts: an absolute buffer row and a column. */
  anchor: { line: number; col: number };
}

/** A coloured part of one line of the command (offsets in that line). */
export interface BoxStyle {
  start: number;
  end: number;
  color: string | null;
  error: boolean;
}

/** A character of the command on its cell. */
export interface BoxCell {
  /** Absolute buffer row (may be below the buffer's last one). */
  row: number;
  col: number;
  text: string;
  /** Cells it takes (2 for a wide character). */
  width: number;
  /** Offset in the command. */
  offset: number;
}

/** The cells the characters of `text` take when it starts at `anchor` (see `layOut`). */
export function boxCells(
  text: string,
  anchor: { line: number; col: number },
  cols: number,
): BoxCell[] {
  const width = Math.max(1, cols);
  const starts = layOut(text, { row: anchor.line, col: anchor.col }, width);
  const out: BoxCell[] = [];
  let offset = 0;
  text.split('\n').forEach((line, i) => {
    const start = starts[i] ?? starts[starts.length - 1] ?? { row: anchor.line, col: 0 };
    let cell = start.row * width + start.col;
    let at = offset;
    for (const { segment } of graphemes.segment(line)) {
      const w = cellWidth(segment);
      if (w > 0) {
        out.push({
          row: Math.floor(cell / width),
          col: cell % width,
          text: segment,
          width: w,
          offset: at,
        });
      }
      cell += w;
      at += segment.length;
    }
    offset += line.length + 1;
  });
  return out;
}

/** The cell the caret is on for offset `cursor` (after the character before it). */
export function caretCell(
  text: string,
  cursor: number,
  anchor: { line: number; col: number },
  cols: number,
): { row: number; col: number } {
  const width = Math.max(1, cols);
  const starts = layOut(text, { row: anchor.line, col: anchor.col }, width);
  const lineStart = text.lastIndexOf('\n', cursor - 1) + 1;
  const index = text.slice(0, lineStart).split('\n').length - 1;
  const start = starts[Math.min(index, starts.length - 1)] ?? { row: anchor.line, col: anchor.col };
  const cell = start.row * width + start.col + cellWidth(text.slice(lineStart, cursor));
  return { row: Math.floor(cell / width), col: cell % width };
}

/**
 * A row of the terminal as it shows with the box over it: `cells` are the row's characters
 * (`''` for the second half of a wide one), and the box's cells on that row replace them.
 */
export function overlayRow(cells: string[], over: readonly BoxCell[], cols: number): string {
  const row = cells.slice(0, cols);
  for (const c of over) {
    while (row.length < c.col + c.width) row.push(' ');
    row[c.col] = c.text;
    for (let k = 1; k < c.width; k++) row[c.col + k] = '';
  }
  return row.join('').replace(/\s+$/u, '');
}

export interface InputBoxDeps {
  /** What to show, or `null` (nothing is edited here). */
  content: () => BoxContent | null;
  /** Colours of one line of the command; `cursor` is in that line (-1: not in it). */
  styles?: (line: string, cursor: number) => BoxStyle[];
}

export interface InputBox {
  /** Draws the box as it is now (cheap when nothing changed). */
  render: () => void;
  /** Something is shown. */
  shown: () => boolean;
  /** The content shown and where its characters are. */
  cells: () => BoxCell[];
  /** The caret's cell (absolute row), when one is drawn. */
  caret: () => { row: number; col: number } | null;
  /** The last row the box takes (absolute), with the caret's. */
  lastRow: () => number | null;
  dispose: () => void;
}

/** The colour of `name` in the terminal's theme. */
function themed(theme: ITheme, name: keyof ITheme, fallback: string): string {
  const c = theme[name];
  return typeof c === 'string' && c ? c : fallback;
}

export function attachInputBox(term: Terminal, deps: InputBoxDeps): InputBox {
  const layer = document.createElement('div');
  layer.className = 'tw-input-box';
  layer.setAttribute('aria-hidden', 'true');
  layer.dataset.testid = 'input-box';
  let host: HTMLElement | null = null;
  let lastKey = '';
  let focused = false;
  const disposables: { dispose: () => void }[] = [];

  const content = () => {
    const c = deps.content();
    if (!c || term.buffer.active.type !== 'normal') return null;
    return c;
  };

  const caret = () => {
    const c = content();
    if (!c) return null;
    if (c.cursor === null) return null;
    return caretCell(c.text, Math.min(c.cursor, c.text.length), c.anchor, term.cols);
  };

  const render = () => {
    const screen = term.element?.querySelector<HTMLElement>('.xterm-screen') ?? null;
    if (screen !== host) {
      layer.remove();
      host = screen;
      host?.appendChild(layer);
      lastKey = '';
    }
    const c = content();
    if (!host || !c || !term.rows || !term.cols) {
      if (lastKey !== 'none') {
        layer.replaceChildren();
        layer.hidden = true;
        lastKey = 'none';
      }
      return;
    }
    const cw = host.clientWidth / term.cols;
    const ch = host.clientHeight / term.rows;
    const theme = term.options.theme ?? {};
    const lines = c.text.split('\n');
    const cursor = c.cursor === null ? -1 : Math.min(c.cursor, c.text.length);
    // Colours of each line (offsets made absolute).
    const styled: BoxStyle[] = [];
    let at = 0;
    for (const line of lines) {
      const inLine = cursor >= at && cursor <= at + line.length ? cursor - at : -1;
      for (const s of deps.styles?.(line, inLine) ?? []) {
        styled.push({ ...s, start: s.start + at, end: s.end + at });
      }
      at += line.length + 1;
    }
    const buf = term.buffer.active;
    const key = JSON.stringify([
      c.text,
      cursor,
      c.anchor,
      buf.viewportY,
      term.cols,
      cw,
      ch,
      focused,
      term.options.cursorStyle,
      term.options.cursorInactiveStyle,
      term.options.cursorBlink,
      term.options.fontFamily,
      term.options.fontSize,
      theme,
      styled,
    ]);
    if (key === lastKey) return;
    lastKey = key;
    layer.hidden = false;
    const style = layer.style;
    style.fontFamily = term.options.fontFamily ?? 'monospace';
    style.fontSize = `${String(term.options.fontSize ?? 14)}px`;
    style.fontWeight = String(term.options.fontWeight ?? 'normal');
    style.color = themed(theme, 'foreground', '#ffffff');
    const fg = (offset: number) => styled.find((s) => offset >= s.start && offset < s.end);
    const top = (row: number) => (row - buf.viewportY) * ch;
    const children: HTMLElement[] = [];
    const cells = boxCells(c.text, c.anchor, term.cols);
    const caretAt = caret();
    for (const cell of cells) {
      const el = document.createElement('span');
      el.className = 'tw-input-box-cell';
      el.textContent = cell.text;
      const s = fg(cell.offset);
      if (s?.color) el.style.color = s.color;
      el.style.left = `${String(cell.col * cw)}px`;
      el.style.top = `${String(top(cell.row))}px`;
      el.style.width = `${String(cell.width * cw)}px`;
      el.style.height = `${String(ch)}px`;
      el.style.lineHeight = `${String(ch)}px`;
      if (s?.error) {
        el.classList.add('tw-input-error');
        el.style.setProperty('--tw-input-error', themed(theme, 'red', '#e05561'));
      }
      children.push(el);
    }
    if (caretAt) {
      const under = cells.find((x) => x.row === caretAt.row && x.col === caretAt.col);
      const el = document.createElement('span');
      const shape = focused
        ? (term.options.cursorStyle ?? 'block')
        : (term.options.cursorInactiveStyle ?? 'outline');
      el.className = `tw-input-box-caret tw-caret-${shape}`;
      if (focused && term.options.cursorBlink) el.classList.add('tw-caret-blink');
      el.dataset.testid = 'input-box-caret';
      el.style.left = `${String(caretAt.col * cw)}px`;
      el.style.top = `${String(top(caretAt.row))}px`;
      el.style.width = `${String((under?.width ?? 1) * cw)}px`;
      el.style.height = `${String(ch)}px`;
      el.style.lineHeight = `${String(ch)}px`;
      el.style.setProperty(
        '--tw-caret',
        themed(theme, 'cursor', themed(theme, 'foreground', '#ffffff')),
      );
      el.style.setProperty(
        '--tw-caret-accent',
        themed(theme, 'cursorAccent', themed(theme, 'background', '#000000')),
      );
      // A block caret shows the character under it in the accent colour.
      if (shape === 'block' && under) el.textContent = under.text;
      children.push(el);
    }
    layer.replaceChildren(...children);
  };

  const onFocus = () => {
    focused = true;
    render();
  };
  const onBlur = () => {
    focused = false;
    render();
  };
  const watchFocus = () => {
    const ta = term.textarea;
    if (!ta) return;
    focused = document.activeElement === ta;
    ta.addEventListener('focus', onFocus);
    ta.addEventListener('blur', onBlur);
    disposables.push({
      dispose: () => {
        ta.removeEventListener('focus', onFocus);
        ta.removeEventListener('blur', onBlur);
      },
    });
  };
  watchFocus();
  disposables.push(term.onRender(() => render()));
  disposables.push(term.onResize(() => render()));

  return {
    render,
    shown: () => content() !== null,
    cells: () => {
      const c = content();
      return c ? boxCells(c.text, c.anchor, term.cols) : [];
    },
    caret,
    lastRow: () => {
      const c = content();
      if (!c) return null;
      const cells = boxCells(c.text, c.anchor, term.cols);
      const last = cells.reduce((n, x) => Math.max(n, x.row), c.anchor.line);
      // Lines after the last character (empty ones) and the caret count too.
      const end = caretCell(c.text, c.text.length, c.anchor, term.cols).row;
      const at = caret();
      return Math.max(last, end, at?.row ?? last);
    },
    dispose: () => {
      for (const d of disposables) d.dispose();
      layer.remove();
    },
  };
}
