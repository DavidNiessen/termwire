// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * One editor group: its document tabs (drag to reorder or onto another group, middle-click to
 * close), the path of the active document, notices (changed on disk, deleted, read-only) and the
 * document itself in the viewer that fits it.
 */
import {
  Binary,
  Check,
  ChevronRight,
  Columns2,
  Copy,
  FileText,
  FolderOpen,
  MoreHorizontal,
  Pin,
  RefreshCw,
  Save,
  SquareTerminal,
  X,
} from 'lucide-react';
import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/controls';
import { ContextMenu, DropdownMenu, type MenuItemDef } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import { formatShortcut, usePlatform } from '@/lib/platform';
import { useHosts } from '@/lib/queries';
import { EMPTY } from '@/lib/empty';
import type { FileRef } from '@/stores/app';

import { primaryBinding, useKeymap, type ShortcutId } from '../palette/shortcuts';
import { copyText, openTerminalAt, openWithSystem } from '../files/actions';
import { EntryIcon } from '../files/fileIcons';
import { TONE_TEXT } from '../files/FileTree';
import { breadcrumbs } from '../sftp/ExplorerView';
import { parentDir } from '../sftp/paths';
import { closeDoc, closeDocs, modelOf, reloadDoc, saveDoc, switchViewer } from './documents';
import { EmptyGroup } from './EmptyGroup';
import { hasSource, isTextual, viewerFor } from './fileTypes';
import { compareWithFile, openDiffWithClipboard, openDiffWithDisk } from './diff';
import { GitLetter } from './git/GitLetter';
import { useFileDecoration } from './git/status';
import {
  focusGroup,
  MAX_GROUPS,
  moveDoc,
  pinDoc,
  showDoc,
  splitGroup,
  useEditor,
  type EditorDoc,
  type EditorGroup as Group,
} from './store';
import { pathAt, useOutline, type OutlineItem } from './outline';
import { editorOfGroup, useCursor } from './CodeEditor';
import { DocViewer } from './viewers/DocViewer';
import { useWaiting } from './waiters';

const DRAG_THRESHOLD = 5;

/** A human label for where a file lives (this device, a host's name, a session). */
export function useSourceLabel(ref: FileRef | null): string {
  const { t } = useTranslation();
  const hosts = useHosts().data ?? EMPTY;
  if (!ref) return t('editor.unsaved');
  if (ref.source.type === 'local') return t('sftp.local');
  if (ref.source.type === 'remote') {
    const id = ref.source.hostId;
    return hosts.find((h) => h.id === id)?.label ?? t('sftp.remote');
  }
  return t('editor.sessionSource');
}

function useHint() {
  const platform = usePlatform();
  const keymap = useKeymap((s) => s.keymap);
  return (id: ShortcutId) => {
    const k = primaryBinding(keymap, id);
    return k ? formatShortcut(platform, k) : undefined;
  };
}

interface TabProps {
  tabId: string;
  group: Group;
  doc: EditorDoc;
  active: boolean;
  focused: boolean;
  /** The folder to show next to the name when another open file has the same name. */
  folder?: string | undefined;
}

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

/** Drag state shared by the tab strips of all groups. */
let dragging: { docId: string; fromGroup: string } | null = null;

