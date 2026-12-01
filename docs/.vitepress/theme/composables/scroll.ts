// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The scroll engine behind the landing page's scroll-driven scenes.
 *
 * One `requestAnimationFrame` ticker drives everything: it advances Lenis (inertia scrolling,
 * landing pages only) and then measures every registered scene once per frame in which the
 * page scrolled or resized. A scene writes its progress (0…1) into a CSS custom property on its
 * element (`--p` by default), and the effects themselves are plain CSS `calc()` on `transform`
 * and `opacity`, so a frame costs a handful of `getBoundingClientRect` calls and style writes:
 * no reactive state, no re-rendering, nothing for the layout engine but compositing.
 *
 * Progress modes, for an element `el` and a viewport of height `vh`:
 * - `through`: 0 when the top of `el` meets the bottom of the viewport, 1 when its bottom meets
 *   the top (parallax).
 * - `pin`: across the scroll distance of a tall section whose inner element is `position:
 *   sticky` (0 when the section reaches the top, 1 when its end leaves the bottom).
 * - `enter`: 0 when the top of `el` meets the bottom of the viewport, 1 when it reaches
 *   `enterEnd` (default 35%) of the viewport from the top (scrubbed entrances).
 * - `line`: the share of `el` that has crossed a line at `enterEnd` of the viewport height
 *   (a timeline or wire that fills as a list scrolls past).
 *
 * With `prefers-reduced-motion`, scenes are set once to their resting value (`rest`, default 1)
 * and never animate, Lenis stays off, and CSS lays pinned sections out as ordinary flow.
 */
import type Lenis from 'lenis';
import { onBeforeUnmount, onMounted, type Directive, type Ref } from 'vue';

import { prefersReducedMotion } from './motion';

export type SceneMode = 'through' | 'pin' | 'enter' | 'line';

export interface SceneOptions {
  mode?: SceneMode;
  /** The CSS custom property progress is written to (default `--p`). */
  prop?: string;
  /** For `enter`: where in the viewport (fraction from the top) progress reaches 1; for `line`, where the line is. */
  enterEnd?: number;
  /** The progress used with reduced motion (default 1: the finished state). */
  rest?: number;
  /** Called with the progress whenever it changes (after the CSS property is written). */
  onProgress?: (p: number, el: HTMLElement) => void;
}

interface Scene extends Required<Omit<SceneOptions, 'onProgress'>> {
  el: HTMLElement;
  last: number;
  onProgress?: (p: number, el: HTMLElement) => void;
}

const scenes = new Set<Scene>();
const tickers = new Set<(time: number, dt: number) => void>();
let frame = 0;
let lastTime = 0;
let dirty = true;
let lastScrollY = -1;
let lenis: Lenis | null = null;

/** Smoothed scroll velocity in px per frame-ish units (positive: scrolling down). */
let velocity = 0;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

function measure(s: Scene, vh: number): number {
  const r = s.el.getBoundingClientRect();
  switch (s.mode) {
    case 'pin':
      return clamp01(-r.top / Math.max(1, r.height - vh));
    case 'enter':
      return clamp01((vh - r.top) / Math.max(1, vh * (1 - s.enterEnd)));
    case 'line':
      return clamp01((vh * s.enterEnd - r.top) / Math.max(1, r.height));
    default:
      return clamp01((vh - r.top) / Math.max(1, r.height + vh));
  }
}

function apply(s: Scene, p: number) {
  // Skip sub-pixel changes, but always land exactly on the ends.
  if (p === s.last || (p !== 0 && p !== 1 && Math.abs(p - s.last) < 0.0002)) return;
  s.last = p;
  s.el.style.setProperty(s.prop, p.toFixed(4));
  s.onProgress?.(p, s.el);
}

function tick(time: number) {
  frame = requestAnimationFrame(tick);
  const dt = lastTime ? Math.min(64, time - lastTime) : 16;
  lastTime = time;
  lenis?.raf(time);

  const y = window.scrollY;
  const delta = lastScrollY < 0 ? 0 : y - lastScrollY;
  if (y !== lastScrollY) dirty = true;
  lastScrollY = y;
  // Ease the velocity so effects that follow it (marquee speed and skew) glide, not twitch.
  velocity += (delta - velocity) * 0.12;
  if (Math.abs(velocity) < 0.01) velocity = 0;

  if (dirty) {
    dirty = false;
    // Read every position first, then write: interleaving them would force a layout per scene.
    const vh = window.innerHeight;
    const list = [...scenes];
    const values = list.map((s) => measure(s, vh));
    list.forEach((s, i) => apply(s, values[i] ?? 0));
  }
  for (const fn of tickers) fn(time, dt);

  // Nothing to do: sleep until the next scroll, resize or registration.
  if (!lenis && tickers.size === 0 && !dirty && velocity === 0) {
    cancelAnimationFrame(frame);
    frame = 0;
    lastTime = 0;
  }
}

function wake() {
  dirty = true;
  if (!frame && typeof window !== 'undefined') frame = requestAnimationFrame(tick);
}

let listening = false;
function listen() {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  window.addEventListener('scroll', wake, { passive: true });
  window.addEventListener('resize', wake, { passive: true });
  // Fonts and images change heights after the first measurement.
  void document.fonts?.ready.then(wake);
  window.addEventListener('load', wake);
}

