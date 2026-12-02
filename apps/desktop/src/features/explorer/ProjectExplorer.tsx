// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The file explorer beside the terminal, as Warp's project explorer: a panel on the left of
 * terminal tabs (toggled from the tab bar or with Mod+\) that shows the folder the active
 * terminal is in, on this device or on the terminal's host, and follows it as it changes
 * directory. Files open in the editor; folders expand. Its other view searches the folder.
 *
 * Right-click adds what a terminal needs: change to a folder, insert a path at the prompt,
 * copy a path relative to the working directory. Entries can be dragged onto a terminal to
 * insert their path.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowUp,
  ChevronDown,
  ChevronsDownUp,
  Copy,
  CornerDownRight,
  Eye,
  EyeOff,
  FilePlus,
  FolderOpen,
  FolderPlus,
  FolderTree,
  LocateFixed,
  MoreHorizontal,
  RefreshCw,
  Search,
  SquareTerminal,
  TextCursorInput,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Tooltip } from '@/components/ui/controls';
import { DropdownMenu, type MenuItemDef } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import i18n from '@/lib/i18n';
import { commands, type FileEntry, type FsSource } from '@/lib/ipc';
import { useApp, type TerminalTab } from '@/stores/app';

import { decorationFor, refreshGit, repoFor, useGit } from '../editor/git/status';
import { openFolder, openInEditor } from '../editor/open';
import { quotePath, windowsShell } from '../editor/run';
import { FolderSearch } from '../editor/SearchPanel';
import { entryMenu } from '../editor/Sidebar';
import { sourceKey } from '../editor/store';
import { copyText, createFile, createFolder, revealInFileExplorer } from '../files/actions';
import { collapseAll, FileTree, refreshTree, type EntryDecoration } from '../files/FileTree';
import { actionFor, useKeymap } from '../palette/shortcuts';
import { parentDir } from '../sftp/paths';
import { terminalCwd, useTerminalCwd } from '../terminal/cwdStore';
import { sourcesOf } from '../terminal/fileLinks';
import { sendInput, terminalRegistry } from '../terminal/registry';
import { useExplorer, type ExplorerView } from './store';

/** The terminal the explorer follows: the active terminal tab, or the focused pane of a split. */
export function useExplorerTerminal(): TerminalTab | null {
  return useApp((s) => {
    const tab = s.tabs.find((t) => t.id === s.activeTab);
    const id = tab?.kind === 'workspace' ? (tab.focused ?? tab.panes[0]) : tab?.id;
    const term = s.tabs.find((t) => t.id === id);
    return term?.kind === 'terminal' ? term : null;
  });
}

/** How the folder shown was chosen, and where it is. */
interface Root {
  source: FsSource;
  path: string;
  /** Pointed at (going up, `tw files`) rather than the terminal's working directory. */
  pinned: boolean;
}

/** The terminal's working directory: reported by its shell, else the one it started in. */
function useCwd(term: TerminalTab | null): string | null {
  const reported = useTerminalCwd((s) => (term ? s.byTab[term.id] : undefined));
  return term
    ? terminalCwd(term, reported, () => terminalRegistry.get(term.id)?.cwd() ?? null)
    : null;
}

function useRoot(term: TerminalTab | null): {
  root: Root | null;
  cwd: string | null;
  source: FsSource | null;
} {
  const source = term ? (sourcesOf(term)[0] ?? null) : null;
  const cwd = useCwd(term);
  const pinned = useExplorer((s) => s.pinned);
  // Without a reported directory: the home folder of the machine.
  const home = useQuery({
    queryKey: ['explorerHome', source ? sourceKey(source) : 'none'],
    queryFn: async () => (source ? (await commands.fsList(source, null)).path : null),
    enabled: Boolean(source) && !cwd,
    staleTime: Infinity,
    retry: false,
  });
  if (!term || !source) return { root: null, cwd, source };
  if (pinned?.terminal === term.id && pinned.cwd === cwd)
    return { root: { source: pinned.source, path: pinned.path, pinned: true }, cwd, source };
  const path = cwd ?? home.data ?? null;
  return { root: path ? { source, path, pinned: false } : null, cwd, source };
}

