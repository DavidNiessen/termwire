// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * "Go to file" (fuzzy search over the files of the tab's folder, recent and open files first,
 * `name:line` jumps to a line), the language picker, the task picker and a file's history, in
 * the command palette's style.
 */
import { useQuery } from '@tanstack/react-query';
import { Command } from 'cmdk';
import { useDeferredValue, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';

import { Dialog } from '@/components/ui/overlay';
import { commands } from '@/lib/ipc';
import { useApp, type FileRef } from '@/stores/app';

import { EntryIcon } from '../files/fileIcons';
import { joinPath } from '../sftp/paths';
import { modelOf } from './documents';
import { focusEditor } from './EditorPane';
import { fileName } from './fileTypes';
import { fuzzyFilter, parseLineSuffix } from './fuzzy';
import { HistoryMode } from './git/FileHistory';
import { languageName } from './languageNames';
import { monacoIfLoaded } from './monaco/loader';
import { openInEditor, parentPath } from './open';
import { docKey, sameSource, sourceKey, updateDoc, useEditor } from './store';
import { detectTasks, lastTask, runTask, type Task } from './tasks';

const itemCls =
  'flex h-8 items-center gap-2.5 rounded-[var(--radius-tab)] px-2.5 text-[13px] data-[selected=true]:bg-text/[0.08] pointer-coarse:h-10';

/** The search field of these pickers (as the shared field, a little taller). */
const inputCls =
  'border-border-input bg-surface-2 text-text placeholder:text-subtle focus:border-accent focus:ring-accent-soft mx-2 mb-2 h-9 w-[calc(100%-1rem)] rounded-[var(--radius-control)] border px-2.5 text-[13px] outline-none focus:ring-2 pointer-coarse:h-11 pointer-coarse:text-[15px]';

/** `text` with the characters at `positions` (less `offset`) marked, as fuzzy matches show. */
export function Highlight({
  text,
  positions,
  offset = 0,
}: {
  text: string;
  positions: number[];
  offset?: number;
}) {
  const set = new Set(positions.map((p) => p - offset));
  const parts: ReactNode[] = [];
  let run = '';
  let on = false;
  const flush = (key: number) => {
    if (!run) return;
    parts.push(
      on ? (
        <mark key={key} className="text-accent-text bg-transparent font-bold">
          {run}
        </mark>
      ) : (
        <span key={key}>{run}</span>
      ),
    );
    run = '';
  };
  for (let i = 0; i < text.length; i++) {
    const hit = set.has(i);
    if (hit !== on) {
      flush(i);
      on = hit;
    }
    run += text[i] ?? '';
  }
  flush(text.length);
  return <>{parts}</>;
}

/**
 * A file "Go to file" offers: a file opened or open (`ref`), or one found in the folder
 * (`ref` null: `label` is its path in the folder, see `candidateRef`).
 */
export interface Candidate {
  ref: FileRef | null;
  label: string;
  recent: boolean;
}

/** The file of candidate `c` in folder `root` (built only for the candidates shown). */
export function candidateRef(c: Candidate, root: FileRef | null): FileRef {
  return (
    c.ref ?? {
      source: root?.source ?? { type: 'local' },
      path: joinPath(root?.path ?? '', c.label),
    }
  );
}

/**
 * The files "Go to file" offers, each once: the open files, the recent ones, then those found
 * in folder `root` (`files`, relative to it).
 */
export function quickOpenCandidates(
  root: FileRef | null,
  open: readonly (FileRef | null)[],
  recent: readonly FileRef[],
  files: readonly string[] | null,
): Candidate[] {
  const seen = new Set<string>();
  // The open and recent files in the folder, by their path in it.
  const inRoot = new Set<string>();
  const items: Candidate[] = [];
  const add = (ref: FileRef) => {
    const k = docKey(ref);
    if (seen.has(k)) return;
    seen.add(k);
    let label = ref.path;
    if (root && sameSource(root.source, ref.source) && ref.path.startsWith(root.path)) {
      label = ref.path.slice(root.path.length).replace(/^[\\/]+/, '');
      if (joinPath(root.path, label) === ref.path) inRoot.add(label);
    }
    items.push({ ref, label, recent: true });
  };
  for (const ref of open) if (ref) add(ref);
  for (const ref of recent) add(ref);
  if (root && files)
    for (const f of files) {
      if (inRoot.has(f)) continue;
      inRoot.add(f);
      items.push({ ref: null, label: f, recent: false });
    }
  return items;
}

function FilesMode({ tabId, close }: { tabId: string; close: () => void }) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  // The list follows the field when it can: typing is not held up by filtering many files.
  const deferredQuery = useDeferredValue(query);
  const tab = useApp((s) => s.tabs.find((x) => x.id === tabId));
  const paneRoot = useEditor((s) => s.panes[tabId]?.root ?? null);
  const root = paneRoot ?? (tab?.kind === 'editor' ? tab.root : null);
  const recent = useEditor((s) => s.recent);
  const open = useEditor(useShallow((s) => Object.values(s.docs).map((d) => d.ref)));
  const found = useQuery({
    queryKey: ['fsFind', root ? sourceKey(root.source) : 'none', root?.path ?? ''],
    queryFn: () => (root ? commands.fsFind(root.source, root.path) : Promise.resolve(null)),
    enabled: Boolean(root),
    staleTime: 30_000,
    retry: false,
  });
  const { line, column } = parseLineSuffix(query);
  const q = parseLineSuffix(deferredQuery).path;

  const files = found.data?.files ?? null;
  const items = useMemo(
    () => quickOpenCandidates(root, open, recent, files),
    [root, open, recent, files],
  );
  const results = useMemo(() => {
    const shown = q
      ? fuzzyFilter(q, items, (i) => i.label, 80).map((r) => ({
          item: r.item,
          positions: r.match.positions,
        }))
      : items.slice(0, 60).map((item) => ({ item, positions: [] as number[] }));
    return shown.map((r) => ({ ...r, ref: candidateRef(r.item, root) }));
  }, [items, q, root]);
  // The highlighted result: the first one for each query (the list may come a moment after the
  // field changed, or fill in as the folder is searched), else the one moved to.
  const [picked, setPicked] = useState<{ q: string; value: string } | null>(null);
  const first = results[0] ? docKey(results[0].ref) : '';
  const selected =
    picked?.q === q && results.some((r) => docKey(r.ref) === picked.value) ? picked.value : first;

  return (
    <Command
      label={t('editor.quickOpen')}
      className="-mx-2"
      loop
      shouldFilter={false}
      value={selected}
      onValueChange={(value) => setPicked({ q, value })}
    >
      <Command.Input
        autoFocus
        value={query}
        onValueChange={setQuery}
        placeholder={t('editor.quickOpenPlaceholder')}
        className={inputCls}
      />
      <Command.List className="max-h-[50vh] overflow-y-auto px-2">
        <Command.Empty className="text-subtle py-6 text-center text-[13px]">
          {found.isLoading ? t('common.loading') : t('editor.noFilesFound')}
        </Command.Empty>
        {results.map(({ item, positions, ref }) => {
          const name = fileName(item.label);
          const dirLen = item.label.length - name.length;
          return (
            <Command.Item
              key={docKey(ref)}
              value={docKey(ref)}
              onSelect={() => {
                close();
                openInEditor({
                  ...ref,
                  tabId,
                  ...(line ? { line } : {}),
                  ...(column ? { column } : {}),
                });
              }}
              className={itemCls}
            >
              <EntryIcon name={name} kind="file" />
              <span className="text-text shrink-0 font-semibold">
                <Highlight text={name} positions={positions} offset={dirLen} />
              </span>
              <span className="text-subtle min-w-0 flex-1 truncate text-xs">
                <Highlight text={item.label.slice(0, dirLen)} positions={positions} />
              </span>
              {item.recent ? (
                <span className="text-subtle shrink-0 text-[11px]">{t('editor.recentShort')}</span>
              ) : null}
            </Command.Item>
          );
        })}
        {found.data?.truncated ? (
          <p className="text-subtle px-3 py-2 text-[12px]">{t('editor.findTruncated')}</p>
        ) : null}
      </Command.List>
    </Command>
  );
}

