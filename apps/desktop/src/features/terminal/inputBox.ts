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

import type { RunStyle, StyledLine, StyledRun } from './blockView/snapshot';
import { cellWidth, layOut } from './keys';

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** What the box shows. */
export interface BoxContent {
  text: string;
  /** Where the caret is (an offset in `text`); `null`: no caret (the command was sent). */
  cursor: number | null;
  /**
   * Where the command starts: an absolute buffer row and a column (rows of the box's own
   * element where it is drawn elsewhere, see `InputBoxDeps.target`).
   */
  anchor: { line: number; col: number };
  /** The selected part (offsets in `text`), shown as selected. */
  selection?: { start: number; end: number } | null;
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
  /** Its colour, when the command is coloured there. */
  color?: string;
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

/** The last row `text` takes when it starts at `anchor` (with the empty lines it ends in). */
export function boxLastRow(
  text: string,
  anchor: { line: number; col: number },
  cols: number,
): number {
  const last = boxCells(text, anchor, cols).reduce((n, x) => Math.max(n, x.row), anchor.line);
  return Math.max(last, caretCell(text, text.length, anchor, cols).row);
}

/**
 * A row of the terminal as it shows with the box over it: `cells` are the row's characters
 * (`null` for an empty cell, `''` for the second half of a wide character), and the box's cells
 * on that row replace them. Empty cells at the end are left out (as the terminal does), not
 * what the box shows there (a space typed at the end of the command).
 */
export function overlayRow(
  cells: readonly (string | null)[],
  over: readonly BoxCell[],
  cols: number,
): string {
  const row = cells.slice(0, cols);
  for (const c of over) {
    while (row.length < c.col + c.width) row.push(null);
    row[c.col] = c.text;
    for (let k = 1; k < c.width; k++) row[c.col + k] = '';
  }
  while (row.length > 0 && row[row.length - 1] === null) row.pop();
  return row.map((c) => c ?? ' ').join('');
}

/**
 * The selected text of the terminal (`term.getSelection()`) with the box over the cells it
 * covers: those are empty in the grid.
 */
export function boxedSelection(term: Terminal, cells: readonly BoxCell[], text: string): string {
  const pos = term.getSelectionPosition();
  if (!pos || cells.length === 0) return term.getSelection();
  const first = cells.reduce((n, c) => Math.min(n, c.row), Infinity);
  const last = cells.reduce((n, c) => Math.max(n, c.row), -Infinity);
  if (pos.end.y < first || pos.start.y > last) return term.getSelection();
  const buf = term.buffer.active;
  const cols = term.cols;
  /** Whether row `y + 1` goes on from row `y` (wrapped, not a new line). */
  const wraps = (y: number) => {
    if (buf.getLine(y + 1)?.isWrapped) return true;
    const a = cells.filter((c) => c.row === y).at(-1);
    const b = cells.find((c) => c.row === y + 1);
    return Boolean(a && b && !text.slice(a.offset, b.offset).includes('\n'));
  };
  let out = '';
  for (let y = pos.start.y; y <= pos.end.y; y++) {
    const line = buf.getLine(y);
    const chars: string[] = [];
    for (let x = 0; x < cols; x++) {
      const cell = line?.getCell(x);
      // The second half of a wide character has no text of its own.
      chars.push(cell ? cell.getChars() || (cell.getWidth() === 0 ? '' : ' ') : ' ');
    }
    for (const c of cells) {
      if (c.row !== y) continue;
      chars[c.col] = c.text;
      for (let k = 1; k < c.width && c.col + k < cols; k++) chars[c.col + k] = '';
    }
    const from = y === pos.start.y ? pos.start.x : 0;
    const to = y === pos.end.y ? pos.end.x : cols;
    const part = chars.slice(from, to).join('');
    const more = y < pos.end.y && wraps(y);
    out += more ? part : part.replace(/\s+$/u, '');
    if (y < pos.end.y && !more) out += '\n';
  }
  return out;
}

/**
 * Snapshot `lines` of the rows from absolute row `from` to `to` (a wrapped row goes on the line
 * of the row above it, `wrapped`) with the box's `cells` over them: the prompt as it shows, for
 * a card or a view held still. Rows the box reaches past the lines given are added.
 */
export function overlayLines(
  lines: StyledLine[],
  from: number,
  to: number,
  cells: readonly BoxCell[],
  cols: number,
  wrapped: (row: number) => boolean = () => false,
): StyledLine[] {
  const shown = cells.filter((c) => c.row >= from && c.row < to);
  if (shown.length === 0) return lines;
  const out = [...lines];
  const lastRow = shown.reduce((n, c) => Math.max(n, c.row), from);
  // The line each row is on, and the column of that line the row starts at.
  const place = new Map<number, { index: number; base: number }>();
  let index = -1;
  let base = 0;
  for (let y = from; y <= lastRow; y++) {
    if (index < 0 || !wrapped(y)) {
      index++;
      base = 0;
    } else base += cols;
    place.set(y, { index, base });
  }
  const edits = new Map<number, BoxCell[]>();
  for (const c of shown) {
    const p = place.get(c.row);
    if (!p) continue;
    const list = edits.get(p.index) ?? [];
    list.push({ ...c, col: p.base + c.col });
    edits.set(p.index, list);
  }
  for (const [at, on] of edits) {
    while (out.length <= at) out.push({ runs: [] });
    const line = out[at] ?? { runs: [] };
    // The line cell by cell (`''` for the second half of a wide character), with its style.
    const row: { text: string; style: RunStyle }[] = [];
    for (const run of line.runs) {
      for (const { segment } of graphemes.segment(run.text)) {
        const w = cellWidth(segment);
        if (w === 0 && row.length > 0) {
          const prev = row[row.length - 1];
          if (prev) prev.text += segment;
          continue;
        }
        row.push({ text: segment, style: run.style });
        for (let k = 1; k < w; k++) row.push({ text: '', style: run.style });
      }
    }
    for (const c of on) {
      while (row.length < c.col + c.width) row.push({ text: ' ', style: {} });
      const style: RunStyle = c.color ? { fg: c.color } : {};
      row[c.col] = { text: c.text, style };
      for (let k = 1; k < c.width; k++) row[c.col + k] = { text: '', style };
    }
    const runs: StyledRun[] = [];
    for (const cell of row) {
      const prev = runs[runs.length - 1];
      if (prev && JSON.stringify(prev.style) === JSON.stringify(cell.style)) prev.text += cell.text;
      else runs.push({ text: cell.text, style: cell.style });
    }
    out[at] = { ...line, runs: runs.filter((r) => r.text) };
  }
  return out;
}

export interface InputBoxDeps {
  /** What to show, or `null` (nothing is edited here). */
  content: () => BoxContent | null;
  /** Colours of one line of the command; `cursor` is in that line (-1: not in it). */
  /** The colours of command `line` (all its lines), `cursor` where the caret is in it. */
  styles?: (line: string, cursor: number) => BoxStyle[];
  /** The caret is not to be drawn now (block rendering holds the view still). */
  caretHidden?: () => boolean;
  /**
   * Where the box is drawn instead of over the terminal's cells: an element of its own, row
   * `origin` at its top (the content's rows count from there). The cells are as large as the
   * terminal's.
   */
  target?: () => { el: HTMLElement; origin: number } | null;
  /**
   * The box is drawn elsewhere now (by another box): this one draws nothing and has no caret,
   * but still says where the command is on the terminal's cells (`cells`, `lastRow`).
   */
  suspended?: () => boolean;
}

export interface InputBox {
  /** Draws the box as it is now (cheap when nothing changed). */
  render: () => void;
  /** Something is shown. */
  shown: () => boolean;
  /** The content shown and where its characters are (with their colours). */
  cells: () => BoxCell[];
  /** The text shown. */
  text: () => string;
  /** The caret's cell (absolute row), when one is drawn. */
  caret: () => { row: number; col: number } | null;
  /** The caret's cell, also while the box is drawn elsewhere (`suspended`). */
  cellCaret: () => { row: number; col: number } | null;
  /** The last row the box takes (absolute), with the caret's. */
  lastRow: () => number | null;
  /** Where the caret is drawn on the page (`null`: none is). */
  caretRect: () => { left: number; top: number; width: number; height: number } | null;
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

