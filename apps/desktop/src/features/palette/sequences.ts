// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Key sequences: bindings of several chords (`Mod+K Mod+S`) and the leader key (a prefix as in
 * tmux: the leader, then `%` splits the pane).
 *
 * The app shell feeds every key press to a `SequenceController` before anything else sees it
 * (a capture listener on the window). While no sequence has started, a press that is the first
 * chord of one (or the leader) starts it; from then on until it ends, no key reaches the
 * terminal, the editor or a text field:
 *
 * - a press that continues a sequence waits for the next one, or runs the action it completes;
 * - a press that continues none ends the sequence and is dropped (so a mistyped key never
 *   lands in the shell);
 * - Esc, the timeout (Settings → Shortcuts, 1.5 s by default), a click and the window losing
 *   focus end it too;
 * - the leader pressed again right after the leader goes through as the key itself (Ctrl+A
 *   twice sends Ctrl+A to the shell, or to tmux in it);
 * - modifier keys alone, and a held key repeating, change nothing.
 *
 * Matching is by the parsed chords of the keymap, compiled once when it changes (`compile`);
 * a press that starts nothing costs a loop over the first chords of the sequences.
 */
import { create } from 'zustand';

import {
  SHORTCUTS,
  bindingChords,
  canonicalBinding,
  matchesChord,
  parseBinding,
  type Binding,
  type Keymap,
  type ShortcutId,
  type ShortcutScope,
} from './shortcuts';

/** A binding of several chords, in effect (`Leader` replaced by the leader key). */
export interface SequenceEntry {
  id: ShortcutId;
  scope: ShortcutScope;
  /** The chords as written (`Ctrl+A`, `%`). */
  texts: string[];
  chords: Binding[];
  /** Each chord as `canonicalBinding` writes it. */
  keys: string[];
}

export interface CompiledSequences {
  entries: SequenceEntry[];
  /** The leader chord, if one is set. */
  leader: Binding | null;
  leaderText: string;
  leaderKey: string | null;
}

export const NO_SEQUENCES: CompiledSequences = {
  entries: [],
  leader: null,
  leaderText: '',
  leaderKey: null,
};

/** The sequences of `keymap` (in effect, see `buildKeymap`) and leader key `leader`. */
export function compile(keymap: Keymap, apple: boolean, leader: string): CompiledSequences {
  const entries: SequenceEntry[] = [];
  for (const s of SHORTCUTS) {
    for (const k of keymap[s.id]) {
      const texts = bindingChords(k);
      if (texts.length < 2) continue;
      const chords = texts.map(parseBinding);
      if (chords.some((c) => c === null)) continue;
      entries.push({
        id: s.id,
        scope: s.scope,
        texts,
        chords: chords as Binding[],
        keys: texts.map((t) => canonicalBinding(t, apple) ?? t),
      });
    }
  }
  const lead = leader ? parseBinding(leader) : null;
  return {
    entries,
    leader: lead,
    leaderText: lead ? leader : '',
    leaderKey: lead ? canonicalBinding(leader, apple) : null,
  };
}

/** What happens to a key press (see `SequenceMatcher.feed`). */
export type Step =
  /** Not part of a sequence: it goes on as usual. */
  | { kind: 'none' }
  /** A sequence started or goes on: the press is dropped. */
  | { kind: 'wait' }
  /** A sequence is complete: the press is dropped and `entry`'s action runs. */
  | { kind: 'run'; entry: SequenceEntry }
  /** The sequence ended without an action (no match, Esc): the press is dropped. */
  | { kind: 'cancel' }
  /** The leader twice: the press goes through as the key itself. */
  | { kind: 'pass' };

/** Where a key press was made, as far as sequences care. */
export interface KeyContext {
  /** Whether actions of `scope` can run there (global ones always can). */
  inScope: (scope: ShortcutScope) => boolean;
  /**
   * Whether a sequence other than the leader's may start with this press: not where the press
   * belongs to the editor or the shell (see `editorKeeps`, `keepsKey`), as a single key there.
   */
  mayStart: () => boolean;
}

/** A started sequence. */
export interface Pending {
  /** The chords pressed so far, as written in the bindings. */
  pressed: string[];
  /** Whether it started with the leader key. */
  leader: boolean;
  /** The sequences it can still become. */
  candidates: SequenceEntry[];
}

const MODIFIER_KEYS = new Set([
  'Control',
  'Meta',
  'Alt',
  'Shift',
  'OS',
  'AltGraph',
  'CapsLock',
  'Fn',
  'FnLock',
  'Hyper',
  'Super',
  'Symbol',
  'NumLock',
  'ScrollLock',
]);

function isEscape(e: KeyboardEvent): boolean {
  return e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
}

/** The state machine of sequences, without timers (see `SequenceController`). */
export class SequenceMatcher {
  private compiled: CompiledSequences = NO_SEQUENCES;
  private state: Pending | null = null;

  get pending(): Pending | null {
    return this.state;
  }

  /** Uses new sequences (the keymap or the leader changed); a started one ends. */
  setCompiled(compiled: CompiledSequences): void {
    this.compiled = compiled;
    this.state = null;
  }

  /** Ends a started sequence; whether one had started. */
  cancel(): boolean {
    const had = this.state !== null;
    this.state = null;
    return had;
  }

