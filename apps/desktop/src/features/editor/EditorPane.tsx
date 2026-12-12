// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * An editor pane: a pane of a split (or a tab of its own) showing one file at a
 * time. Its header shows the file's name in the middle, or — with several files — their tabs
 * (drag one onto the tab bar for a tab of its own, onto another pane to move it there); at the
 * right the pane's menu (⋮) and close. Below: notices (changed on disk…), the file in the viewer
 * that fits it, and a slim status line. Handles the editor's keyboard shortcuts, notices files
 * changed on disk and takes files dropped from the system's file manager.
 */
import {
  ArrowRightToLine,
  Binary,
  Check,
  CheckCheck,
  Clipboard,
  ClipboardCopy,
  Columns2,
  Copy,
  Eye,
  FileDiff,
  FileText,
  FolderSearch,
  FolderOpen,
  GitCompare,
  GitPullRequest,
  GitPullRequestCreate,
  History,
  Link,
  Pin,
  RefreshCw,
  Rows2,
  Save,
  ScrollText,
  SquareTerminal,
  SquareX,
  X,
} from 'lucide-react';
import type { TFunction } from 'i18next';
import { useEffect, useMemo, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { ContextMenu, DenseMenusProvider, type MenuItemDef } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import { useActiveTheme } from '@/features/appearance/resolve';
import { useSettings } from '@/lib/queries';
import { useApp, type EditorTab, type WorkspaceTab } from '@/stores/app';

import { revealInExplorer } from '../explorer/context';
import { relativeTo } from '../explorer/relative';
import { useExplorer, type ExplorerView } from '../explorer/store';
import { copyText, revealInFileExplorer } from '../files/actions';
import { arrowFocus } from '../focus/arrowFocus';
import { EntryIcon } from '../files/fileIcons';
import { TONE_TEXT } from '../files/FileTree';
import { registerEditorPane } from '../palette/keyTargets';
import { actionFor, editorKeeps, useKeymap, type ShortcutId } from '../palette/shortcuts';
import { parentDir } from '../sftp/paths';
import { DEFAULT_TERMINAL_SETTINGS, type TerminalSettings } from '../terminal/settings';
import { splitPane } from '../terminal/tabActions';
import type { PaneLook } from '../terminal/terminalTheme';
import { PaneActions, splitItems, useShortcutLabel } from '../workspaces/PaneActions';
import { endedDrag, startDrag } from '../workspaces/paneDrag';

import { askAi } from './ai/session';
import { editorOfPane } from './CodeEditor';
import { compareWithFile, openDiffWithClipboard, openDiffWithDisk } from './diff';
import {
  autoSaveAll,
  autoSaveDoc,
  checkOnDisk,
  closeDoc,
  closeDocs,
  modelOf,
  reloadDoc,
  saveAll,
  saveDoc,
  switchViewer,
} from './documents';
import { hasSource, isTextual, viewerFor } from './fileTypes';
import { comparableWithHead, compareWithHead, openFileHistory } from './git/actions';
import { openPathOnGitHub, useGitHubOf } from './github/github';
import { GitHubMark } from './github/GitHubMark';
import { findUsages, renameSymbol } from './refactor/usages';
import { GitLetter } from './git/GitLetter';
import { useGitGutters } from './git/gutter';
import { fileStatus, repoFor, useFileDecoration, useGit } from './git/status';
import { useGitWatch } from './git/watch';
import { startLsp } from './lsp/manager';
import { loadMonaco } from './monaco/loader';
import { applyTheme, editorBackdrop, type ThemeInput } from './monaco/theme';
import { newFile, openInEditor } from './open';
import { listenEditorDrops, useEditorDrop } from './osDrop';
import { pickFile } from './pickers';
import { watchProblems } from './problems';
import { runFile, runSelection } from './run';
import { StatusLine } from './StatusBar';
import {
  ensurePane,
  pinDoc,
  showDoc,
  useEditor,
  type EditorDoc,
  type EditorPaneState,
} from './store';
import { toggleEditorTerminal } from './terminal';
import { DocViewer } from './viewers/DocViewer';
import { useWaiting } from './waiters';

/** How often visible documents are compared with their files (milliseconds). */
const DISK_POLL = 4000;

/** The theme input for the current app and terminal settings. */
export function useThemeInput(): ThemeInput {
  const theme = useActiveTheme();
  const { settings: terminal } = useSettings<TerminalSettings>(
    'terminal',
    DEFAULT_TERMINAL_SETTINGS,
  );
  return useMemo(
    () => ({
      scheme: theme.scheme,
      theme,
      terminalTheme: terminal.theme,
    }),
    [theme, terminal.theme],
  );
}

/** Keeps Monaco's theme in line with the app; returns the editor's backdrop (CSS). */
export function useEditorTheme(): string {
  const input = useThemeInput();
  useEffect(() => {
    let cancelled = false;
    // The app sets the theme's tokens in its own effect, which runs after this one:
    // read the design tokens on the next frame.
    const raf = requestAnimationFrame(() => {
      void loadMonaco().then((m) => {
        watchProblems(m);
        startLsp(m);
        if (!cancelled) applyTheme(m, input);
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [input]);
  return editorBackdrop(input);
}

/**
 * What the pane around an editor is drawn as (`terminalPane`): clear where the code is drawn on
 * a transparent backdrop, as a terminal's text can be; otherwise a panel. `on`: whether the
 * pane is an editor's (hooks run either way).
 */
export function useEditorPaneLook(on: boolean): PaneLook | null {
  const input = useThemeInput();
  return on && editorBackdrop(input) === 'transparent' ? CLEAR_PANE : null;
}

const CLEAR_PANE: PaneLook = { kind: 'clear' };

/**
 * For each document whose name another one shares, the shortest trailing part of its folder
 * that tells them apart (`src` vs `tests`, `a/lib` vs `b/lib`).
 */
export function distinctFolders(docs: EditorDoc[]): Record<string, string> {
  const out: Record<string, string> = {};
  const byName = new Map<string, EditorDoc[]>();
  for (const d of docs) byName.set(d.name, [...(byName.get(d.name) ?? []), d]);
  for (const same of byName.values()) {
    if (same.length < 2) continue;
    const parts = same.map((d) => (d.ref?.path ?? '').split(/[\\/]/).filter(Boolean).slice(0, -1));
    const depth = Math.max(...parts.map((p) => p.length));
    for (let n = 1; n <= Math.max(1, depth); n++) {
      const labels = parts.map((p) => p.slice(-n).join('/'));
      if (new Set(labels).size === labels.length || n >= depth) {
        same.forEach((d, i) => {
          const label = labels[i];
          if (label) out[d.id] = label;
        });
        break;
      }
    }
  }
  return out;
}

/** Opens the project explorer on `view`, or closes it if it shows that view already. */
/**
 * Shows the project explorer's view `view`, or hides the explorer when it shows it. With
 * `focus` (the view keys, as in VS Code) the keyboard moves into it; the sidebar key leaves the
 * keyboard in the editor.
 */
/** A document's icon in its tab: the file type's, or what the document is. */
function DocIcon({ doc }: { doc: EditorDoc }) {
  if (doc.viewer === 'pull') return <GitPullRequest className="text-success size-3.5 shrink-0" />;
  if (doc.viewer === 'newPull')
    return <GitPullRequestCreate className="text-accent-text size-3.5 shrink-0" />;
  return (
    <EntryIcon name={doc.name} kind="file" path={doc.ref?.path} className="size-3.5 shrink-0" />
  );
}

function toggleExplorer(view: ExplorerView, focus = true): void {
  const e = useExplorer.getState();
  if (e.open && e.view === view) e.setOpen(false);
  else e.show(view, focus);
}

// --- Menus ------------------------------------------------------------------------------------

/** The menu of a file's tab: close it (or others), keep it open, split, copy its path… */
function docMenu(
  t: (k: string) => string,
  paneId: string,
  pane: EditorPaneState,
  doc: EditorDoc,
  shortcut: ReturnType<typeof useShortcutLabel>,
): MenuItemDef[] {
  const others = pane.docs.filter((d) => d !== doc.id);
  const right = pane.docs.slice(pane.docs.indexOf(doc.id) + 1);
  return [
    {
      label: t('editor.close'),
      icon: <X />,
      shortcut: shortcut('closeTab'),
      onSelect: () => void closeDoc(paneId, doc.id),
    },
    {
      label: t('tabs.closeOthers'),
      icon: <SquareX />,
      disabled: others.length === 0,
      onSelect: () => void closeDocs(paneId, others),
    },
    {
      label: t('tabs.closeRight'),
      icon: <ArrowRightToLine />,
      disabled: right.length === 0,
      onSelect: () => void closeDocs(paneId, right),
    },
    ...(pane.preview === doc.id
      ? [{ label: t('editor.keepOpen'), icon: <Pin />, onSelect: () => pinDoc(paneId, doc.id) }]
      : []),
    { separator: true },
    {
      label: t('editor.splitRight'),
      icon: <Columns2 />,
      shortcut: shortcut('splitEditor'),
      onSelect: () => {
        showDoc(paneId, doc.id, false);
        splitPane(paneId, 'right');
      },
    },
    ...(doc.ref
      ? [
          { separator: true as const },
          {
            label: t('files.copyPath'),
            icon: <Copy />,
            onSelect: () => void copyText(doc.ref?.path ?? ''),
          },
          {
            label: t('editor.revealInExplorer'),
            icon: <FolderSearch />,
            onSelect: () => {
              if (doc.ref) revealInExplorer(doc.ref);
            },
          },
        ]
      : []),
  ];
}

/** Switching the viewer of `doc` (its source as text, a log view, the fitting viewer…). */
function viewerItems(t: TFunction, doc: EditorDoc) {
  const items: MenuItemDef[] = [];
  const fitting = viewerFor(doc.name);
  if (doc.ref && doc.viewer !== 'diff' && !doc.binary && fitting !== doc.viewer) {
    items.push({
      label: t('editor.openWithViewer', { viewer: t(`viewer.kinds.${fitting}`) }),
      icon: <Eye />,
      onSelect: () => switchViewer(doc.id, fitting),
    });
  }
  if (
    doc.ref &&
    !doc.binary &&
    (doc.viewer === 'text' || doc.viewer === 'markdown' || doc.viewer === 'table')
  ) {
    items.push({
      label: t('log.openAsLog'),
      icon: <ScrollText />,
      onSelect: () => switchViewer(doc.id, 'log'),
    });
  }
  if (doc.ref && doc.viewer === 'archive') {
    items.push({
      label: t('archive.openAsHex'),
      icon: <Binary />,
      onSelect: () => switchViewer(doc.id, 'hex'),
    });
  }
  if (
    doc.viewer !== 'text' &&
    doc.viewer !== 'diff' &&
    doc.viewer !== 'merge' &&
    doc.viewer !== 'pull' &&
    doc.viewer !== 'newPull' &&
    !doc.tooLarge &&
    hasSource(doc.name, doc.viewer)
  ) {
    items.push({
      label: t('editor.openAsText'),
      icon: <FileText />,
      onSelect: () => switchViewer(doc.id, 'text'),
    });
  }
  return items;
}

/** The pane's menu (⋮): close files, split, maximize, the file's path and comparisons. */
function paneMenu(
  t: TFunction,
  tab: EditorTab,
  ws: WorkspaceTab | null,
  pane: EditorPaneState,
  doc: EditorDoc | undefined,
  shortcut: ReturnType<typeof useShortcutLabel>,
  /** Whether the file has changes against its last commit. */
  changed: boolean,
  /** Whether the file is in a repository on GitHub (and tracked there). */
  onGitHub: boolean,
): MenuItemDef[] {
  const docs = useEditor.getState().docs;
  const ref = doc?.ref ?? null;
  const relative = ref && pane.root ? relativeTo(pane.root.path, ref.path) : null;
  return [
    {
      label: t('editor.closeSaved'),
      icon: <CheckCheck />,
      onSelect: () =>
        void closeDocs(
          tab.id,
          pane.docs.filter((d) => !docs[d]?.dirty),
        ),
    },
    {
      label: t('editor.closeAll'),
      icon: <SquareX />,
      onSelect: () => void closeDocs(tab.id, pane.docs),
    },
    { separator: true },
    {
      label: t('shortcuts.splitRight'),
      icon: <Columns2 />,
      shortcut: shortcut('splitEditor'),
      onSelect: () => splitPane(tab.id, 'right'),
    },
    {
      label: t('shortcuts.splitDown'),
      icon: <Rows2 />,
      onSelect: () => splitPane(tab.id, 'bottom'),
    },
    {
      label: t('panes.splitRightTerminal'),
      icon: <SquareTerminal />,
      onSelect: () => splitPane(tab.id, 'right', 'terminal'),
    },
    {
      label: t('panes.splitDownTerminal'),
      icon: <SquareTerminal />,
      onSelect: () => splitPane(tab.id, 'bottom', 'terminal'),
    },
    ...splitItems(t, ws, tab.id, shortcut),
    ...(ref
      ? [
          { separator: true as const },
          {
            label: t('files.copyPath'),
            icon: <Copy />,
            onSelect: () => void copyText(ref.path),
          },
          ...(relative && relative !== ref.path
            ? [
                {
                  label: t('explorer.copyRelativePath'),
                  icon: <ClipboardCopy />,
                  onSelect: () => void copyText(relative),
                },
              ]
            : []),
          {
            label: t('editor.revealInExplorer'),
            icon: <FolderSearch />,
            onSelect: () => revealInExplorer(ref),
          },
          {
            label: t('files.revealInExplorer'),
            icon: <FolderOpen />,
            onSelect: () => revealInFileExplorer(ref.source, parentDir(ref.path) ?? ref.path),
          },
        ]
      : []),
    ...(doc
      ? [
          { separator: true as const },
          ...(ref
            ? [
                {
                  label: t('editor.compareWithDisk'),
                  icon: <GitCompare />,
                  disabled: !doc.dirty,
                  onSelect: () => void openDiffWithDisk(doc.id, tab.id),
                },
              ]
            : []),
          ...(modelOf(doc.id)
            ? [
                {
                  label: t('editor.compareWithClipboard'),
                  icon: <Clipboard />,
                  onSelect: () => void openDiffWithClipboard(doc.id, tab.id),
                },
                ...(ref
                  ? [
                      {
                        label: t('editor.compareWithFile'),
                        icon: <FileDiff />,
                        onSelect: () => void compareWithFile(doc.id, tab.id),
                      },
                    ]
                  : []),
              ]
            : []),
          ...(ref && changed && isTextual(doc.viewer)
            ? [
                {
                  label: t('git.compareWithHead'),
                  icon: <FileDiff />,
                  onSelect: () => void compareWithHead(ref, tab.id),
                },
              ]
            : []),
          ...(ref && isTextual(doc.viewer)
            ? [
                {
                  label: t('git.fileHistory'),
                  icon: <History />,
                  onSelect: () => openFileHistory(tab.id),
                },
              ]
            : []),
          ...(ref && onGitHub
            ? [
                {
                  label: t('github.openOnGitHub'),
                  icon: <GitHubMark />,
                  onSelect: () => void openPathOnGitHub(ref),
                },
                {
                  label: t('github.copyLink'),
                  icon: <Link />,
                  onSelect: () => void openPathOnGitHub(ref, { copy: true }),
                },
              ]
            : []),
          ...viewerItems(t, doc),
        ]
      : []),
  ];
}

// --- Header -----------------------------------------------------------------------------------

/** The tab of one file in the header of a pane that shows several. */
function DocTab({
  tab,
  pane,
  doc,
  folder,
  items,
}: {
  tab: EditorTab;
  pane: EditorPaneState;
  doc: EditorDoc;
  folder?: string | undefined;
  items: MenuItemDef[];
}) {
  const { t } = useTranslation();
  const git = useFileDecoration(doc.ref);
  const active = pane.active === doc.id;
  const preview = pane.preview === doc.id;
  const close = () => void closeDoc(tab.id, doc.id);
  return (
    <ContextMenu items={items}>
      <div
        className={cn(
          'group/doc relative flex h-full max-w-56 min-w-0 shrink-0 items-center border-r border-[var(--border)] pr-1 text-[12px] font-medium transition-colors',
          active ? 'bg-text/[0.06] text-text' : 'text-muted hover:bg-text/[0.03] hover:text-text',
        )}
      >
        {active ? <span aria-hidden className="bg-accent absolute inset-x-0 top-0 h-px" /> : null}
        <div
          role="tab"
          aria-selected={active}
          tabIndex={active ? 0 : -1}
          data-doc-tab={doc.id}
          data-doc-drag
          data-dirty={doc.dirty || undefined}
          title={doc.ref?.path ?? doc.name}
          onPointerDown={(e) =>
            startDrag(e, {
              kind: 'doc',
              id: tab.id,
              paneId: tab.id,
              docId: doc.id,
              title: doc.name,
            })
          }
          onClick={() => {
            if (!endedDrag()) showDoc(tab.id, doc.id, preview);
          }}
          onDoubleClick={() => pinDoc(tab.id, doc.id)}
          onAuxClick={(e) => {
            if (e.button === 1) {
              e.preventDefault();
              close();
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') showDoc(tab.id, doc.id, preview);
            // Delete closes the focused tab (its close button is for the pointer).
            if (e.key === 'Delete') {
              e.preventDefault();
              close();
            }
          }}
          className="flex h-full min-w-0 cursor-default items-center gap-1.5 pr-1 pl-2.5 outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-inset"
        >
          <DocIcon doc={doc} />
          <span className={cn('min-w-0 truncate', preview && 'italic', git && TONE_TEXT[git.tone])}>
            {doc.name}
            {folder ? (
              <span className="text-subtle ml-1.5 text-[11px] font-normal not-italic">
                {folder}
              </span>
            ) : null}
          </span>
          {git ? <GitLetter change={git.change} className="shrink-0" /> : null}
        </div>
        {/* For the pointer: the tab closes with Delete, Mod+W or its menu from the keyboard. */}
        <button
          type="button"
          tabIndex={-1}
          aria-hidden
          title={t('editor.closeNamed', { name: doc.name })}
          data-close-doc={doc.name}
          onClick={(e) => {
            e.stopPropagation();
            close();
          }}
          className={cn(
            'text-subtle hover:bg-text/[0.08] hover:text-text relative flex size-6 shrink-0 items-center justify-center rounded-[6px] transition-opacity focus:opacity-100',
            doc.dirty || active ? 'opacity-100' : 'opacity-0 group-hover/doc:opacity-100',
          )}
        >
          {doc.dirty ? (
            <>
              <span className="bg-text size-2 rounded-full group-hover/doc:hidden" aria-hidden />
              <span className="sr-only">{t('editor.unsaved')}</span>
              <X className="hidden size-3.5 group-hover/doc:block" />
            </>
          ) : (
            <X className="size-3.5" />
          )}
        </button>
      </div>
    </ContextMenu>
  );
}

function EditorHeader({
  tab,
  ws,
  pane,
}: {
  tab: EditorTab;
  ws: WorkspaceTab | null;
  pane: EditorPaneState;
}) {
  const { t } = useTranslation();
  const shortcut = useShortcutLabel();
  const docs = useEditor((s) => s.docs);
  const toggleZoom = useApp((s) => s.toggleZoom);
  const strip = useRef<HTMLDivElement>(null);
  const active = pane.active ? docs[pane.active] : undefined;
  const shown = pane.docs.flatMap((id) => (docs[id] ? [docs[id]] : []));
  const many = shown.length > 1;
  const folders = distinctFolders(shown);
  const ref = active?.ref;
  const changed = useGit((s) =>
    ref ? comparableWithHead(fileStatus(repoFor(ref.source, ref.path, s.repos), ref.path)) : false,
  );
  const repo = useGit((s) => (ref ? repoFor(ref.source, ref.path, s.repos) : null));
  const tracked = useGit((s) =>
    ref
      ? fileStatus(repoFor(ref.source, ref.path, s.repos), ref.path)?.unstaged !== 'untracked'
      : false,
  );
  const onGitHub = useGitHubOf(repo) !== null && tracked;
  const items = paneMenu(t, tab, ws, pane, active, shortcut, changed, onGitHub);
  const title = active?.name ?? tab.title;
  return (
    <ContextMenu items={items}>
      <div
        data-pane-header={tab.id}
        data-doc-strip={tab.id}
        className={cn(
          'group/header text-muted h-8 shrink-0 cursor-grab items-center border-b border-[var(--border)] pr-1 text-[12px] select-none active:cursor-grabbing pointer-coarse:h-11',
          many
            ? 'flex gap-1'
            : 'grid grid-cols-[minmax(0,1fr)_minmax(0,max-content)_minmax(max-content,1fr)] gap-2 pl-2.5',
        )}
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('[data-doc-drag]')) return;
          startDrag(
            e,
            ws
              ? { kind: 'pane', id: tab.id, wsId: ws.id, title }
              : { kind: 'tab', id: tab.id, title },
          );
        }}
        onDoubleClick={(e) => {
          const hit = e.target as HTMLElement;
          if (ws && !hit.closest('button, [data-doc-drag]')) toggleZoom(ws.id, tab.id);
        }}
      >
        {many ? (
          // ←/→, Home and End move between the files' tabs (roving focus); Enter shows one.
          // eslint-disable-next-line jsx-a11y/interactive-supports-focus
          <div
            ref={strip}
            role="tablist"
            aria-label={t('editor.openFiles')}
            onKeyDown={(e) => arrowFocus(e, e.currentTarget, '[role="tab"]', 'horizontal')}
            className="flex h-full min-w-0 flex-1 [scrollbar-width:none] items-stretch overflow-x-auto"
            onWheel={(e) => {
              if (strip.current && Math.abs(e.deltaY) > Math.abs(e.deltaX))
                strip.current.scrollLeft += e.deltaY;
            }}
          >
            {shown.map((d) => (
              <DocTab
                key={d.id}
                tab={tab}
                pane={pane}
                doc={d}
                folder={folders[d.id]}
                items={docMenu(t, tab.id, pane, d, shortcut)}
              />
            ))}
            {/* The rest of the strip moves the pane, as the header of one file does. */}
            <span className="min-w-6 flex-1" />
          </div>
        ) : (
          <>
            <span />
            {active ? (
              <span role="tablist" aria-label={t('editor.openFiles')} className="flex min-w-0">
                <SingleTitle tab={tab} pane={pane} doc={active} />
              </span>
            ) : (
              <span />
            )}
          </>
        )}
        <span className="flex justify-end">
          <PaneActions
            ws={ws}
            pane={tab}
            items={items}
            closeLabel={t('tabs.closePane', { title })}
          />
        </span>
      </div>
    </ContextMenu>
  );
}

/** The name of the only file, in the middle of the header (it moves the pane when dragged). */
function SingleTitle({
  tab,
  pane,
  doc,
}: {
  tab: EditorTab;
  pane: EditorPaneState;
  doc: EditorDoc;
}) {
  const { t } = useTranslation();
  const git = useFileDecoration(doc.ref);
  const preview = pane.preview === doc.id;
  return (
    // The pane's only file: a tab that stays selected (it moves the pane when dragged).
    <span
      role="tab"
      aria-selected
      tabIndex={-1}
      data-doc-tab={doc.id}
      data-dirty={doc.dirty || undefined}
      title={doc.ref?.path ?? doc.name}
      onDoubleClick={(e) => {
        if (!preview) return;
        e.stopPropagation();
        pinDoc(tab.id, doc.id);
      }}
      className="text-text flex min-w-0 items-center justify-center gap-1.5 font-medium"
    >
      <DocIcon doc={doc} />
      <span className={cn('min-w-0 truncate', preview && 'italic', git && TONE_TEXT[git.tone])}>
        {doc.name}
      </span>
      {doc.dirty ? (
        <span className="bg-text size-1.5 shrink-0 rounded-full" title={t('editor.unsaved')} />
      ) : null}
    </span>
  );
}

// --- Body -------------------------------------------------------------------------------------

function Notice({
  tone,
  children,
  actions,
}: {
  tone: 'warning' | 'danger' | 'info';
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div
      role="status"
      className={cn(
        'flex shrink-0 items-center gap-2 border-b border-[var(--border)] px-3 py-1.5 text-[12.5px]',
        tone === 'warning' && 'bg-warning-soft text-text',
        tone === 'danger' && 'bg-danger-soft text-text',
        tone === 'info' && 'bg-info-soft text-text',
      )}
    >
      <span className="min-w-0 flex-1">{children}</span>
      {actions}
    </div>
  );
}

function DocNotices({ doc, paneId }: { doc: EditorDoc; paneId: string }) {
  const { t } = useTranslation();
  const waiting = useWaiting((s) => Boolean(s.waiting[doc.id]));
  if (doc.changedOnDisk)
    return (
      <Notice
        tone="warning"
        actions={
          <>
            <Button size="sm" variant="ghost" onClick={() => void openDiffWithDisk(doc.id, paneId)}>
              {t('editor.compare')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void reloadDoc(doc.id)}>
              <RefreshCw className="size-3.5" />
              {t('editor.reload')}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void saveDoc(doc.id, { force: true })}
            >
              <Save className="size-3.5" />
              {t('editor.overwrite')}
            </Button>
          </>
        }
      >
        {t('editor.changedOnDisk')}
      </Notice>
    );
  if (doc.deleted)
    return (
      <Notice
        tone="danger"
        actions={
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void saveDoc(doc.id, { force: true })}
          >
            <Save className="size-3.5" />
            {t('editor.saveAgain')}
          </Button>
        }
      >
        {t('editor.deletedOnDisk')}
      </Notice>
    );
  if (doc.tooLarge) return <Notice tone="info">{t('editor.tooLarge')}</Notice>;
  if (doc.readOnly && (doc.viewer === 'text' || doc.viewer === 'markdown'))
    return <Notice tone="info">{t('editor.readOnlyLarge')}</Notice>;
  if (waiting)
    return (
      <Notice
        tone="info"
        actions={
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              void (async () => {
                if (doc.dirty && !(await saveDoc(doc.id))) return;
                // Closed in every pane that shows it, so the waiting program carries on.
                const panes = Object.entries(useEditor.getState().panes);
                const showing = panes.filter(([, p]) => p.docs.includes(doc.id));
                for (const [id] of showing) await closeDoc(id, doc.id);
                if (showing.length === 0) await closeDoc(paneId, doc.id);
              })()
            }
          >
            <Check className="size-3.5" />
            {t('editor.waitDone')}
          </Button>
        }
      >
        {t('editor.waiting')}
      </Notice>
    );
  return null;
}

/** Whether `id` is the pane that has the keyboard in the active tab. */
function useFocusedHere(tab: EditorTab, active: boolean): boolean {
  return useApp((s) => {
    if (!active) return false;
    if (!tab.workspace) return s.activeTab === tab.id;
    const ws = s.tabs.find((x) => x.id === tab.workspace);
    return s.activeTab === tab.workspace && ws?.kind === 'workspace' && ws.focused === tab.id;
  });
}

/** An editor pane; its menus are the tool areas' compact ones. */
export function EditorPane(props: Parameters<typeof EditorPaneBody>[0]) {
  return (
    <DenseMenusProvider>
      <EditorPaneBody {...props} />
    </DenseMenusProvider>
  );
}

/**
 * Editor pane `tab`: a pane of split `ws`, or a tab of its own. `active`: it is on screen (its
 * tab is the active one).
 */
function EditorPaneBody({
  tab,
  ws = null,
  active,
}: {
  tab: EditorTab;
  ws?: WorkspaceTab | null;
  active: boolean;
}) {
  const { t } = useTranslation();
  useEffect(() => ensurePane(tab.id, tab.root), [tab.id, tab.root]);
  const pane = useEditor((s) => s.panes[tab.id]);
  const doc = useEditor((s) => (pane?.active ? s.docs[pane.active] : undefined));
  const backdrop = useEditorTheme();
  const root = useRef<HTMLElement>(null);
  const focused = useFocusedHere(tab, active);
  const docId = doc?.id ?? null;
  const visibleDocs = useMemo(() => (docId ? [docId] : []), [docId]);

  // Files changed on disk: checked when the pane shows, when the window gets focus, and while
  // it is visible.
  useEffect(() => {
    if (!active || !docId) return;
    void checkOnDisk([docId]);
    const onFocus = () => void checkOnDisk([docId]);
    window.addEventListener('focus', onFocus);
    const timer = setInterval(() => {
      if (document.hasFocus()) void checkOnDisk([docId]);
    }, DISK_POLL);
    return () => {
      window.removeEventListener('focus', onFocus);
      clearInterval(timer);
    };
  }, [active, docId]);

  // Git status of the pane's folder and its file, and change markers in the gutter.
  useGitWatch(pane?.root ?? tab.root, visibleDocs, active);
  useGitGutters(visibleDocs, active);

  // Auto save: leaving the pane's tab, or the file for another one in the pane, saves (the
  // window losing focus: see `watchEditorTabs`).
  useEffect(() => {
    if (!active) void autoSaveAll();
  }, [active]);
  const lastDoc = useRef(docId);
  useEffect(() => {
    const left = lastDoc.current;
    lastDoc.current = docId;
    if (left && left !== docId) void autoSaveDoc(left, 'focus');
  }, [docId]);

  // Nothing has the keyboard (a dialog just closed): the editor's keys still work, handed to
  // the focused pane's own key handling.
  useEffect(() => {
    if (!focused) return;
    const on = (e: globalThis.KeyboardEvent) => {
      if (e.target !== document.body && e.target !== document.documentElement) return;
      const { keymap, apple } = useKeymap.getState();
      if (!actionFor(e, keymap, apple, 'editor')) return;
      const copy = new globalThis.KeyboardEvent('keydown', {
        key: e.key,
        code: e.code,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        bubbles: true,
        cancelable: true,
      });
      root.current?.dispatchEvent(copy);
      if (copy.defaultPrevented) e.preventDefault();
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [focused]);

  /** Runs editor action `action` in this pane; whether it did. */
  const runAction = (action: ShortcutId): boolean => {
    if (!pane) return false;
    const where = pane.root ?? tab.root;
    switch (action) {
      case 'save':
        if (docId) void saveDoc(docId, { where });
        break;
      case 'saveAs':
        if (docId) void saveDoc(docId, { saveAs: true, where });
        break;
      case 'saveAll':
        void saveAll();
        break;
      case 'quickOpen':
        useEditor.setState({ quickOpen: { tabId: tab.id, mode: 'files' } });
        break;
      case 'newFile':
        newFile(undefined, undefined, tab.id);
        break;
      case 'openFile': {
        const source = where?.source ?? { type: 'local' as const };
        void pickFile(source, where?.path).then((p) => {
          if (p) openInEditor({ source, path: p, tabId: tab.id });
        });
        break;
      }
      case 'toggleSidebar':
        toggleExplorer('files', false);
        break;
      case 'explorer':
        toggleExplorer('files');
        break;
      case 'findInFiles':
        useExplorer.getState().findInFiles();
        break;
      case 'problems':
        toggleExplorer('problems');
        break;
      case 'sourceControl':
        toggleExplorer('git');
        break;
      case 'splitEditor':
        splitPane(tab.id, 'right');
        break;
      case 'toggleTerminal':
        toggleEditorTerminal(tab.id);
        break;
      case 'runFile':
        if (doc) void runFile(tab.id, doc);
        break;
      case 'runSelection': {
        const ed = editorOfPane(tab.id);
        if (ed) runSelection(tab.id, ed);
        break;
      }
      case 'runTask':
        useEditor.setState({ quickOpen: { tabId: tab.id, mode: 'tasks' } });
        break;
      case 'markdownPreview':
        window.dispatchEvent(new CustomEvent('termwire:markdown-preview', { detail: tab.id }));
        break;
      case 'askAi':
        void askAi(tab.id);
        break;
      case 'findUsages':
      case 'renameSymbol': {
        // Only where the code editor has the keyboard (other viewers keep the key).
        const ed = editorOfPane(tab.id);
        if (!ed?.hasTextFocus()) return false;
        if (action === 'findUsages') void findUsages(ed, tab.id);
        else void renameSymbol(ed, tab.id);
        break;
      }
      default:
        return false;
    }
    return true;
  };
  // The pane's actions for key sequences, which the app shell matches (see `sequences.ts`).
  const runActionRef = useRef<(action: ShortcutId) => boolean>(() => false);
  useEffect(() => registerEditorPane(tab.id, (action) => runActionRef.current(action)), [tab.id]);
  useEffect(() => {
    runActionRef.current = runAction;
  });

  // Files dropped from the system's file manager open where they are dropped.
  useEffect(() => (focused ? listenEditorDrops() : undefined), [focused]);
  const dropOver = useEditorDrop((st) => st.over === tab.id);

  if (!pane) return null;

  const onKeyDownCapture = (e: KeyboardEvent<HTMLElement>) => {
    const { keymap, apple, recording } = useKeymap.getState();
    if (recording || e.nativeEvent.isComposing || editorKeeps(e.nativeEvent, apple)) return;
    const action = actionFor(e.nativeEvent, keymap, apple, 'editor');
    if (!action || !runAction(action)) return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    // The pane's keyboard shortcuts (the editor inside takes the keys it needs itself).
    <section
      ref={root}
      tabIndex={-1}
      aria-label={doc?.name ?? tab.title}
      data-editor-pane={tab.id}
      className="relative flex h-full min-h-0 w-full min-w-0 flex-col outline-none"
      style={{ background: backdrop }}
      onKeyDownCapture={onKeyDownCapture}
    >
      {dropOver ? (
        <div className="border-accent bg-accent/[0.06] pointer-events-none absolute inset-1 z-40 flex items-center justify-center rounded-[var(--radius-card)] border-2 border-dashed">
          <span className="glass-pop rounded-[10px] px-3 py-1.5 text-[13px] font-medium">
            {t('editor.dropToOpen')}
          </span>
        </div>
      ) : null}
      <EditorHeader tab={tab} ws={ws} pane={pane} />
      {doc ? (
        <>
          <DocNotices doc={doc} paneId={tab.id} />
          <div className="relative min-h-0 flex-1">
            <DocViewer paneId={tab.id} doc={doc} visible={active} />
          </div>
          <StatusLine paneId={tab.id} doc={doc} region={focused} />
        </>
      ) : null}
    </section>
  );
}

/** Gives the keyboard to the editor of pane `id` (after a dialog closed). */
export function focusEditor(id: string): void {
  editorOfPane(id)?.focus();
}
