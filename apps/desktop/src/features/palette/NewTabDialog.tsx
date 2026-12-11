// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * New-tab launcher: search hosts, reopen recent ones, open several as a split, open file explorers on
 * this device or a host.
 */
import { Container, FolderOpen, HardDrive, LayoutGrid, Search, SquareTerminal } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { OsIcon } from '@/components/OsIcon';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/overlay';
import { newId } from '@/lib/ipc';
import { EMPTY } from '@/lib/empty';
import { usePlatform } from '@/lib/platform';
import { useHosts } from '@/lib/queries';
import { useApp } from '@/stores/app';

import { openContainersPicker } from '../containers/picker';
import { parseQuickConnect } from '../hosts/quickConnect';
import { LOCAL, openExplorer } from '../sftp/store';
import { ProfileIcon } from '../terminal/ProfileMenu';
import { useProfiles, visibleProfiles } from '../terminal/profiles';
import { protocolFor, useSessions } from '../terminal/sessions';
import { openLocalTerminal } from '../terminal/tabActions';
import { newWorkspace } from '../workspaces/paneOps';
import { gridLayout } from '../workspaces/paneTree';

export function NewTabDialog() {
  const { t } = useTranslation();
  const platform = usePlatform();
  const newTabOpen = useApp((s) => s.newTabOpen);
  const setNewTabOpen = useApp((s) => s.setNewTabOpen);
  const openTab = useApp((s) => s.openTab);
  const hosts = useHosts().data ?? EMPTY;
  const sessions = useSessions();
  const profiles = visibleProfiles(useProfiles());
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const recent = useMemo(
    () =>
      hosts
        .filter(
          (h) =>
            !query ||
            `${h.label} ${h.address} ${h.tags.join(' ')}`
              .toLowerCase()
              .includes(query.toLowerCase()),
        )
        .sort((a, b) => (b.lastConnectedAt ?? 0) - (a.lastConnectedAt ?? 0))
        .slice(0, 12),
    [hosts, query],
  );
  const quick = parseQuickConnect(query);
  const close = () => {
    setNewTabOpen(false);
    setQuery('');
    setPicked([]);
  };

  const createWorkspace = () => {
    const wsId = newId();
    const paneIds = picked.map(() => newId());
    picked.forEach((hid, i) => {
      const h = hosts.find((x) => x.id === hid);
      if (!h) return;
      useApp.setState((s) => ({
        tabs: [
          ...s.tabs,
          {
            id: paneIds[i] ?? newId(),
            kind: 'terminal',
            title: h.label,
            hostId: h.id,
            protocol: protocolFor(h),
            sessionId: null,
            status: 'connecting',
            unread: false,
            workspace: wsId,
          },
        ],
      }));
    });
    const layout = gridLayout(paneIds);
    if (layout) {
      openTab(newWorkspace(wsId, t('workspaces.defaultName', { count: picked.length }), layout));
    }
    close();
  };

  return (
    <Dialog
      open={newTabOpen}
      onOpenChange={(o) => (o ? setNewTabOpen(true) : close())}
      title={t('tabs.new')}
      className="sm:w-[min(92vw,600px)]"
    >
      <div className="relative mb-3">
        <Search className="text-subtle pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
        <input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              if (quick) {
                sessions.connectQuick(quick);
                close();
              } else if (recent[0]) {
                sessions.connectHost(recent[0]);
                close();
              }
            }
          }}
          placeholder={t('tabs.searchPlaceholder')}
          aria-label={t('tabs.searchPlaceholder')}
          className="border-border-input bg-surface-2 text-text placeholder:text-subtle focus:border-accent focus:ring-accent-soft h-9 w-full rounded-[var(--radius-control)] border pr-2.5 pl-8 text-[13px] outline-none focus:ring-2 pointer-coarse:h-11 pointer-coarse:text-[15px]"
        />
      </div>
      {platform.localTerminal && profiles.length === 0 ? (
        <Button
          variant="ghost"
          className="mb-3 w-full justify-start"
          onClick={() => {
            sessions.openLocal();
            close();
          }}
        >
          <SquareTerminal className="size-4" />
          {t('hosts.terminal')}
        </Button>
      ) : null}
      {platform.localTerminal && profiles.length > 0 && !query ? (
        <div className="mb-3">
          <h3 className="text-subtle mb-1.5 text-[12px] font-medium">{t('profiles.local')}</h3>
          <div className="flex flex-wrap gap-1.5">
            {profiles.map((p) => (
              <button
                key={p.id}
                type="button"
                className="bg-text/[0.05] hover:bg-text/[0.08] flex h-8 items-center gap-2 rounded-[var(--radius-control)] px-2.5 text-[13px] font-medium pointer-coarse:h-11 [&>svg]:size-4"
                onClick={() => {
                  openLocalTerminal(undefined, p.id);
                  close();
                }}
              >
                <ProfileIcon kind={p.kind} className="text-muted" />
                {p.name}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {!query ? (
        <div className="mb-3">
          <h3 className="text-subtle mb-1.5 text-[12px] font-medium">{t('explorerTab.label')}</h3>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              className="bg-text/[0.05] hover:bg-text/[0.08] flex h-8 items-center gap-2 rounded-[var(--radius-control)] px-2.5 text-[13px] font-medium pointer-coarse:h-11 [&>svg]:size-4"
              onClick={() => {
                openExplorer(LOCAL);
                close();
              }}
            >
              <HardDrive className="text-muted size-4" />
              {t('explorerTab.onDevice')}
            </button>
          </div>
        </div>
      ) : null}
      {!query ? (
        <div className="mb-3">
          <h3 className="text-subtle mb-1.5 text-[12px] font-medium">{t('containers.title')}</h3>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              className="bg-text/[0.05] hover:bg-text/[0.08] flex h-8 items-center gap-2 rounded-[var(--radius-control)] px-2.5 text-[13px] font-medium pointer-coarse:h-11 [&>svg]:size-4"
              onClick={() => {
                close();
                openContainersPicker();
              }}
            >
              <Container className="text-muted size-4" />
              {t('containers.open')}
            </button>
          </div>
        </div>
      ) : null}
      <div className="mb-1.5 flex items-center justify-between">
        <h3 className="text-subtle text-[12px] font-medium">{t('tabs.recent')}</h3>
        {picked.length >= 2 ? (
          <Button size="sm" variant="primary" onClick={createWorkspace}>
            <LayoutGrid className="size-4" />
            {t('workspaces.create', { count: picked.length })}
          </Button>
        ) : null}
      </div>
      <div className="grid gap-0.5">
        {recent.map((h) => (
          <div
            key={h.id}
            className="hover:bg-text/[0.05] flex h-10 items-center gap-2.5 rounded-[var(--radius-tab)] px-2.5 pointer-coarse:h-11"
          >
            <input
              type="checkbox"
              aria-label={t('workspaces.select', { host: h.label })}
              className="accent-[var(--accent)]"
              checked={picked.includes(h.id)}
              onChange={(e) =>
                setPicked(e.target.checked ? [...picked, h.id] : picked.filter((x) => x !== h.id))
              }
            />
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
              onClick={() => {
                sessions.connectHost(h);
                close();
              }}
            >
              <OsIcon os={h.os} size="sm" />
              <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{h.label}</span>
              <span className="text-subtle truncate text-xs">{h.address}</span>
            </button>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={t('explorerTab.onNamed', { name: h.label })}
              title={t('explorerTab.onNamed', { name: h.label })}
              onClick={() => {
                openExplorer({ kind: 'remote', hostId: h.id, path: null });
                close();
              }}
            >
              <FolderOpen className="size-4" />
            </Button>
          </div>
        ))}
      </div>
    </Dialog>
  );
}
