// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Every terminal is rendered once, in one stable place: the terminal layer. Tabs, split panes
 * and focus mode only render an empty *slot* where a terminal should appear, and the layer
 * lays the terminal over its slot. Moving a terminal between a tab and a split therefore never
 * unmounts it — its xterm instance, scrollback and session stay alive.
 */
import { memo, useLayoutEffect, useRef, useSyncExternalStore } from 'react';

import { isLayoutDragging, onLayoutDragEnd } from '@/lib/layoutDrag';
import { useApp, type TerminalTab } from '@/stores/app';

import { TerminalView } from './TerminalView';

/**
 * A terminal renders again only when its own tab or visibility changes: not each time the
 * layer moves or resizes it (every frame while a divider is dragged) or another tab changes.
 */
const Terminal = memo(TerminalView);

interface Slot {
  el: HTMLElement;
  visible: boolean;
}

const slots = new Map<string, Slot>();
/** The terminals whose slot is on screen (a new set whenever a slot comes, goes or hides). */
let shown: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
/** Lays the terminals over their slots again (set while a layer is mounted). */
let place: (() => void) | null = null;

/** A slot came, went or was shown or hidden: the layer renders again. */
function slotsChanged() {
  shown = new Set([...slots].filter(([, s]) => s.visible).map(([id]) => id));
  for (const l of listeners) l();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** A slot was resized or moved: only the terminals' boxes change, on the DOM. */
function slotResized() {
  place?.();
}

/** Where terminal `id` should appear; `visible` is false while its tab or pane is hidden. */
export function TerminalSlot({
  id,
  visible,
  className,
}: {
  id: string;
  visible: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    slots.set(id, { el, visible });
    slotsChanged();
    const ro = new ResizeObserver(slotResized);
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (slots.get(id)?.el === el) slots.delete(id);
      slotsChanged();
    };
  }, [id, visible]);
  return <div ref={ref} className={className} data-terminal-slot={id} />;
}

/** A terminal's box in the layer: left, top, width, height. */
type Box = readonly [number, number, number, number];

const px = (v: number) => `${String(v)}px`;
const near = (a: number, b: number) => Math.abs(a - b) < 0.5;

/** The background a terminal paints (its view's), as a colour. */
function backgroundOf(box: HTMLElement): string {
  const view = box.firstElementChild;
  return view ? getComputedStyle(view).backgroundColor : '';
}

/**
 * The rounded corners of the pane of the window's frame that `slot` sits in (`rounded-pane`),
 * where the slot reaches them: the terminal, drawn over its slot, is rounded alike.
 */
function cornersOf(slot: HTMLElement, r: DOMRect): string {
  const pane = slot.closest<HTMLElement>('.rounded-pane');
  if (!pane) return '';
  const p = pane.getBoundingClientRect();
  const round = getComputedStyle(pane).borderTopLeftRadius;
  const top = near(r.top, p.top);
  const bottom = near(r.bottom, p.bottom);
  const left = near(r.left, p.left);
  const right = near(r.right, p.right);
  const at = (on: boolean) => (on ? round : '0px');
  return [at(top && left), at(top && right), at(bottom && right), at(bottom && left)].join(' ');
}

/**
 * Renders all terminal tabs (and panes) and keeps each over its slot. A terminal's box follows
 * its slot without rendering: the slots' ResizeObserver writes it to the terminal's element in
 * the same frame (after layout, so reading the slots' boxes does not force one).
 *
 * While a divider or the explorer's edge is dragged, a terminal keeps its size and is only
 * moved and clipped to its slot, so nothing inside it (the terminal, its blocks, its panels) is
 * laid out again every frame. Its background fills a growing edge, and it takes its new size
 * (and fits it, see TerminalView) once the drag ends.
 */
