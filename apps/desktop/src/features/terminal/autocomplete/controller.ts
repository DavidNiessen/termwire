// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Autocomplete for one terminal: follows shell integration marks, asks the core for
 * suggestions after the shell echoes what was typed, and accepts one by typing keys.
 *
 * Two things are shown: the suggestion list at the cursor, and "ghost text" — the rest of the
 * line with the first suggestion that continues it (a subcommand, a path, a command from
 * history, …), drawn dimmed after the cursor like fish does (→ or End accepts it). In `auto` mode the list opens while typing; in `tab` mode it opens only
 * on Tab (or Ctrl+Space), and Tab goes to the shell when there is nothing to suggest.
 */
import type { IDisposable, IMarker, Terminal } from '@xterm/xterm';

import type { CompletionItem } from '@/lib/ipc';

import { isComposingKey } from '../keys';
import { stripControls } from '../sanitize';
import {
  dialectOf,
  pathOfCwdProperty,
  pathOfFileUrl,
  pathOfOsc9,
  unescape633,
  type ShellDialect,
} from '../shellDialect';
import {
  lineAtCursor,
  readInput,
  readLayout,
  wordBefore,
  type InputLayout,
  type InputLine,
} from './inputLine';
import { matchIndexes, queryFor } from './match';
import { placePopup, popupHeight } from './placement';

/** Rows shown at most. */
export const MAX_ITEMS = 8;
/** Wait after the echo before asking, so fast typing sends one request. */
const DEBOUNCE_MS = 60;
/**
 * How long after a key press screen updates still count as its echo. A shell can echo well
 * after the key (PowerShell through ConPTY, a slow SSH link) and in several writes, so the
 * line is read again on each of them rather than only on the first.
 */
const ECHO_WINDOW_MS = 1500;

export interface PopupView {
  items: CompletionItem[];
  selected: number;
  /** The word being completed, for highlighting matches. */
  word: string;
  /** Position relative to the terminal root element, in px. */
  left: number;
  top: number;
  /** Shown above the cursor (`top` is then the cursor row's top edge). */
  above: boolean;
  /** The room on that side of the cursor line: the list scrolls when it needs more. */
  maxHeight: number;
}

export interface GhostView {
  text: string;
  /** Position of the cursor cell relative to the terminal root element, in px. */
  left: number;
  top: number;
  height: number;
}

export type SuggestMode = 'auto' | 'tab';

export interface AutocompleteDeps {
  enabled: () => boolean;
  mode: () => SuggestMode;
  ghost: () => boolean;
  request: (
    input: InputLine,
    cwd: string | null,
    shell: ShellDialect | null,
  ) => Promise<CompletionItem[]>;
  send: (data: string) => void;
  onView: (view: PopupView | null) => void;
  onGhost: (ghost: GhostView | null) => void;
  root: () => HTMLElement | null;
  /**
   * The command being edited in the app (see `promptEditor.ts`), which the terminal's grid does
   * not show (`inputBox.ts` does); `null` when the shell edits it.
   */
  edited?: () => InputLine | null;
  /**
   * Where the caret of the command edited in the app is (absolute row, column; see
   * `inputBox.ts`): the suggestion and the list go there, not to the terminal's cursor.
   */
  caret?: () => { row: number; col: number } | null;
  /**
   * Where that caret is drawn on the page, when not on the terminal's cells (block rendering
   * draws the prompt on its own): it wins over `caret`.
   */
  caretRect?: () => { left: number; top: number; width: number; height: number } | null;
}

/** Where the shell is, from its integration marks. */
export type Phase = 'unknown' | 'prompt' | 'input' | 'running' | 'idle';

