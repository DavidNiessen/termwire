// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Still pictures of animated backgrounds for the theme and effect galleries. Browsers allow
 * only a handful of WebGL contexts at once, so instead of a canvas per card one offscreen
 * canvas (per kind of context) draws each picture in turn, which is then shown as an image.
 */
import { useEffect, useId, useSyncExternalStore } from 'react';

import { STILL_TIME } from '../background/Backdrop';
import {
  createRenderer,
  effectParams,
  usesCanvas,
  type EffectParams,
} from '../background/renderer';
import type { AnimatedBackground } from '../model';

/** The size the picture is drawn at, as if the window were this big (then scaled down). */
const WIDTH = 960;
const HEIGHT = 600;

/** Pictures drawn, by their parameters (the oldest go past `KEEP`). */
const pictures = new Map<string, string | null>();
const KEEP = 160;
/** The picture each card last showed (see `useEffectPicture`). */
const shown = new Map<string, string | null>();
/** How long colours must stay put before a new picture is drawn. */
const SETTLE_MS = 250;
const listeners = new Set<() => void>();
const queue: { key: string; params: EffectParams }[] = [];
let canvases: { gl: HTMLCanvasElement; flat: HTMLCanvasElement } | null = null;
let running = false;

function draw(params: EffectParams): string | null {
  canvases ??= { gl: document.createElement('canvas'), flat: document.createElement('canvas') };
  // A canvas keeps the kind of context it was first given.
  const canvas = ['starfield', 'rain', 'constellation'].includes(params.effect)
    ? canvases.flat
    : canvases.gl;
  const renderer = createRenderer(canvas, params);
  if (!renderer) return null;
  // Points and lines drawn in 2D would vanish when scaled down: those draw a smaller window.
  const size = canvas === canvases.flat ? 0.45 : 1;
  try {
    renderer.resize(WIDTH * size, HEIGHT * size);
    renderer.draw(STILL_TIME);
    return canvas.toDataURL('image/webp', 0.85);
  } finally {
    renderer.dispose();
  }
}

function idle(fn: () => void) {
  if ('requestIdleCallback' in window) window.requestIdleCallback(fn, { timeout: 300 });
  else setTimeout(fn, 16);
}

function pump() {
  if (running) return;
  running = true;
  const next = () => {
    const job = queue.shift();
    if (!job) {
      running = false;
      return;
    }
    if (!pictures.has(job.key)) {
      let url: string | null = null;
      try {
        url = draw(job.params);
      } catch {
        url = null;
      }
      pictures.set(job.key, url);
      for (const old of pictures.keys()) {
        if (pictures.size <= KEEP) break;
        pictures.delete(old);
      }
      for (const l of listeners) l();
    }
    idle(next);
  };
  idle(next);
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * A still picture of an animated background (undefined while it is drawn, null where it
 * can't be: the glow, which is CSS, or without WebGL).
 */
export function useEffectPicture(
  background: AnimatedBackground | null,
  bg: string,
  light: boolean,
): string | null | undefined {
  const params =
    background && usesCanvas(background.effect) ? effectParams(background, bg, light) : null;
  const key = params ? JSON.stringify(params) : '';
  // While a colour is changing (a picker being dragged), the card keeps its last picture.
  const slot = useId();
  const url = useSyncExternalStore(
    subscribe,
    () => {
      if (!key) return null;
      const drawn = pictures.get(key);
      if (drawn === undefined) return shown.get(slot);
      shown.set(slot, drawn);
      return drawn;
    },
    () => null,
  );
  useEffect(() => () => void shown.delete(slot), [slot]);
  useEffect(() => {
    if (!key || pictures.has(key) || queue.some((j) => j.key === key)) return;
    // Drawn once the colours stay put: not at every step of a picker.
    const timer = setTimeout(
      () => {
        queue.push({ key, params: JSON.parse(key) as EffectParams });
        pump();
      },
      shown.has(slot) ? SETTLE_MS : 0,
    );
    return () => clearTimeout(timer);
  }, [key, slot]);
  return url;
}
