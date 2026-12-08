// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * What a dead key composes, typed once (xtermjs/xterm.js#5894).
 *
 * A dead key (`~` on Option+N, `^` `´` `` ` `` on a German layout, `¨` on a French one) starts a
 * composition in the terminal's hidden textarea; the next key ends it. When that key does not
 * combine with the accent (`/` after `~`), the macOS web view commits the accent, fires a
 * keypress whose character is the accent again, and inserts the key's own character with an
 * `input` event. xterm.js types what the composition left in the textarea, types the keypress's
 * character too, and drops the `input` (it takes it for the keypress's): `~~` instead of `~/`.
 *
 * So for a composition a dead key started, what xterm.js types is held back and the terminal
 * types what the web view committed instead, as a text field would show it: the composition's
 * text, then the text inserted after it. It is typed as soon as it is known, and xterm's own
 * text is held back until the key that ended the composition comes up (or another key goes
 * down, or keys that are not text come: Enter, Backspace…, which go after it, in order).
 * Compositions of an input method (Chinese, Japanese, Korean) and keys taken as Meta are left as
 * they are.
 */
import type { IDisposable, Terminal } from '@xterm/xterm';

import { keyPlatform } from './keyReplay';

/** How long a commit waits for its key to come up before it is typed anyway, in ms. */
export const DEAD_KEY_SETTLE_MS = 300;

/** Keys that do not end a composition on their own. */
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'OS', 'Fn']);

type Timer = ReturnType<typeof setTimeout>;

export interface DeadKeyTimers {
  set: (fn: () => void, ms: number) => Timer;
  clear: (t: Timer | undefined) => void;
}

const realTimers: DeadKeyTimers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (t) => clearTimeout(t),
};

/** Whether `data` is text, rather than a control key or an escape sequence. */
function isText(data: string): boolean {
  // eslint-disable-next-line no-control-regex -- control characters are what is looked for
  return !/[\x00-\x1f\x7f]/.test(data);
}

/**
 * The state of the composition a dead key started, from the textarea's events; `out` types.
 * Feed it the events in the order the page gets them, and the terminal's data through `data`.
 */
export class DeadKeyCommit {
  /** A composition started by a dead key is under way, or just ended. */
  private open = false;
  /** The last key down was a dead key: its composition is the next. */
  private deadDown = false;
  /** That dead key was pressed with Option (Alt). */
  private deadAlt = false;
  /** The composition's text (its last update, then what it ended with). */
  private text = '';
  /** Text inserted while it was open, after the composition's. */
  private extra = '';
  /** How much of `text + extra` is typed. */
  private typed = 0;
  private ended = false;
  /** The key that ends the composition (`KeyboardEvent.code`), once it went down. */
  private commitKey: string | null = null;
  private soon: Timer | undefined;
  private settle: Timer | undefined;

  constructor(
    private readonly out: (data: string) => void,
    private readonly timers: DeadKeyTimers = realTimers,
  ) {}

  /** A key went down. */
  keydown(e: Pick<KeyboardEvent, 'key' | 'code' | 'altKey'>): void {
    if (MODIFIERS.has(e.key)) return;
    if (this.open) {
      // The first key after the dead key ends the composition; any later one types it first.
      if (this.commitKey === null) this.commitKey = e.code;
      else this.close();
    }
    this.deadDown = e.key === 'Dead';
    this.deadAlt = e.altKey;
  }

  keyup(e: Pick<KeyboardEvent, 'code'>): void {
    if (this.open && this.ended && e.code === this.commitKey) this.close();
  }

  /**
   * A composition started; `optionMeta`: Option is Meta for the key that started it (xterm.js
   * types Esc and the key then, and the composition is not this one's).
   */
  compositionstart(optionMeta = false): void {
    if (this.open) this.close();
    const dead = this.deadDown && !(this.deadAlt && optionMeta);
    this.deadDown = false;
    if (!dead) return;
    this.open = true;
    this.text = '';
    this.extra = '';
    this.typed = 0;
    this.ended = false;
    this.commitKey = null;
  }

  compositionupdate(data: string): void {
    if (this.open && !this.ended) this.text = data;
  }

  compositionend(data: string): void {
    if (!this.open || this.ended) return;
    this.text = data;
    this.ended = true;
    // Ended by a key: what it committed is known (an `input` with more may still come).
    if (this.commitKey !== null) this.typeSoon();
    this.timers.clear(this.settle);
    this.settle = this.timers.set(() => this.close(), DEAD_KEY_SETTLE_MS);
  }

  input(e: { inputType: string; data: string | null }): void {
    if (!this.open || e.inputType !== 'insertText' || !e.data) return;
    this.extra += e.data;
    if (this.ended) this.typeSoon();
  }

  /**
   * Data the terminal typed: whether it is held back (the composition's text is typed instead).
   * Keys that are not text end it, after its text.
   */
  data(data: string): boolean {
    if (!this.open) return false;
    if (isText(data)) return true;
    this.close();
    return false;
  }

  /** Ends it: types what is left and lets the terminal's data through again. */
  close(): void {
    if (!this.open) return;
    this.typeNow();
    this.open = false;
    this.timers.clear(this.soon);
    this.timers.clear(this.settle);
  }

  dispose(): void {
    this.timers.clear(this.soon);
    this.timers.clear(this.settle);
    this.open = false;
  }

  /** Types what is known once the events of this turn are in. */
  private typeSoon(): void {
    this.timers.clear(this.soon);
    this.soon = this.timers.set(() => this.typeNow(), 0);
  }

  private typeNow(): void {
    const all = this.text + this.extra;
    if (all.length > this.typed) {
      const rest = all.slice(this.typed);
      this.typed = all.length;
      this.out(rest);
    }
  }
}

interface Typed {
  listeners: Set<(data: string) => void>;
  dispose: () => void;
}

const typedOf = new WeakMap<Terminal, Typed>();

/**
 * Like `term.onData`, with what a dead key composes typed once (see above). The terminal must be
 * open (`term.open`). Every listener of a terminal gets the same data.
 */
export function onTyped(term: Terminal, listener: (data: string) => void): IDisposable {
  let typed = typedOf.get(term);
  if (!typed) {
    const created: Typed = { listeners: new Set(), dispose: () => undefined };
    typed = created;
    typedOf.set(term, created);
    const emit = (data: string) => {
      for (const l of [...created.listeners]) l(data);
    };
    const commit = new DeadKeyCommit(emit);
    const raw = term.onData((data) => {
      if (!commit.data(data)) emit(data);
    });
    // On the terminal's element, capturing: before xterm.js handles the event on its textarea.
    const el = term.element;
    const ta = term.textarea;
    const only = (fn: (e: Event) => void) => (e: Event) => {
      if (e.target === ta) fn(e);
    };
    const { mac } = keyPlatform();
    const handlers: [string, (e: Event) => void][] = [
      ['keydown', only((e) => commit.keydown(e as KeyboardEvent))],
      ['keyup', only((e) => commit.keyup(e as KeyboardEvent))],
      // xterm.js has decided by now whether Option is Meta for the key (see `optionKey.ts`).
      [
        'compositionstart',
        only(() => commit.compositionstart(mac && term.options.macOptionIsMeta === true)),
      ],
      ['compositionupdate', only((e) => commit.compositionupdate((e as CompositionEvent).data))],
      ['compositionend', only((e) => commit.compositionend((e as CompositionEvent).data))],
      ['input', only((e) => commit.input(e as InputEvent))],
      // Its text goes first, then what leaves the textarea's keys behind.
      ['blur', only(() => commit.close())],
      ['paste', only(() => commit.close())],
    ];
    for (const [type, fn] of handlers) el?.addEventListener(type, fn, true);
    created.dispose = () => {
      raw.dispose();
      commit.dispose();
      for (const [type, fn] of handlers) el?.removeEventListener(type, fn, true);
    };
  }
  const own = typed;
  own.listeners.add(listener);
  return {
    dispose: () => {
      own.listeners.delete(listener);
      if (own.listeners.size === 0) {
        own.dispose();
        typedOf.delete(term);
      }
    },
  };
}
