// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Find in files: searches the tab's folder (streamed results, grouped by file) and replaces
 * matches. Replacing edits the files' documents (they stay unsaved until saved, so the change
 * can be reviewed and undone).
 */
import { Channel } from '@tauri-apps/api/core';
import {
  CaseSensitive,
  ChevronRight,
  Regex,
  Replace,
  ReplaceAll,
  WholeWord,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Spinner, Tooltip } from '@/components/ui/controls';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/cn';
import { commands, errorMessage, newId, type SearchEvent, type SearchMatch } from '@/lib/ipc';
import type { EditorTab, FileRef } from '@/stores/app';

import { EntryIcon } from '../files/fileIcons';
import { ensureDoc, modelOf } from './documents';
import { fileName } from './fileTypes';
import { openInEditor } from './open';
import { useEditor } from './store';

type Match = SearchMatch;

interface Options {
  regex: boolean;
  caseSensitive: boolean;
  wholeWord: boolean;
}

function Toggle({
  label,
  on,
  onClick,
  children,
}: {
  label: string;
  on: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip content={label}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={on}
        onClick={onClick}
        className={cn(
          'flex size-6 shrink-0 items-center justify-center rounded-md transition-colors [&>svg]:size-3.5',
          on
            ? 'bg-accent-soft text-accent-text'
            : 'text-subtle hover:bg-text/[0.08] hover:text-text',
        )}
      >
        {children}
      </button>
    </Tooltip>
  );
}

/** Builds the pattern a search option set stands for (for replacing in open models). */
function regexFor(query: string, o: Options): RegExp {
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let src = o.regex ? query : esc(query);
  if (o.wholeWord) src = `\\b(?:${src})\\b`;
  return new RegExp(src, o.caseSensitive ? 'g' : 'gi');
}

/** Find (and replace) in the files of the editor tab's folder. */
export function SearchPanel({ tab }: { tab: EditorTab }) {
  const focusNonce = useEditor((s) => s.workspaces[tab.id]?.sidebar);
  return <FolderSearch root={tab.root} editorTab={tab.id} focus={focusNonce === 'search'} />;
}

/**
 * Find (and replace) in the files under `root`. Files open in editor tab `editorTab` (or the
 * editor tab that shows their folder, else a new one). `focus` moves the keyboard into the
 * search field when it becomes true.
 */
