// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The Graph group of the source control view: the commits of the current branch and its
 * upstream (or of every branch), newest first, with the lanes that join them, the branches and
 * tags that point at them, and who made them when. Opening a commit shows its whole message and
 * the files it changed; a click compares a file with the version before the commit.
 */
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import {
  ChevronRight,
  Cloud,
  Copy,
  GitBranch,
  GitBranchPlus,
  GitFork,
  Network,
  Tag,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ContextMenu, type MenuItemDef } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import { commands, errorMessage, type GitCommit, type GitRef } from '@/lib/ipc';
import { queryClient } from '@/lib/queries';

import { EntryIcon } from '../../files/fileIcons';
import { Group, RowAction, useRowOpen } from './ChangeTree';
import { relativeTime, shortHash } from './format';
import { GitLetter } from './GitLetter';
import { layoutGraph, type GraphRow } from './graph';
import { branchAtCommit, copyWithToast, graphRowKey, openCommitFile } from './historyOps';
import { historyKey, type Repo } from './status';
import { openCreateTag } from './tagOps';

/** Commits read at a time. */
const PAGE = 100;
/** Size of the graph's cells (px). */
const LANE = 12;
const ROW = 28;
/** Lanes drawn at most (more are cut off at the right). */
const MAX_LANES = 10;
const COLORS = ['#4f9cf9', '#f59e0b', '#22c55e', '#a855f7', '#ef4444', '#14b8a6', '#ec4899'];

const laneColor = (lane: number) => COLORS[lane % COLORS.length] ?? '#888';
const laneX = (lane: number) => lane * LANE + LANE / 2;

/** The lanes of one row. */
function Lanes({ row, width, merge }: { row: GraphRow; width: number; merge: boolean }) {
  const mid = ROW / 2;
  return (
    <svg
      aria-hidden
      width={width * LANE}
      height={ROW}
      className="shrink-0 overflow-hidden"
      viewBox={`0 0 ${String(width * LANE)} ${String(ROW)}`}
    >
      {row.lines.map((l, i) => {
        const [y1, y2] = l.half === 'upper' ? [0, mid] : [mid, ROW];
        const x1 = laneX(l.from);
        const x2 = laneX(l.to);
        const ym = (y1 + y2) / 2;
        return (
          <path
            key={i}
            d={
              x1 === x2
                ? `M${String(x1)} ${String(y1)}V${String(y2)}`
                : `M${String(x1)} ${String(y1)}C${String(x1)} ${String(ym)} ${String(x2)} ${String(ym)} ${String(x2)} ${String(y2)}`
            }
            stroke={laneColor(l.lane)}
            strokeWidth={1.6}
            fill="none"
          />
        );
      })}
      <circle
        cx={laneX(row.lane)}
        cy={mid}
        r={merge ? 3 : 3.6}
        fill={merge ? 'var(--color-surface-1, #1e1e1e)' : laneColor(row.lane)}
        stroke={laneColor(row.lane)}
        strokeWidth={1.6}
      />
    </svg>
  );
}

/** Where the graph starts in a row: after the row's padding and its chevron (px). */
const GRAPH_LEFT = 22;

/** The lanes that go on below `row`, drawn down the side of what is shown under it. */
function Through({ row, width }: { row: GraphRow; width: number }) {
  const lanes = new Map<number, number>();
  for (const l of row.lines) if (l.half === 'lower' && l.to < width) lanes.set(l.to, l.lane);
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-y-0"
      style={{ left: GRAPH_LEFT }}
    >
      {[...lanes].map(([at, lane]) => (
        <div
          key={at}
          className="absolute inset-y-0 w-[1.6px]"
          style={{ left: laneX(at) - 0.8, background: laneColor(lane) }}
        />
      ))}
    </div>
  );
}

/** A branch or tag that points at a commit. */
function RefBadge({ r }: { r: GitRef }) {
  const icon = r.kind === 'tag' ? <Tag /> : r.kind === 'remote' ? <Cloud /> : <GitBranch />;
  return (
    <span
      data-git-ref={r.name}
      className={cn(
        'flex h-[18px] max-w-32 min-w-9 shrink-[3] items-center gap-1 rounded-full border px-1.5 text-[11px] [&>svg]:size-3 [&>svg]:shrink-0',
        r.current
          ? 'border-accent/50 bg-accent/15 text-accent-text font-bold'
          : 'border-text/15 text-muted',
      )}
    >
      {icon}
      <span className="truncate">{r.name}</span>
    </span>
  );
}

