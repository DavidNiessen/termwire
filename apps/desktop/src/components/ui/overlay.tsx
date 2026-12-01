// SPDX-License-Identifier: GPL-3.0-or-later
import * as DialogPrimitive from '@radix-ui/react-dialog';
import * as DropdownPrimitive from '@radix-ui/react-dropdown-menu';
import * as ContextPrimitive from '@radix-ui/react-context-menu';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/cn';

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
}

/** Centered modal dialog (bottom sheet on phones). */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  className,
}: DialogProps) {
  const { t } = useTranslation();
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="bg-overlay animate-fade-in fixed inset-0 z-50 backdrop-blur-[6px]" />
        <DialogPrimitive.Content
          className={cn(
            'glass-pop fixed z-50 flex max-h-[min(88dvh,760px)] flex-col border focus:outline-none',
            'inset-x-0 bottom-0 rounded-t-[24px] pb-[env(safe-area-inset-bottom)]',
            'animate-slide-up sm:animate-pop sm:inset-x-auto sm:top-1/2 sm:bottom-auto sm:left-1/2 sm:w-[min(92vw,520px)] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-[22px] sm:pb-0',
            className,
          )}
        >
          <div className="flex items-start justify-between gap-4 px-5 pt-5 pb-3">
            <div className="min-w-0">
              <DialogPrimitive.Title className="text-[17px] font-extrabold tracking-tight">
                {title}
              </DialogPrimitive.Title>
              {description ? (
                <DialogPrimitive.Description className="text-muted mt-1 text-[13px]">
                  {description}
                </DialogPrimitive.Description>
              ) : (
                <DialogPrimitive.Description className="sr-only">
                  {title}
                </DialogPrimitive.Description>
              )}
            </div>
            <DialogPrimitive.Close
              className="text-subtle hover:bg-text/[0.08] hover:text-text -mt-1 -mr-1 rounded-full p-2 transition-colors pointer-coarse:p-2.5"
              aria-label={t('common.close')}
            >
              <X className="size-4" />
            </DialogPrimitive.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4">{children}</div>
          {footer ? (
            <div className="border-border flex justify-end gap-2 border-t px-5 py-3.5">
              {footer}
            </div>
          ) : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

const menuContent =
  'glass-pop animate-pop z-50 max-h-[var(--radix-dropdown-menu-content-available-height,70vh)] min-w-52 overflow-y-auto rounded-[16px] border p-1.5';
const menuItem =
  'text-text data-[highlighted]:bg-text/[0.08] flex h-9 cursor-pointer items-center gap-2.5 rounded-[9px] px-2.5 text-[13.5px] font-bold outline-none select-none data-[disabled]:cursor-not-allowed data-[disabled]:opacity-40 pointer-coarse:h-11 [&>svg]:size-4 [&>svg]:text-muted';

export interface MenuEntry {
  label: ReactNode;
  icon?: ReactNode;
  onSelect?: () => void;
  danger?: boolean;
  disabled?: boolean;
  shortcut?: string;
  separator?: false;
}

export type MenuItemDef = MenuEntry | { separator: true };

/** Long menus (a block's actions) use smaller rows, as Warp's do. */
const denseItem = 'h-7 rounded-[7px] text-[13px] font-medium pointer-coarse:h-10 [&>svg]:size-3.5';

function renderEntries(
  items: MenuItemDef[],
  Item: typeof DropdownPrimitive.Item | typeof ContextPrimitive.Item,
  Sep: typeof DropdownPrimitive.Separator | typeof ContextPrimitive.Separator,
  dense = false,
) {
  return items.map((item, i) =>
    item.separator ? (
      <Sep
        key={`sep-${String(i)}`}
        className={cn('bg-border-strong mx-1 h-px', dense ? 'my-1' : 'my-1.5')}
      />
    ) : (
      <Item
        key={`item-${String(i)}`}
        className={cn(
          menuItem,
          dense && denseItem,
          item.danger && 'text-danger [&>svg]:text-danger',
        )}
        disabled={item.disabled}
        onSelect={item.onSelect}
      >
        {item.icon}
        <span className="flex-1">{item.label}</span>
        {item.shortcut ? <span className="text-subtle text-[11px]">{item.shortcut}</span> : null}
      </Item>
    ),
  );
}

export function DropdownMenu({
  trigger,
  items,
  align = 'end',
}: {
  trigger: ReactNode;
  items: MenuItemDef[];
  align?: 'start' | 'end' | 'center';
}) {
  return (
    <DropdownPrimitive.Root>
      <DropdownPrimitive.Trigger asChild>{trigger}</DropdownPrimitive.Trigger>
      <DropdownPrimitive.Portal>
        <DropdownPrimitive.Content align={align} sideOffset={6} className={menuContent}>
          {renderEntries(items, DropdownPrimitive.Item, DropdownPrimitive.Separator)}
        </DropdownPrimitive.Content>
      </DropdownPrimitive.Portal>
    </DropdownPrimitive.Root>
  );
}

export function ContextMenu({ children, items }: { children: ReactNode; items: MenuItemDef[] }) {
  return (
    <ContextPrimitive.Root>
      <ContextPrimitive.Trigger asChild>{children}</ContextPrimitive.Trigger>
      <ContextPrimitive.Portal>
        <ContextPrimitive.Content className={menuContent}>
          {renderEntries(items, ContextPrimitive.Item, ContextPrimitive.Separator)}
        </ContextPrimitive.Content>
      </ContextPrimitive.Portal>
    </ContextPrimitive.Root>
  );
}

/** A menu opened at a point (e.g. where the user right-clicked), outside any trigger element. */
export function PointMenu({
  x,
  y,
  items,
  onClose,
  dense = false,
}: {
  x: number;
  y: number;
  items: MenuItemDef[];
  onClose: () => void;
  /** Smaller rows, for long menus. */
  dense?: boolean;
}) {
  return (
    <DropdownPrimitive.Root open modal={false} onOpenChange={(o) => (o ? undefined : onClose())}>
      <DropdownPrimitive.Trigger asChild>
        <span
          aria-hidden
          className="pointer-events-none fixed size-0"
          style={{ left: x, top: y }}
        />
      </DropdownPrimitive.Trigger>
      <DropdownPrimitive.Portal>
        <DropdownPrimitive.Content
          className={menuContent}
          align="start"
          side="bottom"
          sideOffset={2}
          collisionPadding={8}
          onCloseAutoFocus={(e) => e.preventDefault()}
        >
          {renderEntries(items, DropdownPrimitive.Item, DropdownPrimitive.Separator, dense)}
        </DropdownPrimitive.Content>
      </DropdownPrimitive.Portal>
    </DropdownPrimitive.Root>
  );
}

/** Slide-in side panel (desktop inspector); becomes a full-height sheet on small screens. */
export function Sheet({
  open,
  onOpenChange,
  title,
  hideTitle = false,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  /** The content brings its own heading: the title is only announced to screen readers. */
  hideTitle?: boolean;
  children: ReactNode;
}) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="bg-overlay animate-fade-in fixed inset-0 z-40 backdrop-blur-[6px]" />
        <DialogPrimitive.Content className="glass-pop animate-slide-up fixed inset-x-0 bottom-0 z-40 flex max-h-[92dvh] flex-col rounded-t-[24px] border border-b-0 pb-[env(safe-area-inset-bottom)] focus:outline-none">
          <div className="bg-surface-4 mx-auto mt-2 h-1 w-10 rounded-full" aria-hidden />
          <DialogPrimitive.Title
            className={cn(
              'px-5 pt-3 pb-2 text-[15px] font-semibold',
              (hideTitle || !title) && 'sr-only',
            )}
          >
            {title}
          </DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">{title}</DialogPrimitive.Description>
          <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