export function TerminalLayer() {
  const tabs = useApp((s) => s.tabs);
  const terminals = tabs.filter((t): t is TerminalTab => t.kind === 'terminal');
  const layerRef = useRef<HTMLDivElement>(null);
  const visible = useSyncExternalStore(subscribe, () => shown);

  useLayoutEffect(() => {
    const layer = layerRef.current;
    if (!layer) return;
    /** What was last written to each terminal's element. */
    const written = new WeakMap<
      HTMLElement,
      { box: Box; clip: string; shadow: string; bg: string | undefined; radius: string }
    >();
    const measure = () => {
      const base = layer.getBoundingClientRect();
      const boxes: [HTMLElement, Box, string][] = [];
      // All boxes are read before any is written (a write would make the next read lay out).
      for (const el of layer.querySelectorAll<HTMLElement>(':scope > [data-terminal-box]')) {
        const slot = slots.get(el.dataset.terminalBox ?? '');
        // Hidden terminals keep their last box so they do not reflow.
        if (!slot) continue;
        const r = slot.el.getBoundingClientRect();
        boxes.push([
          el,
          [r.left - base.left, r.top - base.top, r.width, r.height],
          cornersOf(slot.el, r),
        ]);
      }
      const frozen = isLayoutDragging();
      for (const [el, [left, top, width, height], radius] of boxes) {
        const prev = written.get(el);
        const [w, h] = frozen && prev ? [prev.box[2], prev.box[3]] : [width, height];
        // (Sub-pixel changes are not written.)
        const keep = (i: 0 | 1 | 2 | 3, v: number) =>
          prev && near(prev.box[i], v) ? prev.box[i] : v;
        const box: Box = [keep(0, left), keep(1, top), keep(2, w), keep(3, h)];
        // A frozen terminal is clipped to its slot where it is larger, and where the slot is
        // larger the terminal's background (a shadow as wide as the gap) fills the rest.
        const right = box[2] - width;
        const bottom = box[3] - height;
        const clip =
          Math.abs(right) >= 0.5 || Math.abs(bottom) >= 0.5
            ? `inset(0 ${px(right)} ${px(bottom)} 0)`
            : '';
        const gap = Math.max(0, -right, -bottom);
        const bg = gap >= 0.5 ? (prev?.bg ?? backgroundOf(el)) : prev?.bg;
        const shadow = gap >= 0.5 && bg ? `0 0 0 ${px(gap)} ${bg}` : '';
        if (
          prev?.clip === clip &&
          prev.shadow === shadow &&
          prev.radius === radius &&
          prev.box.every((v, i) => v === box[i])
        ) {
          continue;
        }
        // The background is read again for the next drag.
        written.set(el, { box, clip, shadow, bg: frozen ? bg : undefined, radius });
        const [l, t, bw, bh] = box;
        if (prev?.box[0] !== l) el.style.left = px(l);
        if (prev?.box[1] !== t) el.style.top = px(t);
        if (prev?.box[2] !== bw) el.style.width = px(bw);
        if (prev?.box[3] !== bh) el.style.height = px(bh);
        if (prev?.clip !== clip) el.style.clipPath = clip;
        if (prev?.shadow !== shadow) el.style.boxShadow = shadow;
        if (prev?.radius !== radius) el.style.borderRadius = radius;
      }
    };
    place = measure;
    const onResize = () => measure();
    window.addEventListener('resize', onResize);
    // The terminals take their slots' sizes once a drag ends.
    const offDragEnd = onLayoutDragEnd(measure);
    return () => {
      if (place === measure) place = null;
      window.removeEventListener('resize', onResize);
      offDragEnd();
    };
  }, []);

  // After a slot or tab changed: at once, and again next frame (slots can also move without
  // resizing, e.g. when a sibling appears).
  useLayoutEffect(() => {
    place?.();
    const frame = requestAnimationFrame(() => place?.());
    return () => cancelAnimationFrame(frame);
  }, [visible, tabs]);

  return (
    <div ref={layerRef} className="pointer-events-none absolute inset-0" data-terminal-layer>
      {terminals.map((tab) => {
        const on = visible.has(tab.id);
        return (
          <div
            key={tab.id}
            // Its box (left, top, width, height) is set on the DOM, see above; until it has
            // one, the whole layer.
            data-terminal-box={tab.id}
            className="absolute top-0 left-0 flex h-full min-h-0 w-full flex-col overflow-hidden"
            aria-hidden={!on}
            style={{
              visibility: on ? 'visible' : 'hidden',
              pointerEvents: on ? 'auto' : 'none',
            }}
          >
            <Terminal tab={tab} active={on} />
          </div>
        );
      })}
    </div>
  );
}