function DocTab({ tabId, group, doc, active, focused, folder }: TabProps) {
  const { t } = useTranslation();
  const hint = useHint();
  const [ghost, setGhost] = useState<{ x: number; y: number } | null>(null);
  const git = useFileDecoration(doc.ref);
  const preview = group.preview === doc.id;
  const close = () => void closeDoc(tabId, group.id, doc.id);
  const others = group.docs.filter((d) => d !== doc.id);
  const right = group.docs.slice(group.docs.indexOf(doc.id) + 1);
  const items: MenuItemDef[] = [
    { label: t('editor.close'), icon: <X />, shortcut: hint('closeTab'), onSelect: close },
    {
      label: t('tabs.closeOthers'),
      disabled: others.length === 0,
      onSelect: () => void closeDocs(tabId, group.id, others),
    },
    {
      label: t('tabs.closeRight'),
      disabled: right.length === 0,
      onSelect: () => void closeDocs(tabId, group.id, right),
    },
    {
      label: t('editor.closeSaved'),
      onSelect: () => {
        const docs = useEditor.getState().docs;
        void closeDocs(
          tabId,
          group.id,
          group.docs.filter((d) => !docs[d]?.dirty),
        );
      },
    },
    { separator: true },
    ...(preview
      ? [{ label: t('editor.keepOpen'), icon: <Pin />, onSelect: () => pinDoc(tabId, doc.id) }]
      : []),
    {
      label: t('editor.splitRight'),
      icon: <Columns2 />,
      shortcut: hint('splitEditor'),
      onSelect: () => {
        showDoc(tabId, doc.id, false, group.id);
        splitGroup(tabId);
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
            label: t('files.openTerminalHere'),
            icon: <SquareTerminal />,
            onSelect: () => {
              if (doc.ref) openTerminalAt(doc.ref.source, parentDir(doc.ref.path) ?? doc.ref.path);
            },
          },
          {
            label: t('files.openWithSystem'),
            icon: <FolderOpen />,
            onSelect: () => {
              if (doc.ref) openWithSystem(doc.ref);
            },
          },
        ]
      : []),
  ];

  const onPointerDown = (ev: ReactPointerEvent) => {
    if (ev.button !== 0 || ev.pointerType === 'touch') return;
    const start = { x: ev.clientX, y: ev.clientY };
    let active = false;
    const move = (m: PointerEvent) => {
      if (!active && Math.hypot(m.clientX - start.x, m.clientY - start.y) < DRAG_THRESHOLD) return;
      active = true;
      dragging = { docId: doc.id, fromGroup: group.id };
      setGhost({ x: m.clientX, y: m.clientY });
    };
    const up = (u: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setGhost(null);
      const d = dragging;
      dragging = null;
      if (!active || !d) return;
      window.addEventListener('click', (c) => c.stopPropagation(), { capture: true, once: true });
      const el = document.elementFromPoint(u.clientX, u.clientY);
      const overTab = el?.closest<HTMLElement>('[data-doc-tab]');
      const overGroup = el?.closest<HTMLElement>('[data-editor-group-drop]');
      const toGroup = overTab?.dataset.groupId ?? overGroup?.dataset.editorGroupDrop;
      if (!toGroup) return;
      const before = overTab?.dataset.docTab ?? null;
      if (before === d.docId) return;
      moveDoc(tabId, d.docId, d.fromGroup, toGroup, before);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <ContextMenu items={items}>
      {/* The pill: the tab itself, and its close button beside it (not nested in it). */}
      <div
        className={cn(
          'group relative flex h-7 max-w-56 min-w-0 shrink-0 items-center rounded-full pr-1 text-[12.5px] font-semibold transition-colors duration-150',
          active
            ? focused
              ? 'bg-text/[0.1] text-text glass-edge'
              : 'bg-text/[0.06] text-text'
            : 'text-muted hover:bg-text/[0.06] hover:text-text',
        )}
      >
        <div
          role="tab"
          aria-selected={active}
          tabIndex={active ? 0 : -1}
          data-doc-tab={doc.id}
          data-dirty={doc.dirty || undefined}
          data-group-id={group.id}
          title={doc.ref?.path ?? doc.name}
          onPointerDown={onPointerDown}
          onClick={() => {
            focusGroup(tabId, group.id);
            showDoc(tabId, doc.id, preview, group.id);
          }}
          onDoubleClick={() => pinDoc(tabId, doc.id)}
          onAuxClick={(e) => {
            if (e.button === 1) {
              e.preventDefault();
              close();
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') showDoc(tabId, doc.id, preview, group.id);
            // Delete closes the focused tab (its close button is for the pointer).
            if (e.key === 'Delete') {
              e.preventDefault();
              close();
            }
          }}
          className="flex h-full min-w-0 cursor-default items-center gap-1.5 rounded-full pr-1.5 pl-2.5 outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        >
          <EntryIcon name={doc.name} kind="file" className="size-3.5" />
          <span className={cn('min-w-0 truncate', preview && 'italic', git && TONE_TEXT[git.tone])}>
            {doc.name}
            {folder ? (
              <span className="text-subtle ml-1.5 text-[11px] font-medium not-italic">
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
            'text-subtle hover:bg-text/[0.12] hover:text-text relative flex size-5 shrink-0 items-center justify-center rounded-full transition-opacity focus:opacity-100',
            doc.dirty || active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
          )}
        >
          {doc.dirty ? (
            <>
              <span className="bg-text size-2 rounded-full group-hover:hidden" aria-hidden />
              <span className="sr-only">{t('editor.unsaved')}</span>
              <X className="hidden size-3.5 group-hover:block" />
            </>
          ) : (
            <X className="size-3.5" />
          )}
        </button>
        {ghost ? (
          <div
            className="bg-surface-3 border-border-strong pointer-events-none fixed z-[60] max-w-64 truncate rounded-xl border px-3 py-1.5 text-[12.5px] font-semibold shadow-[var(--shadow)]"
            style={{ left: ghost.x + 14, top: ghost.y + 12 }}
          >
            {doc.name}
          </div>
        ) : null}
      </div>
    </ContextMenu>
  );
}

function Notice({
  tone,
  children,
  actions,
}: {
  tone: 'warning' | 'danger' | 'info';
  children: React.ReactNode;
  actions?: React.ReactNode;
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

function DocNotices({ doc, tabId, groupId }: { doc: EditorDoc; tabId: string; groupId: string }) {
  const { t } = useTranslation();
  const waiting = useWaiting((s) => Boolean(s.waiting[doc.id]));
  if (doc.changedOnDisk)
    return (
      <Notice
        tone="warning"
        actions={
          <>
            <Button size="sm" variant="ghost" onClick={() => void openDiffWithDisk(doc.id)}>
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
                // Closed in every group that shows it, so the waiting program carries on.
                const w = useEditor.getState().workspaces[tabId];
                const groups = w?.groups.filter((g) => g.docs.includes(doc.id)) ?? [];
                for (const g of groups) await closeDoc(tabId, g.id, doc.id);
                if (groups.length === 0) await closeDoc(tabId, groupId, doc.id);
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

function Breadcrumbs({ doc, groupId }: { doc: EditorDoc; groupId: string }) {
  const source = useSourceLabel(doc.ref);
  const crumbs = doc.ref ? breadcrumbs(doc.ref.path) : [];
  // The symbols around the cursor (from the outline), after the file name.
  const isText = doc.viewer === 'text' || doc.viewer === 'markdown';
  const outline = useOutline(isText ? doc.id : null, doc.state === 'ready');
  const line = useCursor((s) => (s.info?.groupId === groupId ? s.info.line : null));
  const symbols = outline && line !== null ? pathAt(outline, line) : [];
  const goTo = (it: OutlineItem) => {
    const ed = editorOfGroup(groupId);
    if (!ed) return;
    ed.setPosition({ lineNumber: it.line, column: it.column });
    ed.revealLineInCenterIfOutsideViewport(it.line);
    ed.focus();
  };
  return (
    <nav
      aria-label={doc.ref?.path ?? doc.name}
      className="text-subtle flex h-7 shrink-0 [scrollbar-width:none] items-center gap-0.5 overflow-x-auto px-3 text-[12px] whitespace-nowrap"
    >
      <span className="text-muted font-semibold">{source}</span>
      {crumbs.slice(1).map((c, i, arr) => (
        <span key={c.path} className="flex items-center gap-0.5">
          <ChevronRight className="size-3 shrink-0 opacity-70" />
          {i === arr.length - 1 ? (
            <span className="text-text flex items-center gap-1 font-medium">
              <EntryIcon name={c.name} kind="file" className="size-3.5" />
              {c.name}
            </span>
          ) : (
            <span>{c.name}</span>
          )}
        </span>
      ))}
      {symbols.map((it, i) => (
        <span key={`${String(i)}:${it.name}`} className="flex items-center gap-0.5">
          <ChevronRight className="size-3 shrink-0 opacity-70" />
          <button
            type="button"
            onClick={() => goTo(it)}
            className="hover:text-text max-w-48 truncate transition-colors"
          >
            {it.name}
          </button>
        </span>
      ))}
    </nav>
  );
}

export function EditorGroupView({
  tabId,
  group,
  focused,
  visible,
  canSplit,
}: {
  tabId: string;
  group: Group;
  focused: boolean;
  visible: boolean;
  canSplit: boolean;
}) {
  const { t } = useTranslation();
  const hint = useHint();
  const docs = useEditor((s) => s.docs);
  const active = group.active ? docs[group.active] : undefined;
  const folders = distinctFolders(group.docs.flatMap((id) => (docs[id] ? [docs[id]] : [])));
  const strip = useRef<HTMLDivElement>(null);
  const more: MenuItemDef[] = active
    ? [
        {
          label: t('common.save'),
          icon: <Save />,
          shortcut: hint('save'),
          disabled: !active.dirty && Boolean(active.ref),
          onSelect: () => void saveDoc(active.id),
        },
        {
          label: t('editor.saveAs'),
          shortcut: hint('saveAs'),
          disabled: !isTextual(active.viewer),
          onSelect: () => void saveDoc(active.id, { saveAs: true }),
        },
        ...(active.ref
          ? [
              {
                label: t('editor.reload'),
                icon: <RefreshCw />,
                onSelect: () => void reloadDoc(active.id),
              },
              {
                label: t('editor.compareWithDisk'),
                disabled: !active.dirty,
                onSelect: () => void openDiffWithDisk(active.id),
              },
            ]
          : []),
        ...(modelOf(active.id)
          ? [
              {
                label: t('editor.compareWithClipboard'),
                onSelect: () => void openDiffWithClipboard(active.id, tabId),
              },
              ...(active.ref
                ? [
                    {
                      label: t('editor.compareWithFile'),
                      onSelect: () => void compareWithFile(active.id, tabId),
                    },
                  ]
                : []),
            ]
          : []),
        ...(active.ref &&
        active.viewer !== 'diff' &&
        !active.binary &&
        viewerFor(active.name) !== active.viewer
          ? [
              {
                label: t('editor.openWithViewer', {
                  viewer: t(`viewer.kinds.${viewerFor(active.name)}`),
                }),
                onSelect: () => switchViewer(active.id, viewerFor(active.name)),
              },
            ]
          : []),
        ...(active.ref &&
        !active.binary &&
        active.viewer !== 'log' &&
        active.viewer !== 'diff' &&
        (active.viewer === 'text' || active.viewer === 'markdown' || active.viewer === 'table')
          ? [
              {
                label: t('log.openAsLog'),
                onSelect: () => switchViewer(active.id, 'log'),
              },
            ]
          : []),
        ...(active.ref && active.viewer === 'archive'
          ? [
              {
                label: t('archive.openAsHex'),
                icon: <Binary />,
                onSelect: () => switchViewer(active.id, 'hex'),
              },
            ]
          : []),
        ...(active.viewer !== 'text' &&
        active.viewer !== 'diff' &&
        !active.tooLarge &&
        hasSource(active.name, active.viewer)
          ? [
              {
                label: t('editor.openAsText'),
                icon: <FileText />,
                onSelect: () => switchViewer(active.id, 'text'),
              },
            ]
          : []),
        { separator: true },
        {
          label: t('editor.closeAll'),
          onSelect: () => void closeDocs(tabId, group.id, group.docs),
        },
      ]
    : [];
  return (
    <section
      aria-label={active?.name ?? t('editor.emptyGroup')}
      data-editor-group-drop={group.id}
      onPointerDownCapture={() => focusGroup(tabId, group.id)}
      className="flex h-full min-h-0 min-w-0 flex-col"
    >
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-[var(--border)] px-1.5">
        <div
          ref={strip}
          role="tablist"
          aria-label={t('editor.openFiles')}
          data-group-id={group.id}
          className="flex min-w-0 flex-1 [scrollbar-width:none] items-center gap-1 overflow-x-auto"
          onWheel={(e) => {
            if (strip.current && Math.abs(e.deltaY) > Math.abs(e.deltaX))
              strip.current.scrollLeft += e.deltaY;
          }}
        >
          {group.docs.map((id) => {
            const d = docs[id];
            return d ? (
              <DocTab
                key={id}
                tabId={tabId}
                group={group}
                doc={d}
                active={group.active === id}
                focused={focused}
                folder={folders[id]}
              />
            ) : null;
          })}
        </div>
        {canSplit && active ? (
          <Tooltip
            content={[t('editor.splitRight'), hint('splitEditor')].filter(Boolean).join(' ')}
          >
            <button
              type="button"
              aria-label={t('editor.splitRight')}
              onClick={() => splitGroup(tabId)}
              className="text-muted hover:bg-text/[0.08] hover:text-text flex size-7 shrink-0 items-center justify-center rounded-full transition-colors"
            >
              <Columns2 className="size-3.5" />
            </button>
          </Tooltip>
        ) : null}
        {active ? (
          <DropdownMenu
            align="end"
            items={more}
            trigger={
              <button
                type="button"
                aria-label={t('editor.more')}
                className="text-muted hover:bg-text/[0.08] hover:text-text flex size-7 shrink-0 items-center justify-center rounded-full transition-colors"
              >
                <MoreHorizontal className="size-3.5" />
              </button>
            }
          />
        ) : null}
      </div>
      {active ? (
        <>
          {active.ref ? <Breadcrumbs doc={active} groupId={group.id} /> : null}
          <DocNotices doc={active} tabId={tabId} groupId={group.id} />
          <div className="relative min-h-0 flex-1">
            <DocViewer tabId={tabId} groupId={group.id} doc={active} visible={visible} />
          </div>
        </>
      ) : (
        <EmptyGroup tabId={tabId} />
      )}
    </section>
  );
}

export { MAX_GROUPS };
