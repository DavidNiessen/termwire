// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The branch picker of the Changes view and the command palette: the repository's local and
 * remote branches (most recently committed to first, filtered as you type), to switch to, to
 * create a branch from `HEAD` or another branch, or to merge into or rebase the current branch
 * onto. → (or a branch's ⋯ button) lists what can be done with a branch: switch, new branch
 * from it, merge, rebase, rename, delete (on its remote, for a remote branch). A remote branch
 * is checked out as a local branch tracking it.
 *
 * Switching never forces: when git refuses because local changes would be overwritten, the
 * user can stash them (untracked files too) and switch, or cancel. The stash stays until they
 * restore it (`git stash pop`). Afterwards the status is read again and open files that changed
 * on disk reload (or are marked, when they have unsaved edits).
 */
import { useQuery } from '@tanstack/react-query';
import { Command } from 'cmdk';
import {
  ArrowLeft,
  Check,
  Cloud,
  CloudOff,
  GitBranch,
  GitBranchPlus,
  GitMerge,
  GitPullRequestArrow,
  MoreHorizontal,
  Pencil,
  Plus,
  Tag,
  Trash2,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { create } from 'zustand';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { askChoice } from '@/components/ask';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog } from '@/components/ui/overlay';
import {
  commands,
  errorMessage,
  isCmdError,
  type FsSource,
  type GitBranch as Branch,
} from '@/lib/ipc';
import i18n from '@/lib/i18n';

import { autoSaveDocs, checkOnDisk } from '../documents';
import { fuzzyFilter } from '../fuzzy';
import { Highlight } from '../QuickOpen';
import { deleteBranch, mergeBranch, rebaseOnto, renameBranch } from './branchOps';
import { branchNameProblem, overwrittenFiles, switchTargetOf, type SwitchTarget } from './branches';
import { relativeTime } from './format';
import { docsOf, setBusy, useGitBusy } from './ops';
import { deleteRemoteBranch } from './remoteOps';
import { openCreateTag } from './tagOps';
import { branchesKey, refreshAfterGit, repoFor, useGit, type Repo } from './status';

/**
 * Switches `repo` to `target` (creating the branch when it has a start). When local changes
 * are in the way, offers to stash them first. `true` when it switched.
 */
export async function switchBranch(repo: Repo, target: SwitchTarget): Promise<boolean> {
  if (useGitBusy.getState().busy[repo.key]) return false;
  const t = i18n.t.bind(i18n);
  const { source } = repo;
  const root = repo.status.root;
  const { branch, start, track } = target;
  const run = () => commands.gitSwitch(source, root, branch, start, track);
  setBusy(repo.key, true);
  let stash: string | null = null;
  try {
    // Auto save first: git carries your edits over (or stashes them), as files on disk.
    await autoSaveDocs(docsOf(repo, ['']));
    try {
      await run();
    } catch (e) {
      if (!isCmdError(e) || e.code !== 'conflict') throw e;
      const files = overwrittenFiles(e.message);
      const choice = await askChoice({
        title: t('git.switchBlocked', { branch }),
        description: (
          <>
            {t('git.switchBlockedBody')}
            {files.length > 0 ? (
              <span className="text-text mt-2 block font-mono text-[12px] break-all whitespace-pre-wrap">
                {files.join('\n')}
              </span>
            ) : null}
          </>
        ),
        choices: [{ value: 'stash', label: t('git.stashAndSwitch') }],
      });
      if (choice !== 'stash') return false;
      stash = await commands.gitStashPush(source, root, t('git.stashMessage', { branch }), true);
      await run();
    }
    const done = start ? t('git.created', { branch }) : t('git.switched', { branch });
    if (stash)
      toast.success(done, {
        description: t('git.stashed', { stash }),
        duration: 20_000,
      });
    else toast.success(done);
    return true;
  } catch (e) {
    toast.error(errorMessage(e), stash ? { description: t('git.stashKept', { stash }) } : {});
    return false;
  } finally {
    await refreshAfterGit(repo);
    setBusy(repo.key, false);
    // Open files show what is on disk now.
    await checkOnDisk(docsOf(repo, ['']));
  }
}

const itemCls =
  'flex h-8 items-center gap-2.5 rounded-[var(--radius-tab)] px-2.5 text-[13px] data-[selected=true]:bg-text/[0.08] pointer-coarse:h-10 [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted';
const inputCls =
  'border-border-input bg-surface-2 text-text placeholder:text-subtle focus:border-accent focus:ring-accent-soft mx-2 mb-2 h-9 w-[calc(100%-1rem)] rounded-[var(--radius-control)] border px-2.5 text-[13px] outline-none focus:ring-2 pointer-coarse:h-11 pointer-coarse:text-[15px]';
const groupCls =
  '[&_[cmdk-group-heading]]:text-subtle [&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[12px] [&_[cmdk-group-heading]]:font-medium';

/** Most branches of each group listed. */
const LIMIT = 300;

/** What picking a branch does: switch to it, or merge it into (rebase onto it) the current one. */
export type PickPurpose = 'switch' | 'merge' | 'rebase';

type Mode =
  | { kind: 'pick' }
  | { kind: 'base' }
  | { kind: 'name'; start: Branch | null; initial: string }
  | { kind: 'actions'; branch: Branch };

/** The open branch picker: its repository (found again as its status changes) and purpose. */
export const useBranchPicker = create<{
  open: { source: FsSource; root: string; purpose: PickPurpose } | null;
}>()(() => ({ open: null }));

/** Opens the branch picker of `repo`. */
export function openBranchPicker(repo: Repo, purpose: PickPurpose = 'switch'): void {
  useBranchPicker.setState({ open: { source: repo.source, root: repo.status.root, purpose } });
}

/** Mount once near the root: the branch picker while one is open. */
export function BranchPickerHost() {
  const open = useBranchPicker((s) => s.open);
  const repo = useGit((s) => (open ? repoFor(open.source, open.root, s.repos) : null));
  if (!open || !repo) return null;
  return (
    <BranchPicker
      repo={repo}
      purpose={open.purpose}
      onClose={() => useBranchPicker.setState({ open: null })}
    />
  );
}

/** The branches of `list` matching `query`, best first (all, newest first, without one). */
function filtered(query: string, list: Branch[]) {
  if (!query.trim()) return list.slice(0, LIMIT).map((b) => ({ b, positions: [] as number[] }));
  return fuzzyFilter(query, list, (b) => b.name, LIMIT).map((r) => ({
    b: r.item,
    positions: r.match.positions,
  }));
}

function BranchItem({
  b,
  positions,
  now,
  onSelect,
  onActions,
}: {
  b: Branch;
  positions: number[];
  now: number;
  onSelect: () => void;
  onActions: (() => void) | null;
}) {
  const { t, i18n: i } = useTranslation();
  const detail: string[] = [];
  if (b.upstream) {
    const ab = `${b.behind ? `↓${String(b.behind)} ` : ''}${b.ahead ? `↑${String(b.ahead)}` : ''}`;
    detail.push(b.gone ? t('git.upstreamGone', { upstream: b.upstream }) : `${b.upstream} ${ab}`);
  }
  if (b.time) detail.push(relativeTime(b.time, now, i.language));
  return (
    <Command.Item
      value={b.refname}
      onSelect={onSelect}
      data-git-branch-item={b.name}
      className={itemCls}
    >
      {b.remote ? <Cloud /> : b.current ? <Check className="!text-accent-text" /> : <GitBranch />}
      <span className="text-text min-w-0 shrink truncate font-semibold">
        <Highlight text={b.name} positions={positions} />
      </span>
      {b.current ? (
        <span className="text-accent-text shrink-0 text-[11px] font-medium">
          {t('git.currentBranch')}
        </span>
      ) : null}
      <span className="text-subtle min-w-0 flex-1 truncate text-right text-[11.5px]">
        {detail.join(' · ')}
      </span>
      {onActions ? (
        <button
          type="button"
          tabIndex={-1}
          aria-label={t('git.ops.branchActions', { branch: b.name })}
          data-git-branch-actions={b.name}
          onPointerDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation();
            onActions();
          }}
          className="text-muted hover:bg-text/[0.08] hover:text-text -mr-1.5 flex size-7 shrink-0 items-center justify-center rounded-md [&>svg]:size-4"
        >
          <MoreHorizontal />
        </button>
      ) : null}
    </Command.Item>
  );
}

