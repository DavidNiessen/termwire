// SPDX-License-Identifier: GPL-3.0-or-later
/** Hint mode over the cards of block rendering: matches in the lines shown, with their boxes. */
import { findMatches, type Hint, type Match } from '../hints';

/** The box of characters `start`..`end` of `el`'s text, or `null` (not laid out). */
function rangeBox(el: HTMLElement, start: number, end: number): DOMRect | null {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let pos = 0;
  let started = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const len = node.textContent?.length ?? 0;
    if (!started && start < pos + len) {
      range.setStart(node, start - pos);
      started = true;
    }
    if (started && end <= pos + len) {
      range.setEnd(node, end - pos);
      // A match the card wrapped: its first part.
      return range.getClientRects()[0] ?? range.getBoundingClientRect();
    }
    pos += len;
  }
  return null;
}

/**
 * Matches in the card lines inside `viewport` (the visible part of the scroll container),
 * with boxes relative to `origin` (the overlay's box).
 */
export function cardHints(
  container: HTMLElement,
  viewport: DOMRect,
  origin: DOMRect,
): { m: Match; row: number; col: number; box: NonNullable<Hint['box']> }[] {
  const out: { m: Match; row: number; col: number; box: NonNullable<Hint['box']> }[] = [];
  for (const line of container.querySelectorAll<HTMLElement>('.vp-card-line')) {
    const r = line.getBoundingClientRect();
    if (r.bottom <= viewport.top || r.top >= viewport.bottom) continue;
    const text = line.textContent;
    if (!text.trim()) continue;
    for (const m of findMatches(text)) {
      const box = rangeBox(line, m.start, m.end);
      if (!box || box.top < viewport.top - 1 || box.bottom > viewport.bottom + 1) continue;
      out.push({
        m,
        row: -1,
        col: 0,
        box: {
          left: box.left - origin.left,
          top: box.top - origin.top,
          width: box.width,
          height: box.height,
        },
      });
    }
  }
  return out;
}
