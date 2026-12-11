// SPDX-License-Identifier: GPL-3.0-or-later
/** Terminal profile icons and the new-tab menu of the title bar. */
import {
  ChevronDown,
  Container,
  Fish,
  FolderOpen,
  HardDrive,
  GitBranch,
  Hammer,
  Plug,
  SquareChevronRight,
  SquareTerminal,
  Terminal,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { OsIcon } from '@/components/OsIcon';
import { DropdownMenu, type MenuItemDef } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import { EMPTY } from '@/lib/empty';
import type { ProfileKind } from '@/lib/ipc';
import { formatShortcut, usePlatform } from '@/lib/platform';
import { useHosts } from '@/lib/queries';
import { useApp } from '@/stores/app';

import { primaryBinding, useKeymap } from '../palette/shortcuts';
import { LOCAL, openExplorer } from '../sftp/store';
import { useProfiles, visibleProfiles } from './profiles';
import { openLocalTerminal } from './tabActions';

export function ProfileIcon({ kind, className }: { kind: ProfileKind; className?: string }) {
  const cls = cn('size-4 shrink-0', className);
  switch (kind) {
    case 'windowsPowerShell':
    case 'powerShell':
      return <SquareChevronRight className={cls} />;
    case 'devPowerShell':
    case 'devCmd':
      return <Hammer className={cls} />;
    case 'cmd':
      return <Terminal className={cls} />;
    case 'gitBash':
      return <GitBranch className={cls} />;
    case 'wsl':
      return <Container className={cls} />;
    case 'fish':
      return <Fish className={cls} />;
    default:
      return <SquareTerminal className={cls} />;
  }
}

/** Shortcut of the `n`-th (1-based) profile in the menus: Mod+Shift+1…9. */
export function profileShortcut(n: number): string | undefined {
  return n >= 1 && n <= 9 ? `Mod+Shift+${String(n)}` : undefined;
}

/**
 * The ▾ next to the title bar's +: a new tab with any terminal profile, a file explorer on this
 * device or a saved host, or a connection.
 */
export function NewTabMenu() {
  const { t } = useTranslation();
  const platform = usePlatform();
  const keymap = useKeymap((s) => s.keymap);
  const setNewTabOpen = useApp((s) => s.setNewTabOpen);
  const profiles = visibleProfiles(useProfiles());
  const hosts = useHosts().data ?? EMPTY;
  const connect = primaryBinding(keymap, 'connect');
  const explorer = primaryBinding(keymap, 'newExplorer');
  const items: MenuItemDef[] = [
    ...profiles.map((p, i) => {
      const keys = profileShortcut(i + 1);
      return {
        label: p.name,
        icon: <ProfileIcon kind={p.kind} />,
        shortcut: keys ? formatShortcut(platform, keys) : undefined,
        onSelect: () => openLocalTerminal(undefined, p.id),
      };
    }),
    ...(profiles.length > 0 ? [{ separator: true as const }] : []),
    {
      label: t('explorerTab.onDevice'),
      icon: <FolderOpen className="size-4" />,
      shortcut: explorer ? formatShortcut(platform, explorer) : undefined,
      onSelect: () => openExplorer(LOCAL),
    },
    ...(hosts.length > 0
      ? [
          {
            label: t('explorerTab.onHost'),
            icon: <HardDrive className="size-4" />,
            items: hosts.map((h) => ({
              label: h.label,
              icon: <OsIcon os={h.os} size="sm" />,
              onSelect: () => openExplorer({ kind: 'remote', hostId: h.id, path: null }),
            })),
          },
        ]
      : []),
    { separator: true },
    {
      label: t('profiles.connect'),
      icon: <Plug className="size-4" />,
      shortcut: connect ? formatShortcut(platform, connect) : undefined,
      onSelect: () => setNewTabOpen(true),
    },
  ];
  return (
    <DropdownMenu
      align="start"
      items={items}
      trigger={
        <button
          type="button"
          aria-label={t('profiles.choose')}
          title={t('profiles.choose')}
          className="no-drag text-muted hover:bg-text/[0.08] hover:text-text data-[state=open]:bg-text/[0.08] flex h-7 w-5 shrink-0 items-center justify-center rounded-[var(--radius-tab)] transition-colors"
        >
          <ChevronDown className="size-3.5" />
        </button>
      }
    />
  );
}
