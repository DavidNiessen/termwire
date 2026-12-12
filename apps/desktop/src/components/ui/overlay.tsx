// SPDX-License-Identifier: GPL-3.0-or-later
import * as DialogPrimitive from '@radix-ui/react-dialog';
import * as DropdownPrimitive from '@radix-ui/react-dropdown-menu';
import * as ContextPrimitive from '@radix-ui/react-context-menu';
import { ChevronRight, X } from 'lucide-react';
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  type ReactNode,
  type RefObject,
} from 'react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/cn';
import { useBreakpoint } from '@/lib/platform';

import { SubHeadings } from './misc';

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
  /** Called before Escape closes the dialog; `preventDefault` keeps it open. */
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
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
  onEscapeKeyDown,
}: DialogProps) {
  const { t } = useTranslation();
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="bg-overlay animate-fade-in fixed inset-0 z-50 backdrop-blur-[6px]" />
        <DialogPrimitive.Content
          {...(onEscapeKeyDown ? { onEscapeKeyDown } : {})}
          // Described by its description where it has one; announced by its title alone otherwise
          // (not twice, by a description that repeats it).
          {...(description ? {} : { 'aria-describedby': undefined })}
          className={cn(
            'glass-pop fixed z-50 flex max-h-[min(88dvh,760px)] flex-col border focus:outline-none',
            'inset-x-0 bottom-0 rounded-t-[14px] pb-[env(safe-area-inset-bottom)]',
            'animate-slide-up sm:animate-pop sm:inset-x-auto sm:top-1/2 sm:bottom-auto sm:left-1/2 sm:w-[min(92vw,520px)] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-[14px] sm:pb-0',
            className,
          )}
        >
          <div className="flex items-start justify-between gap-4 px-5 pt-4 pb-3">
            <div className="min-w-0">
              <DialogPrimitive.Title className="text-[15px] font-semibold">
                {title}
              </DialogPrimitive.Title>
              {description ? (
                <DialogPrimitive.Description className="text-muted mt-0.5 text-[12.5px]">
                  {description}
                </DialogPrimitive.Description>
              ) : null}
            </div>
            <DialogPrimitive.Close
              className="text-subtle hover:bg-text/[0.05] hover:text-text -mt-1 -mr-1.5 flex size-7 shrink-0 items-center justify-center rounded-[var(--radius-tab)] transition-colors pointer-coarse:size-10"
              aria-label={t('common.close')}
            >
              <X className="size-4" />
            </DialogPrimitive.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4">
            {/* Under its title (h2). */}
            <SubHeadings level={3}>{children}</SubHeadings>
          </div>
          {footer ? (
            // Wraps when its buttons are wider than the dialog (a phone): the last, default one
            // stays bottom right.
            <div className="border-border flex flex-wrap justify-end gap-2 border-t px-5 py-3">
              {footer}
            </div>
          ) : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

const menuContent =
  'glass-pop animate-pop z-50 max-h-[var(--radix-dropdown-menu-content-available-height,70vh)] min-w-48 overflow-y-auto rounded-[10px] border p-1';
const menuItem =
  'text-text data-[highlighted]:bg-text/[0.08] flex h-8 cursor-pointer items-center gap-2.5 rounded-[var(--radius-tab)] px-2.5 text-[13px] font-medium outline-none select-none data-[disabled]:cursor-not-allowed data-[disabled]:opacity-40 pointer-coarse:h-11 [&>svg]:size-4 [&>svg]:text-muted';

export interface MenuEntry {
  label: ReactNode;
  icon?: ReactNode;
  onSelect?: () => void;
  danger?: boolean;
  disabled?: boolean;
  shortcut?: string;
  separator?: false;
  /** Opens a submenu with these entries instead of running an action. */
  items?: MenuItemDef[];
  /** Extra classes for the row (an entry of two lines: `h-auto` with some padding). */
  className?: string;
}

export type MenuItemDef = MenuEntry | { separator: true };

/** The Radix parts a menu is built from (dropdown or context menu). */
interface MenuKit {
  Item: typeof DropdownPrimitive.Item | typeof ContextPrimitive.Item;
  Separator: typeof DropdownPrimitive.Separator | typeof ContextPrimitive.Separator;
  Sub: typeof DropdownPrimitive.Sub | typeof ContextPrimitive.Sub;
  SubTrigger: typeof DropdownPrimitive.SubTrigger | typeof ContextPrimitive.SubTrigger;
  SubContent: typeof DropdownPrimitive.SubContent | typeof ContextPrimitive.SubContent;
  Portal: typeof DropdownPrimitive.Portal | typeof ContextPrimitive.Portal;
  Group: typeof DropdownPrimitive.Group | typeof ContextPrimitive.Group;
  Label: typeof DropdownPrimitive.Label | typeof ContextPrimitive.Label;
}

const DROPDOWN: MenuKit = {
  Item: DropdownPrimitive.Item,
  Separator: DropdownPrimitive.Separator,
  Sub: DropdownPrimitive.Sub,
  SubTrigger: DropdownPrimitive.SubTrigger,
  SubContent: DropdownPrimitive.SubContent,
  Portal: DropdownPrimitive.Portal,
  Group: DropdownPrimitive.Group,
  Label: DropdownPrimitive.Label,
};

const CONTEXT: MenuKit = {
  Item: ContextPrimitive.Item,
  Separator: ContextPrimitive.Separator,
  Sub: ContextPrimitive.Sub,
  SubTrigger: ContextPrimitive.SubTrigger,
  SubContent: ContextPrimitive.SubContent,
  Portal: ContextPrimitive.Portal,
  Group: ContextPrimitive.Group,
  Label: ContextPrimitive.Label,
};

/** Long menus (a block's actions) and the menus of the tool areas use smaller rows. */
const denseItem = 'h-7 gap-2 rounded-[6px] px-2 text-[12.5px] pointer-coarse:h-10 [&>svg]:size-3.5';
const denseContent = 'min-w-44';

/**
 * Menus opened inside it use small rows by default: the editor, the explorer and the git panel,
 * whose menus are long lists of tool actions (a menu's own `dense` still wins).
 */
const DenseMenus = createContext(false);

export function DenseMenusProvider({ children }: { children: ReactNode }) {
  return <DenseMenus.Provider value>{children}</DenseMenus.Provider>;
}

/** Whether a menu uses small rows: as asked, else as the area it opens in says. */
function useDense(dense: boolean | undefined): boolean {
  const area = useContext(DenseMenus);
  return dense ?? area;
}

/** Whether every entry of `items` is disabled (a submenu with nothing to choose). */
function allDisabled(items: MenuItemDef[]): boolean {
  return items.every((i) => {
    if (i.separator) return true;
    if (i.disabled !== undefined) return i.disabled;
    return i.items ? allDisabled(i.items) : false;
  });
}

/**
 * Runs an entry's action as its menu goes, and leaves the keyboard to whatever the action gives it.
 *
 * Run while the menu is still open, an action that puts the keyboard somewhere of its own would lose
 * it: the open menu keeps the keyboard inside itself, so a dialog the action opens falls back to its
 * close button instead of its field. Run as the menu's content goes (`gone`, rendered inside it),
 * the menu no longer holds the keyboard, and the action still runs in the same task as the choice:
 * a key pressed right after it (a shortcut, typing) comes after the action, as it was pressed, not
 * before it.
 *
 * The menu then hands the keyboard back to where it was opened from, in a task after it is gone.
 * Where something has taken the keyboard by then (the action's dialog, field or tab), it keeps it:
 * handed back, a field that ends on blur (a tab's name) would end. An action that puts the keyboard
 * nowhere (Copy path) leaves it where the menu was opened from.
 */
function useAfterClose(returnFocus = true) {
  const pending = useRef<(() => void) | null>(null);
  return {
    later: (action: () => void) => {
      pending.current = action;
    },
    gone: <RunWhenGone pending={pending} />,
    onCloseAutoFocus: (e: Event) => {
      const now = document.activeElement;
      if (!returnFocus || (now !== null && now !== document.body)) e.preventDefault();
    },
  };
}

/** Runs the action chosen in a menu when the menu's content (which renders this) goes. */
function RunWhenGone({ pending }: { pending: RefObject<(() => void) | null> }) {
  useEffect(
    () => () => {
      const action = pending.current;
      pending.current = null;
      action?.();
    },
    [pending],
  );
  return null;
}

/**
 * How a menu shows: small rows, and submenus `inline` (on a phone: a phone has no room for a
 * submenu beside its menu, so their entries follow their name in the menu itself).
 */
interface MenuLook {
  dense: boolean;
  inline: boolean;
}

/** The look of a menu: small rows as asked or as its area says, submenus inline on a phone. */
function useMenuLook(dense: boolean | undefined): MenuLook {
  return { dense: useDense(dense), inline: useBreakpoint() === 'phone' };
}

function renderEntries(
  items: MenuItemDef[],
  kit: MenuKit,
  later: (action: () => void) => void,
  { dense, inline }: MenuLook,
): ReactNode {
  const { Item, Separator: Sep, Sub, SubTrigger, SubContent, Portal, Group, Label } = kit;
  // Labels line up: where some entries have an icon, the others keep its place.
  const gutter = items.some((i) => !i.separator && i.icon !== undefined && i.icon !== null);
  const icon = (item: MenuEntry) =>
    item.icon ??
    (gutter ? (
      <span aria-hidden className={cn('shrink-0', dense ? 'size-3.5' : 'size-4')} />
    ) : null);
  return items.map((item, i) => {
    if (item.separator) {
      return <Sep key={`sep-${String(i)}`} className="bg-border mx-1.5 my-1 h-px" />;
    }
    const cls = cn(menuItem, dense && denseItem, item.danger && 'text-danger [&>svg]:text-danger');
    if (item.items && inline) {
      // Its name as a heading, then its entries (a line apart from what comes before).
      const after = i > 0 && !items[i - 1]?.separator;
      return (
        <Group
          key={`sub-${String(i)}`}
          aria-label={typeof item.label === 'string' ? item.label : undefined}
        >
          {after ? <Sep className="bg-border mx-1.5 my-1 h-px" /> : null}
          <Label className="text-subtle flex items-center gap-2 px-2.5 pt-1.5 pb-1 text-[12px] font-medium [&>svg]:size-3.5">
            {item.label}
          </Label>
          {renderEntries(item.items, kit, later, { dense, inline })}
        </Group>
      );
    }
    if (item.items) {
      return (
        <Sub key={`sub-${String(i)}`}>
          <SubTrigger
            className={cn(cls, 'data-[state=open]:bg-text/[0.08]')}
            disabled={item.disabled ?? allDisabled(item.items)}
          >
            {icon(item)}
            <span className="flex-1">{item.label}</span>
            <ChevronRight className="text-subtle ml-2" />
          </SubTrigger>
          <Portal>
            <SubContent
              sideOffset={dense ? 4 : 6}
              className={cn(menuContent, dense && denseContent)}
            >
              {renderEntries(item.items, kit, later, { dense, inline })}
            </SubContent>
          </Portal>
        </Sub>
      );
    }
    return (
      <Item
        key={`item-${String(i)}`}
        className={cn(cls, item.className)}
        disabled={item.disabled}
        onSelect={item.onSelect ? later.bind(null, item.onSelect) : undefined}
      >
        {icon(item)}
        <span className="flex-1">{item.label}</span>
        {item.shortcut ? <span className="text-subtle text-[11.5px]">{item.shortcut}</span> : null}
      </Item>
    );
  });
}

export function DropdownMenu({
  trigger,
  items,
  align = 'end',
  dense: denseProp,
}: {
  trigger: ReactNode;
  items: MenuItemDef[];
  align?: 'start' | 'end' | 'center';
  /** Smaller rows (default: as the area says, see `DenseMenusProvider`). */
  dense?: boolean;
}) {
  const look = useMenuLook(denseProp);
  const { later, gone, onCloseAutoFocus } = useAfterClose();
  return (
    <DropdownPrimitive.Root>
      <DropdownPrimitive.Trigger asChild>{trigger}</DropdownPrimitive.Trigger>
      <DropdownPrimitive.Portal>
        <DropdownPrimitive.Content
          align={align}
          sideOffset={6}
          className={cn(menuContent, look.dense && denseContent)}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          {renderEntries(items, DROPDOWN, later, look)}
          {gone}
        </DropdownPrimitive.Content>
      </DropdownPrimitive.Portal>
    </DropdownPrimitive.Root>
  );
}

export function ContextMenu({
  children,
  items,
  dense: denseProp,
}: {
  children: ReactNode;
  items: MenuItemDef[];
  /** Smaller rows (default: as the area says, see `DenseMenusProvider`). */
  dense?: boolean;
}) {
  const look = useMenuLook(denseProp);
  const { later, gone, onCloseAutoFocus } = useAfterClose();
  return (
    <ContextPrimitive.Root>
      <ContextPrimitive.Trigger asChild>{children}</ContextPrimitive.Trigger>
      <ContextPrimitive.Portal>
        <ContextPrimitive.Content
          className={cn(menuContent, look.dense && denseContent)}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          {renderEntries(items, CONTEXT, later, look)}
          {gone}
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
  dense: denseProp,
}: {
  x: number;
  y: number;
  items: MenuItemDef[];
  onClose: () => void;
  /** Smaller rows, for long menus (default: as the area says, see `DenseMenusProvider`). */
  dense?: boolean;
}) {
  const look = useMenuLook(denseProp);
  // (It gives the keyboard back to no one: it was opened at a point, not from an element.)
  const { later, gone, onCloseAutoFocus } = useAfterClose(false);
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
          className={cn(menuContent, look.dense && denseContent)}
          align="start"
          side="bottom"
          sideOffset={2}
          collisionPadding={8}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          {renderEntries(items, DROPDOWN, later, look)}
          {gone}
        </DropdownPrimitive.Content>
      </DropdownPrimitive.Portal>
    </DropdownPrimitive.Root>
  );
}

/** Slide-in side panel (desktop inspector); becomes a full-height sheet on small screens. */
/** True inside a sheet that its content names (with a PanelTitle). */
const NamedByContent = createContext(false);

/**
 * A panel's title (h2). In a sheet opened without a title, it is the sheet's title, so the
 * sheet is named by the heading it shows and not by a hidden copy of it.
 */
export function PanelTitle({ children, className }: { children: ReactNode; className?: string }) {
  const sheetTitle = useContext(NamedByContent);
  const heading = <h2 className={className}>{children}</h2>;
  return sheetTitle ? <DialogPrimitive.Title asChild>{heading}</DialogPrimitive.Title> : heading;
}

export function Sheet({
  open,
  onOpenChange,
  title,
  hideTitle = false,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Leave out when the content names the sheet with a PanelTitle. */
  title?: ReactNode;
  /** The content brings its own heading: the title is only announced to screen readers. */
  hideTitle?: boolean;
  children: ReactNode;
}) {
  const named = title !== undefined;
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="bg-overlay animate-fade-in fixed inset-0 z-40 backdrop-blur-[6px]" />
        {/* Announced by its title alone (it has no description). */}
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className="glass-pop animate-slide-up fixed inset-x-0 bottom-0 z-40 flex max-h-[92dvh] flex-col rounded-t-[14px] border border-b-0 pb-[env(safe-area-inset-bottom)] focus:outline-none"
        >
          <div className="bg-surface-4 mx-auto mt-2 h-1 w-10 rounded-full" aria-hidden />
          {named ? (
            <DialogPrimitive.Title
              className={cn('px-5 pt-3 pb-2 text-[15px] font-semibold', hideTitle && 'sr-only')}
            >
              {title}
            </DialogPrimitive.Title>
          ) : null}
          <div className="min-h-0 flex-1 overflow-y-auto">
            {/* Under its title (h2). */}
            <NamedByContent.Provider value={!named}>
              <SubHeadings level={3}>{children}</SubHeadings>
            </NamedByContent.Provider>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
