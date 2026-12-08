// SPDX-License-Identifier: GPL-3.0-or-later
import { useEffect, useState, type CSSProperties, type RefObject } from 'react';

interface Edges {
  start: boolean;
  end: boolean;
}

/** Which ends of horizontally scrolling `el` have more to scroll to. */
export function scrollEdges(el: HTMLElement): Edges {
  const max = el.scrollWidth - el.clientWidth;
  // Right to left, `scrollLeft` runs from 0 down to `-max`.
  const at = Math.abs(el.scrollLeft);
  return { start: at > 1, end: at < max - 1 };
}

/** The mask that fades out the ends of `edges` over `size` pixels (`dir`: the text direction). */
export function edgeMask(
  edges: Edges,
  size: number,
  dir: 'ltr' | 'rtl',
): CSSProperties | undefined {
  if (!edges.start && !edges.end) return undefined;
  const side = (more: boolean) => (more ? 'transparent' : '#000');
  const mask = `linear-gradient(to ${dir === 'rtl' ? 'left' : 'right'}, ${side(edges.start)}, #000 ${String(size)}px, #000 calc(100% - ${String(size)}px), ${side(edges.end)})`;
  return { maskImage: mask, WebkitMaskImage: mask };
}

/**
 * A style for a horizontally scrolling strip without a scroll bar (such as a row of tabs) that
 * fades out each end it can scroll further towards, so what does not fit shows there is more.
 */
export function useEdgeFade(
  ref: RefObject<HTMLElement | null>,
  size = 20,
): CSSProperties | undefined {
  const [edges, setEdges] = useState<Edges>({ start: false, end: false });
  const [dir, setDir] = useState<'ltr' | 'rtl'>('ltr');
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      const next = scrollEdges(el);
      setEdges((e) => (e.start === next.start && e.end === next.end ? e : next));
      setDir(getComputedStyle(el).direction === 'rtl' ? 'rtl' : 'ltr');
    };
    read();
    el.addEventListener('scroll', read, { passive: true });
    // Its own size, and what is in it (a count that grows widens a tab).
    const sizes = new ResizeObserver(read);
    sizes.observe(el);
    for (const child of el.children) sizes.observe(child);
    return () => {
      el.removeEventListener('scroll', read);
      sizes.disconnect();
    };
  }, [ref]);
  return edgeMask(edges, size, dir);
}
