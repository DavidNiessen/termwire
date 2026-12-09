// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The source control view of the project explorer: the branch and the changed files of the
 * repository the explorer's folder is in, staged and not staged. A click compares a file with its
 * staged version (or the staged version with the last commit); its context menu also compares
 * it with its version in the last commit, all changes at once. Files and whole groups can be
 * staged, unstaged and discarded; the message box above commits what is staged (or amends the
 * last commit), also with Ctrl/⌘+Enter. The branch line opens the branch picker (switch, check
 * out a remote branch, create a branch).
 */
import {
  Archive,
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  ChevronDown,
  ChevronsLeft,
  ChevronsRight,
  CloudDownload,
  CloudUpload,
  FileDiff,
  FileText,
  GitBranch,
  GitCompare,
  GitFork,
  GitMerge,
  GitPullRequestArrow,
  Globe,
  Minus,
  MoreHorizontal,
  PackageOpen,
  Plus,
  RefreshCw,
  ShieldAlert,
  Tag,
  Undo2,
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { create } from 'zustand';

import { Button } from '@/components/ui/button';
import { Spinner, Tooltip } from '@/components/ui/controls';
import { ContextMenu, DropdownMenu, type MenuItemDef } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import i18n from '@/lib/i18n';
import { commands, type GitFile } from '@/lib/ipc';
import { formatShortcut, usePlatform } from '@/lib/platform';
import type { FileRef } from '@/stores/app';

import { EntryIcon } from '../../files/fileIcons';
import { parentPath } from '../open';
import { askTrustFolder } from '../trust';
import { comparableWithHead, compareWithHead, openChange, openChangedFile } from './actions';
import { Group, RowAction } from './ChangeTree';
import { openBranchPicker } from './BranchPicker';
import { operationStep } from './branchOps';
import { GitLetter } from './GitLetter';
import { NetProgress } from './NetProgress';
import { openClone } from './clone';
import {
  openBranchOnGitHub,
  openRepoOnGitHub,
  useGitHubOfKnown,
  type RepoOnGitHub,
} from '../github/github';
import { GitHubMark } from '../github/GitHubMark';
import { forkOnGitHub } from '../github/fork';
import { publishToGitHub } from '../github/publish';
import { takeSide } from './mergeSession';
import { commitStaged, discardFiles, stageFiles, unstageFiles, useGitBusy } from './ops';
import {
  addRemote,
  fetchRepo,
  publishRepo,
  pullRepo,
  pushRepo,
  pushTags,
  refreshRepo,
  removeRemote,
  stopNet,
  syncRepo,
  useGitNet,
} from './remoteOps';
import { GraphGroup } from './CommitGraph';
import { StashGroup } from './Stashes';
import { PullGroup } from '../github/PullGroup';
import { TagGroup } from './Tags';
import { openCreateTag } from './tagOps';
import { popLatestStash, stashChanges } from './stashOps';
import { joinRepoPath, refreshGit, repoFor, repoOfFolder, useGit, type Repo } from './status';

/** Commit messages being written, by repository (they survive switching views). */
const useDrafts = create<{ drafts: Record<string, { message: string; amend: boolean }> }>()(() => ({
  drafts: {},
}));

function setDraft(key: string, draft: { message: string; amend: boolean } | null): void {
  useDrafts.setState((s) => ({
    drafts: draft
      ? { ...s.drafts, [key]: draft }
      : Object.fromEntries(Object.entries(s.drafts).filter(([k]) => k !== key)),
  }));
}

/** A small icon button of a row or group header (shown on hover and keyboard focus). */
/** The commit message, the Amend switch and the Commit button. */
/**
 * What of the repository's own code does not run here (its hooks, filters such as Git LFS),
 * and the way to let it: trusting the folder.
 */
function RepoCodeNote({ repo }: { repo: Repo }) {
  const { t } = useTranslation();
  const code = useQuery({
    queryKey: ['gitRepoCode', repo.key],
    queryFn: () => commands.gitRepoCode(repo.source, repo.status.root),
    staleTime: 30_000,
  }).data;
  if (!code || code.trusted || (code.hooks.length === 0 && code.filters.length === 0)) return null;
  const hooks = code.hooks.map((h) => (h === 'config' ? t('git.hooksConfig') : h)).join(', ');
  return (
    <div
      role="note"
      className="border-warning/30 bg-warning-soft text-muted mx-2 mb-1.5 flex flex-wrap items-start gap-x-2 gap-y-1 rounded-lg border px-2 py-1.5 text-[12px] leading-snug"
    >
      <div className="flex min-w-0 flex-[1_1_12rem] items-start gap-2">
        <ShieldAlert className="text-warning mt-0.5 size-3.5 shrink-0" />
        <div className="min-w-0 flex-1">
          {code.hooks.length > 0 ? <p>{t('git.hooksOff', { hooks })}</p> : null}
          {code.filters.length > 0 ? (
            <p>{t('git.filtersOff', { filters: code.filters.join(', ') })}</p>
          ) : null}
          {code.canTrust ? null : <p className="text-subtle">{t('git.codeOffServer')}</p>}
        </div>
      </div>
      {code.canTrust ? (
        <Button
          size="sm"
          variant="ghost"
          className="ml-auto shrink-0"
          onClick={() =>
            void askTrustFolder(repo.status.root).then((ok) => {
              if (ok) void refreshGit(repo.source, repo.status.root);
            })
          }
        >
          {t('git.trustFolder')}
        </Button>
      ) : null}
    </div>
  );
}

/**
 * The actions of `repo` in the Changes view's ⋯ menu: remotes, merging and rebasing, the stash
 * and cloning (a clone goes beside it, and opens beside pane `near`), and its pages on GitHub
 * when a remote is there (`onGitHub`), or publishing it there when none is (`null`; `undefined`
 * while that is not known).
 */
export function remoteMenu(
  repo: Repo,
  busy: boolean,
  near?: string,
  onGitHub?: RepoOnGitHub | null,
): MenuItemDef[] {
  const t = i18n.t.bind(i18n);
  const s = repo.status;
  const onBranch = Boolean(s.branch);
  const tracked = onBranch && Boolean(s.upstream);
  // An entry that asks something (a dialog, a confirmation) `takesFocus`: it opens once the
  // menu has closed, so its first field keeps the keyboard. Entries are grouped in submenus by
  // what they act on, as in VS Code, so the menu stays short.
  return [
    {
      label: t('git.menu.pull'),
      icon: <ArrowDownToLine />,
      items: [
        { label: t('git.pull'), disabled: busy || !tracked, onSelect: () => void pullRepo(repo) },
        {
          label: t('git.pullRebase'),
          disabled: busy || !tracked,
          onSelect: () => void pullRepo(repo, 'rebase'),
        },
        {
          label: t('git.pullMerge'),
          disabled: busy || !tracked,
          onSelect: () => void pullRepo(repo, 'merge'),
        },
      ],
    },
    {
      label: t('git.menu.push'),
      icon: <ArrowUpFromLine />,
      items: [
        { label: t('git.push'), disabled: busy || !tracked, onSelect: () => void pushRepo(repo) },
        {
          label: t('git.forcePushMenu'),
          disabled: busy || !tracked,
          danger: true,
          onSelect: () => void pushRepo(repo, true),
          takesFocus: true,
        },
        {
          label: t('git.publishMenu'),
          disabled: busy || !onBranch,
          onSelect: () => void publishRepo(repo),
          takesFocus: true,
        },
      ],
    },
    {
      label: t('git.menu.fetch'),
      icon: <RefreshCw />,
      items: [
        { label: t('git.fetch'), disabled: busy, onSelect: () => void fetchRepo(repo) },
        { label: t('git.fetchAll'), disabled: busy, onSelect: () => void fetchRepo(repo, true) },
      ],
    },
    { separator: true },
    {
      label: t('git.menu.branch'),
      icon: <GitBranch />,
      items: [
        {
          label: t('git.ops.mergeMenu'),
          icon: <GitMerge />,
          disabled: busy || !onBranch,
          onSelect: () => openBranchPicker(repo, 'merge'),
          takesFocus: true,
        },
        {
          label: t('git.ops.rebaseMenu'),
          icon: <GitPullRequestArrow />,
          disabled: busy || !onBranch,
          onSelect: () => openBranchPicker(repo, 'rebase'),
          takesFocus: true,
        },
      ],
    },
    {
      label: t('git.menu.remote'),
      icon: <Globe />,
      items: [
        { label: t('git.addRemoteMenu'), onSelect: () => void addRemote(repo), takesFocus: true },
        ...(onGitHub === null
          ? [
              {
                label: t('github.publish.menu'),
                icon: <GitHubMark />,
                disabled: busy,
                onSelect: () => void publishToGitHub(repo),
                takesFocus: true,
              },
            ]
          : []),
        {
          label: t('git.removeRemoteMenu'),
          onSelect: () => void removeRemote(repo),
          takesFocus: true,
        },
      ],
    },
    {
      label: t('git.menu.stash'),
      icon: <Archive />,
      items: [
        {
          label: t('git.stash.menu'),
          disabled: busy,
          onSelect: () => void stashChanges(repo, false),
          takesFocus: true,
        },
        {
          label: t('git.stash.menuUntracked'),
          disabled: busy,
          onSelect: () => void stashChanges(repo, true),
          takesFocus: true,
        },
        {
          label: t('git.stash.popLatest'),
          icon: <PackageOpen />,
          disabled: busy,
          onSelect: () => void popLatestStash(repo),
        },
      ],
    },
    {
      label: t('git.menu.tags'),
      icon: <Tag />,
      items: [
        {
          label: t('git.tags.createMenu'),
          disabled: busy,
          onSelect: () => openCreateTag(repo),
          takesFocus: true,
        },
        {
          label: t('git.tags.pushAllMenu'),
          disabled: busy,
          onSelect: () => void pushTags(repo, null),
        },
      ],
    },
    ...(onGitHub
      ? [
          {
            label: t('git.menu.github'),
            icon: <GitHubMark />,
            items: [
              {
                label: t('github.openRepo'),
                onSelect: () => void openRepoOnGitHub(repo),
              },
              {
                label: t('github.openBranch'),
                disabled: !tracked,
                onSelect: () => void openBranchOnGitHub(repo),
              },
              {
                label: t('github.fork.menu'),
                icon: <GitFork />,
                disabled: busy,
                onSelect: () => forkOnGitHub(repo, onGitHub),
                takesFocus: true,
              },
            ],
          },
        ]
      : []),
    { separator: true },
    {
      label: t('git.clone.menu'),
      icon: <CloudDownload />,
      onSelect: () =>
        openClone({ source: repo.source, parent: parentPath(repo.status.root), near }),
      takesFocus: true,
    },
  ];
}

/**
 * Under the commit box: the network action that is running (its progress, what ssh asks to do,
 * Stop), else Sync Changes when the branch and its upstream are apart, or Publish Branch.
 */
function SyncBar({ repo }: { repo: Repo }) {
  const { t } = useTranslation();
  const run = useGitNet((s) => s.runs[repo.key]);
  const busy = useGitBusy((s) => Boolean(s.busy[repo.key]));
  const s = repo.status;
  if (run) {
    return (
      <NetProgress
        label={t(`git.net.${run.action}`)}
        phase={run.phase}
        percent={run.percent}
        notice={run.notice}
        onStop={() => stopNet(repo)}
        className="shrink-0 px-2 pb-2"
      />
    );
  }
  if (s.branch && !s.upstream) {
    return (
      <div className="shrink-0 px-2 pb-2">
        <Button size="sm" className="w-full" disabled={busy} onClick={() => void publishRepo(repo)}>
          <CloudUpload className="size-3.5" />
          {t('git.publish')}
        </Button>
      </div>
    );
  }
  if (s.branch && s.upstream && (s.ahead || s.behind)) {
    return (
      <div className="shrink-0 px-2 pb-2">
        <Button
          size="sm"
          className="w-full"
          disabled={busy}
          aria-label={t('git.syncLabel', { behind: s.behind ?? 0, ahead: s.ahead ?? 0 })}
          onClick={() => void syncRepo(repo)}
        >
          <RefreshCw className="size-3.5" />
          {t('git.sync')}
          <span className="tabular-nums opacity-80">
            {s.behind ? `${String(s.behind)}↓ ` : ''}
            {s.ahead ? `${String(s.ahead)}↑` : ''}
          </span>
        </Button>
      </div>
    );
  }
  return null;
}

/**
 * A merge, rebase, cherry-pick or revert in progress: what it is, how far (a rebase), the
 * conflicts left, and Continue, Skip and Abort (a merge continues by committing).
 */
function OperationBanner({ repo, conflicts }: { repo: Repo; conflicts: number }) {
  const { t } = useTranslation();
  const busy = useGitBusy((s) => Boolean(s.busy[repo.key]));
  const op = repo.status.operation;
  if (!op) return null;
  const what =
    op.kind === 'rebase' && op.step !== null && op.total !== null
      ? t('git.ops.rebasing', { branch: op.branch ?? 'HEAD', step: op.step, total: op.total })
      : t(`git.ops.doing.${op.kind}`);
  return (
    <div
      role="region"
      aria-label={t('git.ops.inProgress')}
      className="border-warning/40 bg-warning/[0.08] mx-2 mb-2 flex shrink-0 flex-col gap-2 rounded-lg border px-2.5 py-2"
    >
      <p className="text-[12.5px]">
        <span className="text-text font-semibold">{what}</span>
        <span className="text-muted">
          {' · '}
          {conflicts > 0
            ? t('git.ops.conflictsLeft', { count: conflicts })
            : op.kind === 'merge'
              ? t('git.ops.readyToCommit')
              : t('git.ops.readyToContinue')}
        </span>
      </p>
      <div className="flex flex-wrap justify-end gap-1.5">
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => void operationStep(repo, 'abort')}
        >
          {t('git.ops.abort')}
        </Button>
        {op.kind !== 'merge' ? (
          <>
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => void operationStep(repo, 'skip')}
            >
              {t('git.ops.skip')}
            </Button>
            <Button
              size="sm"
              variant="accent"
              disabled={busy || conflicts > 0}
              onClick={() => void operationStep(repo, 'continue')}
            >
              {t('git.ops.continue')}
            </Button>
          </>
        ) : null}
      </div>
    </div>
  );
}

