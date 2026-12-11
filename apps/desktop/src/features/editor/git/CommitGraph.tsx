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
import { commands, errorMessage, type GitCommit } from '@/lib/ipc';
import { queryClient } from '@/lib/queries';

import { EntryIcon } from '../../files/fileIcons';
import { openCommitOnGitHub, useGitHubOf } from '../github/github';
import { GitHubMark } from '../github/GitHubMark';
import { Group, RowAction, useRowOpen } from './ChangeTree';
import { relativeTime, shortHash } from './format';
import { GitLetter } from './GitLetter';
import { layoutGraph, shownRefs, type GraphRow, type ShownRef } from './graph';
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
/** The most of a row the lanes take: a wide graph is cut off at the right, not the message. */
const LANES_MAX = '35%';

/** The colour of a lane: one of the theme's graph colours (`--graph-1…7`, styles/index.css). */
const laneColor = (lane: number) => `var(--graph-${String((lane % 7) + 1)})`;
const laneX = (lane: number) => lane * LANE + LANE / 2;

/** The lanes of one row. */
function Lanes({ row, width, merge }: { row: GraphRow; width: number; merge: boolean }) {
  const mid = ROW / 2;
  return (
    <div aria-hidden className="min-w-0 shrink-0 overflow-hidden" style={{ maxWidth: LANES_MAX }}>
      <svg
        width={width * LANE}
        height={ROW}
        className="block"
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
          fill={merge ? 'var(--bg)' : laneColor(row.lane)}
          stroke={laneColor(row.lane)}
          strokeWidth={1.6}
        />
      </svg>
    </div>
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
      className="pointer-events-none absolute inset-y-0 overflow-hidden"
      style={{ left: GRAPH_LEFT, width: width * LANE, maxWidth: LANES_MAX }}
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

/** A branch or tag that points at a commit; a branch in sync with its remote branches has a cloud. */
function RefBadge({ r }: { r: ShownRef }) {
  const icon = r.kind === 'tag' ? <Tag /> : r.kind === 'remote' ? <Cloud /> : <GitBranch />;
  return (
    <span
      data-git-ref={r.name}
      title={[r.name, ...r.remotes].join(', ')}
      className={cn(
        'flex h-[18px] max-w-[40%] min-w-0 shrink-0 items-center gap-1 rounded-[5px] border px-1.5 text-[11px] leading-none [&>svg]:size-3 [&>svg]:shrink-0',
        r.current
          ? 'border-accent/50 bg-accent-soft text-accent-text font-medium'
          : 'border-border-strong text-muted',
      )}
    >
      {icon}
      <span className="min-w-0 truncate">{r.name}</span>
      {r.remotes.length > 0 ? <Cloud className="opacity-70" /> : null}
    </span>
  );
}

/** What commit `c` is: its message, author, committer and files, once it is opened. */
function CommitDetail({
  repo,
  c,
  near,
  indent,
  now,
}: {
  repo: Repo;
  c: GitCommit;
  near: string | undefined;
  /** Where the text starts (CSS length): after the lanes. */
  indent: string;
  now: number;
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
  const [subject = '', ...rest] = d.message.split('\n');
  const body = rest.join('\n').trim();
  const age = (time: number) => relativeTime(time, now, i18n.language);
  const date = (time: number) => new Date(time * 1000).toLocaleString(i18n.language);
  const short = shortHash(d.commit);
  return (
    <div role="group" data-git-commit-detail={d.commit}>
      <div className="flex flex-col gap-0.5 py-1.5 pr-2 text-[12px]" style={pad}>
        <p className="text-text font-semibold break-words">{subject}</p>
        {body ? (
          <p className="text-muted max-h-40 overflow-y-auto break-words whitespace-pre-wrap">
            {body}
          </p>
        ) : null}
        <p
          className="text-muted mt-1 break-words"
          title={`${d.author} <${d.email}>\n${date(d.time)}`}
        >
          {t('git.graph.authored', { author: d.author, when: age(d.time) })}
        </p>
        {d.committer ? (
          <p
            className="text-muted break-words"
            title={`${d.committer} <${d.committerEmail ?? ''}>\n${date(d.commitTime)}`}
          >
            {t('git.graph.committed', { committer: d.committer, when: age(d.commitTime) })}
          </p>
        ) : null}
        <p className="text-subtle flex min-w-0 flex-wrap items-center gap-x-1 font-mono text-[11px]">
          <span title={d.commit}>{short}</span>
          <button
            type="button"
            aria-label={t('git.graph.copyHash')}
            title={t('git.graph.copyHash')}
            onClick={() => copyWithToast(d.commit, t('git.graph.copied', { what: short }))}
            className="hover:text-text hover:bg-text/[0.08] rounded p-0.5 transition-colors"
          >
            <Copy className="size-3" />
          </button>
          {d.parents.length > 0 ? (
            <span className="min-w-0 break-words">
              ·{' '}
              {t('git.graph.parents', {
                count: d.parents.length,
                parents: d.parents.map(shortHash).join(', '),
              })}
            </span>
          ) : null}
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
            className="hover:bg-text/[0.05] flex h-7 items-center rounded-md pr-1 pointer-coarse:h-11"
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
  const onGitHub = useGitHubOf(repo);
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
    ...(onGitHub
      ? [
          { separator: true as const },
          {
            label: t('github.openCommit'),
            icon: <GitHubMark />,
            onSelect: () => void openCommitOnGitHub(repo, c.commit),
          },
        ]
      : []),
  ];
  const [first, ...more] = useMemo(() => shownRefs(c.refs), [c.refs]);
  const age = relativeTime(c.time, now, i18n.language);
  return (
    <div role="treeitem" aria-expanded={open} aria-selected={false} aria-label={c.subject}>
      <ContextMenu items={items}>
        <div
          data-git-graph-commit={c.commit}
          className="hover:bg-text/[0.05] flex h-7 items-center rounded-md pr-1"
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
            {first ? <RefBadge r={first} /> : null}
            {more.length > 0 ? (
              <span
                data-git-more-refs
                title={more.flatMap((r) => [r.name, ...r.remotes]).join('\n')}
                className="text-subtle shrink-0 text-[11px] tabular-nums"
              >
                +{more.length}
              </span>
            ) : null}
            <span
              className={cn(
                'min-w-0 flex-1 truncate',
                c.parents.length > 1 ? 'text-muted' : 'text-text',
              )}
            >
              {c.subject}
            </span>
            {/* As the view grows wider: the age, then who made it. */}
            <span className="text-subtle hidden shrink-0 pl-1 text-[11.5px] @[20rem]:inline">
              <span className="hidden @[28rem]:inline">{c.author} · </span>
              {age}
            </span>
          </button>
        </div>
      </ContextMenu>
      {open ? (
        <div className="relative">
          <Through row={row} width={width} />
          <CommitDetail
            repo={repo}
            c={c}
            near={near}
            now={now}
            indent={`calc(${String(GRAPH_LEFT + 8)}px + min(${String(width * LANE)}px, ${LANES_MAX}))`}
          />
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
          className="text-accent-text hover:bg-text/[0.05] h-7 w-full rounded-md pl-6 text-left text-[12.5px] disabled:opacity-60 pointer-coarse:h-11"
        >
          {list.isFetchingNextPage ? t('common.loading') : t('git.graph.loadMore')}
        </button>
      ) : null}
    </Group>
  );
}