/** What commit `c` is: its message, author, committer and files, once it is opened. */
function CommitDetail({
  repo,
  c,
  near,
  indent,
}: {
  repo: Repo;
  c: GitCommit;
  near: string | undefined;
  indent: number;
}) {
  const { t, i18n } = useTranslation();
  const detail = useQuery({
    queryKey: ['gitCommit', repo.key, c.commit],
    queryFn: () => commands.gitCommitShow(repo.source, repo.status.root, c.commit),
    staleTime: Infinity,
    retry: false,
  });
  const pad = { paddingLeft: indent };
  if (detail.isLoading) {
    return (
      <p className="text-subtle py-1 text-[12px]" style={pad}>
        {t('common.loading')}
      </p>
    );
  }
  const d = detail.data;
  if (!d) {
    return (
      <p className="text-danger py-1 text-[12px]" style={pad}>
        {detail.error ? errorMessage(detail.error) : ''}
      </p>
    );
  }
  const when = (time: number) => new Date(time * 1000).toLocaleString(i18n.language);
  return (
    <div role="group" data-git-commit-detail={d.commit}>
      <div className="flex flex-col gap-1 py-1 pr-2 text-[12px]" style={pad}>
        <p className="text-text max-h-48 overflow-y-auto break-words whitespace-pre-wrap">
          {d.message}
        </p>
        <p className="text-muted">
          {t('git.graph.authored', { author: d.author, email: d.email, when: when(d.time) })}
        </p>
        {d.committer ? (
          <p className="text-muted">
            {t('git.graph.committed', {
              committer: d.committer,
              email: d.committerEmail ?? '',
              when: when(d.commitTime),
            })}
          </p>
        ) : null}
        <p className="text-subtle font-mono text-[11px] break-all">
          {d.commit}
          {d.parents.length > 0
            ? ` · ${t('git.graph.parents', { parents: d.parents.map(shortHash).join(', ') })}`
            : ''}
        </p>
      </div>
      {d.files.map((f) => {
        const name = f.path.split('/').pop() ?? f.path;
        const dir = f.path.slice(0, f.path.length - name.length).replace(/\/$/, '');
        return (
          <div
            key={f.path}
            role="treeitem"
            aria-selected={false}
            data-git-commit-file={f.path}
            className="hover:bg-text/[0.06] flex h-7 items-center rounded-md pr-1"
          >
            <button
              type="button"
              onClick={() => void openCommitFile(near, repo, d, f)}
              title={f.origPath ? t('git.renamedFrom', { path: f.origPath }) : f.path}
              className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch text-left text-[13px]"
              style={pad}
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
      {d.files.length === 0 ? (
        <p className="text-subtle py-1 text-[12px]" style={pad}>
          {t('git.graph.noFiles')}
        </p>
      ) : null}
      {d.truncated ? (
        <p className="text-subtle py-1 text-[12px]" style={pad}>
          {t('git.truncated', { count: d.files.length })}
        </p>
      ) : null}
    </div>
  );
}

function CommitRow({
  repo,
  c,
  row,
  width,
  near,
  now,
}: {
  repo: Repo;
  c: GitCommit;
  row: GraphRow;
  width: number;
  near: string | undefined;
  now: number;
}) {
  const { t, i18n } = useTranslation();
  const [open, toggle] = useRowOpen(`${repo.key}\ncommit:${c.commit}`, false);
  const short = shortHash(c.commit);
  const items: MenuItemDef[] = [
    {
      label: t('git.graph.copyHash'),
      icon: <Copy />,
      onSelect: () => copyWithToast(c.commit, t('git.graph.copied', { what: short })),
    },
    {
      label: t('git.graph.copySubject'),
      onSelect: () => copyWithToast(c.subject, t('git.graph.copied', { what: c.subject })),
    },
    { separator: true },
    {
      label: t('git.graph.branchHere'),
      icon: <GitBranchPlus />,
      onSelect: () => void branchAtCommit(repo, c.commit),
    },
    {
      label: t('git.graph.tagHere'),
      icon: <Tag />,
      onSelect: () => openCreateTag(repo, { rev: c.commit, label: short }),
    },
  ];
  const shown = c.refs.slice(0, 3);
  return (
    <div role="treeitem" aria-expanded={open} aria-selected={false} aria-label={c.subject}>
      <ContextMenu items={items}>
        <div
          data-git-graph-commit={c.commit}
          className="hover:bg-text/[0.06] flex h-7 items-center rounded-md pr-1"
        >
          <button
            type="button"
            onClick={toggle}
            title={`${short} · ${c.author} · ${new Date(c.time * 1000).toLocaleString(i18n.language)}\n${c.subject}`}
            className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch pl-1 text-left text-[13px]"
          >
            <ChevronRight
              className={cn(
                'text-subtle size-3 shrink-0 transition-transform',
                open && 'rotate-90',
              )}
            />
            <Lanes row={row} width={width} merge={c.parents.length > 1} />
            {shown.map((r) => (
              <RefBadge key={`${r.kind}:${r.name}`} r={r} />
            ))}
            {c.refs.length > shown.length ? (
              <span className="text-subtle shrink-0 text-[11px]">
                +{c.refs.length - shown.length}
              </span>
            ) : null}
            <span
              className={cn(
                'text-text min-w-16 shrink truncate',
                c.parents.length > 1 && 'text-muted',
              )}
            >
              {c.subject}
            </span>
            <span className="text-subtle min-w-0 flex-1 truncate text-right text-[11.5px]">
              {c.author} · {relativeTime(c.time, now, i18n.language)}
            </span>
          </button>
        </div>
      </ContextMenu>
      {open ? (
        <div className="relative">
          <Through row={row} width={width} />
          <CommitDetail repo={repo} c={c} near={near} indent={GRAPH_LEFT + width * LANE + 8} />
        </div>
      ) : null}
    </div>
  );
}

/**
 * The history of `repo`, a page at a time, while `enabled` (the group is open); read again when
 * HEAD or the upstream moves.
 */
function useHistory(repo: Repo, all: boolean, enabled: boolean) {
  const key = [...historyKey(repo.key), all ? 'all' : 'head'];
  const list = useInfiniteQuery({
    queryKey: key,
    queryFn: ({ pageParam }) =>
      commands.gitLog(repo.source, repo.status.root, all, pageParam, PAGE),
    initialPageParam: 0,
    getNextPageParam: (last, pages) =>
      last.more ? pages.reduce((n, p) => n + p.commits.length, 0) : undefined,
    staleTime: 10_000,
    retry: false,
    enabled,
  });
  const s = repo.status;
  const moved = `${s.commit ?? ''}\n${s.branch ?? ''}\n${String(s.ahead)}\n${String(s.behind)}`;
  const seen = useRef(moved);
  useEffect(() => {
    if (seen.current === moved) return;
    seen.current = moved;
    void queryClient.invalidateQueries({ queryKey: historyKey(repo.key) });
  }, [moved, repo.key]);
  return list;
}

/** The Graph group of `repo`. */
export function GraphGroup({ repo, near }: { repo: Repo; near: string | undefined }) {
  const { t } = useTranslation();
  const [all, toggleAll] = useRowOpen(`${repo.key}\ngraph-all`, false);
  // The same state as the group's own: the history is read only while it is open.
  const [open] = useRowOpen(graphRowKey(repo), false);
  const list = useHistory(repo, all, open);
  const [now] = useState(Date.now);
  const commits = useMemo(() => list.data?.pages.flatMap((p) => p.commits) ?? [], [list.data]);
  const rows = useMemo(() => layoutGraph(commits), [commits]);
  const width = Math.min(MAX_LANES, Math.max(1, ...rows.map((r) => r.width)));
  return (
    <Group
      label={t('git.graph.group')}
      count={list.data ? `${String(commits.length)}${list.hasNextPage ? '+' : ''}` : undefined}
      defaultOpen={false}
      openKey={graphRowKey(repo)}
      actions={
        <RowAction
          label={all ? t('git.graph.showCurrent') : t('git.graph.showAll')}
          action="graph-scope"
          icon={all ? <GitFork /> : <Network />}
          onClick={toggleAll}
        />
      }
    >
      {list.isLoading ? (
        <p className="text-subtle py-1 pl-6 text-[12px]">{t('common.loading')}</p>
      ) : list.error ? (
        <p className="text-danger py-1 pl-6 text-[12px]">{errorMessage(list.error)}</p>
      ) : commits.length === 0 ? (
        <p className="text-subtle py-1 pl-6 text-[12px]">{t('git.graph.none')}</p>
      ) : null}
      <p className="text-subtle px-2 pb-1 text-[11.5px]">
        {all ? t('git.graph.scopeAll') : t('git.graph.scopeCurrent')}
      </p>
      {commits.map((c, i) => {
        const row = rows[i];
        return row ? (
          <CommitRow
            key={c.commit}
            repo={repo}
            c={c}
            row={row}
            width={width}
            near={near}
            now={now}
          />
        ) : null;
      })}
      {list.hasNextPage ? (
        <button
          type="button"
          disabled={list.isFetchingNextPage}
          onClick={() => void list.fetchNextPage()}
          className="text-accent-text hover:bg-text/[0.06] h-7 w-full rounded-md pl-6 text-left text-[12.5px] disabled:opacity-60"
        >
          {list.isFetchingNextPage ? t('common.loading') : t('git.graph.loadMore')}
        </button>
      ) : null}
    </Group>
  );
}