/** The name of a new branch, checked as it is typed. */
function NameForm({
  start,
  initial,
  branches,
  head,
  back,
  create,
}: {
  start: Branch | null;
  initial: string;
  branches: Branch[];
  head: string;
  back: () => void;
  create: (name: string) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(initial);
  const problem = branchNameProblem(name.trim(), branches);
  const submit = () => {
    if (!problem) create(name.trim());
  };
  return (
    <form
      className="flex flex-col gap-2 px-0.5"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <Input
        autoFocus
        aria-label={t('git.branchName')}
        placeholder={t('git.branchName')}
        value={name}
        onChange={(e) => setName(e.target.value)}
        aria-invalid={Boolean(problem && name)}
      />
      <p className="text-muted text-[12.5px]">
        {problem && name ? (
          <span className="text-danger">{t(`git.${problem}`)}</span>
        ) : (
          t('git.createFrom', { base: start ? start.name : head })
        )}
      </p>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={back}>
          <ArrowLeft className="size-3.5" />
          {t('common.back')}
        </Button>
        <Button type="submit" variant="primary" disabled={Boolean(problem)}>
          <Plus className="size-3.5" />
          {t('git.createBranchButton')}
        </Button>
      </div>
    </form>
  );
}

/** What can be done with branch `b` of `repo`, as a list to pick from. */
function BranchActions({
  repo,
  b,
  all,
  back,
  close,
  go,
  newFrom,
}: {
  repo: Repo;
  b: Branch;
  all: Branch[];
  back: () => void;
  close: () => void;
  go: (target: SwitchTarget) => void;
  newFrom: () => void;
}) {
  const { t } = useTranslation();
  const current = repo.status.branch;
  const actions: {
    id: string;
    label: string;
    icon: ReactNode;
    danger?: boolean;
    run: () => void;
  }[] = [];
  const later = (fn: () => Promise<unknown>) => () => {
    close();
    void fn();
  };
  if (!b.current)
    actions.push({
      id: 'switch',
      label: t('git.ops.switchTo', { branch: b.name }),
      icon: <Check />,
      run: () => go(switchTargetOf(b, all)),
    });
  actions.push({
    id: 'new',
    label: t('git.ops.newFrom', { branch: b.name }),
    icon: <GitBranchPlus />,
    run: newFrom,
  });
  if (!b.current && current) {
    actions.push({
      id: 'merge',
      label: t('git.ops.mergeInto', { branch: b.name, into: current }),
      icon: <GitMerge />,
      run: later(() => mergeBranch(repo, b)),
    });
    actions.push({
      id: 'rebase',
      label: t('git.ops.rebaseOnto', { branch: current, onto: b.name }),
      icon: <GitPullRequestArrow />,
      run: later(() => rebaseOnto(repo, b)),
    });
  }
  actions.push({
    id: 'tag',
    label: t('git.tags.tagBranch', { branch: b.name }),
    icon: <Tag />,
    run: () => {
      close();
      openCreateTag(repo, { rev: b.refname, label: b.name });
    },
  });
  if (!b.remote) {
    actions.push({
      id: 'rename',
      label: t('git.ops.renameMenu'),
      icon: <Pencil />,
      run: later(() => renameBranch(repo, b, all)),
    });
    if (!b.current)
      actions.push({
        id: 'delete',
        label: t('git.ops.deleteMenu'),
        icon: <Trash2 />,
        danger: true,
        run: later(() => deleteBranch(repo, b)),
      });
  } else if (!b.name.endsWith('/HEAD')) {
    actions.push({
      id: 'delete-remote',
      label: t('git.ops.deleteRemoteMenu'),
      icon: <CloudOff />,
      danger: true,
      run: later(() => deleteRemoteBranch(repo, b)),
    });
  }
  return (
    <Command
      label={t('git.ops.branchActions', { branch: b.name })}
      className="-mx-2"
      loop
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft' || e.key === 'Backspace') {
          e.preventDefault();
          back();
        }
      }}
    >
      {/* Focus for the keys; nothing to type. */}
      <Command.Input autoFocus className="sr-only" aria-label={b.name} />
      <Command.List className="max-h-[50vh] overflow-y-auto px-2">
        <Command.Item value="back" onSelect={back} className={itemCls}>
          <ArrowLeft />
          <span className="text-text truncate font-semibold">{b.name}</span>
        </Command.Item>
        {actions.map((a) => (
          <Command.Item
            key={a.id}
            value={a.id}
            data-git-branch-op={a.id}
            onSelect={a.run}
            className={`${itemCls} ${a.danger ? '[&>svg]:!text-danger text-danger' : ''}`}
          >
            {a.icon}
            <span className="truncate">{a.label}</span>
          </Command.Item>
        ))}
      </Command.List>
    </Command>
  );
}

