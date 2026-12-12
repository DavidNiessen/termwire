// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The list of what "Reopen closed" can bring back, newest first, for the tab menu (a submenu)
 * and the command palette: each closed tab, pane or split with its icon, its title and where it
 * goes back to.
 */
import { Container, FolderOpen, LayoutGrid, ScrollText, SquareTerminal } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { MenuItemDef } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import { useBreakpoint } from '@/lib/platform';
import { closedKey, closedTitle, useApp, type ClosedItem } from '@/stores/app';

import { EntryIcon } from '../files/fileIcons';
import { ProfileIcon } from '../terminal/ProfileMenu';
import { profileOf } from '../terminal/profiles';
import { reopenClosed } from './reopen';

/** What a closed tab, pane or split is: its kind's icon, as in the tab bar. */
export function ClosedIcon({ item, className }: { item: ClosedItem; className?: string }) {
  const cls = cn('size-4 shrink-0', className);
  if (item.kind === 'split') return <LayoutGrid className={cls} />;
  const pane = item.tab;
  if (pane.kind === 'explorer') return <FolderOpen className={cls} />;
  if (pane.kind === 'editor') return <EntryIcon name={pane.title} kind="file" className={cls} />;
  if (pane.protocol === 'container') {
    return pane.container?.action.type === 'logs' ? (
      <ScrollText className={cls} />
    ) : (
      <Container className={cls} />
    );
  }
  const profile = profileOf(pane);
  return profile ? (
    <ProfileIcon kind={profile.kind} className={cls} />
  ) : (
    <SquareTerminal className={cls} />
  );
}

/** Where a closed item goes back to: the split of a pane, the number of panes of a split. */
export function useClosedDetail(): (item: ClosedItem) => string | null {
  const { t } = useTranslation();
  return (item) => {
    if (item.kind === 'pane') return t('tabs.closedIn', { title: item.split.title });
    if (item.kind === 'split') return t('tabs.closedPanes', { count: item.panes.length });
    return null;
  };
}

/** The closed items, newest first. */
export function useClosedItems(): ClosedItem[] {
  const closed = useApp((s) => s.closedTabs);
  return [...closed].reverse();
}

/** Closed items a phone's tab menu lists (the palette lists them all). */
export const PHONE_ITEMS = 5;

/**
 * The "Reopen closed" entry of a tab menu: a submenu of the closed items, newest first (the
 * first one shows `shortcut`, which reopens it), disabled while nothing is remembered. A phone
 * shows the submenu's entries in the menu itself, under its name: only the newest few, and
 * nothing while there are none.
 */
export function useReopenMenu(shortcut: string | undefined): MenuItemDef[] {
  const { t } = useTranslation();
  const phone = useBreakpoint() === 'phone';
  const items = useClosedItems();
  const detail = useClosedDetail();
  if (phone && items.length === 0) return [];
  const listed = phone ? items.slice(0, PHONE_ITEMS) : items;
  return [
    {
      label: t('tabs.reopen'),
      items: listed.map((item, i) => {
        const extra = detail(item);
        return {
          label: (
            <span className="block max-w-72 truncate" data-closed-item={closedKey(item)}>
              {closedTitle(item)}
              {extra ? <span className="text-subtle"> · {extra}</span> : null}
            </span>
          ),
          icon: <ClosedIcon item={item} />,
          shortcut: i === 0 && !phone ? shortcut : undefined,
          onSelect: () => void reopenClosed(closedKey(item)),
        };
      }),
    },
  ];
}