function LanguagesMode({ tabId, close }: { tabId: string; close: () => void }) {
  const { t } = useTranslation();
  const docId = useEditor((s) => s.panes[tabId]?.active ?? null);
  const current = useEditor((s) => (docId ? s.docs[docId]?.language : undefined));
  const languages = useMemo(
    () =>
      (monacoIfLoaded()?.languages.getLanguages() ?? [])
        .map((l) => ({
          id: l.id,
          name: languageName(l.id),
          ext: l.extensions?.slice(0, 3).join(' ') ?? '',
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [],
  );
  return (
    <Command label={t('editor.changeLanguage')} className="-mx-2" loop>
      <Command.Input autoFocus placeholder={t('editor.languagePlaceholder')} className={inputCls} />
      <Command.List className="max-h-[50vh] overflow-y-auto px-2">
        <Command.Empty className="text-subtle py-6 text-center text-[13px]">
          {t('palette.empty')}
        </Command.Empty>
        {languages.map((l) => (
          <Command.Item
            key={l.id}
            value={`${l.name} ${l.id} ${l.ext}`}
            onSelect={() => {
              close();
              const model = docId ? modelOf(docId) : null;
              const monaco = monacoIfLoaded();
              if (!docId || !model || !monaco) return;
              monaco.editor.setModelLanguage(model, l.id);
              updateDoc(docId, { language: l.id });
              focusEditor(tabId);
            }}
            className={itemCls}
          >
            <span className="text-text flex-1">{l.name}</span>
            {l.id === current ? (
              <span className="text-accent-text text-[11px] font-medium">
                {t('editor.current')}
              </span>
            ) : null}
            <span className="text-subtle text-xs">{l.ext}</span>
          </Command.Item>
        ))}
      </Command.List>
    </Command>
  );
}

/** The folder whose tasks are offered: the pane's folder, else the shown file's folder. */
function taskFolder(tabId: string): FileRef | null {
  const tab = useApp.getState().tabs.find((x) => x.id === tabId);
  if (tab?.kind !== 'editor') return null;
  const pane = useEditor.getState().panes[tabId];
  const root = pane?.root ?? tab.root;
  if (root) return root;
  const docId = pane?.active ?? null;
  const ref = docId ? useEditor.getState().docs[docId]?.ref : null;
  return ref ? { source: ref.source, path: parentPath(ref.path) } : null;
}

function TasksMode({ tabId, close }: { tabId: string; close: () => void }) {
  const { t } = useTranslation();
  const [dir] = useState(() => taskFolder(tabId));
  const found = useQuery({
    queryKey: ['tasks', dir ? sourceKey(dir.source) : 'none', dir?.path ?? ''],
    queryFn: () => (dir ? detectTasks(dir) : Promise.resolve([])),
    enabled: Boolean(dir),
    staleTime: 10_000,
    retry: false,
  });
  const last = dir ? lastTask(tabId, dir.path) : null;
  const tasks: Task[] = found.data ?? [];
  const listed = last ? [last, ...tasks.filter((x) => x.command !== last.command)] : tasks;
  const run = (task: Task) => {
    close();
    if (dir) runTask(tabId, dir, task);
  };
  let empty: string = t('editor.noTasks');
  if (!dir) empty = t('editor.tasksNoFolder');
  else if (found.isLoading) empty = t('common.loading');
  else if (found.isError) empty = t('editor.tasksFailed');
  return (
    <Command label={t('editor.runTask')} className="-mx-2" loop>
      <Command.Input autoFocus placeholder={t('editor.taskPlaceholder')} className={inputCls} />
      <Command.List className="max-h-[50vh] overflow-y-auto px-2">
        <Command.Empty className="text-subtle py-6 text-center text-[13px]">{empty}</Command.Empty>
        {listed.map((task, i) => (
          <Command.Item
            key={`${task.source}\n${task.command}`}
            value={`${task.name} ${task.source} ${task.command} ${String(i)}`}
            onSelect={() => run(task)}
            className={itemCls}
          >
            <span className="text-text min-w-0 shrink-0 truncate font-semibold">{task.name}</span>
            <span className="text-subtle min-w-0 flex-1 truncate font-mono text-xs">
              {task.detail ?? task.command}
            </span>
            {task === last ? (
              <span className="text-accent-text shrink-0 text-[11px] font-medium">
                {t('editor.lastTask')}
              </span>
            ) : null}
            <span className="text-subtle shrink-0 text-xs">{task.source}</span>
          </Command.Item>
        ))}
      </Command.List>
    </Command>
  );
}

/** The quick-open dialog of the editor pane it was opened for. */
export function QuickOpen() {
  const { t } = useTranslation();
  const open = useEditor((s) => s.quickOpen);
  const close = () => useEditor.setState({ quickOpen: null });
  if (!open) return null;
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) {
          close();
          focusEditor(open.tabId);
        }
      }}
      title={
        open.mode === 'languages'
          ? t('editor.changeLanguage')
          : open.mode === 'tasks'
            ? t('editor.runTask')
            : open.mode === 'history'
              ? t('git.fileHistory')
              : t('editor.quickOpen')
      }
      className="sm:top-[18%] sm:translate-y-0"
    >
      {open.mode === 'languages' ? (
        <LanguagesMode tabId={open.tabId} close={close} />
      ) : open.mode === 'tasks' ? (
        <TasksMode tabId={open.tabId} close={close} />
      ) : open.mode === 'history' ? (
        <HistoryMode tabId={open.tabId} close={close} />
      ) : (
        <FilesMode tabId={open.tabId} close={close} />
      )}
    </Dialog>
  );
}
