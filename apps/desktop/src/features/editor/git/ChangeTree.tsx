// SPDX-License-Identifier: GPL-3.0-or-later
/** The rows of the source control view's tree: collapsible groups and the buttons rows show. */
import { ChevronRight } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { create } from 'zustand';

import { Tooltip } from '@/components/ui/controls';
import { cn } from '@/lib/cn';

/**
 * Which rows of the tree are open, by key (`<repository>\n<row>`): the view is mounted again
 * when the explorer follows another pane, and rows stay as they were.
 */
const useOpenRows = create<{ open: Record<string, boolean> }>()(() => ({ open: {} }));

/** Opens (or closes) row `key` of the tree, wherever it is shown. */
export function setRowOpen(key: string, open: boolean): void {
  useOpenRows.setState((s) => ({ open: { ...s.open, [key]: open } }));
}

/**
 * Whether the row `key` is open (`initial` until it is toggled), and how to toggle it. Without
 * a key, the state lives in the component.
 */
export function useRowOpen(key: string | undefined, initial: boolean): [boolean, () => void] {
  const kept = useOpenRows((s) => (key === undefined ? undefined : s.open[key]));
  const [local, setLocal] = useState(initial);
  const open = key === undefined ? local : (kept ?? initial);
  const toggle = () => {
    if (key === undefined) setLocal(!open);
    else useOpenRows.setState((s) => ({ open: { ...s.open, [key]: !open } }));
  };
  return [open, toggle];
}

/** A button of a row or group, shown while it is hovered or focused. */
export function RowAction({
  label,
  icon,
  onClick,
  disabled,
  action,
}: {
  label: string;
  icon: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  /** `data-git-action`, for tests. */
  action: string;
}) {
  return (
    <Tooltip content={label}>
      <button
        type="button"
        aria-label={label}
        data-git-action={action}
        disabled={disabled}
        onClick={(e) => {
          e.stopPropagation();
          onClick();
        }}
        className="text-subtle hover:text-text hover:bg-text/[0.08] hidden size-6 shrink-0 items-center justify-center rounded-md group-focus-within:flex group-hover:flex disabled:opacity-40 pointer-coarse:flex pointer-coarse:size-11 [&>svg]:size-3.5"
      >
        {icon}
      </button>
    </Tooltip>
  );
}

/** A collapsible group of rows with its count and buttons for all of them. */
export function Group({
  label,
  count,
  actions,
  defaultOpen = true,
  openKey,
  children,
}: {
  label: string;
  /** How many rows it has (`100+`); none while that is not known. */
  count?: number | string;
  /** Buttons for the whole group (stage all…). */
  actions?: ReactNode;
  /** Open at first (default: yes). */
  defaultOpen?: boolean;
  /** Keeps whether it is open across mounts ([`useRowOpen`]). */
  openKey?: string;
  children: ReactNode;
}) {
  const [open, toggle] = useRowOpen(openKey, defaultOpen);
  return (
    <div role="treeitem" aria-expanded={open} aria-selected={false} aria-label={label}>
      <div className="group hover:bg-text/[0.05] flex h-7 items-center rounded-md pr-1 pointer-coarse:h-11">
        <button
          type="button"
          onClick={toggle}
          className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch px-1 text-left text-[13px]"
        >
          <ChevronRight
            className={cn(
              'text-subtle size-3.5 shrink-0 transition-transform',
              open && 'rotate-90',
            )}
          />
          <span className="text-text min-w-0 flex-1 truncate font-semibold">{label}</span>
        </button>
        {actions}
        {count === undefined ? null : (
          <span className="bg-text/[0.08] text-muted ml-1 rounded-full px-1.5 text-[11px] font-medium tabular-nums">
            {count}
          </span>
        )}
      </div>
      {open ? <div role="group">{children}</div> : null}
    </div>
  );
}