function CommitBox({
  repo,
  stagedCount,
  conflicts,
}: {
  repo: Repo;
  stagedCount: number;
  conflicts: number;
}) {
  const { t } = useTranslation();
  const platform = usePlatform();
  const draft = useDrafts((s) => s.drafts[repo.key]);
  const busy = useGitBusy((s) => Boolean(s.busy[repo.key]));
  // A merge commits with the message git proposes, unless you write another.
  const merging = repo.status.operation?.kind === 'merge';
  const message = draft?.message ?? (merging ? (repo.status.operation?.message ?? '') : '');
  const amend = !merging && (draft?.amend ?? false);
  const canCommit =
    !busy && conflicts === 0 && (amend || ((stagedCount > 0 || merging) && message.trim() !== ''));
  const keys = formatShortcut(platform, 'Mod+Enter');
  const commit = async () => {
    if (!canCommit) return;
    if (await commitStaged(repo, message, amend)) setDraft(repo.key, null);
  };
  return (
    <div className="flex shrink-0 flex-col gap-1.5 px-2 pb-2">
      <textarea
        aria-label={t('git.message')}
        value={message}
        rows={3}
        placeholder={
          amend ? t('git.amendPlaceholder', { keys }) : t('git.messagePlaceholder', { keys })
        }
        onChange={(e) => setDraft(repo.key, { message: e.target.value, amend })}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void commit();
          }
        }}
        className="border-border-input bg-surface-3 text-text placeholder:text-subtle focus:border-accent max-h-40 min-h-16 w-full resize-y rounded-lg border px-2 py-1.5 text-[13px] leading-snug outline-none"
      />
      <div className="flex items-center gap-2">
        {merging ? (
          <span className="flex-1" />
        ) : (
          <label className="text-muted flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-[12px] select-none">
            <input
              type="checkbox"
              checked={amend}
              onChange={(e) => setDraft(repo.key, { message, amend: e.target.checked })}
              className="accent-accent size-3.5"
            />
            <span className="truncate">{t('git.amend')}</span>
          </label>
        )}
        <Button
          size="sm"
          variant="accent"
          disabled={!canCommit}
          loading={busy}
          onClick={() => void commit()}
          title={keys}
        >
          {busy ? null : <Check className="size-3.5" />}
          {merging ? t('git.ops.commitMerge') : amend ? t('git.amendCommit') : t('git.commit')}
        </Button>
      </div>
    </div>
  );
}

