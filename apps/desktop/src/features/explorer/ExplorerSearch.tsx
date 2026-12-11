// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The search field of the project explorer's files view, above the folder: what is typed is
 * looked for in the folder — file names first (fuzzy, as "Go to file"), then the contents of
 * the files (find in files, with case, whole-word, regular expression, include and exclude
 * options). The chevron at its left expands a replace field under it (as in VS Code): replace
 * all, or one file's matches, edits the files' documents, unsaved for review. While the search
 * field has text the results take the tree's place (the files view hides the tree, so clearing
 * the field, with ✕ or Esc, brings it back as it was).
 */
import { useQuery } from '@tanstack/react-query';
import {
  CaseSensitive,
  ChevronRight,
  ListFilter,
  Regex,
  ReplaceAll,
  Search,
  WholeWord,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { askConfirm } from '@/components/ask';
import { Kbd, Spinner, Tooltip } from '@/components/ui/controls';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/cn';
import { commands } from '@/lib/ipc';
import { formatShortcut, usePlatform } from '@/lib/platform';
import type { FileRef } from '@/stores/app';

import { fileName } from '../editor/fileTypes';
import { fuzzyFilter } from '../editor/fuzzy';
import { openInEditor } from '../editor/open';
import { Highlight } from '../editor/QuickOpen';
import {
  ContentMatches,
  DEFAULT_SEARCH_OPTIONS,
  replaceInFiles,
  SearchToggle,
  useContentSearch,
  type SearchOptions,
} from '../editor/SearchPanel';
import { sourceKey } from '../editor/store';
import { EntryIcon } from '../files/fileIcons';
import { joinPath } from '../sftp/paths';
import { focusPaneElement } from '../workspaces/paneFocus';
import { primaryBinding, useKeymap } from '../palette/shortcuts';
import { useExplorer } from './store';

/** File names listed before "Show more", and at most. */
const FEW_NAMES = 6;
const MAX_NAMES = 50;

/** The rows the arrow keys move through, in order. */
function resultRows(box: HTMLElement | null): HTMLElement[] {
  return box ? [...box.querySelectorAll<HTMLElement>('[data-result]')] : [];
}

/** Moves the keyboard `by` rows from row `from` (from the field when `null`). */
function moveFocus(
  box: HTMLElement | null,
  field: HTMLInputElement | null,
  from: HTMLElement | null,
  by: 1 | -1,
): void {
  const rows = resultRows(box);
  const next = rows[(from ? rows.indexOf(from) : -1) + by];
  if (next) next.focus();
  else if (by < 0) field?.focus();
}

function SectionTitle({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex h-7 items-center gap-2 px-2 pt-1">
      <span className="text-subtle flex-1 truncate text-[12px] font-medium">{children}</span>
      {aside}
    </div>
  );
}

/**
 * The search field over folder `root`, and its results while it has text. Files open beside
 * (or in) pane `near`; Esc in the empty field gives the keyboard back to it.
 */
export function ExplorerSearch({ root, near }: { root: FileRef; near?: string | undefined }) {
  const { t } = useTranslation();
  const platform = usePlatform();
  const query = useExplorer((s) => s.query);
  const focusNonce = useExplorer((s) => s.focusNonce);
  const key = useKeymap((s) => primaryBinding(s.keymap, 'findInFiles'));
  const [opts, setOpts] = useState<SearchOptions>(DEFAULT_SEARCH_OPTIONS);
  // Kept in the store, so they stay while other views show.
  const showReplace = useExplorer((s) => s.replaceOpen);
  const replacement = useExplorer((s) => s.replacement);
  const [showFilters, setShowFilters] = useState(false);
  const [allNames, setAllNames] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const replaceField = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const setQuery = (q: string) => {
    useExplorer.getState().setQuery(q);
    setAllNames(false);
  };
  const active = query.trim() !== '';
  const name = root.path.split(/[\\/]/).filter(Boolean).pop() ?? root.path;
  const tabOpt = near ? { near } : {};

  // Find in files (its shortcut) puts the keyboard here.
  useEffect(() => {
    if (focusNonce > 0 && useExplorer.getState().focusSearch) {
      input.current?.focus();
      input.current?.select();
    }
  }, [focusNonce]);

  // File names: the folder's files (as "Go to file" lists them), fuzzy matched.
  const found = useQuery({
    queryKey: ['fsFind', sourceKey(root.source), root.path],
    queryFn: () => commands.fsFind(root.source, root.path),
    enabled: active,
    staleTime: 30_000,
    retry: false,
  });
  const names = useMemo(
    () => (active && found.data ? fuzzyFilter(query, found.data.files, (f) => f, MAX_NAMES) : []),
    [active, found.data, query],
  );
  const shownNames = allNames ? names : names.slice(0, FEW_NAMES);

  // Contents.
  const content = useContentSearch(root, query, opts);
  const { byFile, status } = content;

  const toggle = (k: 'regex' | 'caseSensitive' | 'wholeWord') =>
    setOpts((o) => ({ ...o, [k]: !o[k] }));

  const setShowReplace = (open: boolean) => {
    useExplorer.getState().setReplaceOpen(open);
    if (open) setTimeout(() => replaceField.current?.focus(), 0);
  };

  /** Replaces the matches of `paths` (asks first when that is every file found). */
  const replace = async (paths: string[], ask: boolean) => {
    if (paths.length === 0) return;
    if (ask) {
      const count = byFile.reduce((n, [, list]) => n + list.length, 0);
      const ok = await askConfirm({
        title: t('explorer.replaceAllTitle'),
        description: t('explorer.replaceAllBody', {
          count,
          files: t('editor.fileCount', { count: paths.length }),
          replacement,
        }),
        confirm: t('editor.replaceAll'),
      });
      if (!ok) return;
    }
    // Files it could not change keep their matches shown.
    content.drop(await replaceInFiles(root, paths, query, replacement, opts, near));
  };

  const onFieldKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      // Esc clears the field; in an empty field, it goes back to the terminal (or editor).
      if (query) setQuery('');
      else if (near) focusPaneElement(near);
    } else if (e.key === 'ArrowDown' && active) {
      e.preventDefault();
      moveFocus(results.current, input.current, null, 1);
    } else if (e.key === 'Enter' && active) {
      // Opens the first result.
      e.preventDefault();
      resultRows(results.current)[0]?.click();
    }
  };

  // The arrow keys move through the results (up from the first: back to the field).
  useEffect(() => {
    const box = results.current;
    if (!box) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>('[data-result]');
      if (!row || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
      e.preventDefault();
      moveFocus(box, input.current, row, e.key === 'ArrowDown' ? 1 : -1);
    };
    box.addEventListener('keydown', onKey);
    return () => box.removeEventListener('keydown', onKey);
  }, [active]);

  const contentLine = (() => {
    if (!status || status.running) return null;
    if (status.error) return <span className="text-danger">{status.error}</span>;
    return t(status.truncated ? 'editor.resultsTruncated' : 'editor.results', {
      count: content.count,
      files: t('editor.fileCount', { count: byFile.length }),
    });
  })();

  return (
    <>
      <div className="mx-2 mt-2 flex shrink-0 items-stretch gap-0.5">
        <Tooltip content={t('explorer.toggleReplace')}>
          <button
            type="button"
            aria-label={t('explorer.toggleReplace')}
            aria-expanded={showReplace}
            onClick={() => setShowReplace(!showReplace)}
            className="text-subtle hover:bg-text/[0.08] hover:text-text -ml-1 flex w-6 shrink-0 items-center justify-center rounded-md transition-colors pointer-coarse:w-9"
          >
            <ChevronRight
              className={cn('size-3.5 transition-transform', showReplace && 'rotate-90')}
            />
          </button>
        </Tooltip>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="relative">
            <Search
              aria-hidden
              className="text-subtle pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2"
            />
            <Input
              ref={input}
              data-explorer-search
              aria-label={t('explorer.searchField')}
              placeholder={t('explorer.searchIn', { name })}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onFieldKey}
              className="peer h-8 rounded-[var(--radius-control)] pr-8 pl-8 text-[12.5px]"
            />
            {query ? (
              <Tooltip content={t('explorer.clearSearch')}>
                <button
                  type="button"
                  aria-label={t('explorer.clearSearch')}
                  onClick={() => {
                    setQuery('');
                    input.current?.focus();
                  }}
                  className="text-subtle hover:bg-text/[0.08] hover:text-text absolute top-1/2 right-1 flex size-6 -translate-y-1/2 items-center justify-center rounded-md transition-colors pointer-coarse:size-9"
                >
                  <X className="size-3.5" />
                </button>
              </Tooltip>
            ) : key ? (
              <span
                aria-hidden
                className="pointer-events-none absolute top-1/2 right-1.5 -translate-y-1/2 peer-focus:hidden pointer-coarse:hidden"
              >
                <Kbd>{formatShortcut(platform, key)}</Kbd>
              </span>
            ) : null}
          </div>
          {showReplace ? (
            <div className="relative">
              <Input
                ref={replaceField}
                aria-label={t('editor.replace')}
                placeholder={t('editor.replace')}
                value={replacement}
                onChange={(e) => useExplorer.getState().setReplacement(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    setShowReplace(false);
                    input.current?.focus();
                  } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && e.altKey) {
                    // As in VS Code: Ctrl+Alt+Enter replaces all.
                    e.preventDefault();
                    void replace(
                      byFile.map(([p]) => p),
                      true,
                    );
                  }
                }}
                className="h-8 rounded-[var(--radius-control)] pr-8 text-[12.5px]"
              />
              <Tooltip content={t('editor.replaceAll')}>
                <button
                  type="button"
                  aria-label={t('editor.replaceAll')}
                  disabled={!active || byFile.length === 0}
                  onClick={() =>
                    void replace(
                      byFile.map(([p]) => p),
                      true,
                    )
                  }
                  className="text-subtle hover:bg-text/[0.08] hover:text-text absolute top-1/2 right-1 flex size-6 -translate-y-1/2 items-center justify-center rounded-md transition-colors disabled:pointer-events-none disabled:opacity-40 pointer-coarse:size-9"
                >
                  <ReplaceAll className="size-3.5" />
                </button>
              </Tooltip>
            </div>
          ) : null}
        </div>
      </div>
      {active ? (
        <>
          <div className="flex h-8 shrink-0 items-center gap-0.5 px-2.5 pointer-coarse:h-11">
            <SearchToggle
              label={t('editor.matchCase')}
              on={opts.caseSensitive}
              onClick={() => toggle('caseSensitive')}
            >
              <CaseSensitive />
            </SearchToggle>
            <SearchToggle
              label={t('editor.wholeWord')}
              on={opts.wholeWord}
              onClick={() => toggle('wholeWord')}
            >
              <WholeWord />
            </SearchToggle>
            <SearchToggle
              label={t('editor.useRegex')}
              on={opts.regex}
              onClick={() => toggle('regex')}
            >
              <Regex />
            </SearchToggle>
            <span aria-hidden className="mx-1 h-4 w-px bg-[var(--border)]" />
            <SearchToggle
              label={t('editor.filters')}
              on={showFilters || opts.include !== '' || opts.exclude !== ''}
              onClick={() => setShowFilters(!showFilters)}
            >
              <ListFilter />
            </SearchToggle>
            <span className="flex-1" />
            {status?.running || found.isFetching ? <Spinner className="size-3.5" /> : null}
          </div>
          {showFilters ? (
            <div className="flex shrink-0 flex-col gap-1.5 px-2 pb-1.5">
              <Input
                aria-label={t('editor.include')}
                placeholder={t('editor.includePlaceholder')}
                value={opts.include}
                onChange={(e) => setOpts((o) => ({ ...o, include: e.target.value }))}
                className="h-8 rounded-[var(--radius-control)] text-[12.5px]"
              />
              <Input
                aria-label={t('editor.exclude')}
                placeholder={t('editor.excludePlaceholder')}
                value={opts.exclude}
                onChange={(e) => setOpts((o) => ({ ...o, exclude: e.target.value }))}
                className="h-8 rounded-[var(--radius-control)] text-[12.5px]"
              />
            </div>
          ) : null}
          <div
            ref={results}
            role="region"
            aria-label={t('explorer.searchResults')}
            className="min-h-0 flex-1 overflow-y-auto px-1 pb-2"
          >
            {names.length > 0 ? (
              <>
                <SectionTitle
                  aside={
                    <span className="text-subtle text-[11px] tabular-nums">
                      {names.length >= MAX_NAMES ? `${String(MAX_NAMES)}+` : names.length}
                    </span>
                  }
                >
                  {t('explorer.fileNames')}
                </SectionTitle>
                <div role="group" aria-label={t('explorer.fileNames')}>
                  {shownNames.map(({ item, match }) => {
                    const base = fileName(item);
                    const dirLen = item.length - base.length;
                    return (
                      <button
                        key={item}
                        type="button"
                        data-result
                        title={item}
                        onClick={() =>
                          openInEditor({
                            source: root.source,
                            path: joinPath(root.path, item),
                            ...tabOpt,
                            preview: true,
                          })
                        }
                        className="hover:bg-text/[0.05] focus-visible:bg-text/[0.05] flex h-7 w-full items-center gap-1.5 rounded-md pr-2 pl-2 text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] pointer-coarse:h-11"
                      >
                        <EntryIcon name={base} kind="file" className="size-3.5" />
                        <span className="text-text shrink-0 truncate font-semibold">
                          <Highlight text={base} positions={match.positions} offset={dirLen} />
                        </span>
                        <span className="text-subtle min-w-0 truncate text-[11.5px]">
                          <Highlight
                            text={item.slice(0, dirLen).replace(/[\\/]$/, '')}
                            positions={match.positions}
                          />
                        </span>
                      </button>
                    );
                  })}
                </div>
                {names.length > FEW_NAMES ? (
                  <button
                    type="button"
                    data-result
                    onClick={() => setAllNames(!allNames)}
                    className="text-accent-text hover:bg-text/[0.05] focus-visible:bg-text/[0.05] flex h-6 w-full items-center rounded-md pl-7 text-left text-[12px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] pointer-coarse:h-10"
                  >
                    {allNames
                      ? t('explorer.fewerNames')
                      : t('explorer.moreNames', { count: names.length - FEW_NAMES })}
                  </button>
                ) : null}
              </>
            ) : null}
            <SectionTitle
              aside={
                contentLine ? (
                  <span className="text-subtle truncate text-[11px]" aria-live="polite">
                    {contentLine}
                  </span>
                ) : null
              }
            >
              {t('explorer.contents')}
            </SectionTitle>
            <ContentMatches
              root={root}
              byFile={byFile}
              near={near}
              onReplaceFile={showReplace ? (path) => void replace([path], false) : undefined}
              onDismiss={(path) => content.drop([path])}
            />
            {status && !status.running && !status.error && byFile.length === 0 ? (
              <p className="text-subtle px-2 py-1 text-[12.5px]">
                {names.length === 0 && !found.isFetching
                  ? t('explorer.noResults')
                  : t('explorer.noContentMatches')}
              </p>
            ) : null}
          </div>
        </>
      ) : null}
    </>
  );
}
