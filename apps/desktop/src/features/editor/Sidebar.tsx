// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The editor's sidebar: an icon rail (Explorer, Search, Outline, Problems) and the selected
 * panel, resizable by its edge. On phones the panel floats over the editor.
 */
import { useQueryClient } from '@tanstack/react-query';
import {
  ChevronsDownUp,
  Copy,
  Download,
  Eye,
  EyeOff,
  FilePlus,
  FileText,
  Files,
  FolderInput,
  FolderOpen,
  FolderPlus,
  FolderTree,
  GitCompare,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  SquareTerminal,
  Trash2,
} from 'lucide-react';
import { useCallback, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Tooltip } from '@/components/ui/controls';
import { DropdownMenu, type MenuItemDef } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import i18n from '@/lib/i18n';
import type { FileEntry, FsSource } from '@/lib/ipc';
import { formatShortcut, useBreakpoint, usePlatform } from '@/lib/platform';
import { FILES_TAB, useApp, type EditorTab, type FileRef } from '@/stores/app';

import {
  copyText,
  createFile,
  createFolder,
  deleteEntries,
  download,
  openTerminalAt,
  openWithSystem,
  renameEntry,
  revealInSftp,
} from '../files/actions';
import {
  collapseAll as collapseTree,
  FileTree,
  refreshTree,
  type EntryDecoration,
} from '../files/FileTree';
import { useFilesStore } from '../files/store';
import { primaryBinding, useKeymap, type ShortcutId } from '../palette/shortcuts';
import { parentDir } from '../sftp/paths';
import { openDiff } from './diff';
import { hasSource, viewerFor } from './fileTypes';
import { decorationFor, repoFor, useGit } from './git/status';
import { openFolder, openInEditor, setRoot } from './open';
import { pickFolder } from './pickers';
import { SIDEBAR_PANELS } from './sidebarPanels';
import {
  activeGroup,
  updateWorkspace,
  useEditor,
  type EditorWorkspace,
  type SidebarView,
} from './store';

const MIN_WIDTH = 180;
const MAX_WIDTH = 560;

export function useShortcutHint() {
  const platform = usePlatform();
  const keymap = useKeymap((s) => s.keymap);
  return (id: ShortcutId) => {
    const k = primaryBinding(keymap, id);
    return k ? formatShortcut(platform, k) : undefined;
  };
}

function RailButton({
  label,
  active,
  onClick,
  children,
  badge,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  children: ReactNode;
  badge?: number;
}) {
  return (
    <Tooltip content={label} side="right">
      <button
        type="button"
        aria-label={badge ? `${label}, ${badge > 99 ? '99+' : String(badge)}` : label}
        aria-pressed={active}
        onClick={onClick}
        className={cn(
          'relative flex size-9 items-center justify-center rounded-[10px] transition-colors duration-150 [&>svg]:size-[18px]',
          active
            ? 'bg-text/[0.09] text-accent-text glass-edge'
            : 'text-muted hover:bg-text/[0.05] hover:text-text',
        )}
      >
        {children}
        {badge ? (
          <span className="bg-danger absolute top-0.5 right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-1 text-[9px] leading-none font-bold text-white tabular-nums">
            {badge > 99 ? '99+' : badge}
          </span>
        ) : null}
      </button>
    </Tooltip>
  );
}

export function ActivityRail({ tabId, w }: { tabId: string; w: EditorWorkspace }) {
  const { t } = useTranslation();
  const hint = useShortcutHint();
  const root = useApp((s) => {
    const tab = s.tabs.find((x) => x.id === tabId);
    return tab?.kind === 'editor' ? tab.root : null;
  });
  const badges = useSidebarBadges(root);
  const set = (view: SidebarView) =>
    updateWorkspace(tabId, (x) => ({ ...x, sidebar: x.sidebar === view ? null : view }));
  return (
    <nav
      aria-label={t('editor.sidebar')}
      className="border-border bg-sidebar glass flex w-12 shrink-0 flex-col items-center gap-1 border-r py-2"
    >
      {SIDEBAR_PANELS.map((p) => (
        <RailButton
          key={p.id}
          label={[t(p.label), p.shortcut ? hint(p.shortcut) : undefined].filter(Boolean).join(' ')}
          active={w.sidebar === p.id}
          onClick={() => set(p.id)}
          badge={badges[p.id]}
        >
          {p.icon}
        </RailButton>
      ))}
      <div className="flex-1" />
      <RailButton
        label={t('tabs.files')}
        active={false}
        onClick={() => {
          if (w.root) useFilesStore.getState().show(w.root.source, w.root.path);
          useApp.getState().activate(FILES_TAB);
        }}
      >
        <FolderTree />
      </RailButton>
    </nav>
  );
}

/** Counts shown on the rail (problems, changed files of the folder's repository). */
function useSidebarBadges(root: FileRef | null): Partial<Record<SidebarView, number>> {
  const problems = useEditor((s) => s.problemCount);
  const changes = useGit((s) =>
    root ? (repoFor(root.source, root.path, s.repos)?.status.files.length ?? 0) : 0,
  );
  return {
    ...(problems > 0 ? { problems } : {}),
    ...(changes > 0 ? { git: changes } : {}),
  };
}