function ChangeRow({
  near,
  repo,
  file,
  staged,
}: {
  near: string | undefined;
  repo: Repo;
  file: GitFile;
  staged: boolean;
}) {
  const { t } = useTranslation();
  const busy = useGitBusy((s) => Boolean(s.busy[repo.key]));
  const change = staged ? file.staged : file.unstaged;
  if (!change) return null;
  const path = file.path.replace(/\/$/, '');
  const name = path.split('/').pop() ?? path;
  const dir = path.slice(0, path.length - name.length).replace(/\/$/, '');
  const folder = file.path.endsWith('/');
  const ref = { source: repo.source, path: joinRepoPath(repo.status.root, path) };
  const conflicted = !staged && change === 'conflicted';
  const target = { source: repo.source, root: repo.status.root, path: file.path };
  const items: MenuItemDef[] = [
    {
      label: conflicted ? t('merge.open') : t('git.showChanges'),
      icon: conflicted ? <GitMerge /> : <GitCompare />,
      onSelect: () => void openChange(near, repo, file, staged),
    },
    ...(comparableWithHead(file)
      ? [
          {
            label: t('git.compareWithHead'),
            icon: <FileDiff />,
            onSelect: () => void compareWithHead(ref, near),
          },
        ]
      : []),
    ...(!folder && change !== 'deleted'
      ? [
          {
            label: t('editor.open'),
            icon: <FileText />,
            onSelect: () => openChangedFile(near, repo, file),
          },
        ]
      : []),
    { separator: true },
    ...(staged
      ? [
          {
            label: t('git.unstage'),
            icon: <Minus />,
            disabled: busy,
            onSelect: () => void unstageFiles(repo, [file]),
          },
        ]
      : [
          ...(conflicted
            ? [
                {
                  label: t('merge.acceptYours'),
                  icon: <ChevronsRight />,
                  disabled: busy,
                  onSelect: () => void takeSide(target, 'ours'),
                },
                {
                  label: t('merge.acceptTheirs'),
                  icon: <ChevronsLeft />,
                  disabled: busy,
                  onSelect: () => void takeSide(target, 'theirs'),
                },
              ]
            : []),
          {
            label: conflicted ? t('merge.markResolved') : t('git.stage'),
            icon: <Plus />,
            disabled: busy,
            onSelect: () => void stageFiles(repo, [file]),
          },
          {
            label: change === 'untracked' ? t('git.delete') : t('git.discard'),
            icon: <Undo2 />,
            danger: true,
            disabled: busy || change === 'conflicted',
            onSelect: () => void discardFiles(repo, [file]),
          },
        ]),
  ];
  return (
    <ContextMenu items={items}>
      <div
        role="treeitem"
        aria-selected={false}
        data-git-file={file.path}
        className="group hover:bg-text/[0.06] flex h-7 items-center rounded-md pr-1"
      >
        <button
          type="button"
          onClick={() => void openChange(near, repo, file, staged)}
          title={file.origPath ? t('git.renamedFrom', { path: file.origPath }) : file.path}
          className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch pl-6 text-left text-[13px]"
        >
          <EntryIcon name={name} kind={folder ? 'dir' : 'file'} className="size-3.5" />
          <span
            className={cn(
              'text-text shrink-0 truncate',
              change === 'deleted' && 'decoration-text/50 line-through',
            )}
          >
            {name}
          </span>
          {dir ? <span className="text-subtle min-w-0 truncate text-[11.5px]">{dir}</span> : null}
        </button>
        {!folder && change !== 'deleted' ? (
          <RowAction
            label={t('editor.open')}
            action="open"
            icon={<FileText />}
            onClick={() => openChangedFile(near, repo, file)}
          />
        ) : null}
        {staged ? (
          <RowAction
            label={t('git.unstage')}
            action="unstage"
            icon={<Minus />}
            disabled={busy}
            onClick={() => void unstageFiles(repo, [file])}
          />
        ) : (
          <>
            <RowAction
              label={change === 'untracked' ? t('git.delete') : t('git.discard')}
              action="discard"
              icon={<Undo2 />}
              disabled={busy || change === 'conflicted'}
              onClick={() => void discardFiles(repo, [file])}
            />
            <RowAction
              label={t('git.stage')}
              action="stage"
              icon={<Plus />}
              disabled={busy}
              onClick={() => void stageFiles(repo, [file])}
            />
          </>
        )}
        <GitLetter change={change} className="w-4 shrink-0 text-center" />
      </div>
    </ContextMenu>
  );
}

