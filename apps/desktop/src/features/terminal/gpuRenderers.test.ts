// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { GPU_RENDERERS, GpuRenderers, WEBVIEW_CONTEXTS, type GpuRenderer } from './gpuRenderers';
import { PENDING_TEARDOWNS } from './teardown';

/** A terminal's renderer as the budget sees it: whether it has the GPU one, and a way to lose it. */
function terminal(opts: { fails?: boolean } = {}) {
  const t = {
    gpu: false,
    attached: 0,
    lose: null as (() => void) | null,
    renderer: {
      attach(lost) {
        if (opts.fails) throw new Error('no WebGL');
        t.gpu = true;
        t.attached++;
        t.lose = lost;
        return true;
      },
      detach() {
        t.gpu = false;
        t.lose = null;
      },
    } satisfies GpuRenderer,
  };
  return t;
}

describe('terminals drawing with the GPU', () => {
  it('are those on screen, then those shown last, never more than the budget', () => {
    const budget = new GpuRenderers(3);
    const tabs = Array.from({ length: 5 }, () => terminal());
    const handles = tabs.map((t) => budget.add(t.renderer, false));
    // Opened one after another, each shown as it opens, the one before hidden.
    handles.forEach((h, i) => {
      handles[i - 1]?.show(false);
      h.show(true);
      expect(budget.attached()).toBeLessThanOrEqual(3);
    });
    expect(tabs.map((t) => t.gpu)).toEqual([false, false, true, true, true]);
    // Back to the first: it takes the renderer of the one shown longest ago.
    handles.at(-1)?.show(false);
    handles.at(0)?.show(true);
    expect(tabs.map((t) => t.gpu)).toEqual([true, false, false, true, true]);
  });

  it('keeps the renderers of the last few shown while going back and forth', () => {
    const budget = new GpuRenderers(3);
    const tabs = Array.from({ length: 6 }, () => terminal());
    const handles = tabs.map((t, i) => budget.add(t.renderer, i === 0));
    const showOnly = (i: number) => {
      handles.forEach((h, j) => {
        if (j !== i) h.show(false);
      });
      handles.at(i)?.show(true);
    };
    showOnly(1);
    showOnly(2);
    const before = tabs.map((t) => t.attached);
    for (let k = 0; k < 10; k++) showOnly(k % 3);
    // Nothing created again.
    expect(tabs.map((t) => t.attached)).toEqual(before);
  });

  it('gives terminals on screen the renderer first (a split of many panes)', () => {
    const budget = new GpuRenderers(2);
    const hidden = budget.add(terminal().renderer, true);
    hidden.show(false);
    const panes = [terminal(), terminal()];
    for (const p of panes) budget.add(p.renderer, true);
    expect(panes.every((p) => p.gpu)).toBe(true);
    expect(budget.attached()).toBe(2);
  });

  it('frees the renderer of a terminal that goes for the next one', () => {
    const budget = new GpuRenderers(1);
    const a = terminal();
    const b = terminal();
    const ha = budget.add(a.renderer, true);
    budget.add(b.renderer, false);
    expect([a.gpu, b.gpu]).toEqual([true, false]);
    ha.dispose();
    expect([a.gpu, b.gpu]).toEqual([false, true]);
  });

  it('leaves a terminal whose context was lost without until it is shown again', () => {
    const budget = new GpuRenderers(2);
    const a = terminal();
    const b = terminal();
    const ha = budget.add(a.renderer, true);
    budget.add(b.renderer, false);
    a.lose?.();
    expect(a.gpu).toBe(false);
    expect(b.gpu).toBe(true);
    ha.show(false);
    expect(a.gpu).toBe(false);
    ha.show(true);
    expect(a.gpu).toBe(true);
  });

  it('ignores a context lost after its terminal gave it up', () => {
    const budget = new GpuRenderers(1);
    const a = terminal();
    const ha = budget.add(a.renderer, true);
    const lose = a.lose;
    const b = terminal();
    const hb = budget.add(b.renderer, false);
    ha.show(false);
    hb.show(true);
    hb.show(false);
    ha.show(true);
    expect(a.gpu).toBe(true);
    lose?.();
    expect(a.gpu).toBe(true);
  });

  it('draws without it where there is no WebGL, and tries again only when shown again', () => {
    const budget = new GpuRenderers(2);
    const t = terminal({ fails: true });
    const h = budget.add(t.renderer, true);
    expect(t.gpu).toBe(false);
    expect(budget.attached()).toBe(0);
    const other = terminal();
    budget.add(other.renderer, false);
    expect(other.gpu).toBe(true);
    h.show(false);
    h.show(true);
    expect(t.gpu).toBe(false);
  });

  it('gives the place of a released terminal to another at once, leaving its renderer to it', () => {
    const budget = new GpuRenderers(2);
    const tabs = Array.from({ length: 3 }, () => terminal());
    const handles = tabs.map((t) => budget.add(t.renderer, false));
    handles[0]?.show(true);
    handles[0]?.show(false);
    handles[1]?.show(true);
    expect(tabs.map((t) => t.gpu)).toEqual([true, true, false]);
    // Closed: the terminal frees its context as it is disposed, not the budget.
    handles[1]?.release();
    expect(tabs[1]?.gpu).toBe(true);
    handles[2]?.show(true);
    expect(tabs.map((t) => t.gpu)).toEqual([true, true, true]);
    expect(budget.attached()).toBe(2);
    // Released twice or disposed after: nothing more happens.
    handles[1]?.release();
    handles[1]?.dispose();
    expect(tabs[1]?.gpu).toBe(true);
  });

  it('leaves room for the contexts of closed terminals not disposed yet', () => {
    expect(GPU_RENDERERS + PENDING_TEARDOWNS).toBeLessThan(WEBVIEW_CONTEXTS);
  });
});