  /** The caret's cell; `drawn`: only while this box draws it (not `suspended`). */
  const caretOf = (drawn: boolean) => {
    const c = content();
    if (!c) return null;
    if (c.cursor === null || deps.caretHidden?.() || (drawn && deps.suspended?.())) return null;
    return caretCell(c.text, Math.min(c.cursor, c.text.length), c.anchor, term.cols);
  };
  const caret = () => caretOf(true);

  /**
   * The colours of the command (offsets in all of it), read as a whole: a line it continues
   * (the escape character before its line break) goes on in the next one.
   */
  const stylesOf = (c: BoxContent): BoxStyle[] => {
    const cursor = c.cursor === null ? -1 : Math.min(c.cursor, c.text.length);
    return deps.styles?.(c.text, cursor) ?? [];
  };

  /**
   * The terminal's screen and cell size, kept between renders (reading them is a layout, and the
   * box is drawn again for every frame the terminal draws): measured again once the screen or
   * the terminal changes size.
   */
  let measured: { screen: HTMLElement; cw: number; ch: number } | null = null;
  let observed: HTMLElement | null = null;
  const sizes = new ResizeObserver(() => {
    measured = null;
  });
  disposables.push({ dispose: () => sizes.disconnect() });
  disposables.push(
    term.onResize(() => {
      measured = null;
    }),
  );
  const measure = () => {
    if (measured?.screen.isConnected) return measured;
    const screen = term.element?.querySelector<HTMLElement>('.xterm-screen') ?? null;
    if (!screen || !term.rows || !term.cols) return null;
    if (observed !== screen) {
      if (observed) sizes.unobserve(observed);
      sizes.observe(screen);
      observed = screen;
    }
    const cw = screen.clientWidth / term.cols;
    const ch = screen.clientHeight / term.rows;
    // Not laid out yet (hidden): measured again next time.
    if (cw > 0 && ch > 0) measured = { screen, cw, ch };
    return { screen, cw, ch };
  };

