// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * macOS line-editing keys, as in Terminal.app and iTerm2: ⌘←/⌘→ jump to the start or end
 * of the line, ⌥←/⌥→ move by word, ⌘⌫ deletes to the start of the line and ⌥⌫ deletes a
 * word. The sequences are the emacs-mode bindings that bash, zsh and fish understand.
 */
export function macEditingKeys(e: KeyboardEvent): string | null {
  if (e.type !== 'keydown' || e.ctrlKey || e.shiftKey) return null;
  if (e.metaKey && !e.altKey) {
    switch (e.key) {
      case 'ArrowLeft':
        return '\x01'; // beginning-of-line
      case 'ArrowRight':
        return '\x05'; // end-of-line
      case 'Backspace':
        return '\x15'; // unix-line-discard
      default:
        return null;
    }
  }
  if (e.altKey && !e.metaKey) {
    switch (e.key) {
      case 'ArrowLeft':
        return '\x1bb'; // backward-word
      case 'ArrowRight':
        return '\x1bf'; // forward-word
      case 'Backspace':
        return '\x17'; // unix-word-rubout
      default:
        return null;
    }
  }
  return null;
}

/** What a clipboard key does in the terminal: copy the selection, paste, or nothing. */
export type ClipboardKey = 'copy' | 'paste' | null;

/** The letter of a key press, from the layout's character or else the physical key. */
function letterOf(e: Pick<KeyboardEvent, 'key' | 'code'>): string {
  if (/^[a-z]$/i.test(e.key)) return e.key.toLowerCase();
  return /^Key[A-Z]$/.test(e.code) ? e.code.slice(3).toLowerCase() : '';
}

/**
 * ⌘A on macOS: at a prompt it selects the command being typed (as Ctrl+A does elsewhere with
 * the text-editor shortcuts), so that Delete or typing replaces it.
 */
export function isMacSelectAll(
  e: Pick<KeyboardEvent, 'type' | 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
): boolean {
  return (
    e.type === 'keydown' &&
    e.metaKey &&
    !e.ctrlKey &&
    !e.altKey &&
    !e.shiftKey &&
    letterOf(e) === 'a'
  );
}

/**
 * Clipboard keys, as in Windows Terminal: outside macOS, Ctrl+C copies when text is selected
 * (and only then; otherwise it reaches the shell as ^C to interrupt), Ctrl+Shift+C copies too,
 * and Ctrl+V pastes, except in a full-screen program (`fullScreen`), which keeps it as it keeps
 * every control key (see `programKeeps`: Vim's visual block, Emacs' scroll); Ctrl+Shift+V pastes
 * there. On macOS ⌘C copies and ⌘V pastes, so Ctrl+C always interrupts. A paste is the
 * browser's own paste event, which follows the key.
 */
export function clipboardKey(
  e: Pick<KeyboardEvent, 'type' | 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
  apple: boolean,
  hasSelection: boolean,
  fullScreen = false,
): ClipboardKey {
  if (e.type !== 'keydown' || e.altKey) return null;
  const letter = letterOf(e);
  if (apple) {
    if (letter === 'v' && e.metaKey && !e.ctrlKey && !e.shiftKey) return 'paste';
    if (letter !== 'c' || !hasSelection) return null;
    // ⌘C (and ⌘⇧C); ⌃⇧C copies as well, plain ⌃C never does.
    if (e.metaKey && !e.ctrlKey) return 'copy';
    return e.ctrlKey && e.shiftKey ? 'copy' : null;
  }
  if (!e.ctrlKey || e.metaKey) return null;
  if (letter === 'c') return hasSelection ? 'copy' : null;
  // Ctrl+Shift+V is the Paste shortcut (Settings → Shortcuts).
  if (letter === 'v' && !e.shiftKey && !fullScreen) return 'paste';
  return null;
}

/** How a key moves the end of a selection in the command at the prompt. */
export interface SelectionStep {
  dir: -1 | 1;
  by: 'char' | 'word' | 'line';
}

/**
 * Selection keys in the command at the prompt, as in a text field. Shift with ←/→ selects by
 * character and Shift+Home/End to the start or end of the line everywhere; by word is
 * Ctrl+Shift+←/→ on Windows and Linux and ⌥⇧←/→ on macOS, where ⌘⇧←/→ select to the start or
 * end of the line.
 */
