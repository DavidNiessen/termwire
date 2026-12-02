// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The Changes view (source control) of the editor's sidebar: the changed files of the
 * repository the tab's folder is in, staged and not staged. A click compares a file with its
 * staged version (or the staged version with the last commit).
 */
import { ChevronRight, FileText, GitBranch, RefreshCw } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Spinner, Tooltip } from '@/components/ui/controls';
import { cn } from '@/lib/cn';
import type { GitFile } from '@/lib/ipc';
import type { EditorTab } from '@/stores/app';

import { EntryIcon } from '../../files/fileIcons';
import { activeGroup, useEditor } from '../store';
import { openChange, openChangedFile } from './actions';
import { GitLetter } from './GitLetter';
import { refreshGit, repoFor, repoOfFolder, useGit, type Repo } from './status';

/** The folder whose repository the view shows: the tab's folder, else the active file's. */
function useTarget(tab: EditorTab) {
  const ref = useEditor((s) => {
    const w = s.workspaces[tab.id];
    const id = w ? activeGroup(w).active : null;
    return id ? s.docs[id]?.ref : null;
  });
  if (tab.root) return { source: tab.root.source, dir: tab.root.path };
  if (!ref) return null;
  const dir = ref.path.replace(/[\\/][^\\/]*$/, '') || '/';
  return { source: ref.source, dir };
}

function ChangeRow({
  tab,
  repo,
  file,
  staged,
}: {
  tab: EditorTab;
  repo: Repo;
  file: GitFile;
  staged: boolean;
}) {
  const { t } = useTranslation();
  const change = staged ? file.staged : file.unstaged;
  if (!change) return null;
  const path = file.path.replace(/\/$/, '');
  const name = path.split('/').pop() ?? path;
  const dir = path.slice(0, path.length - name.length).replace(/\/$/, '');
  const folder = file.path.endsWith('/');
  return (
    <div
      role="treeitem"
      aria-selected={false}
      data-git-file={file.path}
      className="group hover:bg-text/[0.06] flex h-7 items-center rounded-md pr-1"
    >
      <button
        type="button"
        onClick={() => void openChange(tab.id, repo, file, staged)}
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
        <Tooltip content={t('editor.open')}>
          <button
            type="button"
            aria-label={t('editor.open')}
            onClick={() => openChangedFile(tab.id, repo, file)}
            className="text-subtle hover:text-text hidden size-6 shrink-0 items-center justify-center rounded-md group-hover:flex"
          >
            <FileText className="size-3.5" />
          </button>
        </Tooltip>
      ) : null}
      <GitLetter change={change} className="w-4 shrink-0 text-center" />
    </div>
  );
}

function Group({ label, count, children }: { label: string; count: number; children: ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <div role="treeitem" aria-expanded={open} aria-selected={false} aria-label={label}>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="hover:bg-text/[0.06] flex h-7 w-full items-center gap-1.5 rounded-md px-1 text-left text-[13px]"
      >
        <ChevronRight
          className={cn('text-subtle size-3.5 shrink-0 transition-transform', open && 'rotate-90')}
        />
        <span className="text-text min-w-0 flex-1 truncate font-semibold">{label}</span>
        <span className="bg-text/[0.08] text-muted rounded-full px-1.5 text-[11px] font-bold tabular-nums">
          {count}
        </span>
      </button>
      {open ? <div role="group">{children}</div> : null}
    </div>
  );
}

export function GitPanel({ tab }: { tab: EditorTab }) {
  const { t } = useTranslation();
  const target = useTarget(tab);
  const [busy, setBusy] = useState(false);
  const found = useGit((s) => {
    if (!target) return null;
    const r = repoOfFolder(target.source, target.dir, s);
    return r !== undefined ? r : (repoFor(target.source, target.dir, s.repos) ?? undefined);
  });
  const sourceType = target?.source.type;
  const dir = target?.dir;
  const hostId = target?.source.type === 'remote' ? target.source.hostId : null;
  const sessionId = target?.source.type === 'session' ? target.source.sessionId : null;

  const refresh = () => {
    if (!target) return;
    setBusy(true);
    void refreshGit(target.source, found?.status.root ?? target.dir, { force: true }).finally(() =>
      setBusy(false),
    );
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
      {target ? (
        <Tooltip content={t('sftp.refresh')}>
          <button
            type="button"
            aria-label={t('sftp.refresh')}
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
  const unstaged = found ? found.status.files.filter((f) => f.unstaged) : [];
  const s = found?.status;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {header}
      {found === undefined ? (
        <p className="text-subtle px-3 py-2 text-[12.5px]">{t('common.loading')}</p>
      ) : found === null ? (
        <p className="text-muted px-4 pb-4 text-[13px]">{t('git.notRepo')}</p>
      ) : (
        <>
          {s ? (
            <div
              className="text-muted flex h-6 shrink-0 items-center gap-1.5 px-3 text-[12px] font-semibold"
              title={s.root}
            >
              <GitBranch className="size-3.5 shrink-0" />
              <span className="min-w-0 truncate">
                {s.branch ?? t('git.detached', { commit: s.commit ?? '' })}
              </span>
              {s.ahead || s.behind ? (
                <span className="text-subtle tabular-nums">
                  {s.behind ? `↓${String(s.behind)} ` : ''}
                  {s.ahead ? `↑${String(s.ahead)}` : ''}
                </span>
              ) : null}
            </div>
          ) : null}
          <div
            role="tree"
            aria-label={t('git.changes')}
            className="min-h-0 flex-1 overflow-y-auto px-1 pb-2"
          >
            {staged.length === 0 && unstaged.length === 0 ? (
              <p className="text-subtle px-3 py-2 text-[12.5px]">{t('git.noChanges')}</p>
            ) : null}
            {staged.length > 0 ? (
              <Group label={t('git.staged')} count={staged.length}>
                {staged.map((f) => (
                  <ChangeRow key={f.path} tab={tab} repo={found} file={f} staged />
                ))}
              </Group>
            ) : null}
            {unstaged.length > 0 ? (
              <Group label={t('git.unstaged')} count={unstaged.length}>
                {unstaged.map((f) => (
                  <ChangeRow key={f.path} tab={tab} repo={found} file={f} staged={false} />
                ))}
              </Group>
            ) : null}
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