  /** The terminal's cell size, and where the box is drawn (and its row at the top). */
  const place = () => {
    const m = measure();
    if (!m || !term.rows || !term.cols) return null;
    const { screen, cw, ch } = m;
    const t = deps.target?.() ?? null;
    // A box drawn elsewhere is not drawn on the terminal's cells meanwhile.
    if (deps.target && !t) return null;
    return t
      ? { el: t.el, origin: t.origin, cw, ch }
      : { el: screen, origin: term.buffer.active.viewportY, cw, ch };
  };

  const render = () => {
    if (deps.suspended?.()) {
      layer.remove();
      layer.replaceChildren();
      host = null;
      lastKey = '';
      return;
    }
    const at0 = place();
    const el = at0?.el ?? null;
    if (el !== host) {
      layer.remove();
      host = el;
      host?.appendChild(layer);
      lastKey = '';
    }
    const c = content();
    if (!host || !at0 || !c || !term.rows || !term.cols) {
      if (lastKey !== 'none') {
        layer.replaceChildren();
        layer.hidden = true;
        lastKey = 'none';
      }
      return;
    }
    const { cw, ch, origin } = at0;
    const targeted = host !== term.element?.querySelector('.xterm-screen');
    const theme = term.options.theme ?? {};
    const cursor = c.cursor === null ? -1 : Math.min(c.cursor, c.text.length);
    const styled = stylesOf(c);
    const buf = term.buffer.active;
    const key = JSON.stringify([
      c.text,
      cursor,
      c.selection ?? null,
      deps.caretHidden?.() ?? false,
      c.anchor,
      origin,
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
    // The keyboard's text field goes to the caret (where an input method shows what it
    // composes); the terminal puts it back at its cursor when that moves.
    const at = caret();
    const ta = term.textarea;
    if (at && ta && !targeted) {
      ta.style.left = `${String(at.col * cw)}px`;
      ta.style.top = `${String((at.row - buf.baseY) * ch)}px`;
    } else if (at && ta?.offsetParent) {
      // Drawn elsewhere: the field goes where the caret is on the page.
      const r = host.getBoundingClientRect();
      const p = ta.offsetParent.getBoundingClientRect();
      ta.style.left = `${String(r.left + at.col * cw - p.left)}px`;
      ta.style.top = `${String(r.top + (at.row - origin) * ch - p.top)}px`;
    }
    if (key === lastKey) return;
    lastKey = key;
    layer.hidden = false;
    const style = layer.style;
    style.fontFamily = term.options.fontFamily ?? 'monospace';
    style.fontSize = `${String(term.options.fontSize ?? 14)}px`;
    style.fontWeight = String(term.options.fontWeight ?? 'normal');
    style.color = themed(theme, 'foreground', '#ffffff');
    const fg = (offset: number) => styled.find((s) => offset >= s.start && offset < s.end);
    const top = (row: number) => (row - origin) * ch;
    const sel = c.selection && c.selection.end > c.selection.start ? c.selection : null;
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
      if (sel && cell.offset >= sel.start && cell.offset < sel.end) {
        el.classList.add('tw-input-selected');
        el.style.setProperty(
          '--tw-input-selection',
          themed(theme, 'selectionBackground', 'rgba(128, 128, 128, 0.4)'),
        );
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
      if (!c) return [];
      const styled = stylesOf(c);
      return boxCells(c.text, c.anchor, term.cols).map((cell) => {
        const color = styled.find((s) => cell.offset >= s.start && cell.offset < s.end)?.color;
        return color ? { ...cell, color } : cell;
      });
    },
    caret,
    cellCaret: () => caretOf(false),
    caretRect: () => {
      const at = caret();
      const p = place();
      if (!at || !p) return null;
      const r = p.el.getBoundingClientRect();
      return {
        left: r.left + at.col * p.cw,
        top: r.top + (at.row - p.origin) * p.ch,
        width: p.cw,
        height: p.ch,
      };
    },
    text: () => content()?.text ?? '',
    lastRow: () => {
      const c = content();
      if (!c) return null;
      // Lines after the last character (empty ones) and the caret count too.
      const at = caret();
      return Math.max(boxLastRow(c.text, c.anchor, term.cols), at?.row ?? c.anchor.line);
    },
    dispose: () => {
      for (const d of disposables) d.dispose();
      layer.remove();
    },
  };
}