export function selectionKey(
  e: Pick<KeyboardEvent, 'type' | 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
  apple: boolean,
): SelectionStep | null {
  if (e.type !== 'keydown' || !e.shiftKey) return null;
  const dir = e.key === 'ArrowLeft' || e.key === 'Home' ? -1 : 1;
  if (e.key === 'Home' || e.key === 'End') {
    if (e.altKey || e.metaKey || (apple && e.ctrlKey)) return null;
    return { dir, by: 'line' };
  }
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return null;
  if (!apple) {
    if (e.altKey || e.metaKey) return null;
    return { dir, by: e.ctrlKey ? 'word' : 'char' };
  }
  if (e.ctrlKey || (e.altKey && e.metaKey)) return null;
  return { dir, by: e.metaKey ? 'line' : e.altKey ? 'word' : 'char' };
}

/** What a text-editor key does: send keys to the shell, or select everything on screen. */
export type EditorKey = { send: string } | { selectAll: true } | null;

type CharClass = 'space' | 'word' | 'punct';

function classOf(ch: string): CharClass {
  if (/\s/.test(ch)) return 'space';
  return /[\p{L}\p{N}_]/u.test(ch) ? 'word' : 'punct';
}

/** Where the word before `cursor` starts (spaces before the cursor are part of it). */
export function prevWordStart(line: string, cursor: number): number {
  let i = cursor;
  while (i > 0 && classOf(line.charAt(i - 1)) === 'space') i--;
  if (i === 0) return 0;
  const cls = classOf(line.charAt(i - 1));
  while (i > 0 && classOf(line.charAt(i - 1)) === cls) i--;
  return i;
}

/** Where the word after `cursor` starts (past the rest of the current word and the spaces). */
export function nextWordStart(line: string, cursor: number): number {
  let i = cursor;
  if (i >= line.length) return line.length;
  const cls = classOf(line.charAt(i));
  if (cls !== 'space') while (i < line.length && classOf(line.charAt(i)) === cls) i++;
  while (i < line.length && classOf(line.charAt(i)) === 'space') i++;
  return i;
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** Characters as the user sees them (not UTF-16 units) between two positions of `line`. */
function charsBetween(line: string, a: number, b: number): number {
  let n = 0;
  for (const _ of graphemes.segment(line.slice(Math.min(a, b), Math.max(a, b)))) n++;
  return n;
}

const BACKSPACE = '\x7f';
const DELETE = '\x1b[3~';
const LEFT = '\x1b[D';
const RIGHT = '\x1b[C';

/**
 * Text-editor keys (Settings → Terminal → Text-editor shortcuts), outside macOS: Ctrl+A selects
 * the command being typed (everything on screen when there is none; then Ctrl+C copies it), Ctrl+Backspace and Ctrl+Delete delete a word,
 * Ctrl+←/→ move by word. With the line at the prompt known, the word keys become plain
 * Backspace, Delete and arrow presses, which every shell (cmd and PowerShell too) understands;
 * otherwise POSIX line editors get their own word bindings. Full-screen programs (vim, tmux,
 * less, …) get every key unchanged.
 */
export function editorKey(
  e: Pick<KeyboardEvent, 'type' | 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
  ctx: {
    /** A full-screen program is running (alternate screen). */
    fullScreen: boolean;
    /** The line being edited at the prompt, when known. */
    input: { line: string; cursor: number } | null;
    /** The shell is a POSIX one (bash, zsh, fish), or not known to be anything else. */
    posix: boolean;
  },
): EditorKey {
  if (e.type !== 'keydown' || !e.ctrlKey || e.metaKey || e.altKey || ctx.fullScreen) return null;
  if (!e.shiftKey && letterOf(e) === 'a') return { selectAll: true };
  if (e.shiftKey) return null;
  const { input } = ctx;
  switch (e.key) {
    case 'Backspace': {
      if (input) {
        const n = charsBetween(input.line, prevWordStart(input.line, input.cursor), input.cursor);
        return n > 0 ? { send: BACKSPACE.repeat(n) } : { send: '' };
      }
      return ctx.posix ? { send: '\x17' } : null; // unix-word-rubout
    }
    case 'Delete': {
      if (input) {
        const n = charsBetween(input.line, input.cursor, nextWordStart(input.line, input.cursor));
        return { send: DELETE.repeat(n) };
      }
      return ctx.posix ? { send: '\x1bd' } : null; // kill-word
    }
    case 'ArrowLeft': {
      if (input) {
        const n = charsBetween(input.line, prevWordStart(input.line, input.cursor), input.cursor);
        return { send: LEFT.repeat(n) };
      }
      return ctx.posix ? { send: '\x1bb' } : null; // backward-word
    }
    case 'ArrowRight': {
      if (input) {
        const n = charsBetween(input.line, input.cursor, nextWordStart(input.line, input.cursor));
        return { send: RIGHT.repeat(n) };
      }
      return ctx.posix ? { send: '\x1bf' } : null; // forward-word
    }
    default:
      return null;
  }
}

/** Terminal cells `s` takes: wide (CJK, emoji) characters two, combining marks none. */
export function cellWidth(s: string): number {
  let n = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 0;
    if (/\p{M}/u.test(ch) || c === 0x200d) continue;
    const wide =
      (c >= 0x1100 && c <= 0x115f) ||
      (c >= 0x2e80 && c <= 0xa4cf) ||
      (c >= 0xac00 && c <= 0xd7a3) ||
      (c >= 0xf900 && c <= 0xfaff) ||
      (c >= 0xfe30 && c <= 0xfe4f) ||
      (c >= 0xff00 && c <= 0xff60) ||
      (c >= 0xffe0 && c <= 0xffe6) ||
      (c >= 0x1f300 && c <= 0x1faff) ||
      (c >= 0x20000 && c <= 0x3fffd);
    n += wide ? 2 : 1;
  }
  return n;
}

