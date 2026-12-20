// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Find in files (shown by the search field of the project explorer's files view): searches a
 * folder (streamed results, grouped by file) and replaces matches. Replacing edits the files'
 * documents (they stay unsaved until saved, so the change can be reviewed and undone).
 */
import { Channel } from '@tauri-apps/api/core';
import { ChevronRight, Replace, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Tooltip } from '@/components/ui/controls';
import { cn } from '@/lib/cn';
import i18n from '@/lib/i18n';
import { commands, errorMessage, newId, type SearchEvent, type SearchMatch } from '@/lib/ipc';
import type { FileRef } from '@/stores/app';

import { EntryIcon } from '../files/fileIcons';
import { collect, ensureDoc, modelOf, whenLoaded } from './documents';
import { fileName } from './fileTypes';
import { openInEditor } from './open';
import { replacementEdits } from './replaceText';
import { useEditor } from './store';

export interface SearchOptions {
  regex: boolean;
  caseSensitive: boolean;
  wholeWord: boolean;
  /** Globs of the files to search (comma separated), and of those to skip. */
  include: string;
  exclude: string;
}

export const DEFAULT_SEARCH_OPTIONS: SearchOptions = {
  regex: false,
  caseSensitive: false,
  wholeWord: false,
  include: '',
  exclude: '',
};

/** Where a search is: running, or done (files searched, whether results were capped). */
export type SearchStatus =
  | { running: true }
  | { running: false; files: number; truncated: boolean; error: string | null }
  | null;

/** A small on/off button (match case, regular expression…). */
export function SearchToggle({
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
          'flex size-6 shrink-0 items-center justify-center rounded-md transition-colors pointer-coarse:size-10 [&>svg]:size-3.5',
          on
            ? 'bg-text/[0.08] text-accent-text'
            : 'text-subtle hover:bg-text/[0.08] hover:text-text',
        )}
      >
        {children}
      </button>
    </Tooltip>
  );
}

/** Builds the pattern a search option set stands for (for replacing in open models). */
function regexFor(query: string, o: SearchOptions): RegExp {
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let src = o.regex ? query : esc(query);
  if (o.wholeWord) src = `\\b(?:${src})\\b`;
  return new RegExp(src, o.caseSensitive ? 'g' : 'gi');
}

/**
 * Searches the contents of the files under `root` for `query` as it changes (debounced),
 * streaming the matches in. Matches are grouped by file, sorted by path. The matches shown stay
 * until those of the next search come (or it ends with none): the list does not empty and fill
 * again with each key typed, and a match the keyboard is on stays where it is.
 */