export function FolderSearch({
  root,
  editorTab,
  focus,
}: {
  root: FileRef | null;
  editorTab?: string;
  focus: boolean;
}) {
  const { t } = useTranslation();
  const tabOpt = editorTab ? { tabId: editorTab } : {};
  const [query, setQuery] = useState('');
  const [replace, setReplace] = useState('');
  const [showReplace, setShowReplace] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [include, setInclude] = useState('');
  const [exclude, setExclude] = useState('');
  const [opts, setOpts] = useState<Options>({
    regex: false,
    caseSensitive: false,
    wholeWord: false,
  });
  const [matches, setMatches] = useState<Match[]>([]);
  const [status, setStatus] = useState<
    | { running: true }
    | { running: false; files: number; truncated: boolean; error: string | null }
    | null
  >(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const searchId = useRef<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focus) input.current?.focus();
  }, [focus]);

  // Search as the query changes (debounced).
  const searching = Boolean(root) && query.trim() !== '';
  useEffect(() => {
    if (!root || query.trim() === '') return;
    const id = newId();
    const timer = setTimeout(() => {
      if (searchId.current) void commands.fsSearchCancel(searchId.current);
      searchId.current = id;
      setMatches([]);
      setStatus({ running: true });
      const channel = new Channel<SearchEvent>();
      channel.onmessage = (ev) => {
        if (searchId.current !== id) return;
        if (ev.type === 'matches') setMatches((m) => [...m, ...ev.matches]);
        else
          setStatus({
            running: false,
            files: ev.files,
            truncated: ev.truncated,
            error: ev.error ?? null,
          });
      };
      commands
        .fsSearch(
          {
            source: root.source,
            root: root.path,
            pattern: query,
            regex: opts.regex,
            caseSensitive: opts.caseSensitive,
            wholeWord: opts.wholeWord,
            include,
            exclude,
            maxResults: null,
          },
          id,
          channel,
        )
        .catch((e: unknown) => {
          if (searchId.current === id)
            setStatus({ running: false, files: 0, truncated: false, error: errorMessage(e) });
        });
    }, 250);
    return () => {
      clearTimeout(timer);
    };
  }, [root, query, opts, include, exclude]);

  useEffect(
    () => () => {
      if (searchId.current) void commands.fsSearchCancel(searchId.current);
    },
    [],
  );

  const shown = useMemo(() => (searching ? matches : []), [searching, matches]);
  const byFile = useMemo(() => {
    const m = new Map<string, Match[]>();
    for (const x of shown) m.set(x.path, [...(m.get(x.path) ?? []), x]);
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [shown]);

  const replaceIn = async (paths: string[]) => {
    if (!root) return;
    let count = 0;
    let re: RegExp;
    try {
      re = regexFor(query, opts);
    } catch (e) {
      toast.error(errorMessage(e));
      return;
    }
    for (const path of paths) {
      const id = ensureDoc({ source: root.source, path }, 'text');
      // Wait for the document to load.
      for (let i = 0; i < 100 && useEditor.getState().docs[id]?.state === 'loading'; i++)
        await new Promise((r) => setTimeout(r, 50));
      const model = modelOf(id);
      if (!model || useEditor.getState().docs[id]?.readOnly) continue;
      const found = model.findMatches(re.source, false, true, opts.caseSensitive, null, true);
      if (found.length === 0) continue;
      model.pushEditOperations(
        [],
        found.map((f) => ({
          range: f.range,
          text:
            opts.regex && f.matches?.[0] !== undefined
              ? f.matches[0].replace(regexFor(query, opts), replace)
              : replace,
        })),
        () => null,
      );
      count += found.length;
      openInEditor({ source: root.source, path, ...tabOpt, background: true, preview: false });
    }
    toast.success(
      t('editor.replaced', { count, files: t('editor.fileCount', { count: paths.length }) }),
    );
    setMatches((m) => m.filter((x) => !paths.includes(x.path)));
  };

  if (!root) {
    return <p className="text-muted p-4 text-[13px]">{t('editor.searchNeedsFolder')}</p>;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-10 shrink-0 items-center px-3">
        <span className="text-subtle flex-1 text-[11px] font-extrabold tracking-[0.1em] uppercase">
          {t('editor.search')}
        </span>
        {searching && status?.running ? <Spinner className="size-3.5" /> : null}
      </div>
      <div className="flex flex-col gap-1.5 px-2 pb-2">
        <div className="flex items-start gap-1">
          <button
            type="button"
            aria-label={t('editor.toggleReplace')}
            aria-expanded={showReplace}
            onClick={() => setShowReplace(!showReplace)}
            className="text-subtle hover:text-text mt-1.5 flex size-6 shrink-0 items-center justify-center rounded-md"
          >
            <ChevronRight
              className={cn('size-3.5 transition-transform', showReplace && 'rotate-90')}
            />
          </button>
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <div className="relative">
              <Input
                ref={input}
                aria-label={t('editor.search')}
                placeholder={t('editor.search')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="h-8 pr-[84px] text-[13px]"
              />
              <div className="absolute top-1/2 right-1 flex -translate-y-1/2 gap-0.5">
                <Toggle
                  label={t('editor.matchCase')}
                  on={opts.caseSensitive}
                  onClick={() => setOpts((o) => ({ ...o, caseSensitive: !o.caseSensitive }))}
                >
                  <CaseSensitive />
                </Toggle>
                <Toggle
                  label={t('editor.wholeWord')}
                  on={opts.wholeWord}
                  onClick={() => setOpts((o) => ({ ...o, wholeWord: !o.wholeWord }))}
                >
                  <WholeWord />
                </Toggle>
                <Toggle
                  label={t('editor.useRegex')}
                  on={opts.regex}
                  onClick={() => setOpts((o) => ({ ...o, regex: !o.regex }))}
                >
                  <Regex />
                </Toggle>
              </div>
            </div>
            {showReplace ? (
              <div className="flex items-center gap-1">
                <Input
                  aria-label={t('editor.replace')}
                  placeholder={t('editor.replace')}
                  value={replace}
                  onChange={(e) => setReplace(e.target.value)}
                  className="h-8 min-w-0 flex-1 text-[13px]"
                />
                <Tooltip content={t('editor.replaceAll')}>
                  <button
                    type="button"
                    aria-label={t('editor.replaceAll')}
                    disabled={byFile.length === 0}
                    onClick={() => void replaceIn(byFile.map(([p]) => p))}
                    className="text-muted hover:bg-text/[0.08] hover:text-text flex size-8 shrink-0 items-center justify-center rounded-md disabled:opacity-40"
                  >
                    <ReplaceAll className="size-4" />
                  </button>
                </Tooltip>
              </div>
            ) : null}
          </div>
        </div>
        <button
          type="button"
          onClick={() => setShowFilters(!showFilters)}
          className="text-subtle hover:text-text self-end px-1 text-[11.5px] font-semibold"
        >
          {showFilters ? t('editor.hideFilters') : t('editor.showFilters')}
        </button>
        {showFilters ? (
          <div className="flex flex-col gap-1.5 pl-7">
            <Input
              aria-label={t('editor.include')}
              placeholder={t('editor.includePlaceholder')}
              value={include}
              onChange={(e) => setInclude(e.target.value)}
              className="h-8 text-[12.5px]"
            />
            <Input
              aria-label={t('editor.exclude')}
              placeholder={t('editor.excludePlaceholder')}
              value={exclude}
              onChange={(e) => setExclude(e.target.value)}
              className="h-8 text-[12.5px]"
            />
          </div>
        ) : null}
      </div>
      {searching && status && !status.running ? (
        <p
          className={cn('px-3 pb-1 text-[12px]', status.error ? 'text-danger' : 'text-subtle')}
          aria-live="polite"
        >
          {status.error ??
            t(status.truncated ? 'editor.resultsTruncated' : 'editor.results', {
              count: shown.length,
              files: t('editor.fileCount', { count: byFile.length }),
            })}
        </p>
      ) : null}
      <div
        role="tree"
        aria-label={t('editor.searchResults')}
        className="min-h-0 flex-1 overflow-y-auto px-1 pb-2"
      >
        {byFile.map(([path, list]) => {
          const open = !collapsed.has(path);
          const rel = path.startsWith(root.path)
            ? path.slice(root.path.length).replace(/^[\\/]+/, '')
            : path;
          return (
            <div key={path} role="treeitem" aria-expanded={open} aria-selected={false}>
              <div className="group hover:bg-text/[0.06] flex h-7 items-center gap-1.5 rounded-md pr-1 pl-1">
                <button
                  type="button"
                  onClick={() =>
                    setCollapsed((c) => {
                      const n = new Set(c);
                      if (n.has(path)) n.delete(path);
                      else n.add(path);
                      return n;
                    })
                  }
                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[13px]"
                >
                  <ChevronRight
                    className={cn(
                      'text-subtle size-3.5 shrink-0 transition-transform',
                      open && 'rotate-90',
                    )}
                  />
                  <EntryIcon name={path} kind="file" className="size-3.5" />
                  <span className="text-text shrink-0 truncate font-semibold">
                    {fileName(path)}
                  </span>
                  {rel !== fileName(path) ? (
                    <span className="text-subtle min-w-0 truncate text-[11.5px]">
                      {rel.slice(0, rel.length - fileName(path).length).replace(/[\\/]$/, '')}
                    </span>
                  ) : null}
                </button>
                <span className="bg-text/[0.08] text-muted rounded-full px-1.5 text-[11px] font-bold tabular-nums">
                  {list.length}
                </span>
                {showReplace ? (
                  <button
                    type="button"
                    aria-label={t('editor.replaceInFile', { name: fileName(path) })}
                    onClick={() => void replaceIn([path])}
                    className="text-subtle hover:text-text hidden size-6 items-center justify-center rounded-md group-hover:flex"
                  >
                    <Replace className="size-3.5" />
                  </button>
                ) : null}
                <button
                  type="button"
                  aria-label={t('editor.dismiss')}
                  onClick={() => setMatches((m) => m.filter((x) => x.path !== path))}
                  className="text-subtle hover:text-text hidden size-6 items-center justify-center rounded-md group-hover:flex"
                >
                  <X className="size-3.5" />
                </button>
              </div>
              {open
                ? list.map((m) => {
                    // previewStart and length count UTF-16 units; slice by them.
                    const before = m.preview.slice(0, m.previewStart);
                    const hit = m.preview.slice(m.previewStart, m.previewStart + m.length);
                    const after = m.preview.slice(m.previewStart + m.length);
                    return (
                      <button
                        key={`${String(m.line)}:${String(m.column)}`}
                        type="button"
                        onClick={() =>
                          openInEditor({
                            source: root.source,
                            path,
                            ...tabOpt,
                            line: m.line,
                            column: m.column,
                            preview: true,
                          })
                        }
                        className="hover:bg-text/[0.06] text-muted flex h-6 w-full items-center gap-2 rounded-md pr-2 pl-8 text-left font-mono text-[12px]"
                        title={`${rel}:${String(m.line)}`}
                      >
                        <span className="text-subtle w-8 shrink-0 text-right tabular-nums">
                          {m.line}
                        </span>
                        <span className="min-w-0 truncate whitespace-pre">
                          {before.trimStart()}
                          <mark className="bg-warning-soft text-text rounded-sm">{hit}</mark>
                          {after}
                        </span>
                      </button>
                    );
                  })
                : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
