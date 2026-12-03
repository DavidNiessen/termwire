// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Switching branches from the Changes view: a picker of the repository's local and remote
 * branches (most recently committed to first, filtered as you type), and new branches from
 * `HEAD` or another branch. A remote branch is checked out as a local branch tracking it.
 *
 * Switching never forces: when git refuses because local changes would be overwritten, the
 * user can stash them (untracked files too) and switch, or cancel. The stash stays until they
 * restore it (`git stash pop`). Afterwards the status is read again and open files that changed
 * on disk reload (or are marked, when they have unsaved edits).
 */
import { useQuery } from '@tanstack/react-query';
import { Command } from 'cmdk';
import { ArrowLeft, Check, Cloud, GitBranch, GitBranchPlus, Plus } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { askChoice } from '@/components/ask';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog } from '@/components/ui/overlay';
import { commands, errorMessage, isCmdError, type GitBranch as Branch } from '@/lib/ipc';
import i18n from '@/lib/i18n';

import { autoSaveDocs, checkOnDisk } from '../documents';
import { fuzzyFilter } from '../fuzzy';
import { Highlight } from '../QuickOpen';
import { branchNameProblem, overwrittenFiles, switchTargetOf, type SwitchTarget } from './branches';
import { relativeTime } from './format';
import { docsOf, setBusy, useGitBusy } from './ops';
import { refreshGit, type Repo } from './status';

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
      stash = await commands.gitStashPush(source, root, t('git.stashMessage', { branch }));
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
    await refreshGit(source, root, { force: true });
    setBusy(repo.key, false);
    // Open files show what is on disk now.
    await checkOnDisk(docsOf(repo, ['']));
  }
}

const itemCls =
  'flex h-10 items-center gap-2.5 rounded-lg px-3 text-[13px] data-[selected=true]:bg-surface-3 [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted';
const inputCls =
  'bg-surface-3 text-text placeholder:text-subtle mx-2 mb-2 h-10 w-[calc(100%-1rem)] rounded-xl px-3 text-sm outline-none';
const groupCls =
  '[&_[cmdk-group-heading]]:text-subtle [&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-extrabold [&_[cmdk-group-heading]]:tracking-[0.08em] [&_[cmdk-group-heading]]:uppercase';

/** Most branches of each group listed. */
const LIMIT = 300;

type Mode =
  { kind: 'pick' } | { kind: 'base' } | { kind: 'name'; start: Branch | null; initial: string };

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
}: {
  b: Branch;
  positions: number[];
  now: number;
  onSelect: () => void;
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
        <span className="text-accent-text shrink-0 text-[11px] font-bold">
          {t('git.currentBranch')}
        </span>
      ) : null}
      <span className="text-subtle min-w-0 flex-1 truncate text-right text-[11.5px]">
        {detail.join(' · ')}
      </span>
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

/** The branch picker of repository `repo`. */
export function BranchPicker({ repo, onClose }: { repo: Repo; onClose: () => void }) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<Mode>({ kind: 'pick' });
  const [query, setQuery] = useState('');
  const [now] = useState(Date.now);
  const list = useQuery({
    queryKey: ['gitBranches', repo.key, repo.status.branch ?? '', repo.status.commit ?? ''],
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

  let body: ReactNode;
  if (mode.kind === 'name') {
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
    const exact = all.some((b) => b.name === query.trim());
    const groups: [string, Branch[]][] = [
      [t('git.localBranches'), local],
      [t('git.remoteBranches'), remote],
    ];
    body = (
      <Command
        label={base ? t('git.createBranchFrom') : t('git.switchBranch')}
        className="-mx-2"
        loop
        shouldFilter={false}
      >
        <Command.Input
          autoFocus
          value={query}
          onValueChange={setQuery}
          placeholder={base ? t('git.basePlaceholder') : t('git.branchPlaceholder')}
          className={inputCls}
        />
        <Command.List className="max-h-[50vh] overflow-y-auto px-2">
          {!base ? (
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
                      else go(switchTargetOf(b, all));
                    }}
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
          ? t('git.switchBranch')
          : mode.kind === 'base'
            ? t('git.createBranchFrom')
            : t('git.createBranch')
      }
      className="sm:top-[18%] sm:translate-y-0"
    >
      {body}
    </Dialog>
  );
}
