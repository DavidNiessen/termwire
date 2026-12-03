// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The path bar of a file explorer: one button per folder of the path. When the pane is too
 * narrow for all of them, the folders in the middle fold into a "…" menu (the last folder
 * always stays; in a very narrow pane it is cut short).
 */
import { ChevronRight, Folder } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { DropdownMenu } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';

export interface Crumb {
  name: string;
  path: string;
}

/** Splits a POSIX or Windows path into breadcrumb segments with their full paths. */
export function breadcrumbs(path: string): Crumb[] {
  const win = /^[A-Za-z]:[\\/]/.test(path);
  const sep = win ? '\\' : '/';
  const parts = path.split(/[\\/]/).filter(Boolean);
  const out: Crumb[] = [];
  let acc = win ? '' : '/';
  if (!win) out.push({ name: '/', path: '/' });
  for (const p of parts) {
    acc = win && acc === '' ? `${p}${sep}` : `${acc}${acc.endsWith(sep) ? '' : sep}${p}`;
    out.push({ name: p, path: acc });
  }
  return out;
}

/**
 * Which crumbs fit into `width`: the first one, then a "…" for the `hidden` crumbs after it,
 * then the rest. `widths[i]` is crumb i's width with the separator before it (none before the
 * first); `more` is the width of the "…" with its separator. With `tailOnly`, not even the
 * first crumb fits: "…" and the last crumb, which is cut short.
 */
export function fitCrumbs(
  widths: readonly number[],
  more: number,
  width: number,
): { hidden: number; tailOnly: boolean } {
  const n = widths.length;
  const sum = (from: number) => widths.slice(from).reduce((a, b) => a + b, 0);
  const first = widths[0] ?? 0;
  for (let hidden = 0; hidden <= Math.max(0, n - 2); hidden++) {
    const total = first + (hidden > 0 ? more : 0) + sum(hidden + 1);
    if (total <= width || n <= 1) return { hidden, tailOnly: false };
  }
  return { hidden: n - 1, tailOnly: true };
}

// (The focus ring is drawn inside: the bar clips what sticks out.)
const crumbClass =
  'hover:bg-surface-3 shrink-0 rounded px-1.5 py-0.5 whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-inset';
const sepIcon = <ChevronRight aria-hidden className="text-subtle size-3.5 shrink-0" />;

export function Breadcrumbs({
  path,
  label,
  isDrop,
  onNavigate,
  onRefresh,
  onEdit,
}: {
  path: string;
  label: string;
  /** Whether a drag would drop into folder `path` (it is highlighted). */
  isDrop: (path: string) => boolean;
  onNavigate: (path: string) => void;
  /** A click on the last crumb (the folder shown) reloads it. */
  onRefresh: () => void;
  /** Double-click: the path is edited as text. */
  onEdit: () => void;
}) {
  const { t } = useTranslation();
  const crumbs = breadcrumbs(path);
  const navRef = useRef<HTMLElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<{ hidden: number; tailOnly: boolean }>({
    hidden: 0,
    tailOnly: false,
  });

  // Measures every crumb (in an invisible copy of the bar) against the width there is.
  useLayoutEffect(() => {
    const nav = navRef.current;
    const measure = measureRef.current;
    if (!nav || !measure) return;
    const update = () => {
      const items = [...measure.children] as HTMLElement[];
      const moreEl = items.pop();
      const sepWidth = items[1]?.querySelector('svg')?.getBoundingClientRect().width ?? 14;
      const widths = items.map((el) => el.getBoundingClientRect().width);
      const more = (moreEl?.getBoundingClientRect().width ?? 24) + sepWidth;
      const next = fitCrumbs(widths, more, nav.clientWidth);
      setFit((f) => (f.hidden === next.hidden && f.tailOnly === next.tailOnly ? f : next));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(nav);
    return () => ro.disconnect();
  }, [path]);

  const last = crumbs.length - 1;
  const hiddenCrumbs = fit.tailOnly ? crumbs.slice(0, last) : crumbs.slice(1, fit.hidden + 1);
  const shown = crumbs
    .map((c, i) => ({ ...c, i }))
    .filter((c) => (fit.tailOnly ? c.i === last : c.i === 0 || c.i > fit.hidden));

  const crumbButton = (c: Crumb & { i: number }, measuring = false) => (
    <button
      type="button"
      tabIndex={measuring ? -1 : undefined}
      data-drop-path={measuring ? undefined : c.path}
      aria-current={c.i === last && !measuring ? 'page' : undefined}
      title={measuring ? undefined : c.path}
      className={cn(
        crumbClass,
        c.i === last ? 'text-text font-medium' : 'text-muted',
        // Cut short only when nothing else is left to fold away.
        c.i === last && 'min-w-0 shrink truncate',
        !measuring && isDrop(c.path) && 'bg-accent-soft text-accent-text ring-accent ring-1',
      )}
      onClick={measuring ? undefined : () => (c.i === last ? onRefresh() : onNavigate(c.path))}
    >
      {c.name}
    </button>
  );

  const moreMenu = (
    <DropdownMenu
      align="start"
      trigger={
        <button
          type="button"
          aria-label={t('sftp.parentFolders')}
          title={t('sftp.parentFolders')}
          className={cn(crumbClass, 'text-muted data-[state=open]:bg-surface-3')}
        >
          …
        </button>
      }
      items={hiddenCrumbs
        .slice()
        .reverse()
        .map((c) => ({
          label: c.name,
          icon: <Folder />,
          onSelect: () => onNavigate(c.path),
        }))}
    />
  );

  return (
    <nav
      ref={navRef}
      aria-label={label}
      className="relative flex min-w-0 flex-1 cursor-text items-center overflow-hidden text-[13px]"
      onDoubleClick={onEdit}
    >
      {/* What each crumb would take, for fitCrumbs (never seen, never hit by a drag; in a box
          of no size, so that the bar does not overflow). */}
      <div
        aria-hidden
        className="pointer-events-none invisible absolute top-0 left-0 size-0 overflow-hidden"
      >
        <div ref={measureRef} className="flex w-max items-center">
          {crumbs.map((c, i) => (
            <span key={c.path} className="flex shrink-0 items-center">
              {i > 0 ? sepIcon : null}
              {crumbButton({ ...c, i }, true)}
            </span>
          ))}
          <span className={crumbClass}>…</span>
        </div>
      </div>
      {fit.tailOnly && hiddenCrumbs.length > 0 ? moreMenu : null}
      {shown.map((c, n) => (
        <span
          key={c.path}
          className={cn('flex items-center', c.i === last ? 'min-w-0' : 'shrink-0')}
        >
          {n > 0 || fit.tailOnly ? sepIcon : null}
          {crumbButton(c)}
          {c.i === 0 && !fit.tailOnly && fit.hidden > 0 ? (
            <>
              {sepIcon}
              {moreMenu}
            </>
          ) : null}
        </span>
      ))}
    </nav>
  );
}
