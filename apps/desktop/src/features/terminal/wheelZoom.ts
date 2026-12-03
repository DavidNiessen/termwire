// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Zooming the terminal's font with Ctrl+wheel (also ⌘+wheel on macOS, and a trackpad pinch,
 * which Chromium sends as Ctrl+wheel), as Warp and VS Code do. One notch of a wheel is one step,
 * as Ctrl+Plus / Ctrl+Minus; the many small events of a trackpad or a high-resolution wheel add
 * up to a step.
 */

/** How far (in pixels) the wheel turns within a gesture for one more step. */
export const WHEEL_ZOOM_STEP = 50;
/** A pause this long (ms) between wheel events starts a new gesture. */
export const WHEEL_ZOOM_GAP = 250;
/**
 * After a step, the wheel is not read for this long (ms): a high-resolution wheel sends one
 * notch as a few events in quick succession, which are one step.
 */
export const WHEEL_ZOOM_REST = 80;

export interface ZoomWheel {
  deltaY: number;
  /** 0: pixels, 1: lines, 2: pages (`WheelEvent.deltaMode`). */
  deltaMode: number;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

/** Whether a wheel event asks to zoom (`apple`: on macOS ⌘ does too). */
export function isZoomWheel(e: ZoomWheel, apple: boolean): boolean {
  if (e.shiftKey || e.altKey) return false;
  return apple ? e.ctrlKey || e.metaKey : e.ctrlKey && !e.metaKey;
}

/**
 * Turns zoom wheel events into steps: 1 bigger (wheel up, pinch out), -1 smaller, 0 none. The
 * first event of a gesture is a step right away (a notch); within a gesture, the wheel has to
 * turn `WHEEL_ZOOM_STEP` pixels further for the next one, and no step follows another sooner
 * than `WHEEL_ZOOM_REST`.
 */
export class WheelZoom {
  private last = -Infinity;
  private rest = -Infinity;
  private sum = 0;

  step(e: Pick<ZoomWheel, 'deltaY' | 'deltaMode'>, now: number): -1 | 0 | 1 {
    const px = e.deltaY * (e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1);
    const fresh = now - this.last > WHEEL_ZOOM_GAP;
    this.last = now;
    if (px === 0) return 0;
    const dir = px < 0 ? 1 : -1;
    if (fresh) return this.take(dir, now);
    if (now < this.rest) return 0;
    // Turning back the other way starts over.
    if (Math.sign(px) !== Math.sign(this.sum)) this.sum = 0;
    this.sum += px;
    return Math.abs(this.sum) < WHEEL_ZOOM_STEP ? 0 : this.take(dir, now);
  }

  private take(dir: -1 | 1, now: number): -1 | 1 {
    this.sum = 0;
    this.rest = now + WHEEL_ZOOM_REST;
    return dir;
  }
}