/** The current smoothed scroll velocity (read it inside a ticker). */
export function scrollVelocity(): number {
  return velocity;
}

/** Registers `el` as a scroll scene; returns a function that removes it. */
export function addScene(el: HTMLElement, options: SceneOptions = {}): () => void {
  const scene: Scene = {
    el,
    mode: options.mode ?? 'through',
    prop: options.prop ?? '--p',
    enterEnd: options.enterEnd ?? 0.35,
    rest: options.rest ?? 1,
    onProgress: options.onProgress,
    last: -1,
  };
  if (prefersReducedMotion()) {
    el.style.setProperty(scene.prop, String(scene.rest));
    scene.onProgress?.(scene.rest, el);
    return () => {};
  }
  scenes.add(scene);
  listen();
  wake();
  return () => scenes.delete(scene);
}

/**
 * Runs `fn(time, dt)` every frame while registered (for continuous effects such as the
 * marquee). Returns a function that removes it. Does nothing with reduced motion.
 */
export function addTicker(fn: (time: number, dt: number) => void): () => void {
  if (prefersReducedMotion()) return () => {};
  tickers.add(fn);
  listen();
  wake();
  return () => tickers.delete(fn);
}

/** Composable form of {@link addScene}, registered while the component is mounted. */
export function useScene(target: Ref<HTMLElement | null | undefined>, options: SceneOptions = {}) {
  let remove: (() => void) | null = null;
  onMounted(() => {
    if (target.value) remove = addScene(target.value, options);
  });
  onBeforeUnmount(() => remove?.());
}

/* --------------------------------------------------------------- parallax */

const parallaxRemovers = new WeakMap<HTMLElement, () => void>();

/**
 * `v-parallax="0.12"`: the element drifts against the page as it scrolls through the viewport.
 * Positive values lag behind (farther away), negative ones run ahead (nearer); 0.1 is about
 * ±1.5% of the viewport height. It uses the `translate` property, so it composes with any
 * `transform` the element already animates (reveals, hover lifts, tilts).
 */
export const vParallax: Directive<HTMLElement, number | undefined> = {
  getSSRProps: () => ({}),
  mounted(el, binding) {
    el.classList.add('parallax');
    el.style.setProperty('--plx-speed', String(binding.value ?? 0.1));
    parallaxRemovers.set(el, addScene(el, { mode: 'through', prop: '--plx', rest: 0.5 }));
  },
  updated(el, binding) {
    el.style.setProperty('--plx-speed', String(binding.value ?? 0.1));
  },
  beforeUnmount(el) {
    parallaxRemovers.get(el)?.();
  },
};

/** Recomputes every scene on the next frame (after layout changes the engine cannot see). */
export function refreshScenes() {
  wake();
}

/* ------------------------------------------------------------------ Lenis */

/**
 * Turns inertia scrolling on (landing pages) or off (docs). Lenis keeps the native scroll
 * position, so `position: sticky`, anchors, find-in-page and assistive technology keep working;
 * touch scrolling stays native. Never on with reduced motion.
 */
export async function setSmoothScroll(on: boolean) {
  if (typeof window === 'undefined') return;
  if (!on || prefersReducedMotion()) {
    lenis?.destroy();
    lenis = null;
    window.removeEventListener('pointerdown', yieldToPointer, { capture: true });
    window.removeEventListener('scroll', yieldToForeignScroll);
    return;
  }
  if (lenis) return;
  const { default: LenisCtor } = await import('lenis');
  lenis = new LenisCtor({
    autoRaf: false,
    lerp: 0.085,
    wheelMultiplier: 1,
    anchors: { offset: -88 },
    // Wheel scrolling inside the search palette, menus and code blocks stays theirs.
    allowNestedScroll: true,
    stopInertiaOnNavigate: true,
  });
  // Grabbing the scrollbar (or anything) while Lenis is still gliding hands scrolling back to the
  // browser at once; otherwise Lenis would keep steering towards its old target and the page
  // would jump back while the scrollbar is dragged.
  window.addEventListener('pointerdown', yieldToPointer, { passive: true, capture: true });
  window.addEventListener('scroll', yieldToForeignScroll, { passive: true });
  listen();
  wake();
}

/** Ends Lenis's glide where the page is now (an immediate scroll resets its animation). */
function settle() {
  lenis?.scrollTo(window.scrollY, { immediate: true, force: true });
}

function yieldToPointer() {
  if (lenis?.isScrolling === 'smooth') settle();
}

/**
 * A scroll that did not land where Lenis put the page came from somewhere else: the scrollbar
 * (browsers do not always report pointer events for it), the keyboard, find-in-page. Lenis lets
 * go of its glide and follows.
 */
function yieldToForeignScroll() {
  if (lenis?.isScrolling === 'smooth' && Math.abs(window.scrollY - lenis.animatedScroll) > 3) {
    settle();
  }
}

/** Scrolls to a position or element, through Lenis when it is on. */
export function scrollToTarget(target: number | HTMLElement, offset = 0) {
  if (lenis) {
    lenis.scrollTo(target, { offset, duration: 1.4 });
    return;
  }
  const top =
    typeof target === 'number' ? target : target.getBoundingClientRect().top + window.scrollY;
  window.scrollTo({ top: top + offset, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
}
