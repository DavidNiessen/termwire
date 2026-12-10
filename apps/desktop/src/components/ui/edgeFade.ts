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
 * Follows which ends of horizontally scrolling `el` have more to scroll to (and its text
 * direction): `onChange` now and whenever it scrolls or it, or what is in it, changes size (a
 * count that grows widens a tab). Returns the function that stops following.
 */
export function watchEdges(
  el: HTMLElement,
  onChange: (edges: Edges, dir: 'ltr' | 'rtl') => void,
): () => void {
  const read = () =>
    onChange(scrollEdges(el), getComputedStyle(el).direction === 'rtl' ? 'rtl' : 'ltr');
  read();
  el.addEventListener('scroll', read, { passive: true });
  const sizes = new ResizeObserver(read);
  sizes.observe(el);
  for (const child of el.children) sizes.observe(child);
  return () => {
    el.removeEventListener('scroll', read);
    sizes.disconnect();
  };
}

/** The edge fade of `el` (see `useEdgeFade`), for an element that may come and go. */
export function useEdgeFadeOf(el: HTMLElement | null, size = 20): CSSProperties | undefined {
  const [edges, setEdges] = useState<Edges>({ start: false, end: false });
  const [dir, setDir] = useState<'ltr' | 'rtl'>('ltr');
  useEffect(() => {
    if (!el) return;
    return watchEdges(el, (next, d) => {
      setEdges((e) => (e.start === next.start && e.end === next.end ? e : next));
      setDir(d);
    });
  }, [el]);
  return el ? edgeMask(edges, size, dir) : undefined;
}

/**
 * A style for a horizontally scrolling strip without a scroll bar (such as a row of tabs) that
 * fades out each end it can scroll further towards, so what does not fit shows there is more.
 * For a strip that is there from the first render (else see `ScrollStrip`).
 */
export function useEdgeFade(
  ref: RefObject<HTMLElement | null>,
  size = 20,
): CSSProperties | undefined {
  const [el, setEl] = useState<HTMLElement | null>(null);
  useEffect(() => setEl(ref.current), [ref]);
  return useEdgeFadeOf(el, size);
}