export interface Autocomplete {
  /**
   * Feeds what the user typed (from `onData`). `toEnd`: keys that move to the end of the
   * command and delete from there (deleting a selection that goes to its end).
   */
  noteInput: (data: string, opts?: { toEnd?: boolean }) => void;
  /** Handles a key; returns `true` when it used the key. */
  handleKey: (e: KeyboardEvent) => boolean;
  pick: (index: number) => void;
  hover: (index: number) => void;
  /** Opens the list for the current input (Ctrl+Space). */
  open: () => void;
  close: () => void;
  /** The shell's working directory, from OSC 7 / OSC 633 P / OSC 9;9. */
  cwd: () => string | null;
  /** The shell, when its integration names it (`OSC 633 ; P ; Shell=…`). */
  shell: () => ShellDialect | null;
  /** Command names the shell reported (PowerShell aliases and functions). */
  reportedCommands: () => string[];
  /** Where the shell is (`unknown` without shell integration). */
  phase: () => Phase;
  /** The command being typed (all of its lines), or `null` when none can be read. */
  input: () => InputLine | null;
  /** The command at a marked prompt with where its lines are on screen. */
  layout: () => InputLayout | null;
  /**
   * How the shell takes a new line in the command (`OSC 633;P;Newline=…`): `key` is the key
   * its integration binds (`NEWLINE_KEY`), `alt` Alt+Enter; `null` when it reported none.
   */
  newline: () => 'key' | 'alt' | null;
  /** Where input started (OSC 133;B), if known. */
  inputMark: () => { line: number; col: number } | null;
  /**
   * The last row (absolute) of the command being typed: the lowest the cursor went since its
   * prompt, empty lines under the cursor included (see `readLayout`).
   */
  lastRow: () => number | null;
  /**
   * The command edited in the app changed (the terminal shows nothing of it, so no write
   * tells): what follows a write the shell made follows this.
   */
  changed: () => void;
  dispose: () => void;
}

/** Kinds after which a space separates the next word. */
const SPACED = new Set(['command', 'subcommand', 'option', 'value', 'path']);

/**
 * Whether accepting `item` leaves a word the user continues typing: a directory (also one
 * closed in quotes, as PowerShell and cmd suggest them) or an `--option=`.
 */
export function continuesWord(item: CompletionItem): boolean {
  return /[/\\=]$/.test(item.text) || (item.kind === 'path' && /[/\\]$/.test(item.label));
}

/** The keys that accepting `item` types (its text never with control characters). */
export function acceptKeys(item: CompletionItem): string {
  const space = SPACED.has(item.kind) && !continuesWord(item) ? ' ' : '';
  return (
    '\x7f'.repeat(item.deleteBefore) +
    '\x1b[3~'.repeat(item.deleteAfter) +
    stripControls(item.text) +
    space
  );
}

/**
 * The ghost text for `input`: the rest of the line with the first of `items` (in the list's
 * order) that continues it. Only offered with the cursor at the end of the line.
 */
export function ghostFor(input: InputLine, items: CompletionItem[]): string | null {
  if (input.cursor !== input.line.length || !input.line.trim()) return null;
  for (const item of items) {
    if (item.deleteAfter !== 0) continue;
    const head = input.line.slice(0, input.line.length - item.deleteBefore);
    const full = head + item.text;
    if (full.length > input.line.length && full.startsWith(input.line)) {
      return full.slice(input.line.length);
    }
  }
  return null;
}

/**
 * What was typed after `base` was read, if it only added characters at the cursor: the part the
 * screen shows now (`now`) followed by keys the shell has not echoed yet (`unechoed`). `null`
 * when the line changed in any other way.
 */
export function typedSince(
  base: InputLine,
  now: InputLine | null,
  unechoed: string,
): string | null {
  if (!now) return null;
  const grown = now.cursor - base.cursor;
  if (grown < 0 || now.line.length - base.line.length !== grown) return null;
  const head = base.line.slice(0, base.cursor);
  const tail = base.line.slice(base.cursor);
  const extra = now.line.slice(base.cursor, now.cursor);
  if (!now.line.startsWith(head) || now.line.slice(now.cursor) !== tail) return null;
  return extra + unechoed;
}

/**
 * `item` (suggested for `base`) for the input after `extra` was typed at the cursor: it then
 * also replaces `extra`, if it still matches the word with it. `null` when it does not.
 *
 * Without this, a list still open from before the last key would leave that key in front of
 * the accepted word (`cd D` → `cd DDocuments/`).
 */
