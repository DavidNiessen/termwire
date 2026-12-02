// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The Files tab: browse this device, saved hosts and open SSH sessions in a list or a grid of
 * thumbnails, preview the selection (quick look), and open files in the editor, folders in an
 * editor tab or a terminal.
 */
import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronRight,
  Code2,
  Eye,
  EyeOff,
  FilePlus,
  FolderPlus,
  LayoutGrid,
  List,
  PanelRight,
  RefreshCw,
  Search,
  SquareTerminal,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { Tooltip } from '@/components/ui/controls';
import { Input } from '@/components/ui/input';
import { EmptyState } from '@/components/ui/misc';
import { ContextMenu, type MenuItemDef } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import { commands, errorMessage, type FileEntry, type FsSource } from '@/lib/ipc';
import { useBreakpoint } from '@/lib/platform';

import { viewerFor } from '../editor/fileTypes';
import { mediaUrl } from '../editor/media';
import { openFolder, openInEditor } from '../editor/open';
import { useEditorSettings } from '../editor/settings';
import { entryMenu } from '../editor/Sidebar';
import { GitLetter } from '../editor/git/GitLetter';
import { decorationFor, refreshGit, repoFor, useGit } from '../editor/git/status';
import { sourceKey } from '../editor/store';
import { breadcrumbs, formatSize } from '../sftp/SftpView';
import { parentDir } from '../sftp/paths';
import {
  clickSelect,
  EMPTY_SELECTION,
  moveFocus,
  pruneSelection,
  selectAll,
  type Selection,
} from '../sftp/selection';
import {
  createFile,
  createFolder,
  deleteEntries,
  openTerminalAt,
  openWithSystem,
  refreshFiles,
  renameEntry,
} from './actions';
import { EntryIcon } from './fileIcons';
import { listingKey, sortEntries, TONE_TEXT } from './FileTree';
import { QuickLook } from './QuickLook';
import { SourcePicker, Sources } from './Sources';
import { useFilesStore } from './store';

/** Thumbnails are made for images up to this size (bytes); bigger ones show their icon. */
const THUMB_MAX_LOCAL = 24 * 1024 * 1024;
const THUMB_MAX_REMOTE = 4 * 1024 * 1024;

function Thumb({ source, entry }: { source: FsSource; entry: FileEntry }) {
  const max = source.type === 'local' ? THUMB_MAX_LOCAL : THUMB_MAX_REMOTE;
  const image =
    entry.kind === 'file' && viewerFor(entry.name) === 'image' && (entry.size ?? 0) <= max;
  const [visible, setVisible] = useState(false);
  const [failed, setFailed] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el || !image) return;
    const io = new IntersectionObserver((e) => setVisible(e.some((x) => x.isIntersecting)), {
      rootMargin: '200px',
    });
    io.observe(el);
    return () => io.disconnect();
  }, [image]);
  const url = useQuery({
    queryKey: ['thumb', sourceKey(source), entry.path, entry.modified],
    queryFn: () => mediaUrl(source, entry.path, String(entry.modified ?? 0)),
    enabled: image && visible,
    staleTime: Infinity,
  });
  return (
    <div
      ref={box}
      className="flex size-full items-center justify-center overflow-hidden rounded-lg"
    >
      {image && url.data && !failed ? (
        <img
          src={url.data}
          alt=""
          loading="lazy"
          draggable={false}
          onError={() => setFailed(true)}
          className="max-h-full max-w-full object-contain"
        />
      ) : (
        <EntryIcon name={entry.name} kind={entry.kind} className="size-12 stroke-[1.25]" />
      )}
    </div>
  );
}

function ToolbarButton({
  label,
  onClick,
  disabled,
  pressed,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  pressed?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Tooltip content={label}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={pressed}
        disabled={disabled}
        onClick={onClick}
        className={cn(
          'flex size-8 shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-40 [&>svg]:size-4',
          pressed
            ? 'bg-accent-soft text-accent-text'
            : 'text-muted hover:bg-text/[0.08] hover:text-text',
        )}
      >
        {children}
      </button>
    </Tooltip>
  );
}