/** The context menu of an entry in a tree (also used by the Files tab). */
export function entryMenu(
  source: FsSource,
  e: FileEntry,
  opts: {
    tabId?: string;
    compareWith?: FileRef | null;
    setCompareWith?: (r: FileRef | null) => void;
    onRenamed?: (from: string, to: string) => void;
  } = {},
): MenuItemDef[] {
  const t = (k: string) => i18n.t(k);
  const dir = e.kind === 'dir' ? e.path : (parentDir(e.path) ?? e.path);
  const ref: FileRef = { source, path: e.path };
  const viewer = viewerFor(e.name);
  return [
    ...(e.kind === 'dir'
      ? [
          {
            label: t('files.openFolderInEditor'),
            icon: <FolderOpen />,
            onSelect: () => void openFolder(source, e.path),
          },
        ]
      : [
          {
            label: t('editor.open'),
            icon: <FileText />,
            onSelect: () =>
              void openInEditor({ ...ref, ...(opts.tabId ? { tabId: opts.tabId } : {}) }),
          },
          ...(viewer !== 'text' && hasSource(e.name, viewer)
            ? [
                {
                  label: t('editor.openAsText'),
                  onSelect: () =>
                    void openInEditor({
                      ...ref,
                      viewer: 'text' as const,
                      ...(opts.tabId ? { tabId: opts.tabId } : {}),
                    }),
                },
              ]
            : []),
          {
            label: t('files.openWithSystem'),
            icon: <FolderInput />,
            onSelect: () => openWithSystem(ref),
          },
          ...(opts.setCompareWith
            ? opts.compareWith && opts.compareWith.path !== e.path
              ? [
                  {
                    label: t('editor.compareWithSelected'),
                    icon: <GitCompare />,
                    onSelect: () => {
                      if (opts.compareWith) openDiff(opts.compareWith, ref, opts.tabId);
                      opts.setCompareWith?.(null);
                    },
                  },
                ]
              : [
                  {
                    label: t('editor.selectForCompare'),
                    icon: <GitCompare />,
                    onSelect: () => opts.setCompareWith?.(ref),
                  },
                ]
            : []),
        ]),
    { separator: true },
    {
      label: t('files.newFile'),
      icon: <FilePlus />,
      onSelect: () =>
        void createFile(source, dir).then((p) => {
          if (p) openInEditor({ source, path: p, ...(opts.tabId ? { tabId: opts.tabId } : {}) });
        }),
    },
    {
      label: t('sftp.newFolder'),
      icon: <FolderPlus />,
      onSelect: () => void createFolder(source, dir),
    },
    {
      label: t('sftp.rename'),
      icon: <Pencil />,
      onSelect: () =>
        void renameEntry(source, e).then((to) => {
          if (to) opts.onRenamed?.(e.path, to);
        }),
    },
    { separator: true },
    { label: t('files.copyPath'), icon: <Copy />, onSelect: () => void copyText(e.path) },
    {
      label: t('files.openTerminalHere'),
      icon: <SquareTerminal />,
      onSelect: () => openTerminalAt(source, dir),
    },
    {
      label: t('files.revealInSftp'),
      onSelect: () => revealInSftp(source, dir),
    },
    ...(source.type !== 'local'
      ? [
          {
            label: t('sftp.download'),
            icon: <Download />,
            onSelect: () => void download(source, [e]),
          },
        ]
      : []),
    { separator: true },
    {
      label: t('common.delete'),
      icon: <Trash2 />,
      danger: true,
      onSelect: () => void deleteEntries(source, [e]),
    },
  ];
}