/** A selected part of the command at the prompt, as UTF-16 offsets into its line. */
export interface LineSelection {
  start: number;
  end: number;
}

/** The UTF-16 offset in `line` at `cells` terminal cells from its start (clamped). */
export function indexAtCell(line: string, cells: number): number {
  let used = 0;
  let index = 0;
  for (const { segment } of graphemes.segment(line)) {
    if (used >= cells) break;
    used += cellWidth(segment);
    index += segment.length;
  }
  return index;
}

/** The grapheme boundary before (`-1`) or after (`1`) `offset` in `line`. */
export function stepGrapheme(line: string, offset: number, dir: -1 | 1): number {
  let prev = 0;
  for (const { index, segment } of graphemes.segment(line)) {
    const end = index + segment.length;
    if (dir === 1 && index >= offset) return end;
    if (dir === -1 && end >= offset) return index < offset ? index : prev;
    prev = index;
  }
  return dir === 1 ? line.length : prev;
}

/**
 * Keys that delete the selected part of the line being edited: move the cursor to the end of
 * the selection, then Backspace over it. Plain keys every shell understands.
 */
export function deleteSelectionKeys(
  input: { line: string; cursor: number },
  sel: LineSelection,
): string {
  const { line, cursor } = input;
  const move =
    sel.end >= cursor
      ? RIGHT.repeat(charsBetween(line, cursor, sel.end))
      : LEFT.repeat(charsBetween(line, sel.end, cursor));
  return move + BACKSPACE.repeat(charsBetween(line, sel.start, sel.end));
}

/**
 * Whether a key belongs to an input method composing text (Japanese, Chinese, Korean, a dead
 * key): the browser marks it `isComposing`, or the keydown that starts a composition with the
 * key `Process` or keyCode 229. Such keys are the input method's (↑ picks a candidate, Enter
 * commits it, Esc cancels it): no shortcut, list or panel of the terminal may take them.
 */
export function isComposingKey(e: Pick<KeyboardEvent, 'isComposing' | 'key' | 'keyCode'>): boolean {
  // keyCode 229 is how WebKit marks that first keydown, and what xterm.js reads too.
  // eslint-disable-next-line @typescript-eslint/no-deprecated
  return e.isComposing || e.key === 'Process' || e.keyCode === 229;
}

/** The key Termwire's bash and zsh integration bind to putting a new line into the command. */
export const NEWLINE_KEY = '\x1b[2426~';

/** Keys that are modifiers alone (they send nothing). */
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'OS', 'Fn']);

/**
 * Whether key `e` is decided by the terminal on its own (from its keydown), and can wait until
 * output it may depend on is parsed (see `keyOrder.ts`). Not text typed, which the terminal
 * takes from the input that follows the keydown (letters, a character with Shift, Option on a
 * Mac, AltGr, a dead key or an input method composing): that input keeps its order anyway.
 */
export function decidedOnKeydown(
  e: Pick<
    KeyboardEvent,
    'type' | 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'isComposing'
  > & { getModifierState?: (key: string) => boolean },
  ctx: {
    mac: boolean;
    windows: boolean;
    /** Option is Meta for this key (Settings → Terminal → Option key), not a third character level. */
    optionIsMeta: boolean;
  },
): boolean {
  if (e.type !== 'keydown' || e.isComposing) return false;
  if (MODIFIERS.has(e.key) || e.key === 'Dead' || e.key === 'Process' || e.key === 'Unidentified') {
    return false;
  }
  // A third level of the keyboard: what it types comes as input.
  if (ctx.mac && !ctx.optionIsMeta && e.altKey && !e.ctrlKey && !e.metaKey) return false;
  if (ctx.windows && e.altKey && e.ctrlKey && !e.metaKey) return false;
  if (e.getModifierState?.('AltGraph')) return false;
  // Text: a character without Ctrl, Alt or Meta (Shift only picks the character).
  if (/^.$/su.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) return false;
  return true;
}

