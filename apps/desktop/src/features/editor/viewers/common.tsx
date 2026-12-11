// SPDX-License-Identifier: GPL-3.0-or-later
/** Pieces shared by the viewers: their toolbar, its buttons, and the file's media URL. */
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode, type RefObject } from 'react';

import { Tooltip } from '@/components/ui/controls';
import { cn } from '@/lib/cn';

import { mediaUrl } from '../media';
import { sourceKey, type EditorDoc } from '../store';
import { virtualBytes, virtualUrl } from '../virtualFiles';

/** A viewer's toolbar: what does not fit on one line (a narrow pane, a phone) wraps. */
export function ViewerBar({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        'flex min-h-9 shrink-0 flex-wrap items-center gap-0.5 border-b border-[var(--border)] px-2 py-0.5',
        className,
      )}
    >
      {children}
    </div>
  );
}

export function ToolButton({
  label,
  onClick,
  pressed,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  pressed?: boolean;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <Tooltip content={label}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={pressed}
        disabled={disabled}
        onClick={onClick}
        className={cn(
          'flex size-7 shrink-0 items-center justify-center rounded-md transition-colors disabled:opacity-40 pointer-coarse:size-10 [&>svg]:size-4',
          pressed
            ? 'bg-text/[0.08] text-accent-text'
            : 'text-muted hover:bg-text/[0.08] hover:text-text',
        )}
      >
        {children}
      </button>
    </Tooltip>
  );
}

export function BarText({ children }: { children: ReactNode }) {
  return (
    <span className="text-subtle shrink-0 px-1.5 text-[12px] font-medium tabular-nums">
      {children}
    </span>
  );
}

/** Whether the element `ref` holds is narrower than `width` px (it follows its size). */
export function useNarrow(ref: RefObject<HTMLElement | null>, width: number): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const box = entries.at(-1)?.contentRect;
      if (box && box.width > 0) setNarrow(box.width < width);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, width]);
  return narrow;
}

export const Gap = () => <span className="min-w-2 flex-1" />;

/** The `twfile:` URL of a document's file (fresh when the file changes), or a `blob:` URL. */
export function useMediaUrl(doc: EditorDoc) {
  return useQuery({
    queryKey: [
      'media',
      doc.ref ? sourceKey(doc.ref.source) : doc.id,
      doc.ref?.path ?? '',
      doc.version ?? '',
    ],
    queryFn: () =>
      doc.ref
        ? mediaUrl(doc.ref.source, doc.ref.path, doc.version ?? '')
        : Promise.resolve(virtualUrl(doc.id, doc.name)),
    // Documents without a file (an archive's entry) have their bytes in memory.
    enabled: (Boolean(doc.ref) || virtualBytes(doc.id) !== null) && doc.state === 'ready',
    staleTime: Infinity,
    retry: false,
  });
}

export function formatBytes(n: number | null): string {
  if (n === null) return '';
  if (n < 1024) return `${String(n)} B`;
  const u = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${u[i] ?? 'TB'}`;
}