export function FilesView() {
  const { t } = useTranslation();
  const bp = useBreakpoint();
  const { settings } = useEditorSettings();
  const source = useFilesStore((s) => s.source);
  const path = useFilesStore((s) => s.path);
  const view = useFilesStore((s) => s.view);
  const showHidden = useFilesStore((s) => s.showHidden);
  const quickLook = useFilesStore((s) => s.quickLook);
  const back = useFilesStore((s) => s.back);
  const forward = useFilesStore((s) => s.forward);
  const store = useFilesStore.getState;
  // Selection and filter belong to the folder they were made in.
  const folder = `${sourceKey(source)}\n${path ?? ''}`;
  const [filterState, setFilterState] = useState({ folder, value: '' });
  const filter = filterState.folder === folder ? filterState.value : '';
  const setFilter = (value: string) => setFilterState({ folder, value });
  const [selState, setSelState] = useState({ folder, sel: EMPTY_SELECTION });
  const rawSel = selState.folder === folder ? selState.sel : EMPTY_SELECTION;
  const setSel = (next: Selection | ((s: Selection) => Selection)) =>
    setSelState((cur) => {
      const base = cur.folder === folder ? cur.sel : EMPTY_SELECTION;
      return { folder, sel: typeof next === 'function' ? next(base) : next };
    });
  const [editingPath, setEditingPath] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(1);

  const listing = useQuery({
    queryKey: listingKey(source, path ?? '~'),
    queryFn: () => commands.fsList(source, path),
    retry: false,
  });
  const shown = listing.data?.path ?? null;
  const entries = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return sortEntries(listing.data?.entries ?? []).filter(
      (e) => (showHidden || !e.hidden) && (!f || e.name.toLowerCase().includes(f)),
    );
  }, [listing.data, showHidden, filter]);
  const order = useMemo(() => entries.map((e) => e.path), [entries]);
  const sel = useMemo(() => pruneSelection(rawSel, order), [rawSel, order]);
  const focused = entries.find((e) => e.path === sel.focus) ?? null;
  const selected = entries.filter((e) => sel.selected.has(e.path));

  // Git status of the folder's repository (letters and colours as in the editor's explorer).
  const repos = useGit((st) => st.repos);
  const shownKey = shown ? `${sourceKey(source)}\n${shown}` : '';
  useEffect(() => {
    if (!shown) return;
    const refresh = () => void refreshGit(source, shown, { minInterval: 4000 });
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
    // The folder (and its machine) decide; `source` is part of the key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownKey]);
  const gitOf = (e: FileEntry) =>
    decorationFor(repoFor(source, e.path, repos), e.path, e.kind === 'dir');

  // Grid columns (for arrow keys).
  useEffect(() => {
    const el = list.current;
    if (!el || view !== 'grid') return;
    const ro = new ResizeObserver(() =>
      setColumns(Math.max(1, Math.floor((el.clientWidth - 16) / 132))),
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, [view]);

  const navigate = (p: string) => store().show(source, p);
  const up = shown ? parentDir(shown) : null;

  const open = (e: FileEntry) => {
    if (e.kind === 'dir') {
      navigate(e.path);
      return;
    }
    if (settings.openWith === 'system') openWithSystem({ source, path: e.path });
    else openInEditor({ source, path: e.path });
  };

  const menuFor = (e: FileEntry): MenuItemDef[] => {
    const targets = sel.selected.has(e.path) && selected.length > 1 ? selected : [e];
    if (targets.length > 1) {
      return [
        {
          label: t('sftp.deleteCount', { count: targets.length }),
          danger: true,
          onSelect: () => void deleteEntries(source, targets),
        },
      ];
    }
    return entryMenu(source, e);
  };

  const onKeyDown = (ev: KeyboardEvent) => {
    const mod = ev.ctrlKey || ev.metaKey;
    const step = view === 'grid' ? columns : 1;
    const moves: Record<string, () => Selection> = {
      ArrowDown: () => moveBy(step),
      ArrowUp: () => moveBy(-step),
      ...(view === 'grid' ? { ArrowRight: () => moveBy(1), ArrowLeft: () => moveBy(-1) } : {}),
      Home: () => moveFocus(sel, order, 'home', ev.shiftKey, 1),
      End: () => moveFocus(sel, order, 'end', ev.shiftKey, 1),
    };
    function moveBy(n: number): Selection {
      const i = Math.max(0, order.indexOf(sel.focus ?? order[0] ?? ''));
      const next = order[Math.max(0, Math.min(order.length - 1, i + n))];
      return next ? clickSelect(sel, order, next, { range: ev.shiftKey }) : sel;
    }
    const move = moves[ev.key];
    if (move && !ev.altKey) {
      ev.preventDefault();
      const next = move();
      setSel(next);
      list.current
        ?.querySelector(`[data-path="${CSS.escape(next.focus ?? '')}"]`)
        ?.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (mod && ev.key.toLowerCase() === 'a') {
      ev.preventDefault();
      setSel((s) => selectAll(s, order));
      return;
    }
    if ((ev.key === 'Backspace' || (ev.altKey && ev.key === 'ArrowUp')) && up) {
      ev.preventDefault();
      navigate(up);
      return;
    }
    if (!focused) return;
    if (ev.key === 'Enter') {
      ev.preventDefault();
      open(focused);
    } else if (ev.key === ' ') {
      ev.preventDefault();
      store().setQuickLook(!quickLook);
    } else if (ev.key === 'F2') {
      ev.preventDefault();
      void renameEntry(source, focused);
    } else if (ev.key === 'Delete') {
      ev.preventDefault();
      void deleteEntries(source, selected.length > 0 ? selected : [focused]);
    }
  };

  const onRowClick = (ev: MouseEvent, e: FileEntry) =>
    setSel((s) =>
      clickSelect(s, order, e.path, { toggle: ev.ctrlKey || ev.metaKey, range: ev.shiftKey }),
    );

  const tabStop = sel.focus && order.includes(sel.focus) ? sel.focus : order[0];
  const showQuickLook = quickLook && bp === 'desktop';

  return (
    <div className="flex h-full min-h-0">
      {bp !== 'phone' ? <Sources shownPath={shown} /> : null}
      <section aria-label={t('tabs.files')} className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-12 shrink-0 items-center gap-1 border-b border-[var(--border)] px-2">
          <ToolbarButton
            label={t('sftp.back')}
            disabled={back.length === 0}
            onClick={() => store().goBack()}
          >
            <ArrowLeft />
          </ToolbarButton>
          <ToolbarButton
            label={t('sftp.forward')}
            disabled={forward.length === 0}
            onClick={() => store().goForward()}
          >
            <ArrowRight />
          </ToolbarButton>
          <ToolbarButton label={t('files.up')} disabled={!up} onClick={() => up && navigate(up)}>
            <ArrowUp />
          </ToolbarButton>
          {editingPath !== null ? (
            <Input
              autoFocus
              aria-label={t('sftp.path')}
              className="h-8 min-w-0 flex-1 font-mono text-[12px]"
              value={editingPath}
              onChange={(e) => setEditingPath(e.target.value)}
              onBlur={() => setEditingPath(null)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  navigate(editingPath);
                  setEditingPath(null);
                }
                if (e.key === 'Escape') setEditingPath(null);
              }}
            />
          ) : (
            <nav
              aria-label={t('sftp.path')}
              onDoubleClick={() => setEditingPath(shown ?? '')}
              className="flex min-w-0 flex-1 cursor-text [scrollbar-width:none] items-center overflow-x-auto text-[13px]"
            >
              {breadcrumbs(shown ?? '').map((c, i, arr) => (
                <span key={c.path} className="flex shrink-0 items-center">
                  {i > 0 && c.name !== '/' ? (
                    <ChevronRight className="text-subtle size-3.5" />
                  ) : null}
                  <button
                    type="button"
                    onClick={() =>
                      i === arr.length - 1 ? void refreshFiles(source) : navigate(c.path)
                    }
                    className={cn(
                      'hover:bg-surface-3 rounded px-1.5 py-0.5',
                      i === arr.length - 1 ? 'text-text font-semibold' : 'text-muted',
                    )}
                  >
                    {c.name}
                  </button>
                </span>
              ))}
            </nav>
          )}
          <div className="relative hidden sm:block">
            <Search className="text-subtle absolute top-1/2 left-2 size-3.5 -translate-y-1/2" />
            <Input
              aria-label={t('sftp.filter')}
              placeholder={t('sftp.filter')}
              className="h-8 w-40 pl-7 text-[13px]"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          </div>
          <ToolbarButton
            label={t('files.newFile')}
            disabled={!shown}
            onClick={() => {
              if (shown)
                void createFile(source, shown).then((p) => {
                  if (p) openInEditor({ source, path: p });
                });
            }}
          >
            <FilePlus />
          </ToolbarButton>
          <ToolbarButton
            label={t('sftp.newFolder')}
            disabled={!shown}
            onClick={() => {
              if (shown) void createFolder(source, shown);
            }}
          >
            <FolderPlus />
          </ToolbarButton>
          <ToolbarButton
            label={showHidden ? t('sftp.hideHidden') : t('sftp.showHidden')}
            pressed={showHidden}
            onClick={() => store().setShowHidden(!showHidden)}
          >
            {showHidden ? <Eye /> : <EyeOff />}
          </ToolbarButton>
          <ToolbarButton
            label={view === 'grid' ? t('files.listView') : t('files.gridView')}
            onClick={() => store().setView(view === 'grid' ? 'list' : 'grid')}
          >
            {view === 'grid' ? <List /> : <LayoutGrid />}
          </ToolbarButton>
          <ToolbarButton label={t('sftp.refresh')} onClick={() => void refreshFiles(source)}>
            <RefreshCw />
          </ToolbarButton>
          <ToolbarButton
            label={t('files.openTerminalHere')}
            disabled={!shown}
            onClick={() => shown && openTerminalAt(source, shown)}
          >
            <SquareTerminal />
          </ToolbarButton>
          <ToolbarButton
            label={t('files.openFolderInEditor')}
            disabled={!shown}
            onClick={() => shown && void openFolder(source, shown)}
          >
            <Code2 />
          </ToolbarButton>
          {bp === 'desktop' ? (
            <ToolbarButton
              label={t('files.quickLook')}
              pressed={quickLook}
              onClick={() => store().setQuickLook(!quickLook)}
            >
              <PanelRight />
            </ToolbarButton>
          ) : null}
        </div>
        {bp === 'phone' ? (
          <div className="border-b border-[var(--border)] px-3 py-2">
            <SourcePicker />
          </div>
        ) : null}
        <div
          ref={list}
          role="listbox"
          aria-label={t('sftp.files')}
          aria-multiselectable
          tabIndex={-1}
          onKeyDown={onKeyDown}
          onClick={(ev) => {
            if (ev.target === ev.currentTarget) setSel(EMPTY_SELECTION);
          }}
          className={cn(
            'min-h-0 flex-1 overflow-y-auto p-2 select-none',
            view === 'grid' &&
              'grid auto-rows-[132px] grid-cols-[repeat(auto-fill,minmax(124px,1fr))] content-start gap-2',
          )}
        >
          {listing.isError ? (
            <EmptyState
              icon={<Search />}
              title={t('files.cannotList')}
              description={errorMessage(listing.error)}
            />
          ) : listing.isLoading ? (
            <p className="text-subtle p-3 text-[13px]">{t('common.loading')}</p>
          ) : entries.length === 0 ? (
            <p className="text-subtle p-3 text-[13px]">
              {filter ? t('files.noMatches') : t('files.empty')}
            </p>
          ) : null}
          {entries.map((e) => {
            const isSel = sel.selected.has(e.path);
            const git = gitOf(e);
            const common = {
              role: 'option' as const,
              'aria-selected': isSel,
              'data-path': e.path,
              tabIndex: e.path === tabStop ? 0 : -1,
              title: e.path,
              onClick: (ev: MouseEvent) => onRowClick(ev, e),
              onDoubleClick: () => open(e),
              onFocus: () => setSel((s) => (s.focus === e.path ? s : { ...s, focus: e.path })),
              onContextMenu: () =>
                setSel((s) => (s.selected.has(e.path) ? s : clickSelect(s, order, e.path))),
              onKeyDown: () => undefined,
            };
            return (
              <ContextMenu key={e.path} items={menuFor(e)}>
                {view === 'grid' ? (
                  <div
                    {...common}
                    className={cn(
                      'flex cursor-default flex-col items-center gap-1.5 rounded-xl p-2 outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]',
                      isSel ? 'bg-accent-soft' : 'hover:bg-surface-2',
                      e.hidden && 'opacity-60',
                    )}
                  >
                    <div className="h-[84px] w-full">
                      <Thumb source={source} entry={e} />
                    </div>
                    <span
                      className={cn(
                        'w-full truncate text-center text-[12.5px]',
                        git && TONE_TEXT[git.tone],
                      )}
                    >
                      {e.name}
                      {git?.letter ? <GitLetter change={git.change} className="ml-1" /> : null}
                    </span>
                  </div>
                ) : (
                  <div
                    {...common}
                    className={cn(
                      'grid cursor-default grid-cols-[1fr_110px_80px] items-center gap-2 rounded-lg px-2.5 py-1.5 outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] sm:grid-cols-[1fr_160px_90px]',
                      isSel ? 'bg-accent-soft' : 'hover:bg-surface-2',
                      e.hidden && 'opacity-60',
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <EntryIcon name={e.name} kind={e.kind} />
                      <span className={cn('truncate text-[13px]', git && TONE_TEXT[git.tone])}>
                        {e.name}
                      </span>
                      {git?.letter ? <GitLetter change={git.change} className="shrink-0" /> : null}
                      {git && !git.letter && e.kind === 'dir' ? (
                        <span
                          aria-hidden
                          className={cn(
                            'size-1.5 shrink-0 rounded-full bg-current',
                            TONE_TEXT[git.tone],
                          )}
                        />
                      ) : null}
                    </div>
                    <span className="text-subtle truncate text-xs">
                      {e.modified
                        ? new Date(e.modified).toLocaleString(undefined, {
                            dateStyle: 'short',
                            timeStyle: 'short',
                          })
                        : '—'}
                    </span>
                    <span className="text-subtle text-right text-xs">
                      {e.kind === 'dir' ? '—' : formatSize(e.size ?? null)}
                    </span>
                  </div>
                )}
              </ContextMenu>
            );
          })}
        </div>
        <footer
          aria-live="polite"
          className="text-subtle flex h-8 shrink-0 items-center gap-2 border-t border-[var(--border)] px-3 text-[12px]"
        >
          {selected.length > 0
            ? t('sftp.selectedCount', { count: selected.length, total: entries.length })
            : t('sftp.itemCount', { count: entries.length })}
        </footer>
      </section>
      {showQuickLook ? (
        <QuickLook source={source} entry={focused} onClose={() => store().setQuickLook(false)} />
      ) : null}
    </div>
  );
}