/** The terminal under viewport point `x`, `y` (terminals are drawn over their slots). */
function terminalAt(x: number, y: number): string | null {
  for (const slot of document.querySelectorAll<HTMLElement>('[data-terminal-slot]')) {
    const r = slot.getBoundingClientRect();
    if (r.width > 0 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)
      return slot.dataset.terminalSlot ?? null;
  }
  return null;
}

/** `path` relative to `dir` when it is inside it, else as it is. */
export function relativeTo(dir: string | null, path: string): string {
  if (!dir) return path;
  const sep = path.includes('\\') && !path.includes('/') ? '\\' : '/';
  const base = dir.replace(/[\\/]+$/, '');
  if (path === base) return '.';
  return path.startsWith(`${base}${sep}`) ? path.slice(base.length + 1) : path;
}

/** Types `text` at terminal `id`'s prompt and gives it the keyboard. */
function typeInTerminal(id: string, text: string): void {
  sendInput([id], text);
  terminalRegistry.get(id)?.focus();
}

function IconButton({
  label,
  onClick,
  pressed,
  children,
}: {
  label: string;
  onClick: () => void;
  pressed?: boolean;
  children: ReactNode;
}) {
  return (
    <Tooltip content={label}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={pressed}
        onClick={onClick}
        className={cn(
          'flex size-7 shrink-0 items-center justify-center rounded-full transition-colors [&>svg]:size-3.5',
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

function ViewTab({ view, label, icon }: { view: ExplorerView; label: string; icon: ReactNode }) {
  const current = useExplorer((s) => s.view);
  return (
    <Tooltip content={label}>
      <button
        type="button"
        role="tab"
        aria-label={label}
        aria-selected={current === view}
        onClick={() => useExplorer.getState().setView(view)}
        className={cn(
          'flex size-8 items-center justify-center rounded-[9px] transition-colors [&>svg]:size-[17px]',
          current === view
            ? 'bg-text/[0.09] text-accent-text'
            : 'text-muted hover:bg-text/[0.05] hover:text-text',
        )}
      >
        {icon}
      </button>
    </Tooltip>
  );
}

function FilesPane({
  term,
  root,
  cwd,
  focusNonce,
}: {
  term: TerminalTab;
  root: Root;
  cwd: string | null;
  focusNonce: number;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const showHidden = useExplorer((s) => s.showHidden);
  const box = useRef<HTMLDivElement>(null);
  const { source } = root;
  const treeId = `explorer:${sourceKey(source)}:${root.path}`;
  const windows = windowsShell(source);
  const quote = (p: string) => quotePath(p, windows);

  // Git status of the folder's repository (letters and colours as in the editor).
  const repos = useGit((s) => s.repos);
  const rootKey = `${sourceKey(source)}\n${root.path}`;
  useEffect(() => {
    const refresh = () => void refreshGit(source, root.path, { minInterval: 4000 });
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
    // The folder (and its machine) decide; `source` is part of the key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rootKey]);
  const decorate = useCallback(
    (e: FileEntry): EntryDecoration | null => {
      const d = decorationFor(repoFor(source, e.path, repos), e.path, e.kind === 'dir');
      return d ? { letter: d.letter, tone: d.tone, title: i18n.t(`git.change.${d.change}`) } : null;
    },
    [source, repos],
  );

  // Opened from the keyboard: the tree takes it.
  useEffect(() => {
    if (focusNonce > 0) box.current?.querySelector<HTMLElement>('[role="tree"]')?.focus();
  }, [focusNonce]);

  const terminalItems = (e: FileEntry): MenuItemDef[] => [
    ...(e.kind === 'dir'
      ? [
          {
            label: t('explorer.cdHere'),
            icon: <CornerDownRight />,
            onSelect: () => typeInTerminal(term.id, `cd ${quote(e.path)}\r`),
          },
        ]
      : []),
    {
      label: t('explorer.insertPath'),
      icon: <TextCursorInput />,
      onSelect: () => typeInTerminal(term.id, `${quote(relativeTo(cwd, e.path))} `),
    },
    {
      label: t('explorer.copyRelativePath'),
      icon: <Copy />,
      onSelect: () => void copyText(relativeTo(cwd, e.path)),
    },
    { separator: true },
  ];

  const up = parentDir(root.path);
  const name = root.path.split(/[\\/]/).filter(Boolean).pop() ?? root.path;
  const more: MenuItemDef[] = [
    {
      label: t('files.newFile'),
      icon: <FilePlus />,
      onSelect: () =>
        void createFile(source, root.path).then((p) => {
          if (p) openInEditor({ source, path: p });
        }),
    },
    {
      label: t('sftp.newFolder'),
      icon: <FolderPlus />,
      onSelect: () => void createFolder(source, root.path),
    },
    { separator: true },
    {
      label: t('files.openFolderInEditor'),
      icon: <FolderOpen />,
      onSelect: () => void openFolder(source, root.path),
    },
    {
      label: t('files.revealInExplorer'),
      onSelect: () => revealInFileExplorer(source, root.path),
    },
    {
      label: t('files.copyPath'),
      icon: <Copy />,
      onSelect: () => void copyText(root.path),
    },
    {
      label: t('explorer.cdHere'),
      icon: <SquareTerminal />,
      onSelect: () => typeInTerminal(term.id, `cd ${quote(root.path)}\r`),
    },
  ];

  return (
    <div ref={box} className="flex min-h-0 flex-1 flex-col">
      {/* The folder itself, as the open top node of the tree (its actions show on hover). */}
      <div className="group/root hover:bg-text/[0.04] mx-1 mt-1 flex h-8 shrink-0 items-center gap-0.5 rounded-md pr-0.5 pl-1.5">
        <ChevronDown className="text-subtle size-3.5 shrink-0" aria-hidden />
        <FolderOpen className="text-accent-text ml-1 size-4 shrink-0" aria-hidden />
        <span
          className="text-text ml-1.5 min-w-0 flex-1 truncate text-[13px] font-semibold"
          title={root.path}
          data-explorer-root={root.path}
        >
          {name}
        </span>
        {root.pinned ? (
          <IconButton
            label={t('explorer.followTerminal')}
            onClick={() => useExplorer.getState().pin(null)}
          >
            <LocateFixed />
          </IconButton>
        ) : null}
        <div className="flex items-center gap-0.5 opacity-0 transition-opacity group-focus-within/root:opacity-100 group-hover/root:opacity-100">
          {up ? (
            <IconButton
              label={t('explorer.up')}
              onClick={() =>
                useExplorer.getState().pin({ terminal: term.id, cwd, source, path: up })
              }
            >
              <ArrowUp />
            </IconButton>
          ) : null}
          <IconButton
            label={showHidden ? t('sftp.hideHidden') : t('sftp.showHidden')}
            pressed={showHidden}
            onClick={() => useExplorer.getState().setShowHidden(!showHidden)}
          >
            {showHidden ? <Eye /> : <EyeOff />}
          </IconButton>
          <IconButton label={t('sftp.refresh')} onClick={() => refreshTree(qc, source)}>
            <RefreshCw />
          </IconButton>
          <IconButton label={t('files.collapseAll')} onClick={() => collapseAll(treeId)}>
            <ChevronsDownUp />
          </IconButton>
          <DropdownMenu
            align="end"
            items={more}
            trigger={
              <button
                type="button"
                aria-label={t('editor.more')}
                className="text-muted hover:bg-text/[0.08] hover:text-text flex size-7 items-center justify-center rounded-full transition-colors"
              >
                <MoreHorizontal className="size-3.5" />
              </button>
            }
          />
        </div>
      </div>
      <FileTree
        treeId={treeId}
        label={t('explorer.files')}
        source={source}
        root={root.path}
        showHidden={showHidden}
        className="flex-1 pl-3.5"
        onOpen={(e, how) => openInEditor({ source, path: e.path, preview: how.preview })}
        menuFor={(e) => [...terminalItems(e), ...entryMenu(source, e)]}
        decorate={decorate}
        onDropOutside={(paths, x, y) => {
          const id = terminalAt(x, y);
          if (!id) return false;
          typeInTerminal(id, `${paths.map((p) => quote(p)).join(' ')} `);
          return true;
        }}
      />
    </div>
  );
}

/** The explorer's panel: its views, for the active terminal. */
export function ProjectExplorer({ className }: { className?: string }) {
  const { t } = useTranslation();
  const term = useExplorerTerminal();
  const view = useExplorer((s) => s.view);
  const focusNonce = useExplorer((s) => s.focusNonce);
  const { root, cwd, source } = useRoot(term);
  const panel = useRef<HTMLElement>(null);
  const termId = term?.id ?? null;

  // Keys inside the panel: its shortcut closes it, Esc gives the keyboard back to the terminal.
  useEffect(() => {
    const el = panel.current;
    if (!el || !termId) return;
    const toTerminal = () => terminalRegistry.get(termId)?.focus();
    const onKey = (e: KeyboardEvent) => {
      const { keymap, apple } = useKeymap.getState();
      if (actionFor(e, keymap, apple, 'terminal') === 'fileExplorer') {
        e.preventDefault();
        useExplorer.getState().setOpen(false);
        toTerminal();
        return;
      }
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if ((e.target as HTMLElement).closest('input, textarea, [role="menu"]')) return;
      e.preventDefault();
      toTerminal();
    };
    el.addEventListener('keydown', onKey);
    return () => el.removeEventListener('keydown', onKey);
  }, [termId]);

  let body: ReactNode;
  if (!term)
    body = <p className="text-subtle px-3 py-2 text-[12.5px]">{t('explorer.noTerminal')}</p>;
  else if (!source)
    body = <p className="text-subtle px-3 py-2 text-[12.5px]">{t('explorer.notReachable')}</p>;
  else if (!root) body = null;
  else if (view === 'search')
    body = (
      <FolderSearch
        key={`${sourceKey(root.source)}\n${root.path}`}
        root={{ source: root.source, path: root.path }}
        focus={focusNonce > 0}
      />
    );
  else body = <FilesPane term={term} root={root} cwd={cwd} focusNonce={focusNonce} />;

  return (
    <aside
      aria-label={t('explorer.label')}
      data-explorer
      ref={panel}
      className={cn('bg-surface-1/60 flex min-h-0 flex-col', className)}
    >
      <div
        role="tablist"
        aria-label={t('explorer.label')}
        className="flex h-11 shrink-0 items-center gap-1 border-b border-[var(--border)] px-2"
      >
        <ViewTab view="files" label={t('explorer.files')} icon={<FolderTree />} />
        <ViewTab view="search" label={t('explorer.search')} icon={<Search />} />
        <span className="flex-1" />
        <IconButton
          label={t('explorer.close')}
          onClick={() => {
            useExplorer.getState().setOpen(false);
            if (term) terminalRegistry.get(term.id)?.focus();
          }}
        >
          <X />
        </IconButton>
      </div>
      {body}
    </aside>
  );
}

/** The explorer as a resizable column on the left of a terminal tab. */
export function ExplorerSidebar() {
  const width = useExplorer((s) => s.width);
  const onPointerDown = (ev: React.PointerEvent<HTMLDivElement>) => {
    ev.preventDefault();
    const startX = ev.clientX;
    const startWidth = useExplorer.getState().width;
    const move = (m: PointerEvent) =>
      useExplorer.getState().setWidth(startWidth + m.clientX - startX);
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return (
    <div className="relative flex shrink-0 border-r border-[var(--border)]" style={{ width }}>
      <ProjectExplorer className="min-w-0 flex-1" />
      {/* A pointer-only splitter (the width is also kept between sessions). */}
      <div
        onPointerDown={onPointerDown}
        className="hover:bg-accent/40 absolute inset-y-0 -right-[3px] z-10 w-[6px] cursor-col-resize transition-colors"
      />
    </div>
  );
}
