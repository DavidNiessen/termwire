// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * "File history": the commits that changed the active file (following renames), newest first,
 * in the quick-open dialog. Picking one compares that version with the file as it is now.
 */
import { useQuery } from '@tanstack/react-query';
import { Command } from 'cmdk';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { commands, errorMessage } from '@/lib/ipc';

import { activeGroup, sourceKey, useEditor } from '../store';
import { openRevision } from './actions';
import { relativeTime, shortHash } from './format';
import { normPath, repoFor, useGit } from './status';

/** Most commits listed. */
const LIMIT = 200;

const itemCls =
  'flex h-12 items-center gap-3 rounded-lg px-3 text-[13px] data-[selected=true]:bg-surface-3';

export function HistoryMode({ tabId, close }: { tabId: string; close: () => void }) {
  const { t, i18n } = useTranslation();
  const w = useEditor((s) => s.workspaces[tabId]);
  const docId = w ? activeGroup(w).active : null;
  const ref = useEditor((s) => (docId ? (s.docs[docId]?.ref ?? null) : null));
  const repo = useGit((s) => (ref ? repoFor(ref.source, ref.path, s.repos) : null));
  const root = repo ? normPath(repo.status.root) : '';
  const rel = ref && repo ? normPath(ref.path).slice(root.length + 1) : '';
  const log = useQuery({
    queryKey: [
      'gitLogFile',
      ref ? sourceKey(ref.source) : '',
      root,
      rel,
      repo?.status.commit ?? '',
    ],
    queryFn: () =>
      ref && repo ? commands.gitLogFile(ref.source, repo.status.root, rel, LIMIT) : [],
    enabled: Boolean(ref && repo && rel),
    staleTime: 10_000,
    retry: false,
  });
  const [now] = useState(Date.now);
  const empty = !ref
    ? t('git.historyNoFile')
    : !repo
      ? t('git.historyNoRepo')
      : log.isLoading
        ? t('common.loading')
        : log.error
          ? errorMessage(log.error)
          : t('git.historyEmpty');
  return (
    <Command label={t('git.fileHistory')} className="-mx-2" loop>
      <Command.Input
        autoFocus
        placeholder={t('git.historyPlaceholder', { name: rel.split('/').pop() ?? '' })}
        className="bg-surface-3 text-text placeholder:text-subtle mx-2 mb-2 h-10 w-[calc(100%-1rem)] rounded-xl px-3 text-sm outline-none"
      />
      <Command.List className="max-h-[50vh] overflow-y-auto px-2">
        <Command.Empty className="text-subtle py-6 text-center text-[13px]">{empty}</Command.Empty>
        {ref && repo
          ? (log.data ?? []).map((c) => (
              <Command.Item
                key={c.commit}
                value={`${c.subject} ${c.author} ${c.commit}`}
                onSelect={() => {
                  close();
                  void openRevision(tabId, repo, ref, c);
                }}
                data-git-commit={shortHash(c.commit)}
                className={itemCls}
              >
                <span className="text-accent-text shrink-0 font-mono text-[12px] font-bold">
                  {shortHash(c.commit)}
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-text truncate">{c.subject}</span>
                  <span className="text-subtle truncate text-[11.5px]">
                    {c.author} · {relativeTime(c.time, now, i18n.language)}
                    {c.path !== rel ? ` · ${c.path}` : ''}
                  </span>
                </span>
              </Command.Item>
            ))
          : null}
      </Command.List>
    </Command>
  );
}
