// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * IntelliJ's Clone Caret Above and Below: press the modifier twice, hold it down the second
 * time and press ↑ or ↓ (⌥⌥↑ on macOS, Ctrl Ctrl ↑ elsewhere); every further arrow while it is
 * held adds another caret. Monaco binds keys, not a double press, so the editor's own element
 * watches for it in the capture phase (before Monaco sees the arrow) while the IntelliJ keymap
 * is on. A single press keeps the key's own meaning (⌥↑ extends the selection).
 */
import type { IDisposable } from 'monaco-editor';

import type { MonacoApi } from './loader';

/** The modifier key, as `KeyboardEvent.key` names it. */
export type CaretModifier = 'Alt' | 'Control';
export type CloneDirection = 'up' | 'down';

/** The second press must follow the release of the first within this time (milliseconds). */
const DOUBLE_PRESS_MS = 400;

/** Whether `e` holds `modifier` and no other modifier. */
function onlyModifier(e: KeyboardEvent, modifier: CaretModifier): boolean {
  const alt = modifier === 'Alt';
  return e.altKey === alt && e.ctrlKey === !alt && !e.metaKey && !e.shiftKey;
}

/** Follows the key presses of an editor; `keydown` tells which caret to clone, if any. */
export function doublePressTracker(now: () => number = () => performance.now()) {
  /** When the modifier was last released after a press on its own. */
  let releasedAt = Number.NEGATIVE_INFINITY;
  /** The modifier is down and no other key was pressed with it. */
  let alone = false;
  /** The modifier is down for the second time in a row. */
  let armed = false;
  return {
    keydown(e: KeyboardEvent, modifier: CaretModifier): CloneDirection | null {
      if (e.key === modifier) {
        if (!e.repeat) {
          armed = now() - releasedAt <= DOUBLE_PRESS_MS;
          alone = true;
        }
        return null;
      }
      if (armed && onlyModifier(e, modifier)) {
        if (e.key === 'ArrowUp') return 'up';
        if (e.key === 'ArrowDown') return 'down';
      }
      alone = false;
      armed = false;
      releasedAt = Number.NEGATIVE_INFINITY;
      return null;
    },
    keyup(e: KeyboardEvent, modifier: CaretModifier): void {
      if (e.key !== modifier) return;
      releasedAt = alone && !armed ? now() : Number.NEGATIVE_INFINITY;
      alone = false;
      armed = false;
    },
  };
}

/**
 * Watches every editor for the double press while `modifier()` names one (the IntelliJ keymap
 * is on), and adds a caret above or below.
 */
export function installCloneCaret(m: MonacoApi, modifier: () => CaretModifier | null): void {
  m.editor.onDidCreateEditor((ed) => {
    const node = ed.getContainerDomNode();
    const tracker = doublePressTracker();
    const down = (e: KeyboardEvent) => {
      const mod = modifier();
      if (!mod) return;
      const dir = tracker.keydown(e, mod);
      if (!dir || !ed.hasTextFocus()) return;
      e.preventDefault();
      e.stopPropagation();
      ed.trigger(
        'keyboard',
        dir === 'up' ? 'editor.action.insertCursorAbove' : 'editor.action.insertCursorBelow',
        null,
      );
    };
    const up = (e: KeyboardEvent) => {
      const mod = modifier();
      if (mod) tracker.keyup(e, mod);
    };
    node.addEventListener('keydown', down, true);
    node.addEventListener('keyup', up, true);
    const off: IDisposable = ed.onDidDispose(() => {
      node.removeEventListener('keydown', down, true);
      node.removeEventListener('keyup', up, true);
      off.dispose();
    });
  });
}
