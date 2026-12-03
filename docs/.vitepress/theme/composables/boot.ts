// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The app's side of the landing page's boot screen (markup and script: .vitepress/boot.ts).
 * `finishBoot()` lifts it once the page is ready to be seen; `whenBooted()` lets an intro that
 * keeps time in script (rather than in CSS, which is held while the screen is up) wait for it.
 */

declare global {
  interface Window {
    __twBootDone?: () => void;
  }
}

/** The boot screen's own sequence (mark, handshake, wire) takes about this long to read. */
const MIN_MS = 1250;

const booting = () =>
  typeof document !== 'undefined' && document.documentElement.classList.contains('booting');

let booted: Promise<void> | null = null;

/** Resolves when the boot screen starts to lift, at once when there is none. */
export function whenBooted(): Promise<void> {
  if (!booting()) return Promise.resolve();
  return (booted ??= new Promise((resolve) =>
    document.addEventListener('tw-booted', () => resolve(), { once: true }),
  ));
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)));

/**
 * Lifts the boot screen once the app has hydrated (it is called from the layout's `onMounted`),
 * the fonts are in and the hero's first visible picture is decoded, but not before the screen's
 * own sequence has played. The inline script lifts it regardless after a few seconds.
 */
export async function finishBoot() {
  if (!booting()) return;
  const picture = [...document.querySelectorAll<HTMLImageElement>('.hero img')].find(
    (img) => img.loading !== 'lazy' && img.offsetParent !== null,
  );
  await Promise.all([
    document.fonts?.ready,
    picture?.decode().catch(() => {}),
    // performance.now() counts from the navigation, when the screen went up.
    sleep(MIN_MS - performance.now()),
  ]);
  window.__twBootDone?.();
}
