// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The project explorer: a panel on the left of terminal and editor tabs (toggled
 * from the tab bar or with Mod+\) that shows the folder the active terminal is in, on this
 * device or on the terminal's host, and follows it as it changes directory; in a tab without a
 * terminal, the folder of its editor. Its top bar switches between the files (with a search
 * field above them: file names and find in files), source control (changes of the repository),
 * problems (of the open files) and outline (of the file the editor shows). Files open beside
 * the terminal, as a split; folders expand.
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
  CircleAlert,
  Copy,
  CornerDownRight,
  FilePlus,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderTree,
  GitBranch,
  ListTree,
  LocateFixed,
  MoreHorizontal,
  RefreshCw,
  SquareTerminal,
  TextCursorInput,
  TextSearch,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Tooltip } from '@/components/ui/controls';
import { DenseMenusProvider, DropdownMenu, type MenuItemDef } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import i18n from '@/lib/i18n';
import { commands, type FileEntry, type FsSource } from '@/lib/ipc';
import { beginLayoutDrag } from '@/lib/layoutDrag';
import { formatShortcut, usePlatform } from '@/lib/platform';
import { useApp, type EditorTab, type FileRef, type TerminalTab } from '@/stores/app';

import { GitPanel } from '../editor/git/GitPanel';
import { decorationFor, refreshGit, repoFor, useGit } from '../editor/git/status';
import { useGitWatch } from '../editor/git/watch';
import { openInEditor } from '../editor/open';
import { holds } from '../editor/openTarget';
import { OutlinePanel } from '../editor/OutlinePanel';
import { ProblemsPanel } from '../editor/ProblemsPanel';
import { UsagesPanel } from '../editor/refactor/UsagesPanel';
import { useUsages } from '../editor/refactor/usages';
import { quotePath, windowsShell } from '../editor/run';
import { sourceKey, useEditor } from '../editor/store';
import { copyText, createFile, createFolder, revealInFileExplorer } from '../files/actions';
import { collapseAll, FileTree, refreshTree, type EntryDecoration } from '../files/FileTree';
import { actionFor, primaryBinding, useKeymap, type ShortcutId } from '../palette/shortcuts';
import { parentDir } from '../sftp/paths';
import { terminalCwd, useTerminalCwd } from '../terminal/cwdStore';
import { sourcesOf } from '../terminal/fileLinks';
import { sendInput, terminalRegistry } from '../terminal/registry';
import { arrowFocus } from '../focus/arrowFocus';
import { focusPaneElement } from '../workspaces/paneFocus';
import { explorerOwner } from './context';
import { entryMenu } from './entryMenu';
import { ExplorerSearch } from './ExplorerSearch';
import { relativeTo } from './relative';
import { clampExplorerWidth, useExplorer, type ExplorerView } from './store';

/**
 * What the explorer follows: the terminal of the active tab (the focused pane of a split, or
 * the split's terminal pane focused last) and the editor pane files open in.
 */