export function useContentSearch(
  root: FileRef | null,
  query: string,
  opts: SearchOptions,
): {
  byFile: [string, SearchMatch[]][];
  count: number;
  status: SearchStatus;
  /**
   * Drops the matches of `paths` (dismissed, or replaced), also those a search still running
   * finds, until the query or the options change.
   */
  drop: (paths: string[]) => void;
} {
  const [matches, setMatches] = useState<SearchMatch[]>([]);
  const [status, setStatus] = useState<SearchStatus>(null);
  const searchId = useRef<string | null>(null);
  /** The current search has sent nothing yet: the matches shown are the last search's. */
  const fresh = useRef(false);
  /** Files whose matches were dropped, for this query and these options. */
  const dropped = useRef(new Set<string>());
  const searching = Boolean(root) && query.trim() !== '';
  const { regex, caseSensitive, wholeWord, include, exclude } = opts;

  useEffect(() => {
    dropped.current = new Set();
    if (!root || query.trim() === '') return;
    const id = newId();
    const timer = setTimeout(() => {
      if (searchId.current) void commands.fsSearchCancel(searchId.current);
      searchId.current = id;
      fresh.current = true;
      setStatus({ running: true });
      /** Its first matches replace the last search's; the next ones are added. */
      const take = (all: SearchMatch[]) => {
        const first = fresh.current;
        fresh.current = false;
        const found = all.filter((x) => !dropped.current.has(x.path));
        setMatches((m) => (first ? found : [...m, ...found]));
      };
      const channel = new Channel<SearchEvent>();
      channel.onmessage = (ev) => {
        if (searchId.current !== id) return;
        if (ev.type === 'matches') take(ev.matches);
        else {
          if (fresh.current) take([]);
          setStatus({
            running: false,
            files: ev.files,
            truncated: ev.truncated,
            error: ev.error ?? null,
          });
        }
      };
      commands
        .fsSearch(
          {
            source: root.source,
            root: root.path,
            pattern: query,
            regex,
            caseSensitive,
            wholeWord,
            include,
            exclude,
            maxResults: null,
          },
          id,
          channel,
        )
        .catch((e: unknown) => {
          if (searchId.current !== id) return;
          if (fresh.current) take([]);
          setStatus({ running: false, files: 0, truncated: false, error: errorMessage(e) });
        });
    }, 250);
    return () => {
      clearTimeout(timer);
    };
  }, [root, query, regex, caseSensitive, wholeWord, include, exclude]);

  useEffect(
    () => () => {
      if (searchId.current) void commands.fsSearchCancel(searchId.current);
    },
    [],
  );

  const shown = useMemo(() => (searching ? matches : []), [searching, matches]);
  const byFile = useMemo(() => {
    const m = new Map<string, SearchMatch[]>();
    for (const x of shown) m.set(x.path, [...(m.get(x.path) ?? []), x]);
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [shown]);
  return {
    byFile,
    count: shown.length,
    status: searching ? status : null,
    drop: (paths) => {
      for (const p of paths) dropped.current.add(p);
      setMatches((m) => m.filter((x) => !dropped.current.has(x.path)));
    },
  };
}

/**
 * Replaces the matches of `query` in the files `paths` under `root` with `replacement`, in
 * their documents (opened in the background beside pane `near`, unsaved for review). Returns
 * the files that have no match left: those it replaced in, and those that had none anymore.
 * Files it could not change (read-only, unreadable) are named in a warning, and not returned.
 */
export async function replaceInFiles(
  root: FileRef,
  paths: string[],
  query: string,
  replacement: string,
  opts: SearchOptions,
  near?: string,
): Promise<string[]> {
  let re: RegExp;
  try {
    re = regexFor(query, opts);
  } catch (e) {
    toast.error(errorMessage(e));
    return [];
  }
  // Every file's document is read at once; then each is changed (in the order of `paths`).
  const open = new Set(Object.keys(useEditor.getState().docs));
  const docs = paths.map((path) => ({
    path,
    id: ensureDoc({ source: root.source, path }, 'text'),
  }));
  await Promise.all(docs.map(({ id }) => whenLoaded(id)));
  let count = 0;
  let files = 0;
  const done: string[] = [];
  const failed: string[] = [];
  /** Documents read for this alone that it did not change: they are let go again. */
  const unused: string[] = [];
  for (const { path, id } of docs) {
    const model = modelOf(id);
    if (!model || useEditor.getState().docs[id]?.readOnly) {
      failed.push(path);
      if (!open.has(id)) unused.push(id);
      continue;
    }
    done.push(path);
    const edits = replacementEdits(model.getLinesContent(), re, replacement, opts.regex);
    if (edits.length === 0) {
      if (!open.has(id)) unused.push(id);
      continue;
    }
    model.pushEditOperations([], edits, () => null);
    count += edits.length;
    files += 1;
    openInEditor({
      source: root.source,
      path,
      ...(near ? { near } : {}),
      background: true,
      preview: false,
    });
  }
  collect(unused);
  if (count > 0) {
    toast.success(
      i18n.t('editor.replaced', { count, files: i18n.t('editor.fileCount', { count: files }) }),
    );
  }
  if (failed.length > 0) {
    toast.warning(
      i18n.t('editor.notReplaced', {
        count: failed.length,
        names: failed.map((path) => fileName(path)).join(', '),
      }),
    );
  }
  return done;
}

/**
 * The matches of a content search under `root`, grouped by file (collapsible). A match opens
 * its file at the line, beside (or in) pane `near`. Rows the keyboard moves through carry
 * `data-result`.
 */
export function ContentMatches({
  root,
  byFile,
  near,
  onReplaceFile,
  onDismiss,
}: {
  root: FileRef;
  byFile: [string, SearchMatch[]][];
  near?: string | undefined;
  /** With replace on: replaces the matches of one file. */
  onReplaceFile?: ((path: string) => void) | undefined;
  onDismiss: (path: string) => void;
}) {
  const { t } = useTranslation();
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const tabOpt = near ? { near } : {};
  return (
    <div role="tree" aria-label={t('editor.searchResults')}>
      {byFile.map(([path, list]) => {
        const open = !collapsed.has(path);
        const rel = path.startsWith(root.path)
          ? path.slice(root.path.length).replace(/^[\\/]+/, '')
          : path;
        return (
          <div key={path} role="treeitem" aria-expanded={open} aria-selected={false}>
            <div className="group hover:bg-text/[0.05] flex h-7 items-center gap-1.5 rounded-md pr-1 pl-1 pointer-coarse:h-11">
              <button
                type="button"
                data-result
                onClick={() =>
                  setCollapsed((c) => {
                    const n = new Set(c);
                    if (n.has(path)) n.delete(path);
                    else n.add(path);
                    return n;
                  })
                }
                className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                <ChevronRight
                  className={cn(
                    'text-subtle size-3.5 shrink-0 transition-transform',
                    open && 'rotate-90',
                  )}
                />
                <EntryIcon name={path} kind="file" className="size-3.5" />
                <span className="text-text shrink-0 truncate font-semibold">{fileName(path)}</span>
                {rel !== fileName(path) ? (
                  <span className="text-subtle min-w-0 truncate text-[11.5px]">
                    {rel.slice(0, rel.length - fileName(path).length).replace(/[\\/]$/, '')}
                  </span>
                ) : null}
              </button>
              <span className="bg-text/[0.08] text-muted rounded-full px-1.5 text-[11px] font-medium tabular-nums">
                {list.length}
              </span>
              {onReplaceFile ? (
                <button
                  type="button"
                  aria-label={t('editor.replaceInFile', { name: fileName(path) })}
                  onClick={() => onReplaceFile(path)}
                  className="text-subtle hover:text-text hidden size-6 items-center justify-center rounded-md group-hover:flex pointer-coarse:flex pointer-coarse:size-11"
                >
                  <Replace className="size-3.5" />
                </button>
              ) : null}
              <button
                type="button"
                aria-label={t('editor.dismiss')}
                onClick={() => onDismiss(path)}
                className="text-subtle hover:text-text hidden size-6 items-center justify-center rounded-md group-hover:flex pointer-coarse:flex pointer-coarse:size-11"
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
                      data-result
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
                      className="hover:bg-text/[0.05] focus-visible:bg-text/[0.05] text-muted flex h-6 w-full items-center gap-2 rounded-md pr-2 pl-8 text-left font-mono text-[12px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] pointer-coarse:h-10"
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
  );
}
