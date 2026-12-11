// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The Pull Requests group of the source control view, for repositories on GitHub: the open
 * pull requests (or those by the user, waiting for their review, or closed), searchable, read
 * through the GitHub CLI while the group is open. A click opens one in a tab.
 */
import { openUrl } from '@tauri-apps/plugin-opener';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import {
  Check,
  ChevronDown,
  GitBranch,
  GitPullRequestCreate,
  Link,
  RefreshCw,
  Search,
  SquareArrowOutUpRight,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { create } from 'zustand';

import { ContextMenu, DropdownMenu, type MenuItemDef } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import { errorMessage, type PullFilter, type PullSummary } from '@/lib/ipc';

import { Group, RowAction, useRowOpen } from '../git/ChangeTree';
import { relativeTime } from '../git/format';
import type { Repo } from '../git/status';
import { checkoutPull, isCheckedOut } from './checkout';
import { accessOf, GitHubGate } from './GitHubGate';
import { useGitHubOf, useGitHubStatus, type RepoOnGitHub } from './github';
import { GitHubMark } from './GitHubMark';
import { openNewPull, useRepoInfo } from './newPull';
import { ChecksIcon, PullIcon } from './pullIcons';
import { epochOf, openPull, pullLook, pullsKey, pullTarget, refreshPulls, usePulls } from './pulls';
import { repoUrl } from './remote';

const FILTERS: readonly PullFilter[] = ['open', 'mine', 'review', 'closed'];

/** The filter and search of each repository's list (kept while the app runs). */
const useListState = create<{ byRepo: Record<string, { filter: PullFilter; text: string }> }>()(
  () => ({ byRepo: {} }),
);

function setListState(key: string, patch: Partial<{ filter: PullFilter; text: string }>): void {
  useListState.setState((s) => ({
    byRepo: {
      ...s.byRepo,
      [key]: { filter: 'open', text: '', ...s.byRepo[key], ...patch },
    },
  }));
}

/** `value`, once it has stayed the same for `ms`. */
function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return settled;
}

export const pullsRowKey = (repo: Repo) => `${repo.key}\npulls`;

export function PullGroup({ repo, near }: { repo: Repo; near: string | undefined }) {
  const gh = useGitHubOf(repo);
  return gh ? <PullGroupOn repo={repo} gh={gh} near={near} /> : null;
}

function PullGroupOn({
  repo,
  gh,
  near,
}: {
  repo: Repo;
  gh: RepoOnGitHub;
  near: string | undefined;
}) {
  const { t } = useTranslation();
  const [open] = useRowOpen(pullsRowKey(repo), false);
  const state = useListState((s) => s.byRepo[repo.key]);
  const filter = state?.filter ?? 'open';
  const text = state?.text ?? '';
  const search = useSettled(text.trim(), 350);
  const status = useGitHubStatus(open);
  const ready = open && accessOf(status.data, gh.repo.host) === 'ok';
  const list = usePulls(ready ? gh.repo : null, filter, search);
  const [now] = useState(Date.now);
  const [refreshing, setRefreshing] = useState(false);

  const refresh = () => {
    setRefreshing(true);
    void refreshPulls(gh.repo).finally(() => setRefreshing(false));
  };

  const filterItems: MenuItemDef[] = FILTERS.map((f) => ({
    label: t(`github.pulls.filter.${f}`),
    icon: f === filter ? <Check /> : <span />,
    onSelect: () => setListState(repo.key, { filter: f }),
  }));

  const pulls = list.data?.pulls ?? [];
  // The current branch has no open pull request yet: offer to open one (not for the default
  // branch, and only in the full list of open ones, where its pull request would show).
  const info = useRepoInfo(ready ? gh.repo : null);
  const branch = repo.status.branch;
  const suggest =
    Boolean(branch && list.data && !list.isPlaceholderData && info.data) &&
    filter === 'open' &&
    !search &&
    branch !== info.data?.defaultBranch &&
    (list.data?.total ?? 0) <= pulls.length &&
    !pulls.some((p) => isCheckedOut(repo.status, p, gh.repo, gh.remote));
  const more = list.data ? list.data.total - pulls.length : 0;
  return (
    <Group
      label={t('github.pulls.group')}
      openKey={pullsRowKey(repo)}
      defaultOpen={false}
      count={list.data && ready ? list.data.total : undefined}
      actions={
        <>
          <RowAction
            label={t('github.create.button')}
            action="create-pull"
            icon={<GitPullRequestCreate />}
            disabled={!repo.status.branch}
            onClick={() => openNewPull(near, repo)}
          />
          <RowAction
            label={t('github.pulls.refresh')}
            action="refresh-pulls"
            icon={<RefreshCw className={cn(refreshing && 'animate-spin')} />}
            disabled={!ready || refreshing}
            onClick={refresh}
          />
        </>
      }
    >
      <GitHubGate host={gh.repo.host} compact error={list.error} retryKey={pullsKey(gh.repo)}>
        <div className="flex items-center gap-1 py-0.5 pr-1 pl-6">
          <label className="bg-text/[0.05] focus-within:ring-accent/60 flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 focus-within:ring-1 pointer-coarse:h-11">
            <Search className="text-subtle size-3.5 shrink-0" />
            <input
              type="search"
              value={text}
              onChange={(e) => setListState(repo.key, { text: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && text) {
                  e.stopPropagation();
                  setListState(repo.key, { text: '' });
                }
              }}
              placeholder={t('github.pulls.search')}
              aria-label={t('github.pulls.search')}
              spellCheck={false}
              className="placeholder:text-subtle text-text min-w-0 flex-1 bg-transparent text-[12.5px] outline-none [&::-webkit-search-cancel-button]:hidden"
            />
            {text ? (
              <button
                type="button"
                aria-label={t('common.clear')}
                onClick={() => setListState(repo.key, { text: '' })}
                className="text-subtle hover:text-text"
              >
                <X className="size-3" />
              </button>
            ) : null}
          </label>
          <DropdownMenu
            align="end"
            items={filterItems}
            trigger={
              <button
                type="button"
                data-github-filter={filter}
                aria-label={t('github.pulls.filterLabel', {
                  filter: t(`github.pulls.filter.${filter}`),
                })}
                className="text-muted hover:text-text hover:bg-text/[0.05] flex h-7 max-w-[9rem] shrink-0 items-center gap-1 rounded-md px-1.5 text-[12px] font-medium pointer-coarse:h-11"
              >
                <span className="truncate">{t(`github.pulls.filterShort.${filter}`)}</span>
                <ChevronDown className="size-3 shrink-0 opacity-70" />
              </button>
            }
          />
        </div>
        {suggest ? (
          <button
            type="button"
            data-github-suggest-create
            onClick={() => openNewPull(near, repo)}
            className="text-accent-text hover:bg-text/[0.05] flex h-7 w-full min-w-0 items-center gap-1.5 rounded-md pl-6 text-left text-[12.5px] font-medium pointer-coarse:h-11"
          >
            <GitPullRequestCreate className="size-3.5 shrink-0" />
            <span className="truncate">
              {t('github.create.suggest', { branch: repo.status.branch ?? '' })}
            </span>
          </button>
        ) : null}
        {list.isLoading ? (
          <p className="text-subtle py-1 pl-6 text-[12px]">{t('common.loading')}</p>
        ) : pulls.length === 0 ? (
          <p className="text-subtle py-1 pl-6 text-[12px]">
            {search ? t('github.pulls.noMatch') : t(`github.pulls.none.${filter}`)}
          </p>
        ) : (
          <div className={cn(list.isPlaceholderData && 'opacity-60')}>
            {pulls.map((p) => (
              <PullRow key={p.number} repo={repo} gh={gh} p={p} near={near} now={now} />
            ))}
          </div>
        )}
        {more > 0 ? (
          <button
            type="button"
            onClick={() => void openUrl(`${repoUrl(gh.repo)}/pulls`)}
            className="text-accent-text hover:bg-text/[0.05] flex h-7 w-full items-center gap-1.5 rounded-md pl-6 text-left text-[12.5px] pointer-coarse:h-11"
          >
            {t('github.pulls.more', { count: more })}
            <SquareArrowOutUpRight className="size-3" />
          </button>
        ) : null}
      </GitHubGate>
    </Group>
  );
}

