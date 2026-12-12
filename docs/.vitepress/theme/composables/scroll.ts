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
 * Progress modes, for an element `el` and a viewport of height `vh` (the small viewport, see
 * {@link viewportHeight}):
 * - `through`: 0 when the top of `el` meets the bottom of the viewport, 1 when its bottom meets
 *   the top (parallax).
 * - `pin`: across the scroll distance of a tall section whose inner element is `position:
 *   sticky` and 100svh high (0 when the section reaches the top, 1 when the pinned frame starts
 *   to scroll away with the section's end).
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
  /**
   * The CSS custom property progress is written to (default `--p`), or `false` to write none
   * and leave it to `onProgress` (a custom property on a container restyles everything in it).
   */
  prop?: string | false;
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

/** Every registered scene, and the ones near enough to the viewport to be measured each frame. */
const scenes = new Set<Scene>();
const active = new Set<Scene>();
const sceneOf = new WeakMap<Element, Scene[]>();
/*
 * Measuring a scene costs a layout read and its writes restyle its subtree, so only scenes within
 * a screen of the viewport are measured. A scene that leaves is measured once more on the way
 * out, so it rests exactly at 0 or 1 however fast the page was flung past it.
 */
let nearObserver: IntersectionObserver | null = null;
const leaving = new Set<Scene>();
function getNearObserver(): IntersectionObserver {
  nearObserver ??= new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        for (const scene of sceneOf.get(entry.target) ?? []) {
          if (!scenes.has(scene)) continue;
          if (entry.isIntersecting) {
            active.add(scene);
            leaving.delete(scene);
          } else if (active.has(scene)) {
            leaving.add(scene);
          }
        }
      }
      wake();
    },
    { rootMargin: '100% 0px' },
  );
  return nearObserver;
}
const tickers = new Set<(time: number, dt: number) => void>();
let frame = 0;
let lastTime = 0;
let dirty = true;
let lastScrollY = -1;
let lenis: Lenis | null = null;

/** Smoothed scroll velocity in px per frame-ish units (positive: scrolling down). */
let velocity = 0;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/* ------------------------------------------------------- viewport height */

/*
 * Scenes are measured against the small viewport (100svh: the screen with the browser's toolbars
 * shown), never against `innerHeight`. On phones the toolbars shrink and grow back as the page
 * scrolls (Safari's address bar most of all), and `innerHeight` follows them, firing `resize`
 * on the way: every scene measured against it would lurch while the toolbar animates, the pinned
 * hero most of all, as its whole timeline is divided by it. The small viewport only changes on a
 * real resize (a rotation, a resized window), and it is what the pinned frames are sized by, so a
 * pin's scroll distance is exact: the section's height less its 100svh frame.
 *
 * A probe element as high as the small viewport reports it through a `ResizeObserver`, so it is
 * never read in a frame. Browsers without `svh` lay the probe out at 100vh, as they do the pins.
 */
let smallVh = 0;
let probe: HTMLElement | null = null;

/** The small viewport's height in pixels: what scenes are measured against. */
export function viewportHeight(): number {
  return smallVh || window.innerHeight;
}

function observeViewport() {
  if (probe || typeof ResizeObserver === 'undefined') return;
  probe = document.createElement('div');
  probe.setAttribute('aria-hidden', 'true');
  probe.dataset.viewportProbe = '';
  probe.style.cssText =
    'position:absolute;top:0;left:0;width:0;height:100vh;height:100svh;' +
    'visibility:hidden;pointer-events:none;contain:strict';
  document.body.append(probe);
  smallVh = probe.offsetHeight;
  new ResizeObserver(([entry]) => {
    const h = entry?.contentRect.height ?? 0;
    if (!h || h === smallVh) return;
    smallVh = h;
    wake();
  }).observe(probe);
}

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
  if (s.prop) s.el.style.setProperty(s.prop, p.toFixed(4));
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
    const vh = viewportHeight();
    const list = [...active];
    const values = list.map((s) => measure(s, vh));
    list.forEach((s, i) => apply(s, values[i] ?? 0));
    // Scenes that left the viewport's neighbourhood got their last measurement just now.
    for (const s of leaving) active.delete(s);
    leaving.clear();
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
  observeViewport();
  window.addEventListener('scroll', wake, { passive: true });
  // A narrower or wider window moves things on the page. A toolbar sliding in or out changes
  // nothing that scenes are measured against: the frame this wakes finds every scene where it was.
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
    if (scene.prop) el.style.setProperty(scene.prop, String(scene.rest));
    scene.onProgress?.(scene.rest, el);
    return () => {};
  }
  scenes.add(scene);
  // Measured until the observer has reported where it is (it reports on its first frame).
  active.add(scene);
  sceneOf.set(el, [...(sceneOf.get(el) ?? []), scene]);
  getNearObserver().observe(el);
  listen();
  wake();
  return () => {
    scenes.delete(scene);
    active.delete(scene);
    leaving.delete(scene);
    const rest = (sceneOf.get(el) ?? []).filter((s) => s !== scene);
    if (rest.length) sceneOf.set(el, rest);
    else {
      sceneOf.delete(el);
      nearObserver?.unobserve(el);
    }
  };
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
    // Only on a real change: the parent re-rendering must not restyle the element.
    if (binding.value !== binding.oldValue) {
      el.style.setProperty('--plx-speed', String(binding.value ?? 0.1));
    }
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

/** A touch screen with no mouse or trackpad: Lenis would only ever see native touch scrolling. */
const touchOnly = () =>
  typeof window !== 'undefined' &&
  window.matchMedia('(hover: none) and (pointer: coarse)').matches &&
  !window.matchMedia('(any-hover: hover)').matches;

/**
 * Turns inertia scrolling on (landing pages) or off (docs). Lenis keeps the native scroll
 * position, so `position: sticky`, anchors, find-in-page and assistive technology keep working.
 * Never on with reduced motion, and not on touch-only devices: touch scrolling stays native
 * there anyway, and Lenis would keep the frame loop awake for nothing.
 */
export async function setSmoothScroll(on: boolean) {
  if (typeof window === 'undefined') return;
  if (!on || prefersReducedMotion() || touchOnly()) {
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
