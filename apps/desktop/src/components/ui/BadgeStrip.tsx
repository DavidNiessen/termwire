// SPDX-License-Identifier: GPL-3.0-or-later
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

import { cn } from '@/lib/cn';

import { Badge } from './controls';

/**
 * How many badges fit into `width`, from the first: `widths[i]` is badge i's width, `gap` the
 * space between two badges, `more` the width of the "+N" that stands for the ones left out
 * (only needed when some are). At least none; "+N" on its own may still not fit.
 */
export function fitBadges(
  widths: readonly number[],
  gap: number,
  more: number,
  width: number,
): number {
  let used = 0;
  for (let i = 0; i < widths.length; i++) {
    const next = used + (i > 0 ? gap : 0) + (widths[i] ?? 0);
    const rest = i < widths.length - 1 ? gap + more : 0;
    if (next + rest > width) return i;
    used = next;
  }
  return widths.length;
}

/**
 * A row of (neutral) badges, such as a host's tags, on one line: as many as fit, then "+N" for
 * the rest, whose names it shows on hover and gives to screen readers. Never a badge cut in
 * half. `lead` comes first and always stays (a protocol, a kind). Laid out as a flex row;
 * spacing and placement come from `className`. In a flex row it asks for the width of all its
 * badges and gives way where there is less.
 */
export function BadgeStrip({
  items,
  lead,
  className,
}: {
  items: readonly string[];
  lead?: ReactNode;
  className?: string;
}) {
  const boxRef = useRef<HTMLSpanElement>(null);
  const leadRef = useRef<HTMLSpanElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(items.length);
  const [full, setFull] = useState<number | undefined>(undefined);
  const key = items.join('\n');

  // Measures every badge (in an invisible copy of the row) against the width there is.
  useLayoutEffect(() => {
    const box = boxRef.current;
    const measure = measureRef.current;
    if (!box || !measure) return;
    const update = () => {
      const els = [...measure.children] as HTMLElement[];
      const moreEl = els.pop();
      const widths = els.map((el) => el.getBoundingClientRect().width);
      const gap = parseFloat(getComputedStyle(box).columnGap) || 0;
      const leadWidth = leadRef.current ? leadRef.current.getBoundingClientRect().width : 0;
      const leadSpace = leadRef.current ? leadWidth + gap : 0;
      const all = widths.reduce((a, w) => a + w, 0) + gap * Math.max(0, widths.length - 1);
      setFull(Math.ceil(leadSpace + all));
      const next = fitBadges(
        widths,
        gap,
        moreEl?.getBoundingClientRect().width ?? 0,
        box.clientWidth - leadSpace,
      );
      setShown((s) => (s === next ? s : next));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(box);
    // Also when the badges change size (a font that loads late).
    ro.observe(measure);
    return () => ro.disconnect();
  }, [key]);

  const hidden = items.slice(shown);
  return (
    <span
      ref={boxRef}
      className={cn('relative flex min-w-0 items-center gap-1 overflow-hidden', className)}
      style={{ flexBasis: full }}
    >
      {/* What each badge would take, for fitBadges: never seen, in a box of no size so that the
          row does not overflow. The last one is "+N" with every badge left out. */}
      <span
        aria-hidden
        className="pointer-events-none invisible absolute top-0 left-0 size-0 overflow-hidden"
      >
        <span ref={measureRef} className="flex w-max items-center">
          {items.map((item) => (
            <Badge key={item}>{item}</Badge>
          ))}
          <span className="text-[11px] whitespace-nowrap">+{items.length}</span>
        </span>
      </span>
      {lead ? (
        <span ref={leadRef} className="flex shrink-0 items-center">
          {lead}
        </span>
      ) : null}
      {items.slice(0, shown).map((item) => (
        <Badge key={item} className="shrink-0">
          {item}
        </Badge>
      ))}
      {hidden.length > 0 ? (
        <span title={hidden.join(', ')} className="text-subtle shrink-0 text-[11px]">
          <span aria-hidden>+{hidden.length}</span>
          <span className="sr-only">{hidden.join(', ')}</span>
        </span>
      ) : null}
    </span>
  );
}