/**
 * The branch picker of repository `repo`: picking a branch switches to it, or (`purpose`) merges
 * it into the current branch or rebases the current branch onto it.
 */
export function BranchPicker({
  repo,
  purpose = 'switch',
  onClose,
}: {
  repo: Repo;
  purpose?: PickPurpose;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<Mode>({ kind: 'pick' });
  const [selected, setSelected] = useState('');
  const [query, setQuery] = useState('');
  const [now] = useState(Date.now);
  const list = useQuery({
    queryKey: [...branchesKey(repo.key), repo.status.branch ?? '', repo.status.commit ?? ''],
    queryFn: () => commands.gitBranches(repo.source, repo.status.root),
    staleTime: 5_000,
    retry: false,
  });
  const all = list.data?.branches ?? [];
  const local = all.filter((b) => !b.remote);
  const remote = all.filter((b) => b.remote);
  const head = repo.status.branch ?? repo.status.commit ?? 'HEAD';

  const go = (target: SwitchTarget) => {
    onClose();
    if (!target.start && target.branch === repo.status.branch) return;
    void switchBranch(repo, target);
  };
  const empty = list.isLoading
    ? t('common.loading')
    : list.error
      ? errorMessage(list.error)
      : t('palette.empty');

  const pick = (b: Branch) => {
    if (purpose === 'merge') {
      onClose();
      void mergeBranch(repo, b);
    } else if (purpose === 'rebase') {
      onClose();
      void rebaseOnto(repo, b);
    } else {
      go(switchTargetOf(b, all));
    }
  };

  let body: ReactNode;
  if (mode.kind === 'actions') {
    body = (
      <BranchActions
        repo={repo}
        b={mode.branch}
        all={all}
        back={() => setMode({ kind: 'pick' })}
        close={onClose}
        go={go}
        newFrom={() => setMode({ kind: 'name', start: mode.branch, initial: '' })}
      />
    );
  } else if (mode.kind === 'name') {
    body = (
      <NameForm
        start={mode.start}
        initial={mode.initial}
        branches={all}
        head={head}
        back={() => setMode({ kind: 'pick' })}
        create={(name) => go({ branch: name, start: mode.start?.refname ?? 'HEAD', track: false })}
      />
    );
  } else {
    const base = mode.kind === 'base';
    const switching = purpose === 'switch' && !base;
    const exact = all.some((b) => b.name === query.trim());
    // Merging or rebasing: not the current branch.
    const choosable = (list: Branch[]) =>
      purpose === 'switch' || base ? list : list.filter((b) => !b.current);
    const groups: [string, Branch[]][] = [
      [t('git.localBranches'), choosable(local)],
      [t('git.remoteBranches'), choosable(remote)],
    ];
    const byRef = new Map(all.map((b) => [b.refname, b]));
    body = (
      <Command
        label={base ? t('git.createBranchFrom') : pickerTitle(purpose)}
        className="-mx-2"
        loop
        shouldFilter={false}
        value={selected}
        onValueChange={setSelected}
        onKeyDown={(e) => {
          const b = byRef.get(selected);
          if (e.key === 'ArrowRight' && switching && b) {
            e.preventDefault();
            setMode({ kind: 'actions', branch: b });
          }
        }}
      >
        <Command.Input
          autoFocus
          value={query}
          onValueChange={setQuery}
          placeholder={
            base
              ? t('git.basePlaceholder')
              : purpose === 'switch'
                ? t('git.branchPlaceholder')
                : t('git.ops.pickPlaceholder')
          }
          className={inputCls}
        />
        <Command.List className="max-h-[50vh] overflow-y-auto px-2">
          {switching ? (
            <>
              <Command.Item
                value="create"
                data-git-branch-action="create"
                onSelect={() =>
                  setMode({ kind: 'name', start: null, initial: exact ? '' : query.trim() })
                }
                className={itemCls}
              >
                <Plus />
                <span className="text-text truncate">
                  {query.trim() && !exact
                    ? t('git.createBranchNamed', { name: query.trim() })
                    : t('git.createBranch')}
                </span>
              </Command.Item>
              <Command.Item
                value="create-from"
                data-git-branch-action="create-from"
                onSelect={() => {
                  setQuery('');
                  setMode({ kind: 'base' });
                }}
                className={itemCls}
              >
                <GitBranchPlus />
                <span className="text-text truncate">{t('git.createBranchFrom')}</span>
              </Command.Item>
            </>
          ) : null}
          {all.length === 0 ? (
            <p className="text-subtle py-6 text-center text-[13px]">{empty}</p>
          ) : null}
          {groups.map(([heading, branches]) => {
            const shown = filtered(query, branches);
            return shown.length > 0 ? (
              <Command.Group key={heading} heading={heading} className={groupCls}>
                {shown.map(({ b, positions }) => (
                  <BranchItem
                    key={b.refname}
                    b={b}
                    positions={positions}
                    now={now}
                    onSelect={() => {
                      if (base) setMode({ kind: 'name', start: b, initial: '' });
                      else pick(b);
                    }}
                    onActions={switching ? () => setMode({ kind: 'actions', branch: b }) : null}
                  />
                ))}
              </Command.Group>
            ) : null;
          })}
          {list.data?.truncated ? (
            <p className="text-subtle px-3 py-2 text-[12px]">
              {t('git.branchesTruncated', { count: all.length })}
            </p>
          ) : null}
        </Command.List>
      </Command>
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={
        mode.kind === 'pick'
          ? pickerTitle(purpose, repo.status.branch)
          : mode.kind === 'base'
            ? t('git.createBranchFrom')
            : mode.kind === 'actions'
              ? t('git.ops.branchActions', { branch: mode.branch.name })
              : t('git.createBranch')
      }
      className="sm:top-[18%] sm:translate-y-0"
    >
      {body}
    </Dialog>
  );
}

/** The title of the picker for `purpose`. */
function pickerTitle(purpose: PickPurpose, current?: string | null): string {
  const t = i18n.t.bind(i18n);
  if (purpose === 'merge') return t('git.ops.mergeTitle', { into: current ?? 'HEAD' });
  if (purpose === 'rebase') return t('git.ops.rebaseTitle', { branch: current ?? 'HEAD' });
  return t('git.switchBranch');
}