export function rebaseItem(
  item: CompletionItem,
  base: InputLine,
  extra: string,
): CompletionItem | null {
  if (!extra) return item;
  if (/\s/.test(extra)) return null;
  const replaced = base.line.slice(base.cursor - item.deleteBefore, base.cursor) + extra;
  const query = queryFor(replaced, item.kind);
  if (!query || matchIndexes(stripControls(item.text), query).length === 0) return null;
  return { ...item, deleteBefore: item.deleteBefore + extra.length };
}

/** Whether `item` is the word as typed (ignoring case, which PowerShell and cmd do). */
function isExact(item: CompletionItem, word: string): boolean {
  return item.text === word || item.text.toLowerCase() === word.toLowerCase();
}

/**
 * The rows of the list for `word`. A word typed in full stays in the list, first, so it still
 * shows what the command does (`pwd` is Get-Location). A list that would only repeat the word
 * without telling anything about it is not worth opening.
 */
export function listItems(items: CompletionItem[], word: string): CompletionItem[] {
  const exact = items.filter((i) => isExact(i, word));
  const rest = items.filter((i) => !isExact(i, word));
  if (rest.length === 0 && exact.every((i) => !i.description)) return [];
  return [...exact, ...rest].slice(0, MAX_ITEMS);
}

/**
 * The ghost text for a suggested `line` when the screen shows `input`: what is left of it, if
 * the cursor is at the end of the input and the input is the start of the line.
 */
export function ghostRest(line: string, input: InputLine): string | null {
  if (input.cursor !== input.line.length || !input.line.trim()) return null;
  if (line.length <= input.line.length || !line.startsWith(input.line)) return null;
  return line.slice(input.line.length);
}

/** The first word of `ghost` (with the spaces before it), for accepting word by word. */
export function ghostWord(ghost: string): string {
  const m = /^\s*\S+/.exec(ghost);
  return m ? m[0] : ghost;
}

/**
 * Keys that delete text in a shell's line editor: Backspace (also with Ctrl or Alt), Delete,
 * Ctrl+W, Ctrl+U, Ctrl+K, and Escape (PowerShell's RevertLine).
 */
const DELETE_KEYS = new Set(['\x7f', '\b', '\x1b\x7f', '\x1b\b', '\x17', '\x15', '\x0b', '\x1b']);
export function deletesText(data: string): boolean {
  // Delete, also with modifiers (`ESC [3;5~`).
  if (DELETE_KEYS.has(data) || (data.startsWith('\x1b[3') && data.endsWith('~'))) return true;
  // A selection deleted: the cursor moved to its end, then Backspace over it.
  let rest = data;
  while (rest.startsWith('\x1b[C') || rest.startsWith('\x1b[D')) rest = rest.slice(3);
  return rest.length > 0 && rest.replaceAll('\x7f', '') === '';
}

/** Whether `data` from `onData` is typing that may change the word being completed. */
function isTyping(data: string): boolean {
  if (data === '\x7f' || data === '\b') return true;
  if (data.length === 0 || data.length > 64) return false;
  for (let i = 0; i < data.length; i++) if (data.charCodeAt(i) < 0x20) return false;
  return true;
}

