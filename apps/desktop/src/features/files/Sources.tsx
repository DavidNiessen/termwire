// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The Files tab's sources: this device's usual folders, the saved hosts (over SFTP) and the open
 * SSH sessions (over their own connection).
 */
import { useQuery } from '@tanstack/react-query';
import {
  Download,
  FileText,
  Film,
  HardDrive,
  Home,
  Image,
  Monitor,
  Music,
  SquareTerminal,
} from 'lucide-react';
import { useMemo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { OsIcon } from '@/components/OsIcon';
import { Select } from '@/components/ui/controls';
import { cn } from '@/lib/cn';
import { EMPTY } from '@/lib/empty';
import { commands, type FsSource } from '@/lib/ipc';
import { useHosts } from '@/lib/queries';
import { useApp, type TerminalTab } from '@/stores/app';

import { sameSource } from '../editor/store';
import { joinPath, samePath } from '../sftp/paths';
import { useFilesStore } from './store';

/** Terminal tabs whose session has a file channel (SSH, Mosh). */
function useSessionTabs(): TerminalTab[] {
  const tabs = useApp((s) => s.tabs);
  return useMemo(
    () =>
      tabs.filter(
        (x): x is TerminalTab =>
          x.kind === 'terminal' &&
          Boolean(x.sessionId) &&
          (x.protocol === 'ssh' || x.protocol === 'mosh'),
      ),
    [tabs],
  );
}

const PLACES: { name: string; label: string; icon: ReactNode }[] = [
  { name: 'Desktop', label: 'files.desktop', icon: <Monitor /> },
  { name: 'Documents', label: 'files.documents', icon: <FileText /> },
  { name: 'Downloads', label: 'files.downloads', icon: <Download /> },
  { name: 'Pictures', label: 'files.pictures', icon: <Image /> },
  { name: 'Music', label: 'files.music', icon: <Music /> },
  { name: 'Videos', label: 'files.videos', icon: <Film /> },
];

function Item({
  icon,
  label,
  active,
  onClick,
  title,
}: {
  icon: ReactNode;
  label: string;
  active: boolean;
  onClick: () => void;
  title?: string;
}) {
  return (
    <button
      type="button"
      aria-current={active ? 'page' : undefined}
      onClick={onClick}
      title={title}
      className={cn(
        'flex h-8 w-full items-center gap-2.5 rounded-[10px] px-3 text-[13px] font-bold transition-colors duration-150 pointer-coarse:h-10 [&>svg]:size-4 [&>svg]:shrink-0',
        active
          ? 'bg-text/[0.09] text-text glass-edge [&>svg]:text-accent-text'
          : 'text-text/80 hover:bg-text/[0.05] hover:text-text',
      )}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate text-left">{label}</span>
    </button>
  );
}

function Heading({ children }: { children: ReactNode }) {
  return (
    <div className="text-subtle mt-3 mb-1 px-3 text-[11px] font-extrabold tracking-[0.1em] uppercase first:mt-0">
      {children}
    </div>
  );
}

export function Sources({
  shownPath,
  className,
}: {
  shownPath: string | null;
  className?: string;
}) {
  const { t } = useTranslation();
  const hosts = useHosts().data ?? EMPTY;
  const source = useFilesStore((s) => s.source);
  const show = useFilesStore((s) => s.show);
  const sessions = useSessionTabs();
  const local: FsSource = { type: 'local' };
  const home = useQuery({
    queryKey: ['fs', 'local', '~home'],
    queryFn: () => commands.fsList(local, null),
    staleTime: 60_000,
    retry: false,
  });
  const homePath = home.data?.path ?? null;
  const present = new Set(
    (home.data?.entries ?? []).filter((e) => e.kind === 'dir').map((e) => e.name),
  );
  const isHere = (s: FsSource, p: string | null) =>
    sameSource(source, s) &&
    (p === null ? shownPath === homePath : shownPath !== null && samePath(shownPath, p));

  return (
    <nav
      aria-label={t('files.sources')}
      className={cn(
        'border-border bg-sidebar glass flex w-60 shrink-0 flex-col overflow-y-auto border-r px-3 py-3',
        className,
      )}
    >
      <Heading>{t('files.thisDevice')}</Heading>
      <Item
        icon={<Home />}
        label={t('files.home')}
        active={isHere(local, null)}
        onClick={() => show(local, null)}
      />
      {homePath
        ? PLACES.filter((p) => present.has(p.name)).map((p) => {
            const path = joinPath(homePath, p.name);
            return (
              <Item
                key={p.name}
                icon={p.icon}
                label={t(p.label)}
                title={path}
                active={isHere(local, path)}
                onClick={() => show(local, path)}
              />
            );
          })
        : null}
      <Item
        icon={<HardDrive />}
        label={t('files.root')}
        active={isHere(local, '/')}
        onClick={() => show(local, '/')}
      />
      {sessions.length > 0 ? <Heading>{t('files.sessions')}</Heading> : null}
      {sessions.map((x) =>
        x.sessionId ? (
          <Item
            key={x.id}
            icon={<SquareTerminal />}
            label={x.title}
            active={source.type === 'session' && source.sessionId === x.sessionId}
            onClick={() => show({ type: 'session', sessionId: x.sessionId ?? '' }, null)}
          />
        ) : null,
      )}
      {hosts.length > 0 ? <Heading>{t('files.hosts')}</Heading> : null}
      {hosts.map((h) => (
        <Item
          key={h.id}
          icon={<OsIcon os={h.os} size="sm" />}
          label={h.label}
          title={h.address}
          active={source.type === 'remote' && source.hostId === h.id}
          onClick={() => show({ type: 'remote', hostId: h.id }, null)}
        />
      ))}
    </nav>
  );
}

/** The sources as one picker (phones, where there is no room for the list). */
export function SourcePicker() {
  const { t } = useTranslation();
  const hosts = useHosts().data ?? EMPTY;
  const source = useFilesStore((s) => s.source);
  const show = useFilesStore((s) => s.show);
  const sessions = useSessionTabs();
  const value =
    source.type === 'local'
      ? 'local'
      : source.type === 'remote'
        ? `host:${source.hostId}`
        : `session:${source.sessionId}`;
  return (
    <Select
      aria-label={t('files.sources')}
      value={value}
      onChange={(e) => {
        const [kind, id = ''] = e.target.value.split(/:(.*)/s);
        if (kind === 'local') show({ type: 'local' }, null);
        else if (kind === 'host') show({ type: 'remote', hostId: id }, null);
        else show({ type: 'session', sessionId: id }, null);
      }}
      className="w-full"
    >
      <option value="local">{t('files.thisDevice')}</option>
      {sessions.map((x) =>
        x.sessionId ? (
          <option key={x.id} value={`session:${x.sessionId}`}>
            {x.title}
          </option>
        ) : null,
      )}
      {hosts.map((h) => (
        <option key={h.id} value={`host:${h.id}`}>
          {h.label}
        </option>
      ))}
    </Select>
  );
}
