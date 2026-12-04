// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Termwire's own command line: what is typed at a prompt stays here until Enter, and only
 * then goes to the shell, all of it at once (see `promptEditor.ts`). The shell sees no keys
 * while the command is edited, so nothing it or a process in the background writes meanwhile
 * runs through the line.
 *
 * It reads the keys a terminal sends (what xterm's `onData` gives, and what the app's own
 * features send to edit a line: completions, word keys, a click in the command) with the Emacs
 * keys of readline and zle, so everything that edits a shell's line edits this one as well.
 * Positions are UTF-16 offsets; the cursor moves by grapheme (as the app's keys count).
 */
import { nextWordStart, prevWordStart, stepGrapheme } from './keys';

/** What a key did besides changing the line. */
export type EditorAction =
  /** Run the command (Enter). `rest`: the keys after it, which are not read here. */
  | { type: 'submit'; text: string; rest: string }
  /** Ctrl+D on an empty line: the shell is sent end of input (`rest` as for `submit`). */
  | { type: 'eof'; rest: string }
  /** Ctrl+L: clear the screen. */
  | { type: 'clear' }
  /** A key with nothing to do (Backspace at the start). */
  | { type: 'bell' };

export interface LineEditorOptions {
  /** Commands run before, oldest first (↑ and ↓ step through them). */
  history?: () => readonly string[];
}

const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';
/** The key the app sends on Shift+Enter (see `NEWLINE_KEY`). */
const NEWLINE = '\x1b[2426~';

/** How far a selection key moves the cursor (`all` selects the whole command). */
export type SelectBy = 'char' | 'word' | 'line' | 'all';

/**
 * The key the app sends to select in the command (Shift with an arrow, Home or End, select
 * all): `ESC [2431;<n>~`, which no keyboard sends. Only the line editor reads it, so the
 * selection is made in order with the keys around it, even before the line is known.
 */
export function selectKey(by: SelectBy, dir: -1 | 1 = 1): string {
  const n = { char: 1, word: 3, line: 5, all: 7 }[by] + (by === 'all' || dir < 0 ? 0 : 1);
  return `\x1b[2431;${String(n)}~`;
}
// eslint-disable-next-line no-control-regex
const SELECT = /^\x1b\[2431;([1-7])~$/;

interface Snapshot {
  text: string;
  cursor: number;
}

export class LineEditor {
  text = '';
  cursor = 0;
  private kill = '';
  private undo: Snapshot[] = [];
  /** Stepping through the history: the entry shown (from the newest, 1), and what was typed. */
  private back = 0;
  private draft: Snapshot | null = null;
  /** The column to keep when moving between the lines of a command. */
  private goal: number | null = null;
  /** In a bracketed paste: what came of it so far (it may come in several writes). */
  private pasting: string | null = null;
  /** The fixed end of the selection (the cursor is the other), if there is one. */
  private anchor: number | null = null;

  constructor(private readonly opts: LineEditorOptions = {}) {}

  /** Puts `text` in the line, the cursor at its end (a command taken back, typed ahead). */
  set(raw: string, cursor = raw.length): void {
    this.remember();
    const text = sanitize(raw);
    this.text = text;
    this.cursor = Math.max(0, Math.min(cursor, text.length));
    this.back = 0;
    this.draft = null;
    this.anchor = null;
  }

  /** The selected part of the command: where it was started and where the cursor is. */
  selection(): { anchor: number; focus: number } | null {
    const { anchor, cursor } = this;
    return anchor === null || anchor === cursor ? null : { anchor, focus: cursor };
  }

  /** Drops the selection (another one was made with the mouse). */
  deselect(): void {
    this.anchor = null;
  }

  /** Empties the line (Ctrl+C, a command sent). */
  reset(): void {
    this.text = '';
    this.cursor = 0;
    this.undo = [];
    this.back = 0;
    this.draft = null;
    this.goal = null;
    this.pasting = null;
    this.anchor = null;
  }

  /** Handles keys as a terminal sends them; returns what else they asked for. */
  feed(data: string): EditorAction[] {
    const actions: EditorAction[] = [];
    let i = 0;
    while (i < data.length) {
      if (this.pasting !== null) {
        const end = data.indexOf(PASTE_END, i);
        this.pasting += data.slice(i, end < 0 ? data.length : end);
        if (end < 0) break;
        const text = this.pasting.replace(/\r\n?/g, '\n');
        this.pasting = null;
        this.insert(sanitize(text));
        i = end + PASTE_END.length;
        continue;
      }
      const ch = data[i] ?? '';
      if (ch === '\x1b') {
        const seq = escapeAt(data, i);
        i += seq.length;
        const select = SELECT.exec(seq);
        if (select) this.select(Number(select[1]));
        else if (seq === '\x1b[3~' && this.dropSelected()) continue;
        else {
          // A paste or a new line replaces the selection (see `insert`); other keys end it.
          if (seq !== PASTE_START && seq !== NEWLINE) this.anchor = null;
          this.escape(seq);
        }
        continue;
      }
      const code = ch.charCodeAt(0);
      if (code < 0x20 || code === 0x7f) {
        i++;
        if ((ch === '\x7f' || ch === '\b') && this.dropSelected()) continue;
        this.anchor = null;
        const before = actions.length;
        this.control(ch, actions);
        const done = actions[before];
        // The line is gone to the shell: what follows is for it (or the command it runs).
        if (done && (done.type === 'submit' || done.type === 'eof')) {
          done.rest = data.slice(i);
          return actions;
        }
        continue;
      }
      // A run of plain text is one change (and one undo step).
      let j = i;
      while (j < data.length) {
        const c = data.charCodeAt(j);
        if (c < 0x20 || c === 0x7f || c === 0x1b) break;
        j++;
      }
      this.insert(data.slice(i, j));
      i = j;
    }
    return actions;
  }

  private remember(): void {
    const last = this.undo[this.undo.length - 1];
    if (last?.text === this.text && last.cursor === this.cursor) return;
    this.undo.push({ text: this.text, cursor: this.cursor });
    if (this.undo.length > 200) this.undo.shift();
  }

  private edit(text: string, cursor: number): void {
    if (text === this.text) {
      this.cursor = cursor;
      return;
    }
    this.remember();
    this.text = text;
    this.cursor = cursor;
    this.goal = null;
  }

  private insert(raw: string): void {
    const s = sanitize(raw);
    if (!s) return;
    const sel = this.selection();
    this.anchor = null;
    const { text, cursor } = this;
    if (sel) {
      // Typing over a selection replaces it.
      const a = Math.min(sel.anchor, sel.focus);
      const b = Math.max(sel.anchor, sel.focus);
      this.edit(text.slice(0, a) + s + text.slice(b), a + s.length);
      return;
    }
    this.edit(text.slice(0, cursor) + s + text.slice(cursor), cursor + s.length);
  }

  /** A selection key (see `selectKey`): the cursor moves, the selection's start stays. */
  private select(n: number): void {
    const { text, cursor } = this;
    if (n === 7) {
      this.anchor = 0;
      this.move(text.length);
      return;
    }
    this.anchor ??= cursor;
    const forward = n % 2 === 0;
    if (n <= 2) this.move(stepGrapheme(text, cursor, forward ? 1 : -1));
    else if (n <= 4) this.move(forward ? nextWordStart(text, cursor) : prevWordStart(text, cursor));
    else this.move(forward ? text.length : 0);
  }

  /** Deletes the selection, if there is one (Backspace or Delete over it). */
  private dropSelected(): boolean {
    const sel = this.selection();
    this.anchor = null;
    if (!sel) return false;
    this.deleteRange(sel.anchor, sel.focus);
    return true;
  }

  private deleteRange(from: number, to: number, keep = false): void {
    const a = Math.max(0, Math.min(from, to));
    const b = Math.min(this.text.length, Math.max(from, to));
    if (a === b) return;
    if (keep) this.kill = this.text.slice(a, b);
    this.edit(this.text.slice(0, a) + this.text.slice(b), a);
  }

  private move(to: number): void {
    this.cursor = Math.max(0, Math.min(to, this.text.length));
    this.goal = null;
  }

  private lineStart(at = this.cursor): number {
    // Not `lastIndexOf` from -1: that still looks at the first character.
    return at <= 0 ? 0 : this.text.lastIndexOf('\n', at - 1) + 1;
  }

  private lineEnd(at = this.cursor): number {
    const n = this.text.indexOf('\n', at);
    return n < 0 ? this.text.length : n;
  }

  private control(ch: string, actions: EditorAction[]): void {
    const { text, cursor } = this;
    switch (ch) {
      case '\r':
      case '\n':
        actions.push({ type: 'submit', text, rest: '' });
        return;
      case '\x01': // beginning-of-line
        this.move(this.lineStart());
        return;
      case '\x05': // end-of-line
        this.move(this.lineEnd());
        return;
      case '\x02': // backward-char
        this.move(stepGrapheme(text, cursor, -1));
        return;
      case '\x06': // forward-char
        this.move(stepGrapheme(text, cursor, 1));
        return;
      case '\x7f':
      case '\b':
        if (cursor === 0) actions.push({ type: 'bell' });
        else this.deleteRange(stepGrapheme(text, cursor, -1), cursor);
        return;
      case '\x04': // delete-char, or end of input on an empty line
        if (!text) actions.push({ type: 'eof', rest: '' });
        else this.deleteRange(cursor, stepGrapheme(text, cursor, 1));
        return;
      case '\x0b': // kill-line
        this.deleteRange(cursor, this.lineEnd(), true);
        return;
      case '\x15': // unix-line-discard
        this.deleteRange(this.lineStart(), cursor, true);
        return;
      case '\x17': {
        // unix-word-rubout: back to whitespace
        let a = cursor;
        while (a > 0 && /\s/.test(text[a - 1] ?? '')) a--;
        while (a > 0 && !/\s/.test(text[a - 1] ?? '')) a--;
        this.deleteRange(a, cursor, true);
        return;
      }
      case '\x19': // yank
        this.insert(this.kill);
        return;
      case '\x1f': {
        // undo
        const prev = this.undo.pop();
        if (!prev) {
          actions.push({ type: 'bell' });
          return;
        }
        this.text = prev.text;
        this.cursor = prev.cursor;
        return;
      }
      case '\x14': {
        // transpose-chars
        if (cursor === 0 || text.length < 2) return;
        const at = cursor === text.length ? stepGrapheme(text, cursor, -1) : cursor;
        const before = stepGrapheme(text, at, -1);
        const after = stepGrapheme(text, at, 1);
        this.edit(
          text.slice(0, before) +
            text.slice(at, after) +
            text.slice(before, at) +
            text.slice(after),
          after,
        );
        return;
      }
      case '\x0c':
        actions.push({ type: 'clear' });
        return;
      case '\x10': // previous-history
        this.up();
        return;
      case '\x0e': // next-history
        this.down();
        return;
      default:
        // Tab (completion is the app's), Ctrl+C (the view handles it) and the rest: nothing.
        return;
    }
  }

  private escape(seq: string): void {
    const { text, cursor } = this;
    if (seq === PASTE_START) {
      this.pasting = '';
      return;
    }
    if (seq === NEWLINE || seq === '\x1b\r' || seq === '\x1b\n') {
      this.insert('\n');
      return;
    }
    switch (seq) {
      case '\x1bb': // backward-word
        this.move(prevWordStart(text, cursor));
        return;
      case '\x1bf': // forward-word
        this.move(wordEnd(text, cursor));
        return;
      case '\x1bd': // kill-word
        this.deleteRange(cursor, wordEnd(text, cursor), true);
        return;
      case '\x1b\x7f':
      case '\x1b\b': // backward-kill-word
        this.deleteRange(prevWordStart(text, cursor), cursor, true);
        return;
      case '\x1b<': // beginning-of-history
      case '\x1b>':
        return;
    }
    // eslint-disable-next-line no-control-regex
    const csi = /^\x1b(?:\[|O)([\d;]*)([A-Za-z~])$/.exec(seq);
    if (!csi) return;
    const params = csi[1] ?? '';
    const final = csi[2] ?? '';
    const [first, mod] = params.split(';');
    // Ctrl (5) or Alt (3) with an arrow moves by word.
    const word = mod === '5' || mod === '3' || mod === '9';
    switch (final) {
      case 'A':
        this.up();
        return;
      case 'B':
        this.down();
        return;
      case 'C':
        this.move(word ? nextWordStart(text, cursor) : stepGrapheme(text, cursor, 1));
        return;
      case 'D':
        this.move(word ? prevWordStart(text, cursor) : stepGrapheme(text, cursor, -1));
        return;
      case 'H':
        this.move(this.lineStart());
        return;
      case 'F':
        this.move(this.lineEnd());
        return;
      case '~':
        switch (first) {
          case '1':
          case '7':
            this.move(this.lineStart());
            return;
          case '4':
          case '8':
            this.move(this.lineEnd());
            return;
          case '3':
            if (word) this.deleteRange(cursor, nextWordStart(text, cursor), true);
            else if (cursor < text.length) {
              this.deleteRange(cursor, stepGrapheme(text, cursor, 1));
            }
            return;
          default:
            return;
        }
      default:
        return;
    }
  }

  /** ↑: the line above in the command, else the command run before. */
  private up(): void {
    const start = this.lineStart();
    if (start > 0) {
      this.toLine(this.lineStart(start - 1));
      return;
    }
    const list = this.opts.history?.() ?? [];
    if (this.back >= list.length) return;
    if (this.back === 0) this.draft = { text: this.text, cursor: this.cursor };
    this.back++;
    const entry = sanitize(list[list.length - this.back] ?? '');
    this.text = entry;
    this.cursor = entry.length;
    this.goal = null;
  }

  /** ↓: the line below in the command, else the command run after (or what was typed). */
  private down(): void {
    const end = this.lineEnd();
    if (end < this.text.length) {
      this.toLine(end + 1);
      return;
    }
    if (this.back === 0) return;
    this.back--;
    const list = this.opts.history?.() ?? [];
    const next =
      this.back === 0
        ? (this.draft ?? { text: '', cursor: 0 })
        : { text: sanitize(list[list.length - this.back] ?? ''), cursor: -1 };
    this.text = next.text;
    this.cursor = next.cursor < 0 ? next.text.length : next.cursor;
    if (this.back === 0) this.draft = null;
    this.goal = null;
  }

  /** Moves to the line starting at `start`, keeping the column. */
  private toLine(start: number): void {
    const col = this.goal ?? this.cursor - this.lineStart();
    const end = this.lineEnd(start);
    this.cursor = Math.min(start + col, end);
    this.goal = col;
  }
}

/** Where the word at or after `cursor` ends (readline's forward-word). */
function wordEnd(text: string, cursor: number): number {
  let i = cursor;
  while (i < text.length && !/[\p{L}\p{N}_]/u.test(text[i] ?? '')) i++;
  while (i < text.length && /[\p{L}\p{N}_]/u.test(text[i] ?? '')) i++;
  return i;
}

/** The escape sequence starting at `i` (ESC alone when it is cut off or unknown). */
function escapeAt(data: string, i: number): string {
  const next = data[i + 1];
  if (next === undefined) return '\x1b';
  if (next === '[' || next === 'O') {
    let j = i + 2;
    while (j < data.length && /[\d;?]/.test(data[j] ?? '')) j++;
    if (j >= data.length) return data.slice(i);
    if (data.startsWith(PASTE_START, i)) return PASTE_START;
    return data.slice(i, j + 1);
  }
  // Alt with a key.
  return data.slice(i, i + 2);
}

/**
 * Text that goes into the line: tabs and line breaks stay, other control characters go (C1
 * too, which the terminal reads as escape sequences: the line is drawn in it, and sent to the
 * shell as a bracketed paste it must not end).
 */
export function sanitize(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
}

/**
 * What draws `text` with the cursor at `cursor`, from where the cursor is (the start of the
 * line typed on): as a shell's line editor draws it, its lines after a line break from the
 * first column. `room` rows are made below first (at the bottom of the screen they scroll it),
 * so that the cursor, saved where it goes, is still there once everything after it is drawn.
 */
export function drawLine(text: string, cursor: number, room: number): string {
  const lines = (s: string) => sanitize(s).replace(/\n/g, '\r\n');
  const make = room > 0 ? `${'\n'.repeat(room)}\x1b[${String(room)}A` : '';
  return `${make}\x1b[J${lines(text.slice(0, cursor))}\x1b7${lines(text.slice(cursor))}\x1b8`;
}