/** Shift+Enter pressed, with no other modifier (what `newlineKey` decides for). */
export function isShiftEnter(
  e: Pick<KeyboardEvent, 'type' | 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
): boolean {
  return (
    e.type === 'keydown' && e.key === 'Enter' && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey
  );
}

/**
 * What Shift+Enter sends now (see `isShiftEnter`). At a prompt with shell integration it puts a
 * new line into the command instead of running it, with what the shell reported it takes
 * (`OSC 633;P;Newline=…`): the key its integration binds (bash, zsh) or Alt+Enter (fish,
 * PowerShell's AddLine). Elsewhere (a full-screen program, a command running, cmd or a shell
 * without integration) it stays Enter: `null`.
 */
export function newlineKey(ctx: {
  fullScreen: boolean;
  /** The shell waits at a prompt it marked (OSC 133;B). */
  atPrompt: boolean;
  newline: 'key' | 'alt' | null;
}): string | null {
  if (ctx.fullScreen || !ctx.atPrompt) return null;
  switch (ctx.newline) {
    case 'key':
      return NEWLINE_KEY;
    case 'alt':
      return '\x1b\r';
    default:
      return null;
  }
}

/** The command at the prompt with where its lines start on screen (see `readLayout`). */
export interface LaidOutLine {
  line: string;
  cursor: number;
  starts: { row: number; col: number }[];
}

/**
 * Where the lines of `line` start on screen when it is drawn from `first` with each line after
 * the first at the start of a row (as the input box lays out the command edited in the app,
 * see `inputBox.ts`).
 */
export function layOut(line: string, first: { row: number; col: number }, cols: number) {
  const starts = [first];
  let at = first;
  for (const part of line.split('\n').slice(0, -1)) {
    const from = at.row * cols + at.col;
    // A line that ends on the last column leaves the cursor there: the break is one row down.
    const last = Math.max(from, from + cellWidth(part) - 1);
    at = { row: Math.floor(last / cols) + 1, col: 0 };
    starts.push(at);
  }
  return starts;
}

/** The cell (`row * cols + column`, absolute) where offset `offset` of the command is shown. */
export function cellAt(input: LaidOutLine, offset: number, cols: number): number {
  const lineStart = input.line.lastIndexOf('\n', offset - 1) + 1;
  const index = input.line.slice(0, lineStart).split('\n').length - 1;
  const start = input.starts[Math.min(index, input.starts.length - 1)] ?? { row: 0, col: 0 };
  return start.row * cols + start.col + cellWidth(input.line.slice(lineStart, offset));
}

/**
 * The offset in the command of a click at absolute row `row`, between columns `col - 1` and
 * `col` (a click on the right half of a character is after it). Past the end of a line it is
 * the end of that line, under the command its end; above the command, or before it on its
 * first row (the prompt), there is none.
 */
export function offsetAt(
  input: LaidOutLine,
  row: number,
  col: number,
  cols: number,
): number | null {
  const first = input.starts[0];
  if (!first || row < first.row || (row === first.row && col < first.col)) return null;
  const lines = input.line.split('\n');
  let index = 0;
  input.starts.forEach((s, i) => {
    if (s.row <= row) index = i;
  });
  index = Math.min(index, lines.length - 1);
  let base = 0;
  for (let i = 0; i < index; i++) base += (lines[i]?.length ?? 0) + 1;
  const start = input.starts[index] ?? first;
  const cells = (row - start.row) * cols + col - start.col;
  return cells <= 0 ? base : base + indexAtCell(lines[index] ?? '', cells);
}

/**
 * The arrow keys that move the shell's cursor to where the command was clicked (see
 * [`offsetAt`]): one per character, a line break counting as one, which readline, zle, fish
 * and PSReadLine all move over. `null` for a click outside the command, `''` when the cursor
 * is there already.
 */
export function clickKeys(
  input: LaidOutLine,
  row: number,
  col: number,
  cols: number,
): string | null {
  const to = offsetAt(input, row, col, cols);
  if (to === null) return null;
  const n = charsBetween(input.line, input.cursor, to);
  return to >= input.cursor ? RIGHT.repeat(n) : LEFT.repeat(n);
}

/**
 * Whether ↑ opens the command history: a plain ↑ at an empty, single-line
 * command. With a command typed, or in one of several lines, ↑ keeps its meaning.
 */
export function historyOnArrowUp(
  e: Pick<KeyboardEvent, 'type' | 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
  line: string | null | undefined,
): boolean {
  if (e.type !== 'keydown' || e.key !== 'ArrowUp') return false;
  if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return false;
  return typeof line === 'string' && !line.includes('\n') && line.trim() === '';
}