export function attachAutocomplete(term: Terminal, deps: AutocompleteDeps): Autocomplete {
  let phase: Phase = 'unknown';
  let marker: IMarker | null = null;
  let markCol = 0;
  let cwd: string | null = null;
  let shell: ShellDialect | null = null;
  let reported: string[] = [];
  let newline: 'key' | 'alt' | null = null;
  /** What the shell draws before each line of a command after the first. */
  let continuation = '';
  /** Rows below the input mark the command was seen to reach (see `readLayout`). */
  let reach = 0;
  /**
   * Until when the command ends where the cursor is: a key deleted text on the command's last
   * row (nothing is under it), so lines it joined are gone once the shell answered, in however
   * many writes that comes. Any other key ends it.
   */
  let shrinkUntil = 0;
  let pending = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let seq = 0;
  let view: PopupView | null = null;
  /** The ghost text on screen: the rest of `ghostLine` after what is typed. */
  let ghost: string | null = null;
  /** The whole line the ghost text completes. */
  let ghostLine: string | null = null;
  let ghostShown: GhostView | null = null;
  /** Suggestions for the input as it is now (in `tab` mode, shown on Tab). */
  let ready: { line: string; cursor: number; items: CompletionItem[]; word: string } | null = null;
  /** Open the list as soon as the next answer arrives (Tab / Ctrl+Space). */
  let wantOpen = false;
  /** When the user last typed (see `ECHO_WINDOW_MS`). */
  let typedAt = 0;
  /** The input the last request was made for (`line` + cursor), to skip repeats. */
  let asked: string | null = null;
  /**
   * Keys typed that the shell has not echoed yet (on a slow link, or while it is busy), and
   * the input as the screen showed it when they were last checked.
   */
  let unechoed = '';
  let echoBase: InputLine | null = null;
  const disposables: IDisposable[] = [];

  const setView = (v: PopupView | null) => {
    view = v;
    watch(v ? deps.root() : null);
    deps.onView(v);
  };
  const emitGhost = (v: GhostView | null) => {
    const same =
      v === null || ghostShown === null
        ? v === ghostShown
        : v.text === ghostShown.text &&
          v.left === ghostShown.left &&
          v.top === ghostShown.top &&
          v.height === ghostShown.height;
    if (same) return;
    ghostShown = v;
    deps.onGhost(v);
  };
  /**
   * Draws the rest of `ghostLine` after the line as the screen shows it now, at the cursor.
   * Runs after every write: a shell may echo a key in several writes (PSReadLine through
   * ConPTY hides the cursor first, then redraws the line), so the ghost follows the screen
   * rather than the keys.
   */
  const syncGhost = () => {
    const input = ghostLine === null ? null : currentInput();
    ghost = input && ghostLine !== null ? ghostRest(ghostLine, input) : null;
    const p = ghost ? cellPosition() : null;
    emitGhost(ghost && p ? { text: ghost, ...p } : null);
  };
  const setGhost = (line: string | null) => {
    ghostLine = line;
    syncGhost();
  };
  const resetUnechoed = () => {
    unechoed = '';
    echoBase = null;
  };
  /** Drops the keys from `unechoed` that the screen now shows (the cursor moved past them). */
  const trackEcho = () => {
    if (!unechoed) return;
    const now = currentInput();
    if (!now || !echoBase) {
      resetUnechoed();
      return;
    }
    const grown = now.cursor - echoBase.cursor;
    if (grown >= 0 && now.line.length - echoBase.line.length === grown) {
      unechoed = unechoed.slice(grown);
      echoBase = now;
    } else {
      // The shell redrew the line some other way: assume it caught up.
      resetUnechoed();
    }
  };
  const close = () => {
    seq++;
    if (timer) clearTimeout(timer);
    timer = null;
    wantOpen = false;
    ready = null;
    asked = null;
    if (view) setView(null);
    setGhost(null);
  };

  const shellMark = (data: string) => {
    const [code, ...rest] = data.split(';');
    switch (code) {
      case 'A':
        phase = 'prompt';
        // Shells that name themselves do so after every A (another shell may run now).
        shell = null;
        newline = null;
        continuation = '';
        marker?.dispose();
        marker = null;
        close();
        break;
      case 'B':
        phase = 'input';
        marker?.dispose();
        marker = term.registerMarker(0);
        markCol = term.buffer.active.cursorX;
        reach = 0;
        break;
      case 'C':
        phase = 'running';
        close();
        break;
      case 'D':
        phase = 'idle';
        break;
      case 'P': {
        const prop = rest.join(';');
        if (prop.startsWith('Cwd=')) cwd = pathOfCwdProperty(prop.slice(4));
        else if (prop.startsWith('Shell=')) shell = dialectOf(prop.slice(6));
        else if (prop.startsWith('Newline=')) {
          const v = prop.slice(8);
          newline = v === 'key' || v === 'alt' ? v : null;
        } else if (prop.startsWith('Continuation=')) {
          // Colours in it take no room on screen.
          // eslint-disable-next-line no-control-regex
          continuation = unescape633(prop.slice(13)).replace(/\x1b\[[0-9;]*m/g, '');
        } else if (prop.startsWith('TermwireCommands=')) {
          reported = unescape633(prop.slice(18))
            .split(',')
            .filter((n) => n.length > 0);
        }
        break;
      }
    }
    return false;
  };
  disposables.push(term.parser.registerOscHandler(133, shellMark));
  disposables.push(term.parser.registerOscHandler(633, shellMark));
  disposables.push(
    term.parser.registerOscHandler(7, (data) => {
      const p = pathOfFileUrl(data);
      if (p) cwd = p;
      return false;
    }),
  );
  disposables.push(
    term.parser.registerOscHandler(9, (data) => {
      const p = pathOfOsc9(data);
      if (p) cwd = p;
      return false;
    }),
  );

  const metrics = () => {
    const screen = term.element?.querySelector<HTMLElement>('.xterm-screen');
    const root = deps.root();
    if (!screen || !root) return null;
    const sr = screen.getBoundingClientRect();
    const rr = root.getBoundingClientRect();
    return { sr, rr, cw: sr.width / term.cols, ch: sr.height / term.rows };
  };

  /** Where the caret is on the terminal's screen (its row may be below the last one). */
  const caretAt = () => {
    const buf = term.buffer.active;
    const c = deps.caret?.();
    return c
      ? { cursorX: c.col, cursorY: c.row - buf.baseY }
      : { cursorX: buf.cursorX, cursorY: buf.cursorY };
  };

  const cellPosition = (): Omit<GhostView, 'text'> | null => {
    const m = metrics();
    if (!m) return null;
    const drawn = deps.caretRect?.();
    if (drawn) {
      return { left: drawn.left - m.rr.left, top: drawn.top - m.rr.top, height: drawn.height };
    }
    const { cursorX, cursorY } = caretAt();
    return {
      left: m.sr.left - m.rr.left + cursorX * m.cw,
      top: m.sr.top - m.rr.top + cursorY * m.ch,
      height: m.ch,
    };
  };

  /**
   * Where the list for `items` opens: measured against the pane (the root element), not the
   * terminal's screen, which in the block view reaches above the pane (its rows that are cards
   * are moved out of sight).
   */
  const position = (
    items: CompletionItem[],
  ): Pick<PopupView, 'left' | 'top' | 'above' | 'maxHeight'> => {
    const height = popupHeight(
      items.length,
      items.some((i) => Boolean(i.description) || i.text !== i.label),
    );
    const m = metrics();
    if (!m) return { left: 0, top: 0, above: false, maxHeight: height };
    const { sr, rr, cw, ch } = m;
    const drawn = deps.caretRect?.();
    const { cursorX, cursorY } = caretAt();
    const top = drawn ? drawn.top - rr.top : sr.top - rr.top + cursorY * ch;
    const left = drawn ? drawn.left - rr.left : sr.left - rr.left + cursorX * cw;
    return placePopup({
      cursor: { left, top, bottom: top + (drawn?.height ?? ch) },
      pane: { width: rr.width, height: rr.height },
      height,
    });
  };

  /** Places the open list again (the pane was resized, or what holds the terminal scrolled). */
  const reposition = () => {
    if (!view) return;
    const p = position(view.items);
    if (
      p.left !== view.left ||
      p.top !== view.top ||
      p.above !== view.above ||
      p.maxHeight !== view.maxHeight
    ) {
      setView({ ...view, ...p });
    }
  };
  /** The pane watched for size changes and scrolling while the list is open. */
  let watched: HTMLElement | null = null;
  const resizes =
    typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => reposition());
  const watch = (el: HTMLElement | null) => {
    if (el === watched) return;
    if (watched) {
      resizes?.unobserve(watched);
      watched.removeEventListener('scroll', reposition, true);
    }
    watched = el;
    if (el) {
      resizes?.observe(el);
      // Scroll events do not bubble: caught on the way down, from any scroller in the pane.
      el.addEventListener('scroll', reposition, true);
    }
  };

  const mark = () =>
    phase === 'input' && marker?.isDisposed === false && marker.line >= 0
      ? { line: marker.line, col: markCol }
      : null;
  /** The command at a marked prompt, all of its lines. */
  const layoutNow = (): InputLayout | null => {
    const m = mark();
    return m ? readLayout(term.buffer.active, m, { continuation, rows: reach }) : null;
  };
  const fullInput = (): InputLine | null => {
    const edited = deps.edited?.();
    if (edited) return edited;
    if (phase === 'running' || phase === 'prompt') return null;
    const l = layoutNow();
    if (l) return { line: l.line, cursor: l.cursor };
    return mark() ? null : readInput(term.buffer.active, null);
  };
  /** The line being completed: of a command with several lines, the one with the cursor. */
  const currentInput = (): InputLine | null => {
    const input = fullInput();
    if (!input?.line.includes('\n')) return input;
    const { line, cursor } = lineAtCursor(input);
    return { line, cursor };
  };

  const show = (items: CompletionItem[], word: string) => {
    const visible = listItems(items, word);
    if (visible.length === 0) {
      if (view) setView(null);
      return false;
    }
    setView({ items: visible, selected: 0, word, ...position(visible) });
    return true;
  };

  const run = async () => {
    timer = null;
    if (!deps.enabled() || phase === 'running' || phase === 'prompt') {
      close();
      return;
    }
    const input = currentInput();
    if (!input?.line.trim()) {
      close();
      return;
    }
    // Echoes that did not change the line (cursor blinks, a redraw) need no new answer.
    const key = `${input.cursor}\0${input.line}`;
    if (key === asked && !wantOpen) return;
    asked = key;
    const mine = ++seq;
    let items: CompletionItem[];
    try {
      items = await deps.request(input, cwd, shell);
    } catch {
      items = [];
    }
    if (mine !== seq) return;
    const word = wordBefore(input);
    ready = { line: input.line, cursor: input.cursor, items, word };
    // The first suggestion as the list shows it.
    const listed = listItems(items, word);
    const rest = deps.ghost() ? ghostFor(input, listed.length > 0 ? listed : items) : null;
    setGhost(rest ? input.line + rest : null);
    if (deps.mode() === 'auto' || wantOpen || view) {
      wantOpen = false;
      show(items, word);
    }
  };

  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void run(), DEBOUNCE_MS);
  };

  /** The input may have changed: suggestions follow it. */
  const afterChange = () => {
    trackEcho();
    if (ghostLine !== null) syncGhost();
    if (!pending && Date.now() - typedAt > ECHO_WINDOW_MS) return;
    pending = false;
    schedule();
  };
  disposables.push(
    term.onWriteParsed(() => {
      // How far down the command reaches: rows the cursor was on (see `readLayout`).
      if (phase === 'input' && marker && !marker.isDisposed) {
        const buf = term.buffer.active;
        const row = buf.baseY + buf.cursorY - marker.line;
        reach = Date.now() < shrinkUntil ? Math.max(0, row) : Math.max(reach, row);
      }
      afterChange();
    }),
  );
  disposables.push(term.onResize(close));
  disposables.push(term.onScroll(close));
  const blur = () => close();
  term.textarea?.addEventListener('blur', blur);

  /** Asks again for the input as it is now and opens the list with the answer. */
  const refresh = () => {
    close();
    wantOpen = true;
    schedule();
  };

  const accept = (index: number) => {
    const picked = view?.items[index];
    if (!picked) return;
    const base = ready ? { line: ready.line, cursor: ready.cursor } : null;
    const extra = base ? typedSince(base, currentInput(), unechoed) : '';
    const item = base && extra !== null ? rebaseItem(picked, base, extra) : null;
    if (!item) {
      refresh();
      return;
    }
    close();
    resetUnechoed();
    const keys = acceptKeys(item);
    pending = continuesWord(item);
    // Only a directory or `--opt=` reopens the list; other accepted words end it.
    typedAt = pending ? Date.now() : 0;
    deps.send(keys);
  };

  const acceptGhost = (text: string) => {
    setGhost(null);
    // Keys typed but not echoed yet are already part of the ghost text on screen.
    if (unechoed && !text.startsWith(unechoed)) return;
    const rest = text.slice(unechoed.length);
    resetUnechoed();
    pending = true;
    typedAt = Date.now();
    const keys = stripControls(rest);
    if (keys) deps.send(keys);
  };

  /** The suggestions computed for exactly the input on screen, if any. */
  const readyNow = () => {
    const input = currentInput();
    if (!ready || !input) return null;
    return ready.line === input.line && ready.cursor === input.cursor ? ready : null;
  };

  return {
    noteInput: (data, opts) => {
      shrinkUntil = 0;
      if (phase === 'input' && marker && !marker.isDisposed && deletesText(data)) {
        const buf = term.buffer.active;
        if (opts?.toEnd || buf.baseY + buf.cursorY - marker.line >= reach) {
          shrinkUntil = Date.now() + ECHO_WINDOW_MS;
        }
      }
      if (!deps.enabled()) return;
      if (isTyping(data)) {
        pending = true;
        typedAt = Date.now();
        if (data === '\x7f' || data === '\b') {
          if (unechoed) unechoed = unechoed.slice(0, -1);
          // It deletes what the list was made for: the list waits for the next answer.
          else ready = null;
        } else {
          if (!unechoed) echoBase = currentInput();
          unechoed += data;
        }
        // The ghost stays only while the typed text continues it; it moves along once the
        // shell has echoed the key (see syncGhost).
        if (!(ghost && data !== '\x7f' && ghost.startsWith(data) && ghost.length > data.length)) {
          setGhost(null);
        }
      } else {
        pending = false;
        typedAt = 0;
        resetUnechoed();
        close();
      }
    },
    handleKey: (e) => {
      // An input method composing: its keys (↑, Tab, →, Enter, Esc) are its own.
      if (e.type !== 'keydown' || isComposingKey(e)) return false;
      const plain = !e.altKey && !e.ctrlKey && !e.metaKey;
      if (ghost && !e.shiftKey) {
        if (plain && (e.key === 'ArrowRight' || e.key === 'End')) {
          if (view) setView(null);
          acceptGhost(ghost);
          e.preventDefault();
          return true;
        }
        // Word by word: Ctrl+→ (Option+→ on macOS, which otherwise jumps a word).
        if ((e.ctrlKey || e.altKey) && !e.metaKey && e.key === 'ArrowRight') {
          if (view) setView(null);
          acceptGhost(ghostWord(ghost));
          e.preventDefault();
          return true;
        }
      }
      if (!view) {
        if (plain && !e.shiftKey && e.key === 'Tab' && deps.mode() === 'tab' && deps.enabled()) {
          const r = readyNow();
          if (r && show(r.items, r.word)) {
            e.preventDefault();
            e.stopPropagation();
            return true;
          }
        }
        return false;
      }
      if (!plain) return false;
      const n = view.items.length;
      switch (e.key) {
        case 'ArrowDown':
          setView({ ...view, selected: (view.selected + 1) % n });
          break;
        case 'ArrowUp':
          setView({ ...view, selected: (view.selected - 1 + n) % n });
          break;
        case 'Tab':
          accept(view.selected);
          break;
        case 'Escape':
          // Hides the list; the inline suggestion stays.
          wantOpen = false;
          setView(null);
          break;
        case 'Enter':
          close();
          return false;
        default:
          return false;
      }
      e.preventDefault();
      e.stopPropagation();
      return true;
    },
    pick: accept,
    hover: (index) => {
      if (view && index !== view.selected) setView({ ...view, selected: index });
    },
    open: () => {
      if (!deps.enabled()) return;
      const r = readyNow();
      if (r && show(r.items, r.word)) return;
      wantOpen = true;
      schedule();
    },
    close,
    cwd: () => cwd,
    shell: () => shell,
    reportedCommands: () => reported,
    phase: () => phase,
    input: fullInput,
    layout: () => (phase === 'input' ? layoutNow() : null),
    newline: () => newline,
    inputMark: mark,
    lastRow: () => (phase === 'input' && marker && !marker.isDisposed ? marker.line + reach : null),
    changed: afterChange,
    dispose: () => {
      close();
      marker?.dispose();
      term.textarea?.removeEventListener('blur', blur);
      watch(null);
      resizes?.disconnect();
      for (const d of disposables) d.dispose();
    },
  };
}