export function useExplorerOwner(): { term: TerminalTab | null; editor: EditorTab | null } {
  const term = useApp((s) => explorerOwner(s.tabs, s.activeTab).term);
  const editor = useApp((s) => explorerOwner(s.tabs, s.activeTab).editor);
  return { term, editor };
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

/** The folder of editor pane `id` (its root, else the folder of its file). */
function useEditorFolder(id: string | null): FileRef | null {
  const root = useEditor((s) => (id ? s.panes[id]?.root : null));
  const ref = useEditor((s) => {
    const p = id ? s.panes[id] : undefined;
    return p?.active ? s.docs[p.active]?.ref : null;
  });
  if (root) return root;
  return ref ? { source: ref.source, path: parentDir(ref.path) ?? ref.path } : null;
}

function useRoot(
  term: TerminalTab | null,
  editor: EditorTab | null,
): {
  root: Root | null;
  cwd: string | null;
  source: FsSource | null;
} {
  const termSource = term ? (sourcesOf(term)[0] ?? null) : null;
  const cwd = useCwd(term);
  const pinned = useExplorer((s) => s.pinned);
  const folder = useEditorFolder(term ? null : (editor?.id ?? null));
  // Without a reported directory: the home folder of the machine.
  const home = useQuery({
    queryKey: ['explorerHome', termSource ? sourceKey(termSource) : 'none'],
    queryFn: async () => (termSource ? (await commands.fsList(termSource, null)).path : null),
    enabled: Boolean(termSource) && !cwd,
    staleTime: Infinity,
    retry: false,
  });
  const owner = term ?? editor;
  if (owner && pinned?.terminal === owner.id && pinned.cwd === cwd)
    return {
      root: { source: pinned.source, path: pinned.path, pinned: true },
      cwd,
      source: pinned.source,
    };
  if (!term) {
    // No terminal: the editor's folder.
    return {
      root: folder ? { source: folder.source, path: folder.path, pinned: false } : null,
      cwd: null,
      source: folder?.source ?? null,
    };
  }
  if (!termSource) return { root: null, cwd, source: null };
  const path = cwd ?? home.data ?? null;
  return {
    root: path ? { source: termSource, path, pinned: false } : null,
    cwd,
    source: termSource,
  };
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

function ViewTab({
  view,
  label,
  icon,
  badge,
  shortcut,
}: {
  view: ExplorerView;
  label: string;
  icon: ReactNode;
  badge?: number | undefined;
  shortcut?: ShortcutId;
}) {
  const current = useExplorer((s) => s.view);
  const platform = usePlatform();
  const key = useKeymap((s) => (shortcut ? primaryBinding(s.keymap, shortcut) : undefined));
  const tip = key ? `${label} (${formatShortcut(platform, key)})` : label;
  const count = badge && badge > 0 ? (badge > 99 ? '99+' : String(badge)) : null;
  return (
    <Tooltip content={tip}>
      <button
        type="button"
        role="tab"
        aria-label={count ? `${label}, ${count}` : label}
        aria-selected={current === view}
        data-view={view}
        onClick={() => useExplorer.getState().setView(view)}
        className={cn(
          'relative flex size-8 items-center justify-center rounded-[9px] transition-colors [&>svg]:size-[17px]',
          current === view
            ? 'bg-text/[0.09] text-accent-text'
            : 'text-muted hover:bg-text/[0.05] hover:text-text',
        )}
      >
        {icon}
        {count ? (
          <span
            aria-hidden
            className={cn(
              'absolute top-0 right-0 flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-1 text-[9px] leading-none font-bold tabular-nums',
              view === 'problems' ? 'bg-danger text-danger-fg' : 'bg-accent text-accent-fg',
            )}
          >
            {count}
          </span>
        ) : null}
      </button>
    </Tooltip>
  );
}

function FilesPane({
  term,
  editor,
  root,
  cwd,
  focusNonce,
}: {
  term: TerminalTab | null;
  editor: EditorTab | null;
  root: Root;
  cwd: string | null;
  focusNonce: number;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const reveal = useExplorer((s) => s.reveal);
  // While the search field has text, its results show instead of the tree (kept as it is).
  const searching = useExplorer((s) => s.query.trim() !== '');
  const [compareWith, setCompareWith] = useState<FileRef | null>(null);
  // The folder collapsed to its top row (until another folder is shown).
  const [collapsedRoot, setCollapsedRoot] = useState<string | null>(null);
  const collapsed = collapsedRoot === root.path;
  const box = useRef<HTMLDivElement>(null);
  const { source } = root;
  const treeId = `explorer:${sourceKey(source)}:${root.path}`;
  const windows = windowsShell(source);
  const quote = (p: string) => quotePath(p, windows);
  const owner = term ?? editor;
  const near = term?.id ?? editor?.id;
  const opts = near ? { near } : {};

  // The file the editor shows is selected; a file to reveal wins.
  const shown = useEditor((s) => {
    const p = editor ? s.panes[editor.id] : undefined;
    return p?.active ? (s.docs[p.active]?.ref ?? null) : null;
  });
  const here = { source, path: root.path };
  const target =
    reveal && holds(here, reveal) ? reveal : shown && holds(here, shown) ? shown : null;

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

  // Opened from the keyboard: the tree takes it (find in files: the search field).
  useEffect(() => {
    if (focusNonce > 0 && !useExplorer.getState().focusSearch)
      box.current?.querySelector<HTMLElement>('[data-tree-dir]')?.focus();
  }, [focusNonce]);

  const pin = (path: string) =>
    owner ? useExplorer.getState().pin({ terminal: owner.id, cwd, source, path }) : undefined;

  const terminalItems = (e: FileEntry): MenuItemDef[] =>
    term
      ? [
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
            onSelect: () => void copyText(relativeTo(cwd ?? root.path, e.path)),
          },
          { separator: true },
        ]
      : [
          {
            label: t('explorer.copyRelativePath'),
            icon: <Copy />,
            onSelect: () => void copyText(relativeTo(root.path, e.path)),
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
          if (p) openInEditor({ source, path: p, ...opts });
        }),
    },
    {
      label: t('sftp.newFolder'),
      icon: <FolderPlus />,
      onSelect: () => void createFolder(source, root.path),
    },
    { separator: true },
    {
      label: t('files.revealInExplorer'),
      icon: <FolderOpen />,
      onSelect: () => revealInFileExplorer(source, root.path),
    },
    {
      label: t('files.copyPath'),
      icon: <Copy />,
      onSelect: () => void copyText(root.path),
    },
    ...(term
      ? [
          {
            label: t('explorer.cdHere'),
            icon: <SquareTerminal />,
            onSelect: () => typeInTerminal(term.id, `cd ${quote(root.path)}\r`),
          },
        ]
      : []),
  ];

  return (
    <div ref={box} className="flex min-h-0 flex-1 flex-col">
      <ExplorerSearch root={here} near={near} />
      {/* The folder itself, as the open top node of the tree (its actions show on hover). */}
      <div
        className={cn(
          'group/root hover:bg-text/[0.04] mx-1 mt-1 flex h-8 shrink-0 items-center gap-0.5 rounded-md pr-0.5 pl-1.5',
          searching && 'hidden',
        )}
      >
        {/* Collapses the folder to its top row (its subfolders stay expanded underneath). */}
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-label={
            collapsed ? t('explorer.expandRoot', { name }) : t('explorer.collapseRoot', { name })
          }
          onClick={() => setCollapsedRoot(collapsed ? null : root.path)}
          className="flex h-full min-w-0 flex-1 items-center rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          <ChevronDown
            className={cn(
              'text-subtle size-3.5 shrink-0 transition-transform',
              collapsed && '-rotate-90',
            )}
            aria-hidden
          />
          {collapsed ? (
            <Folder className="text-accent-text ml-1 size-4 shrink-0" aria-hidden />
          ) : (
            <FolderOpen className="text-accent-text ml-1 size-4 shrink-0" aria-hidden />
          )}
          <span
            className="text-text ml-1.5 min-w-0 flex-1 truncate text-[13px] font-semibold"
            title={root.path}
            data-explorer-root={root.path}
          >
            {name}
          </span>
        </button>
        {root.pinned ? (
          <IconButton
            label={term ? t('explorer.followTerminal') : t('explorer.followEditor')}
            onClick={() => useExplorer.getState().pin(null)}
          >
            <LocateFixed />
          </IconButton>
        ) : null}
        <div className="flex items-center gap-0.5 opacity-0 transition-opacity group-focus-within/root:opacity-100 group-hover/root:opacity-100">
          {up && owner ? (
            <IconButton label={t('explorer.up')} onClick={() => pin(up)}>
              <ArrowUp />
            </IconButton>
          ) : null}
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
        selected={target?.path ?? null}
        reveal={target?.path ?? null}
        className={cn('flex-1 pl-3.5', (searching || collapsed) && 'hidden')}
        onOpen={(e, how) => openInEditor({ source, path: e.path, preview: how.preview, ...opts })}
        menuFor={(e) => [
          ...terminalItems(e),
          ...entryMenu(source, e, {
            near,
            showFolder: owner ? pin : undefined,
            compareWith,
            setCompareWith,
          }),
        ]}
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

/** Errors and warnings of the open files, and changed files of the shown folder's repository. */
function useBadges(root: Root | null): { problems: number; changes: number } {
  const problems = useEditor((s) => s.problemCount);
  const changes = useGit((s) =>
    root ? (repoFor(root.source, root.path, s.repos)?.status.files.length ?? 0) : 0,
  );
  return { problems, changes };
}

/** The project explorer (files, git, search, usages); its menus are the compact ones. */
export function ProjectExplorer(props: { className?: string }) {
  return (
    <DenseMenusProvider>
      <ProjectExplorerBody {...props} />
    </DenseMenusProvider>
  );
}

/** The explorer's panel: its views, for the active terminal (or editor). */
function ProjectExplorerBody({ className }: { className?: string }) {
  const { t } = useTranslation();
  const { term, editor } = useExplorerOwner();
  const view = useExplorer((s) => s.view);
  const open = useExplorer((s) => s.open);
  const focusNonce = useExplorer((s) => s.focusNonce);
  const { root, cwd, source } = useRoot(term, editor);
  const badges = useBadges(root);
  // The usages view's tab shows once there is something in it (as IntelliJ's Find window).
  const usagesShown = useUsages((s) => s.result !== null || s.busy !== null);
  const panel = useRef<HTMLElement>(null);
  const backTo = term?.id ?? editor?.id ?? null;
  const near = backTo ?? undefined;
  const rootRef: FileRef | null = root ? { source: root.source, path: root.path } : null;

  // Git status of the folder while the source control view shows.
  useGitWatch(rootRef, [], open && view === 'git');

  // A file to reveal is shown once; the tree keeps it expanded.
  const reveal = useExplorer((s) => s.reveal);
  useEffect(() => {
    if (!reveal) return;
    const timer = setTimeout(() => useExplorer.getState().setReveal(null), 1500);
    return () => clearTimeout(timer);
  }, [reveal]);

  // Keys inside the panel: its shortcut closes it, Esc gives the keyboard back to the terminal
  // (or editor).
  useEffect(() => {
    const el = panel.current;
    if (!el || !backTo) return;
    const back = () => focusPaneElement(backTo);
    const onKey = (e: KeyboardEvent) => {
      const { keymap, apple } = useKeymap.getState();
      const explorer = useExplorer.getState();
      // The panel's keys from the terminal (its shortcut) and from the editor (the sidebar's
      // views) work in it too: they toggle it or switch its view.
      // (A key can mean something else in the other scope: Ctrl+B bookmarks a terminal block.)
      const panelKeys = new Set<string>([
        'fileExplorer',
        'toggleSidebar',
        'explorer',
        'sourceControl',
        'problems',
        'findInFiles',
      ]);
      const action = [
        actionFor(e, keymap, apple, 'terminal'),
        actionFor(e, keymap, apple, 'editor'),
      ].find((a) => a !== null && panelKeys.has(a));
      const close = () => {
        explorer.setOpen(false);
        back();
      };
      const toView = (view: 'files' | 'git' | 'problems') =>
        explorer.view === view ? close() : explorer.show(view, true);
      let handled = true;
      switch (action) {
        case 'fileExplorer':
        case 'toggleSidebar':
          close();
          break;
        case 'explorer':
          toView('files');
          break;
        case 'sourceControl':
          toView('git');
          break;
        case 'problems':
          toView('problems');
          break;
        // Find in files from inside the panel: the search field.
        case 'findInFiles':
          explorer.findInFiles();
          break;
        default:
          handled = false;
      }
      if (handled) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if ((e.target as HTMLElement).closest('input, textarea, [role="menu"]')) return;
      e.preventDefault();
      back();
    };
    el.addEventListener('keydown', onKey);
    return () => el.removeEventListener('keydown', onKey);
  }, [backTo]);

  const hint = (text: string) => <p className="text-subtle px-3 py-2 text-[12.5px]">{text}</p>;
  let body: ReactNode;
  if (view === 'problems') body = <ProblemsPanel near={near} />;
  else if (view === 'outline') body = <OutlinePanel paneId={editor?.id ?? null} />;
  else if (view === 'usages') body = <UsagesPanel />;
  else if (!term && !editor) body = hint(t('explorer.noTerminal'));
  else if (!source) body = hint(t('explorer.notReachable'));
  else if (!root) body = null;
  else if (view === 'git') body = <GitPanel root={rootRef} near={near} />;
  else
    body = <FilesPane term={term} editor={editor} root={root} cwd={cwd} focusNonce={focusNonce} />;

  return (
    <aside
      aria-label={t('explorer.label')}
      data-explorer
      ref={panel}
      className={cn('bg-surface-1/60 flex min-h-0 flex-col', className)}
    >
      {/* The views in it take the keyboard, not the list itself. */}
      {/* eslint-disable-next-line jsx-a11y/interactive-supports-focus */}
      <div
        role="tablist"
        aria-label={t('explorer.label')}
        // ←/→ move between the views (Enter or Space shows one).
        onKeyDown={(e) => arrowFocus(e, e.currentTarget, '[role="tab"]', 'horizontal')}
        className="flex h-11 shrink-0 items-center gap-0.5 border-b border-[var(--border)] px-2"
      >
        <ViewTab
          view="files"
          label={t('explorer.files')}
          icon={<FolderTree />}
          shortcut="toggleSidebar"
        />
        <ViewTab
          view="git"
          label={t('explorer.git')}
          icon={<GitBranch />}
          badge={badges.changes}
          shortcut="sourceControl"
        />
        <ViewTab
          view="problems"
          label={t('explorer.problems')}
          icon={<CircleAlert />}
          badge={badges.problems}
          shortcut="problems"
        />
        <ViewTab view="outline" label={t('explorer.outline')} icon={<ListTree />} />
        {usagesShown || view === 'usages' ? (
          <ViewTab
            view="usages"
            label={t('refactor.usages')}
            icon={<TextSearch />}
            shortcut="findUsages"
          />
        ) : null}
        <span className="flex-1" />
        <IconButton
          label={t('explorer.close')}
          onClick={() => {
            useExplorer.getState().setOpen(false);
            if (backTo) focusPaneElement(backTo);
          }}
        >
          <X />
        </IconButton>
      </div>
      {body}
    </aside>
  );
}

/** The explorer as a resizable column on the left of a terminal or editor tab. */
export function ExplorerSidebar() {
  const width = useExplorer((s) => s.width);
  const ref = useRef<HTMLDivElement>(null);
  const onPointerDown = (ev: React.PointerEvent<HTMLDivElement>) => {
    const column = ref.current;
    if (ev.button !== 0 || !column) return;
    ev.preventDefault();
    ev.currentTarget.setPointerCapture(ev.pointerId);
    const startX = ev.clientX;
    const startWidth = useExplorer.getState().width;
    let next = startWidth;
    // While dragging only the column's own width changes (on the DOM): the stored width
    // re-renders the explorer and is written to disk, so it is set once, on release.
    const move = (m: PointerEvent) => {
      next = clampExplorerWidth(startWidth + m.clientX - startX);
      column.style.width = `${String(next)}px`;
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (next !== startWidth) useExplorer.getState().setWidth(next);
      endDrag();
    };
    // Terminals beside it fit their new size (and editors lay out) once, when the drag ends.
    const endDrag = beginLayoutDrag('x');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  return (
    <div
      ref={ref}
      // F6 comes here (features/focus): back to where the keyboard was in it, else the tree.
      data-region="explorer"
      data-region-target='[role="tree"] [role="treeitem"][tabindex="0"], [role="tree"], [role="tab"][aria-selected="true"]'
      className="relative flex shrink-0 border-r border-[var(--border)]"
      style={{ width }}
    >
      <ProjectExplorer className="min-w-0 flex-1" />
      {/* A pointer-only splitter (the width is also kept between sessions). */}
      <div
        onPointerDown={onPointerDown}
        className="hover:bg-accent/40 absolute inset-y-0 -right-[3px] z-10 w-[6px] cursor-col-resize transition-colors"
      />
    </div>
  );
}