function PullRow({
  repo,
  gh,
  p,
  near,
  now,
}: {
  repo: Repo;
  gh: RepoOnGitHub;
  p: PullSummary;
  near: string | undefined;
  now: number;
}) {
  const { t, i18n } = useTranslation();
  const look = pullLook(p);
  const current = isCheckedOut(repo.status, p, gh.repo, gh.remote);
  const age = relativeTime(epochOf(p.updatedAt), now, i18n.language);
  const author = p.author ?? t('github.ghost');
  const open = () => openPull(near, pullTarget(gh, p.number, repo), p.title);
  const items: MenuItemDef[] = [
    { label: t('github.pulls.open'), onSelect: open },
    {
      label: current ? t('github.checkout.update') : t('github.checkout.button'),
      icon: <GitBranch />,
      onSelect: () => void checkoutPull(pullTarget(gh, p.number, repo), p),
    },
    {
      label: t('github.openOnGitHub'),
      icon: <GitHubMark />,
      onSelect: () => void openUrl(p.url),
    },
    {
      label: t('github.copyLink'),
      icon: <Link />,
      onSelect: () =>
        void writeText(p.url).then(
          () => toast.success(t('github.linkCopied')),
          (e: unknown) => toast.error(errorMessage(e)),
        ),
    },
  ];
  return (
    <ContextMenu items={items}>
      <div
        role="treeitem"
        aria-selected={false}
        aria-label={`#${String(p.number)} ${p.title}`}
        data-github-pull={p.number}
        data-current={current || undefined}
        className="group hover:bg-text/[0.05] flex h-7 items-center gap-1 rounded-md pr-1 pointer-coarse:h-11"
      >
        <button
          type="button"
          onClick={open}
          title={`#${String(p.number)} ${p.title}\n${t('github.pulls.rowHint', {
            author,
            head: p.headRef,
            base: p.baseRef,
          })} · ${age}`}
          className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch pl-6 text-left text-[13px]"
        >
          <PullIcon look={look} className="size-3.5" />
          <span className="text-text min-w-0 flex-1 truncate">{p.title}</span>
          {current ? (
            <span className="bg-accent-soft text-accent-text shrink-0 rounded-[5px] px-1 text-[10.5px] font-medium">
              {t('github.pulls.current')}
            </span>
          ) : null}
          {/* As the view grows wider: the number, then who opened it and when. */}
          <span className="text-subtle hidden shrink-0 pl-1 text-[11.5px] tabular-nums @[16rem]:inline">
            #{p.number}
            <span className="hidden @[24rem]:inline">
              {' · '}
              {author} · {age}
            </span>
          </span>
        </button>
        <ChecksIcon state={p.checks} className="size-3.5" />
        <RowAction
          label={t('github.openOnGitHub')}
          action="pull-on-github"
          icon={<GitHubMark />}
          onClick={() => void openUrl(p.url)}
        />
      </div>
    </ContextMenu>
  );
}
