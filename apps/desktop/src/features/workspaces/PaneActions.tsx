// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The buttons at the right of a pane header: split right, split down and maximize
 * (shown while the header is hovered or has the keyboard), then the pane menu (⋮) and close.
 * Terminal, file explorer and editor panes share them; editor tabs on their own too.
 */
import {
  Columns2,
  Maximize2,
  Minimize2,
  MoreVertical,
  Rows2,
  SquareArrowOutUpRight,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { IconButton } from '@/components/ui/IconButton';
import { DropdownMenu, type MenuItemDef } from '@/components/ui/overlay';
import { formatShortcut, useBreakpoint, usePlatform } from '@/lib/platform';
import { useApp, type PaneTab, type WorkspaceTab } from '@/stores/app';

import { primaryBinding, useKeymap, type ShortcutId } from '../palette/shortcuts';
import { moveToNewTab, requestClose, splitPane } from '../terminal/tabActions';
import { focusPaneElement } from './paneFocus';

/** "Split right (Ctrl+Shift+D)" style labels. */
export function useHint() {
  const platform = usePlatform();
  const keymap = useKeymap((s) => s.keymap);
  return (label: string, id: ShortcutId) => {
    const k = primaryBinding(keymap, id);
    return k ? `${label} (${formatShortcut(platform, k)})` : label;
  };
}

/** The key of shortcut `id` as shown in menus, if it has one. */
export function useShortcutLabel() {
  const platform = usePlatform();
  const keymap = useKeymap((s) => s.keymap);
  return (id: ShortcutId) => {
    const k = primaryBinding(keymap, id);
    return k ? formatShortcut(platform, k) : undefined;
  };
}

/**
 * Gives the keyboard back to pane `id` after a button or menu took it (once a menu has closed
 * and returned focus to its trigger).
 */
export function refocus(id: string): void {
  setTimeout(() => {
    const s = useApp.getState();
    const tab = s.tabs.find((x) => x.id === id);
    const target = tab?.kind === 'workspace' ? tab.focused : id;
    if (target) focusPaneElement(target);
  }, 50);
}

/** Maximize / restore and "Move to new tab" for a pane of a split (none for a tab of its own). */
export function splitItems(
  t: (k: string) => string,
  ws: WorkspaceTab | null,
  paneId: string,
  shortcut: (id: ShortcutId) => string | undefined,
): MenuItemDef[] {
  if (!ws || ws.panes.length < 2) return [];
  const zoomed = ws.zoomed === paneId;
  return [
    {
      label: zoomed ? t('panes.restore') : t('panes.maximize'),
      icon: zoomed ? <Minimize2 /> : <Maximize2 />,
      shortcut: shortcut('zoomPane'),
      onSelect: () => {
        useApp.getState().toggleZoom(ws.id, paneId);
        refocus(ws.id);
      },
    },
    {
      label: t('panes.toNewTab'),
      icon: <SquareArrowOutUpRight />,
      onSelect: () => moveToNewTab(ws.id, paneId),
    },
  ];
}

// Quieter than the default until hovered: a pane header holds the pane's title first.
const tone = 'text-subtle hover:bg-text/[0.08]';

/**
 * The actions of pane `pane` (in split `ws`, or a tab of its own when `ws` is `null`); `items`
 * is its menu. The header around it needs the `group/header` class.
 */
export function PaneActions({
  ws,
  pane,
  items,
  closeLabel,
}: {
  ws: WorkspaceTab | null;
  pane: PaneTab;
  items: MenuItemDef[];
  closeLabel: string;
}) {
  const { t } = useTranslation();
  const hint = useHint();
  const phone = useBreakpoint() === 'phone';
  const toggleZoom = useApp((s) => s.toggleZoom);
  const zoomed = ws?.zoomed === pane.id;
  const back = ws?.id ?? pane.id;
  const then = (fn: () => void) => () => {
    fn();
    refocus(back);
  };
  return (
    <div className="flex shrink-0 items-center gap-0.5">
      {!phone ? (
        // Shown on hover (and to the keyboard): they would crowd narrow panes otherwise, and
        // left out of a narrow pane's header (an `@container`), whose menu has them too.
        <div className="pointer-events-none flex items-center gap-0.5 opacity-0 transition-opacity duration-150 group-focus-within/header:pointer-events-auto group-focus-within/header:opacity-100 group-hover/header:pointer-events-auto group-hover/header:opacity-100 @max-[16rem]:hidden">
          <IconButton
            className={tone}
            label={hint(t('shortcuts.splitRight'), 'splitRight')}
            onClick={then(() => splitPane(pane.id, 'right'))}
          >
            <Columns2 />
          </IconButton>
          <IconButton
            className={tone}
            label={hint(t('shortcuts.splitDown'), 'splitDown')}
            onClick={then(() => splitPane(pane.id, 'bottom'))}
          >
            <Rows2 />
          </IconButton>
          {ws && ws.panes.length > 1 ? (
            <IconButton
              label={hint(zoomed ? t('panes.restore') : t('panes.maximize'), 'zoomPane')}
              onClick={then(() => toggleZoom(ws.id, pane.id))}
            >
              {zoomed ? <Minimize2 /> : <Maximize2 />}
            </IconButton>
          ) : null}
        </div>
      ) : null}
      <DropdownMenu
        align="end"
        items={items}
        trigger={
          <IconButton
            label={t('panes.menu', { title: pane.title })}
            tooltip={false}
            className={tone}
          >
            <MoreVertical />
          </IconButton>
        }
      />
      <IconButton
        className={tone}
        label={closeLabel}
        onClick={() => (ws ? requestClose(ws.id, pane.id) : requestClose(pane.id))}
      >
        <X />
      </IconButton>
    </div>
  );
}
