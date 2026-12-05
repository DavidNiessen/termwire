// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The browser tab's title, as a terminal would show it. Each time a page opens, its title is
 * typed in behind a prompt and a block cursor, the cursor blinks a few times, and the plain
 * title is left behind. A tab in the background reads like a detached tmux session
 * ("Termwire [detached]", the page's name first so a narrow tab still says what it is); coming
 * back types the title in again.
 *
 * Every hidden tab is detached, whichever way it got there: switched away from, opened in the
 * background (it never sees a `visibilitychange` until it is first shown), or navigated while
 * hidden. The typing only ever plays in a visible tab, where timers run on time.
 *
 * VitePress keeps writing the real title on navigation; a MutationObserver on <title> tells its
 * writes from ours, and each new real title is typed in again. With reduced motion the title is
 * not typed, but a background tab is still detached: that is a change of words, not motion. The
 * title in the HTML (what search engines and link previews read) is never touched.
 */
import { useData } from 'vitepress';
import { onBeforeUnmount, onMounted } from 'vue';

import { prefersReducedMotion } from './motion';

const PROMPT = '❯ ';
const CURSOR = '▌';
/** The cursor's blank phase: a no-break space, which browsers keep at the end of a title. */
const BLANK = '\u00a0';
const TYPE_MS = 28;
const BLINK_MS = 480;
const BLINKS = 6;

export function useTerminalTitle() {
  const { site, page, frontmatter } = useData();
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

  /** Types the title at the prompt, then blinks the cursor and settles on the plain title. */
  function play() {
    cancel();
    const title = real;
    if (prefersReducedMotion()) {
      write(title);
      return;
    }
    let t = 0;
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

  /**
   * The page's own name: its title without the site's suffix ("Terminal", not "Terminal ·
   * Termwire"), and the site's name for a page whose title is written out whole instead of going
   * through the title template (the home page's "Termwire: Secure, serverless SSH").
   */
  const pageName = () =>
    (frontmatter.value.titleTemplate === false ? '' : page.value.title) || site.value.title;

  function detach() {
    cancel();
    write(`${pageName()} [detached]`);
  }

  /** Detached while hidden, typed in while shown. */
  const show = () => (document.hidden ? detach() : play());

  onMounted(() => {
    real = document.title;
    const el = document.querySelector('title');
    if (el) {
      observer = new MutationObserver(() => {
        if (document.title === written) return;
        // VitePress wrote a new title (navigation): that one is typed in, or detached.
        real = document.title;
        show();
      });
      observer.observe(el, { childList: true, characterData: true, subtree: true });
    }
    document.addEventListener('visibilitychange', show);
    show();
  });

  onBeforeUnmount(() => {
    cancel();
    observer?.disconnect();
    document.removeEventListener('visibilitychange', show);
    if (real) document.title = real;
  });
}