  /** Feeds key press `e` (a keydown) and tells what becomes of it. */
  feed(e: KeyboardEvent, apple: boolean, ctx: KeyContext): Step {
    const state = this.state;
    if (!state) return this.start(e, apple, ctx);
    // Modifiers on their way to a chord, and a held key repeating, change nothing.
    if (MODIFIER_KEYS.has(e.key)) return { kind: 'none' };
    if (e.repeat) return { kind: 'wait' };
    const { leader } = this.compiled;
    if (state.leader && state.pressed.length === 1 && leader && matchesChord(e, leader, apple)) {
      this.state = null;
      return { kind: 'pass' };
    }
    if (isEscape(e)) {
      this.state = null;
      return { kind: 'cancel' };
    }
    const depth = state.pressed.length;
    const next = state.candidates.filter((c) => {
      const chord = c.chords[depth];
      return chord !== undefined && matchesChord(e, chord, apple);
    });
    const done = next.find((c) => c.chords.length === depth + 1);
    if (done) {
      this.state = null;
      return { kind: 'run', entry: done };
    }
    if (next.length === 0) {
      this.state = null;
      return { kind: 'cancel' };
    }
    this.state = {
      pressed: [...state.pressed, next[0]?.texts[depth] ?? ''],
      leader: state.leader,
      candidates: next,
    };
    return { kind: 'wait' };
  }

  private start(e: KeyboardEvent, apple: boolean, ctx: KeyContext): Step {
    const { entries, leader, leaderText } = this.compiled;
    if (entries.length === 0 && !leader) return { kind: 'none' };
    if (e.isComposing || MODIFIER_KEYS.has(e.key)) return { kind: 'none' };
    if (leader && matchesChord(e, leader, apple)) {
      // The leader starts a sequence even with nothing bound after it: pressed again, it goes
      // through as the key itself.
      const key = this.compiled.leaderKey;
      this.state = {
        pressed: [leaderText],
        leader: true,
        candidates: entries.filter((c) => c.keys[0] === key && ctx.inScope(c.scope)),
      };
      return { kind: 'wait' };
    }
    let candidates: SequenceEntry[] | null = null;
    const leaderKey = this.compiled.leaderKey;
    for (const c of entries) {
      // Those starting with the leader did not match above.
      if (leaderKey !== null && c.keys[0] === leaderKey) continue;
      const first = c.chords[0];
      if (first && matchesChord(e, first, apple) && ctx.inScope(c.scope)) {
        (candidates ??= []).push(c);
      }
    }
    if (!candidates || !ctx.mayStart()) return { kind: 'none' };
    this.state = { pressed: [candidates[0]?.texts[0] ?? ''], leader: false, candidates };
    return { kind: 'wait' };
  }
}

/** A key that comes next in a started sequence, for the hint. */
export interface NextKey {
  /** The chord as written in the binding (`%`, `Mod+S`). */
  keys: string;
  /** The action it runs, if it completes a sequence. */
  action: ShortcutId | null;
  /** How many longer sequences go on after it. */
  more: number;
}

/** A started sequence as the hint shows it. */
export interface PendingView {
  pressed: string[];
  leader: boolean;
  /** The leader key (`Leader` twice sends it). */
  leaderText: string;
  next: NextKey[];
  /** Milliseconds it waits for the next key. */
  timeout: number;
  /** Changes with every step (restarts the hint's timeout bar). */
  step: number;
}

/** The keys that can come next in `p`, in the order of the actions. */
export function nextKeys(p: Pending): NextKey[] {
  const depth = p.pressed.length;
  const byKey = new Map<string, NextKey>();
  for (const c of p.candidates) {
    const key = c.keys[depth];
    const text = c.texts[depth];
    if (key === undefined || text === undefined) continue;
    let n = byKey.get(key);
    if (!n) {
      n = { keys: text, action: null, more: 0 };
      byKey.set(key, n);
    }
    if (c.chords.length === depth + 1) n.action ??= c.id;
    else n.more++;
  }
  return [...byKey.values()];
}

/** The started sequence, for the hint (`SequenceHint`). */
export const useSequence = create<{ pending: PendingView | null }>()(() => ({ pending: null }));

/** Runs the matcher with the timeout and publishes its state for the hint. */
export class SequenceController {
  private readonly matcher = new SequenceMatcher();
  private compiled: CompiledSequences = NO_SEQUENCES;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private timeout = 1500;
  private step = 0;

  constructor(
    private readonly publish: (p: PendingView | null) => void = (pending) =>
      useSequence.setState({ pending }),
  ) {}

  /** Uses new sequences and timeout; a started sequence ends. */
  configure(compiled: CompiledSequences, timeout: number): void {
    this.compiled = compiled;
    this.timeout = timeout;
    this.matcher.setCompiled(compiled);
    this.end();
  }

  get active(): boolean {
    return this.matcher.pending !== null;
  }

  /** Whether there is anything to match at all (no sequences and no leader: nothing to do). */
  get idle(): boolean {
    return this.compiled.entries.length === 0 && !this.compiled.leader;
  }

  handle(e: KeyboardEvent, apple: boolean, ctx: KeyContext): Step {
    const before = this.matcher.pending;
    const step = this.matcher.feed(e, apple, ctx);
    const after = this.matcher.pending;
    if (after === null) {
      if (before !== null) this.end();
    } else if (after !== before) {
      this.arm();
      this.publish({
        pressed: after.pressed,
        leader: after.leader,
        leaderText: this.compiled.leaderText,
        next: nextKeys(after),
        timeout: this.timeout,
        step: ++this.step,
      });
    }
    return step;
  }

  /** Ends a started sequence (the timeout, a click, the window losing focus). */
  cancel(): void {
    if (this.matcher.cancel()) this.end();
  }

  dispose(): void {
    this.matcher.cancel();
    this.end();
  }

  private arm(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.cancel();
    }, this.timeout);
  }

  private end(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.publish(null);
  }
}
