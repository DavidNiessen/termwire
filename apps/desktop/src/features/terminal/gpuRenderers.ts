// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Which terminals draw with the GPU.
 *
 * A terminal draws fastest with xterm's WebGL renderer, but each one needs a WebGL context of
 * its own, and a webview keeps only so many (Chromium and WebKit 16): a page that creates one
 * more loses its oldest, with a warning, and every terminal kept open beyond that fell back to
 * the DOM renderer one after another, each new one costing a context created and another lost.
 * Terminals not on screen need no renderer of their own at all.
 *
 * So the GPU renderer goes to the terminals on screen first, then to those shown last, up to
 * `GPU_RENDERERS`; the others draw with xterm's DOM renderer until they are shown again. A
 * terminal shown in a background tab keeps its renderer while it is among the last shown, so
 * going back and forth between a few tabs creates nothing.
 */

/** How many WebGL contexts a webview keeps before it loses its oldest (Chromium and WebKit). */
export const WEBVIEW_CONTEXTS = 16;

/**
 * The most terminals that draw with the GPU at once: well under a webview's limit, also with the
 * contexts of closed terminals not freed yet (see `teardown.ts`).
 */
export const GPU_RENDERERS = 8;

/** What a terminal does to take the GPU renderer or give it up. */
export interface GpuRenderer {
  /**
   * Starts drawing with the GPU: `false` if it cannot (no WebGL); `lost` is to be called
   * should its context be lost later.
   */
  attach(lost: () => void): boolean;
  /** Draws without it again (its context is freed). */
  detach(): void;
}

/** A terminal's place in the budget. */
export interface GpuRendererHandle {
  /** The terminal is on screen, or not (any more). */
  show(visible: boolean): void;
  /** The terminal goes: its renderer is freed now. */
  dispose(): void;
  /**
   * The terminal goes, and frees its renderer itself as it is disposed (xterm disposes its
   * addons with it, see `teardown.ts`): it no longer counts, so its place goes to another at
   * once.
   */
  release(): void;
}

interface Entry {
  renderer: GpuRenderer;
  visible: boolean;
  /** When it was last on screen (a count, higher is later). */
  shown: number;
  attached: boolean;
  /**
   * It cannot have one: creating it failed, or its context was lost. Tried again only once it
   * is shown again (a lost context, e.g. the GPU reset, may well come back).
   */
  blocked: boolean;
  /** Counts its renderers, so a lost context is known as the one it has now. */
  generation: number;
}

export class GpuRenderers {
  private entries = new Set<Entry>();
  private clock = 0;

  constructor(private readonly max = GPU_RENDERERS) {}

  /** Adds a terminal, on screen or not. */
  add(renderer: GpuRenderer, visible: boolean): GpuRendererHandle {
    const entry: Entry = {
      renderer,
      visible,
      shown: visible ? ++this.clock : 0,
      attached: false,
      blocked: false,
      generation: 0,
    };
    this.entries.add(entry);
    this.assign();
    return {
      show: (v) => {
        if (!this.entries.has(entry) || v === entry.visible) return;
        entry.visible = v;
        if (v) {
          entry.shown = ++this.clock;
          entry.blocked = false;
        } else {
          // Hidden now: it was on screen until now.
          entry.shown = ++this.clock;
        }
        this.assign();
      },
      dispose: () => {
        if (!this.entries.delete(entry)) return;
        if (entry.attached) {
          entry.attached = false;
          entry.renderer.detach();
        }
        this.assign();
      },
      release: () => {
        if (!this.entries.delete(entry)) return;
        entry.attached = false;
        this.assign();
      },
    };
  }

  /** The terminals drawing with the GPU (for tests). */
  attached(): number {
    let n = 0;
    for (const e of this.entries) if (e.attached) n++;
    return n;
  }

  /** Gives the renderers to the terminals on screen, then to those shown last. */
  private assign(): void {
    const ranked = [...this.entries]
      .filter((e) => !e.blocked)
      .sort((a, b) => Number(b.visible) - Number(a.visible) || b.shown - a.shown);
    const keep = new Set(ranked.slice(0, this.max));
    // Contexts are freed before others are created, so there are never more than `max`.
    for (const e of this.entries) {
      if (e.attached && !keep.has(e)) {
        e.attached = false;
        e.renderer.detach();
      }
    }
    for (const e of keep) {
      if (e.attached) continue;
      if (this.attach(e)) e.attached = true;
      else e.blocked = true;
    }
  }

  private attach(e: Entry): boolean {
    const generation = ++e.generation;
    try {
      return e.renderer.attach(() => {
        // Only the context it has now (not one lost after it was given up).
        if (e.generation !== generation || !e.attached || !this.entries.has(e)) return;
        e.attached = false;
        e.blocked = true;
        e.renderer.detach();
        // Another terminal may take its place.
        this.assign();
      });
    } catch {
      return false;
    }
  }
}

/** The terminals of the window. */
export const gpuRenderers = new GpuRenderers();
