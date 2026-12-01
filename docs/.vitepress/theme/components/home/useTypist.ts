// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Edits lines of text the way someone at a terminal would. When the target lines change, the
 * lines are worked through in order, with the cursor on the line being edited:
 *
 * - `type` lines are backspaced to the part they share with their new text, then the rest is
 *   typed, a key at a time with a little human jitter;
 * - `output` lines are cleared at once when editing starts (like a screen being redrawn) and
 *   stream back in quickly, the way a command prints, once every line before them is done.
 *
 * The caller renders `shown` (the text of each line right now) and puts the cursor at the end
 * of line `cursor`. A new target cancels an edit in progress and starts from what is on screen.
 * With reduced motion the lines simply change.
 */
import { onBeforeUnmount, ref, watch, type Ref } from 'vue';

import { prefersReducedMotion } from '../../composables/motion';

export type LineRole = 'type' | 'output';

const BACKSPACE_MS = 11;
const TYPE_MS = 34;
const OUTPUT_MS = 10;
const OUTPUT_CHUNK = 3;
/** A beat after each typed line, like pressing Enter. */
const ENTER_MS = 140;

export function useTypist(target: Ref<string[]>, roles: LineRole[]) {
  const shown = ref<string[]>([...target.value]);
  /** The line the cursor is on; it rests at the end of the last typed line. */
  const rest = roles.lastIndexOf('type');
  const cursor = ref(rest);
  const busy = ref(false);
  let run = 0;

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  async function edit(next: string[]) {
    const id = ++run;
    const alive = () => id === run;
    busy.value = true;
    // Output is redrawn: it goes now and prints again at the end.
    roles.forEach((role, i) => {
      if (role === 'output') shown.value[i] = '';
    });
    for (let i = 0; i < next.length; i++) {
      const want = next[i] ?? '';
      if (roles[i] === 'output') {
        cursor.value = i;
        for (let n = 0; n <= want.length; n += OUTPUT_CHUNK) {
          if (!alive()) return;
          shown.value[i] = want.slice(0, n);
          await sleep(OUTPUT_MS);
        }
        shown.value[i] = want;
        continue;
      }
      const have = shown.value[i] ?? '';
      let keep = 0;
      while (keep < have.length && keep < want.length && have[keep] === want[keep]) keep++;
      if (keep === have.length && keep === want.length) continue;
      cursor.value = i;
      for (let n = have.length; n > keep; n--) {
        if (!alive()) return;
        shown.value[i] = have.slice(0, n - 1);
        await sleep(BACKSPACE_MS);
      }
      for (let n = keep + 1; n <= want.length; n++) {
        if (!alive()) return;
        shown.value[i] = want.slice(0, n);
        await sleep(TYPE_MS * (0.55 + Math.random() * 0.9));
      }
      await sleep(ENTER_MS);
    }
    if (!alive()) return;
    cursor.value = rest;
    busy.value = false;
  }

  watch(
    () => target.value.join('\n'),
    () => {
      if (prefersReducedMotion()) {
        shown.value = [...target.value];
        return;
      }
      void edit([...target.value]);
    },
  );
  onBeforeUnmount(() => {
    run++;
  });

  return { shown, cursor, busy };
}