/**
 * The changes of the repository folder `root` is in. Files open beside (or in) pane `near`, as
 * files from the explorer do.
 */
export function GitPanel({ root, near }: { root: FileRef | null; near?: string | undefined }) {
  const { t } = useTranslation();
  const target = root ? { source: root.source, dir: root.path } : null;
  const [busy, setBusy] = useState(false);
  const found = useGit((s) => {
    if (!target) return null;
    const r = repoOfFolder(target.source, target.dir, s);
    return r !== undefined ? r : (repoFor(target.source, target.dir, s.repos) ?? undefined);
  });
  const repoBusy = useGitBusy((s) => (found ? Boolean(s.busy[found.key]) : false));
  const onGitHub = useGitHubOfKnown(found ?? null);
  const sourceType = target?.source.type;
  const dir = target?.dir;
  const hostId = target?.source.type === 'remote' ? target.source.hostId : null;
  const sessionId = target?.source.type === 'session' ? target.source.sessionId : null;

  // In a repository: fetches, then reads everything again; elsewhere: looks for one again.
  const refresh = () => {
    if (!target) return;
    setBusy(true);
    const done = found
      ? refreshRepo(found)
      : refreshGit(target.source, target.dir, { force: true });
    void done.finally(() => setBusy(false));
  };
  // Read the status when the view opens.
  useEffect(() => {
    if (!target) return;
    void refreshGit(target.source, target.dir, { minInterval: 500 });
    // The target is identified by its parts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceType, dir, hostId, sessionId]);

  const header = (
    <div className="flex h-10 shrink-0 items-center gap-0.5 pr-1.5 pl-3">
      <span className="text-subtle min-w-0 flex-1 truncate text-[11px] font-extrabold tracking-[0.1em] uppercase">
        {t('git.changes')}
      </span>
      {found ? (
        <DropdownMenu
          align="end"
          items={remoteMenu(found, repoBusy, near, onGitHub)}
          trigger={
            <button
              type="button"
              aria-label={t('git.moreActions')}
              className="text-muted hover:bg-text/[0.08] hover:text-text flex size-7 items-center justify-center rounded-full transition-colors [&>svg]:size-3.5"
            >
              <MoreHorizontal />
            </button>
          }
        />
      ) : null}
      {target ? (
        <Tooltip content={t(found ? 'git.refresh' : 'sftp.refresh')}>
          <button
            type="button"
            aria-label={t(found ? 'git.refresh' : 'sftp.refresh')}
            disabled={busy}
            onClick={refresh}
            className="text-muted hover:bg-text/[0.08] hover:text-text flex size-7 items-center justify-center rounded-full transition-colors [&>svg]:size-3.5"
          >
            {busy ? <Spinner className="size-3.5" /> : <RefreshCw />}
          </button>
        </Tooltip>
      ) : null}
    </div>
  );

  if (!target) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {header}
        <p className="text-muted px-4 pb-4 text-[13px]">{t('git.needsFolder')}</p>
      </div>
    );
  }

  const staged = found ? found.status.files.filter((f) => f.staged) : [];
  const conflicted = found ? found.status.files.filter((f) => f.unstaged === 'conflicted') : [];
  const unstaged = found
    ? found.status.files.filter((f) => f.unstaged && f.unstaged !== 'conflicted')
    : [];
  const s = found?.status;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {header}
      {found === undefined ? (
        <p className="text-subtle px-3 py-2 text-[12.5px]">{t('common.loading')}</p>
      ) : found === null ? (
        <div className="flex flex-col items-start gap-3 px-4 pb-4">
          <p className="text-muted text-[13px]">{t('git.notRepo')}</p>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => openClone({ source: target.source, parent: target.dir, near })}
          >
            <CloudDownload className="size-3.5" />
            {t('git.clone.menu')}
          </Button>
        </div>
      ) : (
        <>
          {s ? (
            <div className="flex h-7 shrink-0 items-center px-1.5">
              <Tooltip content={t('git.switchBranchHint', { root: s.root })}>
                <button
                  type="button"
                  aria-label={t('git.switchBranchFrom', {
                    branch: s.branch ?? t('git.detached', { commit: s.commit ?? '' }),
                  })}
                  aria-haspopup="dialog"
                  disabled={repoBusy}
                  onClick={() => openBranchPicker(found)}
                  className="text-muted hover:bg-text/[0.06] hover:text-text flex h-6 max-w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 text-[12px] font-semibold transition-colors disabled:opacity-60"
                >
                  <GitBranch className="size-3.5 shrink-0" />
                  <span className="min-w-0 truncate" data-git-branch={s.branch ?? s.commit ?? ''}>
                    {s.branch ?? t('git.detached', { commit: s.commit ?? '' })}
                  </span>
                  {s.ahead || s.behind ? (
                    <span className="text-subtle tabular-nums">
                      {s.behind ? `↓${String(s.behind)} ` : ''}
                      {s.ahead ? `↑${String(s.ahead)}` : ''}
                    </span>
                  ) : null}
                  {repoBusy ? (
                    <Spinner className="size-3 shrink-0" />
                  ) : (
                    <ChevronDown className="size-3 shrink-0 opacity-70" />
                  )}
                </button>
              </Tooltip>
            </div>
          ) : null}
          <RepoCodeNote repo={found} />
          <OperationBanner repo={found} conflicts={conflicted.length} />
          {s?.operation && s.operation.kind !== 'merge' ? null : (
            <CommitBox repo={found} stagedCount={staged.length} conflicts={conflicted.length} />
          )}
          <SyncBar repo={found} />
          {staged.length === 0 && unstaged.length === 0 && conflicted.length === 0 ? (
            <p className="text-subtle px-3 py-2 text-[12.5px]">{t('git.noChanges')}</p>
          ) : null}
          <div
            role="tree"
            aria-label={t('git.changes')}
            className="@container min-h-0 flex-1 overflow-y-auto px-1 pb-2"
          >
            {conflicted.length > 0 ? (
              <Group
                label={t('git.ops.mergeChanges')}
                openKey={`${found.key}\nconflicts`}
                count={conflicted.length}
                actions={
                  <RowAction
                    label={t('git.ops.stageResolved')}
                    action="stage-conflicts"
                    icon={<Plus />}
                    disabled={repoBusy}
                    onClick={() => void stageFiles(found, conflicted)}
                  />
                }
              >
                {conflicted.map((f) => (
                  <ChangeRow key={f.path} near={near} repo={found} file={f} staged={false} />
                ))}
              </Group>
            ) : null}
            {staged.length > 0 ? (
              <Group
                label={t('git.staged')}
                openKey={`${found.key}\nstaged`}
                count={staged.length}
                actions={
                  <RowAction
                    label={t('git.unstageAll')}
                    action="unstage-all"
                    icon={<Minus />}
                    disabled={repoBusy}
                    onClick={() => void unstageFiles(found, staged)}
                  />
                }
              >
                {staged.map((f) => (
                  <ChangeRow key={f.path} near={near} repo={found} file={f} staged />
                ))}
              </Group>
            ) : null}
            {unstaged.length > 0 ? (
              <Group
                label={t('git.unstaged')}
                openKey={`${found.key}\nunstaged`}
                count={unstaged.length}
                actions={
                  <>
                    <RowAction
                      label={t('git.discardAll')}
                      action="discard-all"
                      icon={<Undo2 />}
                      disabled={repoBusy}
                      onClick={() => void discardFiles(found, unstaged)}
                    />
                    <RowAction
                      label={t('git.stageAll')}
                      action="stage-all"
                      icon={<Plus />}
                      disabled={repoBusy}
                      onClick={() => void stageFiles(found, unstaged)}
                    />
                  </>
                }
              >
                {unstaged.map((f) => (
                  <ChangeRow key={f.path} near={near} repo={found} file={f} staged={false} />
                ))}
              </Group>
            ) : null}
            <PullGroup repo={found} near={near} />
            <StashGroup repo={found} near={near} />
            <TagGroup repo={found} />
            <GraphGroup repo={found} near={near} />
            {s?.truncated ? (
              <p className="text-subtle px-3 py-2 text-[12px]">
                {t('git.truncated', { count: s.files.length })}
              </p>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
