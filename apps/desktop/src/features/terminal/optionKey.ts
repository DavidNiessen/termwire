// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * What the Option key does in a terminal on a Mac (Settings → Terminal → Option key).
 *
 * Option has two jobs that clash: it is the keyboard's third level, where many layouts keep
 * characters a shell needs (German, Swiss, French, Nordic…: `|` is Option+7, `@` Option+L, `[`
 * `]` `{` `}` `\` `~` are on Option too), and terminals use it as Meta, the Alt of Linux and
 * Windows (Esc and the key: Option+B / Option+F jump by word, Option+D deletes one).
 *
 * - `auto` (the default) types what the layout puts on Option when that is a printable ASCII
 *   character or a dead key (an accent or `~` that combines with the next key), and is Meta for
 *   the rest. On a US layout Option types `∫ ƒ ∂ ˙…`, which nobody types at a shell, so Option
 *   is Meta there; on a German one `| @ [ ] { } \` come out as typed. Layouts that put letters
 *   on Option (Polish Pro: `ą ę ł`) want `characters`.
 * - `characters`: Option always types (as Terminal.app and iTerm2 do by default).
 * - `meta`: Option is always Meta.
 * - `left` / `right`: that Option key is Meta, the other one types (as in iTerm2 and Ghostty).
 */

export type OptionKey = 'auto' | 'characters' | 'meta' | 'left' | 'right';

export const OPTION_KEYS: readonly OptionKey[] = ['auto', 'characters', 'meta', 'left', 'right'];

/**
 * Whether the key of `e`, pressed with Option on a Mac, is Meta (Esc and the key) under
 * `mode`, rather than the character the keyboard layout types. `held` are the codes of the
 * Option keys down (`AltLeft`, `AltRight`): the event of the key itself does not say which.
 * Keys without Option, or with ⌘, are neither: `false`.
 */
export function optionIsMeta(
  e: Pick<KeyboardEvent, 'key' | 'altKey' | 'ctrlKey' | 'metaKey'>,
  mode: OptionKey,
  held: ReadonlySet<string>,
): boolean {
  if (!e.altKey || e.metaKey) return false;
  switch (mode) {
    case 'meta':
      return true;
    case 'characters':
      return false;
    case 'left':
      return held.has('AltLeft');
    case 'right':
      return held.has('AltRight');
    case 'auto':
      // With Control it is a key combination, never a character to type.
      return e.ctrlKey || !typesCharacter(e.key);
    default:
      // A value this build does not know (stored by a newer one): Option types.
      return false;
  }
}

/** Whether Option with this key types something worth having at a shell. */
function typesCharacter(key: string): boolean {
  return key === 'Dead' || /^[\x21-\x7e]$/.test(key);
}

/**
 * The Option keys held down now, for `optionIsMeta`: followed from the keys pressed and
 * released anywhere in the window (Option may go down before a terminal has the keyboard),
 * and forgotten when the window loses the keyboard (it misses the release then).
 */
export function heldOptionKeys(): ReadonlySet<string> {
  if (!listening && typeof window !== 'undefined') {
    listening = true;
    const update = (e: KeyboardEvent) => {
      if (e.code === 'AltLeft' || e.code === 'AltRight') {
        if (e.type === 'keydown') held.add(e.code);
        else held.delete(e.code);
      } else if (!e.altKey) {
        // No Option is down: a release this window did not see is forgotten.
        held.clear();
      }
    };
    window.addEventListener('keydown', update, true);
    window.addEventListener('keyup', update, true);
    window.addEventListener('blur', () => held.clear());
  }
  return held;
}

const held = new Set<string>();
let listening = false;
