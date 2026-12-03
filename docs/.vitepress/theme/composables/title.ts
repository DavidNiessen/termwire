// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The browser tab's title, as a terminal would show it. Each time a page opens, its title is
 * typed in behind a prompt and a block cursor, the cursor blinks a few times, and the plain
 * title is left behind. Switching to another tab detaches the page like a tmux session
 * ("Termwire [detached]", the page's name first so a narrow tab still says what it is); coming
 * back runs `tmux a` and types the title in again.
 *
 * VitePress keeps writing the real title on navigation; a MutationObserver on <title> tells its
 * writes from ours, and each new real title starts the animation again. Nothing happens with
 * reduced motion, and the title in the HTML (what search engines and link previews read) is
 * never touched.
 */
import { onBeforeUnmount, onMounted } from 'vue';

import { prefersReducedMotion } from './motion';

const PROMPT = '❯ ';
const CURSOR = '▌';
/** The cursor's blank phase: a no-break space, which browsers keep at the end of a title. */
const BLANK = '\u00a0';
const TYPE_MS = 28;
const CMD_MS = 70;
const BLINK_MS = 480;
const BLINKS = 6;

export function useTerminalTitle() {
  let real = '';
  let written = '';
  let timers: number[] = [];
  let observer: MutationObserver | null = null;

  const write = (t: string) => {
    document.title = t;
    // What the browser stored (it trims and collapses whitespace), to recognise our own writes.
    written = document.title;
  };
  const cancel = () => {
    timers.forEach(clearTimeout);
    timers = [];
  };
  const at = (ms: number, fn: () => void) => timers.push(window.setTimeout(fn, ms));

  /** Types `command` (if any) at the prompt, then the title, then blinks and settles. */
  function play(command = '') {
    cancel();
    const title = real;
    let t = 0;
    if (command) {
      for (let n = 0; n <= command.length; n++) {
        at(t, () => write(PROMPT + command.slice(0, n) + CURSOR));
        t += CMD_MS;
      }
      t += 260;
    }
    for (let n = 0; n <= title.length; n++) {
      at(t, () => write(PROMPT + title.slice(0, n) + CURSOR));
      // A little unevenness, like a person typing; spaces take a beat longer.
      t += TYPE_MS * (title[n] === ' ' ? 1.8 : 0.7 + ((n * 7) % 5) / 8);
    }
    for (let k = 1; k <= BLINKS; k++) {
      at(t, () => write(PROMPT + title + (k % 2 ? BLANK : CURSOR)));
      t += BLINK_MS;
    }
    at(t, () => write(title));
  }

  /** The page's own name: "Terminal" from "Terminal · Termwire", "Termwire" from the home page. */
  const pageName = () => real.split(/ · | — /)[0]?.trim() || 'Termwire';

  function onVisibility() {
    if (document.hidden) {
      cancel();
      write(`${pageName()} [detached]`);
    } else {
      play('tmux a');
    }
  }

  onMounted(() => {
    if (prefersReducedMotion()) return;
    real = document.title;
    const el = document.querySelector('title');
    if (el) {
      observer = new MutationObserver(() => {
        if (document.title === written) return;
        // VitePress wrote a new title (navigation): type that one in.
        real = document.title;
        if (!document.hidden) play();
      });
      observer.observe(el, { childList: true, characterData: true, subtree: true });
    }
    document.addEventListener('visibilitychange', onVisibility);
    play();
  });

  onBeforeUnmount(() => {
    cancel();
    observer?.disconnect();
    document.removeEventListener('visibilitychange', onVisibility);
    if (real) document.title = real;
  });
}
