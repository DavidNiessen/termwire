// SPDX-License-Identifier: GPL-3.0-or-later
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';

import { cn } from '@/lib/cn';

import { Tooltip } from './controls';

type Size = 'bar' | 'row';

/*
 * `bar`: a control of a bar along a pane's edge (`pane-bar`): --pane-inset from every edge and
 * rounded --radius-bar, so its corners run parallel to the pane's. `row`: the same corners on the
 * slightly larger buttons in a list's rows.
 */
const sizes: Record<Size, string> = {
  bar: 'pane-control w-(--pane-control) [&>svg]:size-3.5',
  row: 'size-7 rounded-bar pointer-coarse:size-11 [&>svg]:size-3.5',
};

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  /** Its accessible name, shown as its tooltip too (unless `tooltip` is `false`). */
  label: string;
  /** The tooltip's text, when it says more than `label` (e.g. a shortcut); `false` for none. */
  tooltip?: ReactNode | false;
  size?: Size;
  /** Drawn as the selected one of a set (a tab, a pressed toggle). */
  selected?: boolean;
  children: ReactNode;
}

/** A button that shows only an icon. */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, tooltip, size = 'bar', selected = false, className, children, type, ...props },
  ref,
) {
  const button = (
    <button
      ref={ref}
      type={type ?? 'button'}
      aria-label={props['aria-label'] ?? label}
      className={cn(
        'flex shrink-0 items-center justify-center transition-colors disabled:pointer-events-none disabled:opacity-40',
        sizes[size],
        selected
          ? 'bg-text/[0.08] text-accent-text'
          : 'text-muted hover:bg-text/[0.05] hover:text-text',
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
  if (tooltip === false) return button;
  return <Tooltip content={tooltip ?? label}>{button}</Tooltip>;
});