function ExplorerPanel({ tab, w }: { tab: EditorTab; w: EditorWorkspace }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [showHidden, setShowHidden] = useState(false);
  const [compareWith, setCompareWith] = useState<FileRef | null>(null);
  const docs = useEditor((s) => s.docs);
  const group = activeGroup(w);
  const activeRef = group.active ? docs[group.active]?.ref : null;
  const root = tab.root;
  const treeId = `editor:${tab.id}`;
  const repos = useGit((s) => s.repos);
  const decorate = useCallback(
    (e: FileEntry): EntryDecoration | null => {
      if (!root) return null;
      const d = decorationFor(repoFor(root.source, e.path, repos), e.path, e.kind === 'dir');
      return d ? { letter: d.letter, tone: d.tone, title: i18n.t(`git.change.${d.change}`) } : null;
    },
    [root, repos],
  );
  if (!root) {
    return (
      <div className="flex flex-col items-start gap-3 p-4">
        <p className="text-muted text-[13px]">{t('editor.noFolder')}</p>
        <button
          type="button"
          onClick={() =>
            void pickFolder({ type: 'local' }).then((p) => {
              if (p) setRoot(tab.id, { source: { type: 'local' }, path: p });
            })
          }
          className="bg-accent text-accent-fg hover:bg-accent-hover h-8 rounded-full px-4 text-[13px] font-bold transition-colors"
        >
          {t('editor.openFolder')}
        </button>
      </div>
    );
  }
  const actions: MenuItemDef[] = [
    {
      label: showHidden ? t('sftp.hideHidden') : t('sftp.showHidden'),
      icon: showHidden ? <EyeOff /> : <Eye />,
      onSelect: () => setShowHidden(!showHidden),
    },
    {
      label: t('editor.openFolder'),
      icon: <FolderOpen />,
      onSelect: () =>
        void pickFolder(root.source, root.path).then((p) => {
          if (p) setRoot(tab.id, { source: root.source, path: p });
        }),
    },
    {
      label: t('files.openTerminalHere'),
      icon: <SquareTerminal />,
      onSelect: () => openTerminalAt(root.source, root.path),
    },
    {
      label: t('files.revealInFiles'),
      icon: <Files />,
      onSelect: () => {
        useFilesStore.getState().show(root.source, root.path);
        useApp.getState().activate(FILES_TAB);
      },
    },
    { label: t('files.copyPath'), icon: <Copy />, onSelect: () => void copyText(root.path) },
  ];
  const iconBtn = (label: string, icon: ReactNode, onClick: () => void) => (
    <Tooltip content={label}>
      <button
        type="button"
        aria-label={label}
        onClick={onClick}
        className="text-muted hover:bg-text/[0.08] hover:text-text flex size-7 items-center justify-center rounded-full transition-colors [&>svg]:size-3.5"
      >
        {icon}
      </button>
    </Tooltip>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-0.5 pr-1.5 pl-3">
        <span
          className="text-subtle min-w-0 flex-1 truncate text-[11px] font-extrabold tracking-[0.1em] uppercase"
          title={root.path}
        >
          {tab.title}
        </span>
        {iconBtn(t('files.newFile'), <FilePlus />, () => {
          void createFile(root.source, root.path).then((p) => {
            if (p) openInEditor({ source: root.source, path: p, tabId: tab.id });
          });
        })}
        {iconBtn(
          t('sftp.newFolder'),
          <FolderPlus />,
          () => void createFolder(root.source, root.path),
        )}
        {iconBtn(t('sftp.refresh'), <RefreshCw />, () => refreshTree(qc, root.source))}
        {iconBtn(t('files.collapseAll'), <ChevronsDownUp />, () => collapseTree(treeId))}
        <DropdownMenu
          align="end"
          items={actions}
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
      <FileTree
        treeId={treeId}
        label={t('editor.explorer')}
        source={root.source}
        root={root.path}
        showHidden={showHidden}
        selected={activeRef?.path ?? null}
        reveal={activeRef?.path ?? null}
        className="flex-1"
        onOpen={(e, how) =>
          openInEditor({ source: root.source, path: e.path, tabId: tab.id, preview: how.preview })
        }
        menuFor={(e) => entryMenu(root.source, e, { tabId: tab.id, compareWith, setCompareWith })}
        decorate={decorate}
      />
    </div>
  );
}

export function SidebarPanel({ tab, w }: { tab: EditorTab; w: EditorWorkspace }) {
  const { t } = useTranslation();
  const bp = useBreakpoint();
  const overlay = bp === 'phone';
  if (!w.sidebar) return null;
  const panel = SIDEBAR_PANELS.find((p) => p.id === w.sidebar);
  const startResize = (ev: React.PointerEvent) => {
    ev.preventDefault();
    const startX = ev.clientX;
    const startW = w.sidebarWidth;
    const move = (m: PointerEvent) => {
      const width = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, startW + m.clientX - startX));
      updateWorkspace(tab.id, (x) => ({ ...x, sidebarWidth: width }));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const body =
    w.sidebar === 'explorer' ? (
      <ExplorerPanel tab={tab} w={w} />
    ) : panel ? (
      panel.render(tab, w)
    ) : null;
  return (
    <>
      {overlay ? (
        <button
          type="button"
          aria-label={t('common.close')}
          className="bg-overlay absolute inset-0 z-20"
          onClick={() => updateWorkspace(tab.id, (x) => ({ ...x, sidebar: null }))}
        />
      ) : null}
      <aside
        aria-label={panel ? t(panel.label) : undefined}
        style={{ width: overlay ? undefined : w.sidebarWidth }}
        className={cn(
          'border-border bg-sidebar glass relative flex min-h-0 shrink-0 flex-col border-r',
          overlay && 'glass-pop absolute inset-y-0 left-12 z-30 w-[min(320px,calc(100%-3rem))]',
        )}
      >
        {body}
        {!overlay ? (
          <div
            onPointerDown={startResize}
            className="hover:bg-accent/40 absolute inset-y-0 -right-[3px] z-10 w-1.5 cursor-col-resize transition-colors"
          />
        ) : null}
      </aside>
    </>
  );
}
