// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The Stashes group of the source control view: the repository's stashes, newest first, with
 * apply, pop and drop. Opening a stash lists its files; a click compares a file as it was
 * stashed with the version it was changed from.
 */
import { useQuery } from '@tanstack/react-query';
import { ArchiveRestore, ChevronRight, PackageOpen, Trash2, Archive } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ContextMenu, type MenuItemDef } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import { commands, errorMessage, type GitStash } from '@/lib/ipc';
import { queryClient } from '@/lib/queries';

import { EntryIcon } from '../../files/fileIcons';
import { Group, RowAction, useRowOpen } from './ChangeTree';
import { relativeTime } from './format';
import { GitLetter } from './GitLetter';
import { useGitBusy } from './ops';
import { stashesKey, type Repo } from './status';
import {
  applyStash,
  clearStashes,
  dropStash,
  openStashFile,
  stashName,
  stashTitle,
} from './stashOps';

/** The stashes of `repo`, read again when its status changes (a stash made in a terminal). */
function useStashes(repo: Repo) {
  const key = stashesKey(repo.key);
  const list = useQuery({
    queryKey: key,
    queryFn: () => commands.gitStashes(repo.source, repo.status.root),
    staleTime: 5_000,
    retry: false,
  });
  const seen = useRef(repo.status);
  useEffect(() => {
    if (seen.current === repo.status) return;
    seen.current = repo.status;
    void queryClient.invalidateQueries({ queryKey: key });
    // The key follows the repository.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo.status, repo.key]);
  return list;
}

/** The files of stash `s`, listed once it is opened. */
function StashFiles({ repo, s, near }: { repo: Repo; s: GitStash; near: string | undefined }) {
  const { t } = useTranslation();
  const detail = useQuery({
    queryKey: ['gitStash', repo.key, s.commit],
    queryFn: () => commands.gitStashShow(repo.source, repo.status.root, s.commit),
    staleTime: Infinity,
    retry: false,
  });
  if (detail.isLoading) {
    return <p className="text-subtle py-1 pl-10 text-[12px]">{t('common.loading')}</p>;
  }
  if (!detail.data) {
    return (
      <p className="text-danger py-1 pl-10 text-[12px]">
        {detail.error ? errorMessage(detail.error) : ''}
      </p>
    );
  }
  const where = { base: detail.data.base, untracked: detail.data.untracked };
  return (
    <div role="group">
      {detail.data.files.map((f) => {
        const name = f.path.split('/').pop() ?? f.path;
        const dir = f.path.slice(0, f.path.length - name.length).replace(/\/$/, '');
        return (
          <div
            key={`${f.untracked ? 'u' : 't'}:${f.path}`}
            role="treeitem"
            aria-selected={false}
            data-git-stash-file={f.path}
            className="hover:bg-text/[0.05] flex h-7 items-center rounded-md pr-1 pointer-coarse:h-11"
          >
            <button
              type="button"
              onClick={() => void openStashFile(near, repo, s, where, f)}
              title={f.path}
              className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch pl-10 text-left text-[13px]"
            >
              <EntryIcon name={name} kind="file" className="size-3.5" />
              <span
                className={cn(
                  'text-text shrink-0 truncate',
                  f.change === 'deleted' && 'decoration-text/50 line-through',
                )}
              >
                {name}
              </span>
              {dir ? (
                <span className="text-subtle min-w-0 truncate text-[11.5px]">{dir}</span>
              ) : null}
            </button>
            <GitLetter change={f.change} className="w-4 shrink-0 text-center" />
          </div>
        );
      })}
      {detail.data.truncated ? (
        <p className="text-subtle py-1 pl-10 text-[12px]">
          {t('git.truncated', { count: detail.data.files.length })}
        </p>
      ) : null}
    </div>
  );
}

function StashRow({
  repo,
  s,
  near,
  now,
}: {
  repo: Repo;
  s: GitStash;
  near: string | undefined;
  now: number;
}) {
  const { t, i18n } = useTranslation();
  const busy = useGitBusy((st) => Boolean(st.busy[repo.key]));
  const [open, toggle] = useRowOpen(`${repo.key}\nstash:${s.commit}`, false);
  const title = stashTitle(s);
  const branch = s.branch ?? t('git.stash.detached');
  const age = relativeTime(s.time, now, i18n.language);
  const items: MenuItemDef[] = [
    {
      label: t('git.stash.apply'),
      icon: <ArchiveRestore />,
      disabled: busy,
      onSelect: () => void applyStash(repo, s, false),
    },
    {
      label: t('git.stash.pop'),
      icon: <PackageOpen />,
      disabled: busy,
      onSelect: () => void applyStash(repo, s, true),
    },
    { separator: true },
    {
      label: t('git.stash.dropMenu'),
      icon: <Trash2 />,
      danger: true,
      disabled: busy,
      onSelect: () => void dropStash(repo, s),
    },
  ];
  return (
    <div
      role="treeitem"
      aria-expanded={open}
      aria-selected={false}
      aria-label={`${stashName(s)}: ${title}`}
    >
      <ContextMenu items={items}>
        <div
          data-git-stash={s.index}
          className="group hover:bg-text/[0.05] flex h-7 items-center rounded-md pr-1 pointer-coarse:h-11"
        >
          <button
            type="button"
            onClick={toggle}
            title={`${stashName(s)} · ${title}\n${branch} · ${age}`}
            className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch pl-2.5 text-left text-[13px]"
          >
            <ChevronRight
              className={cn(
                'text-subtle size-3.5 shrink-0 transition-transform',
                open && 'rotate-90',
              )}
            />
            <Archive className="text-muted size-3.5 shrink-0" />
            <span className="text-text min-w-0 flex-1 truncate">{title}</span>
            {/* As the view grows wider: the age, then the branch it was made on. */}
            <span className="text-subtle hidden shrink-0 pl-1 text-[11.5px] @[16rem]:inline">
              <span className="hidden @[24rem]:inline">{branch} · </span>
              {age}
            </span>
          </button>
          <RowAction
            label={t('git.stash.dropMenu')}
            action="drop-stash"
            icon={<Trash2 />}
            disabled={busy}
            onClick={() => void dropStash(repo, s)}
          />
          <RowAction
            label={t('git.stash.apply')}
            action="apply-stash"
            icon={<ArchiveRestore />}
            disabled={busy}
            onClick={() => void applyStash(repo, s, false)}
          />
          <RowAction
            label={t('git.stash.pop')}
            action="pop-stash"
            icon={<PackageOpen />}
            disabled={busy}
            onClick={() => void applyStash(repo, s, true)}
          />
        </div>
      </ContextMenu>
      {open ? <StashFiles repo={repo} s={s} near={near} /> : null}
    </div>
  );
}

/** The Stashes group of `repo` (nothing when it has none). */
export function StashGroup({ repo, near }: { repo: Repo; near: string | undefined }) {
  const { t } = useTranslation();
  const busy = useGitBusy((st) => Boolean(st.busy[repo.key]));
  const list = useStashes(repo);
  const [now] = useState(Date.now);
  const stashes = list.data?.stashes ?? [];
  if (stashes.length === 0) return null;
  return (
    <Group
      label={t('git.stash.group')}
      count={stashes.length}
      defaultOpen={false}
      openKey={`${repo.key}\nstashes`}
      actions={
        <RowAction
          label={t('git.stash.clearMenu')}
          action="clear-stashes"
          icon={<Trash2 />}
          disabled={busy}
          onClick={() => void clearStashes(repo, stashes)}
        />
      }
    >
      {stashes.map((s) => (
        <StashRow key={s.commit} repo={repo} s={s} near={near} now={now} />
      ))}
      {list.data?.truncated ? (
        <p className="text-subtle px-3 py-1 text-[12px]">
          {t('git.stash.truncated', { count: stashes.length })}
        </p>
      ) : null}
    </Group>
  );
}
