// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The custom title bar: OS-appropriate window controls, the project explorer toggle, the
 * pinned Vault tab, session tabs (terminals, splits, file explorers, editors; drag to reorder,
 * middle-click to close), new-tab and command-palette buttons. The whole bar is a window drag
 * region; double-clicking it toggles maximize (handled by Tauri).
 */
import {
  Bell,
  CircleCheck,
  CircleX,
  Columns2,
  Copy,
  FolderOpen,
  History,
  House,
  LayoutGrid,
  Loader2,
  PanelLeft,
  PanelRight,
  Pencil,
  Plus,
  Rows2,
  Command,
  SquareTerminal,
  X,
  Radio,
  Settings,
} from 'lucide-react';
import { useEffect, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { Tooltip } from '@/components/ui/controls';
import { ContextMenu, DropdownMenu, type MenuItemDef } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import { formatShortcut, usePlatform } from '@/lib/platform';
import { VAULT_TAB, isHiddenPane, useApp, type Tab, type TerminalTab } from '@/stores/app';

import { primaryBinding, useKeymap, type ShortcutId } from '../features/palette/shortcuts';
import { NewTabMenu, ProfileIcon } from '../features/terminal/ProfileMenu';
import { profileOf } from '../features/terminal/profiles';
import { useTabTooltip } from '../features/terminal/tabTitle';
import {
  closeOthers,
  closeToRight,
  duplicate,
  requestClose,
  splitPane,
} from '../features/terminal/tabActions';
import { useEditor } from '../features/editor/store';
import { EntryIcon } from '../features/files/fileIcons';
import { useExplorer } from '../features/explorer/store';
import { arrowFocus } from '../features/focus/arrowFocus';
import { toggleSettings } from '../features/focus/focusReturn';
import { canBroadcast, setBroadcast } from '../features/workspaces/broadcast';
import { endedDrag, startDrag, usePaneDrag } from '../features/workspaces/paneDrag';

import { LinuxControls, WindowsControls, useWindowControls } from './WindowControls';

/**
 * A click on a title bar button leaves the keyboard where it was (the terminal you type in),
 * so toggling a panel or opening the palette with the mouse does not take it away.
 */
function keepFocus(e: MouseEvent): void {
  if (e.button === 0) e.preventDefault();
}

function statusColor(tab: Tab): string | null {
  if (tab.kind !== 'terminal') return null;
  switch (tab.status) {
    case 'connecting':
      return 'bg-warning animate-pulse';
    case 'connected':
      return tab.unread ? 'bg-info' : 'bg-success';
    case 'error':
      return 'bg-danger';
    case 'disconnected':
      return 'bg-subtle';
  }
}

type Activity = NonNullable<TerminalTab['activity']>;

/** A tab's activity; a workspace shows the most important one of its panes. */
export function activityOf(tab: Tab, tabs: Tab[]): Activity | null {
  if (tab.kind === 'terminal') return tab.activity ?? null;
  if (tab.kind !== 'workspace') return null;
  const all = tab.panes
    .map((id) => tabs.find((t) => t.id === id))
    .map((t) => (t?.kind === 'terminal' ? t.activity : undefined));
  for (const a of ['failed', 'bell', 'running', 'done'] as const) if (all.includes(a)) return a;
  return null;
}

function ActivityIcon({ activity }: { activity: Activity }) {
  const { t } = useTranslation();
  const label = t(`tabs.activity.${activity}`);
  const cls = 'size-3.5 shrink-0';
  return (
    <span title={label} className="flex">
      <span className="sr-only">{label}</span>
      {activity === 'running' ? <Loader2 className={cn(cls, 'text-muted animate-spin')} /> : null}
      {activity === 'done' ? <CircleCheck className={cn(cls, 'text-success')} /> : null}
      {activity === 'failed' ? <CircleX className={cn(cls, 'text-danger')} /> : null}
      {activity === 'bell' ? <Bell className={cn(cls, 'text-warning')} /> : null}
    </span>
  );
}

function TabIcon({ tab }: { tab: Tab }) {
  const cls = 'size-3.5 shrink-0';
  switch (tab.kind) {
    case 'terminal': {
      const profile = profileOf(tab);
      return profile ? (
        <ProfileIcon kind={profile.kind} className="size-3.5" />
      ) : (
        <SquareTerminal className={cls} />
      );
    }
    case 'workspace':
      // A broadcasting split says so in its tab.
      return tab.broadcast ? (
        <Radio className={cn(cls, 'text-danger')} data-broadcasting />
      ) : (
        <LayoutGrid className={cls} />
      );
    case 'log':
      return <History className={cls} />;
    case 'editor':
      return <EntryIcon name={tab.title} kind="file" className="size-3.5 shrink-0" />;
    case 'explorer':
      return <FolderOpen className={cls} />;
  }
}

function PinnedTab({
  id,
  label,
  icon,
  active,
}: {
  id: string;
  label: string;
  icon: React.ReactNode;
  active: boolean;
}) {
  const activate = useApp((s) => s.activate);
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      // Roving focus: the arrow keys move between the tabs (see TitleBar).
      tabIndex={active ? 0 : -1}
      data-tab-id={id}
      onClick={() => activate(id)}
      className={cn(
        'no-drag flex h-8 shrink-0 items-center gap-2 rounded-full px-3 text-[13px] font-bold transition-colors duration-150',
        active
          ? 'bg-text/[0.1] text-text glass-edge'
          : 'text-muted hover:bg-text/[0.06] hover:text-text',
      )}
    >
      {icon}
      <span className="hidden sm:inline">{label}</span>
    </button>
  );
}

/**
 * The actions on a session tab (rename, split, duplicate, close…), shared by the tab's context
 * menu on desktop and the tab menu of the phone layout. `onRename` starts renaming the tab.
 */
export function useTabMenu(tab: Tab | undefined, onRename: () => void): MenuItemDef[] {
  const { t } = useTranslation();
  const platform = usePlatform();
  const keymap = useKeymap((s) => s.keymap);
  const hint = (id: ShortcutId) => {
    const k = primaryBinding(keymap, id);
    return k ? formatShortcut(platform, k) : undefined;
  };
  const s = useApp.getState;
  if (!tab) return [];
  return [
    {
      label: t('tabs.rename'),
      icon: <Pencil className="size-4" />,
      shortcut: hint('renameTab'),
      onSelect: onRename,
    },
    ...(tab.kind === 'terminal' || tab.kind === 'explorer' || tab.kind === 'workspace'
      ? [
          {
            label: t('shortcuts.splitRight'),
            icon: <Columns2 className="size-4" />,
            shortcut: hint('splitRight'),
            onSelect: () => splitPane(tab.id, 'right'),
          },
          {
            label: t('shortcuts.splitDown'),
            icon: <Rows2 className="size-4" />,
            shortcut: hint('splitDown'),
            onSelect: () => splitPane(tab.id, 'bottom'),
          },
        ]
      : []),
    ...(tab.kind === 'workspace' && canBroadcast(tab, s().tabs)
      ? [
          {
            label: tab.broadcast ? t('broadcast.stop') : t('broadcast.start'),
            icon: <Radio className="size-4" />,
            shortcut: hint('broadcast'),
            danger: tab.broadcast,
            onSelect: () => setBroadcast(tab.id),
          },
        ]
      : []),
    ...(tab.kind === 'terminal'
      ? [
          {
            label: t('tabs.duplicate'),
            icon: <Copy className="size-4" />,
            shortcut: hint('duplicateTab'),
            onSelect: () => duplicate(tab.id),
          },
        ]
      : []),
    { separator: true },
    {
      label: t('tabs.closeTab'),
      icon: <X className="size-4" />,
      shortcut: hint('closeTab'),
      onSelect: () => requestClose(tab.id),
    },
    { label: t('tabs.closeOthers'), onSelect: () => closeOthers(tab.id) },
    { label: t('tabs.closeRight'), onSelect: () => closeToRight(tab.id) },
    {
      label: t('tabs.reopen'),
      shortcut: hint('reopenTab'),
      disabled: s().closedTabs.length === 0,
      onSelect: () => s().reopenClosed(),
    },
  ];
}

function SessionTab({
  tab,
  active,
  activity,
}: {
  tab: Tab;
  active: boolean;
  activity: Activity | null;
}) {
  const { t } = useTranslation();
  const { activate, renaming, setRenaming, renameTab } = useApp();
  const dragging = usePaneDrag((s) => s.source?.id === tab.id);
  // A tab with unsaved files in its editors shows a dot, as the files' own tabs do.
  const editors = tab.kind === 'editor' ? [tab.id] : tab.kind === 'workspace' ? tab.panes : [];
  const unsaved = useEditor((s) =>
    editors.some((id) => s.panes[id]?.docs.some((d) => s.docs[d]?.dirty) ?? false),
  );
  const dot = unsaved ? 'bg-text' : statusColor(tab);
  const editing = renaming === tab.id;
  const onAuxClick = (e: MouseEvent) => {
    if (e.button === 1) {
      e.preventDefault();
      requestClose(tab.id);
    }
  };

  const items = useTabMenu(tab, () => setRenaming(tab.id));
  const tooltip = useTabTooltip(tab);

  return (
    <ContextMenu items={items}>
      <div
        role="tab"
        aria-selected={active}
        // Roving focus: the arrow keys move between the tabs (see TitleBar).
        tabIndex={active ? 0 : -1}
        data-tab-id={tab.id}
        // Drag to reorder, or onto a pane to split it (see paneDrag).
        onPointerDown={(e) => {
          if (!editing) startDrag(e, { kind: 'tab', id: tab.id, title: tab.title });
        }}
        onClick={() => {
          if (!endedDrag()) activate(tab.id);
        }}
        onDoubleClick={() => setRenaming(tab.id)}
        onKeyDown={(e) => {
          if (editing || e.target !== e.currentTarget) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            activate(tab.id);
          }
          if (e.key === 'F2') setRenaming(tab.id);
          // Delete closes the tab (its close button is for the pointer); the keyboard stays in
          // the tab bar, on the tab beside it.
          if (e.key === 'Delete' && !e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault();
            const strip = e.currentTarget.closest('[role="tablist"]');
            const all = strip ? [...strip.querySelectorAll<HTMLElement>('[role="tab"]')] : [];
            const i = all.indexOf(e.currentTarget);
            (all[i + 1] ?? all[i - 1])?.focus();
            requestClose(tab.id);
          }
        }}
        onAuxClick={onAuxClick}
        title={tooltip}
        className={cn(
          // As browser tabs: they share the bar (up to 14rem each) and shrink to their icon
          // before it scrolls.
          'no-drag group @container relative flex h-8 w-56 min-w-10 shrink rounded-full text-[13px] font-bold transition-colors duration-150',
          active
            ? 'bg-text/[0.1] text-text glass-edge'
            : 'text-muted hover:bg-text/[0.06] hover:text-text',
          dragging && 'opacity-50',
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2 pr-1.5 pl-3 @max-[5.5rem]:justify-center @max-[5.5rem]:px-0">
          <TabIcon tab={tab} />
          {editing ? (
            <input
              autoFocus
              // Again once a menu that started the rename has closed (it gives the keyboard back to
              // the tab it opened from).
              ref={(el) => {
                if (!el) return;
                const id = window.setTimeout(() => {
                  if (document.activeElement !== el) {
                    el.focus();
                    el.select();
                  }
                }, 80);
                return () => window.clearTimeout(id);
              }}
              aria-label={t('tabs.rename')}
              defaultValue={tab.title}
              onFocus={(e) => e.currentTarget.select()}
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter') renameTab(tab.id, e.currentTarget.value);
                if (e.key === 'Escape') setRenaming(null);
              }}
              onBlur={(e) => renameTab(tab.id, e.currentTarget.value)}
              className="bg-surface-3 text-text focus:border-accent min-w-0 flex-1 rounded border border-transparent px-1 text-[13px] font-semibold outline-none"
            />
          ) : (
            <span className="min-w-0 flex-1 truncate @max-[5.5rem]:hidden">{tab.title}</span>
          )}
          {activity && !(active && activity !== 'running') ? (
            <span className="contents @max-[5.5rem]:hidden">
              <ActivityIcon activity={activity} />
            </span>
          ) : dot ? (
            <span
              className={cn('size-1.5 shrink-0 rounded-full @max-[5.5rem]:hidden', dot)}
              aria-hidden
            />
          ) : null}
          <button
            type="button"
            // For the pointer: the keyboard closes a tab with Delete or from its menu.
            tabIndex={-1}
            aria-label={t('tabs.close', { title: tab.title })}
            onMouseDown={keepFocus}
            onClick={(e) => {
              e.stopPropagation();
              requestClose(tab.id);
            }}
            className={cn(
              // (A tab shrunk to its icon closes from its menu or with a middle click.)
              'text-subtle hover:bg-text/[0.12] hover:text-text flex size-5 shrink-0 items-center justify-center rounded-full transition-opacity focus:opacity-100 @max-[5.5rem]:hidden',
              active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
            )}
          >
            <X className="size-3.5" />
          </button>
        </div>
      </div>
    </ContextMenu>
  );
}

/**
 * Shows or hides the project explorer on the left of terminal and editor tabs (as Warp's left
 * panel toggle,
 * at the start of the tab bar).
 */
function ExplorerToggle() {
  const { t } = useTranslation();
  const platform = usePlatform();
  const open = useExplorer((s) => s.open);
  const terminalLike = useApp((s) => {
    const kind = s.tabs.find((x) => x.id === s.activeTab)?.kind;
    return kind === 'terminal' || kind === 'workspace' || kind === 'editor';
  });
  const key = useKeymap((s) => primaryBinding(s.keymap, 'fileExplorer'));
  const label = t('explorer.toggle');
  return (
    <Tooltip content={key ? `${label} (${formatShortcut(platform, key)})` : label}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={open && terminalLike}
        disabled={!terminalLike}
        onMouseDown={keepFocus}
        onClick={() => useExplorer.getState().toggle()}
        className={cn(
          'no-drag mr-1 flex size-8 shrink-0 items-center justify-center rounded-[9px] transition-colors disabled:opacity-40 [&>svg]:size-4',
          open && terminalLike
            ? 'bg-accent-soft text-accent-text'
            : 'text-muted hover:bg-text/[0.08] hover:text-text',
        )}
      >
        <PanelLeft />
      </button>
    </Tooltip>
  );
}

/**
 * Broadcast for the split in the active tab (shown when it has two terminals or more): what is
 * typed into one of its terminals goes to all of them. Red while on.
 */
function BroadcastButton() {
  const { t } = useTranslation();
  const platform = usePlatform();
  const keymap = useKeymap((s) => s.keymap);
  const split = useApp((s) => {
    const tab = s.tabs.find((x) => x.id === s.activeTab);
    return tab?.kind === 'workspace' && canBroadcast(tab, s.tabs) ? tab : null;
  });
  if (!split) return null;
  const k = primaryBinding(keymap, 'broadcast');
  const label = split.broadcast ? t('broadcast.stop') : t('broadcast.start');
  return (
    <Tooltip content={k ? `${label} (${formatShortcut(platform, k)})` : label}>
      <button
        type="button"
        aria-label={t('broadcast.toggle')}
        aria-pressed={split.broadcast}
        onMouseDown={keepFocus}
        onClick={() => setBroadcast(split.id)}
        className={cn(
          'flex size-8 items-center justify-center rounded-full transition-colors',
          split.broadcast
            ? 'bg-danger/15 text-danger hover:bg-danger/25'
            : 'text-muted hover:bg-text/[0.08] hover:text-text',
        )}
      >
        <Radio className="size-4" />
      </button>
    </Tooltip>
  );
}

export function TitleBar() {
  const { t } = useTranslation();
  const platform = usePlatform();
  const controls = useWindowControls(platform);
  const { tabs, activeTab, setNewTabOpen, setPaletteOpen, sidePanelOpen, setSidePanelOpen } =
    useApp();
  const mac = platform.kind === 'macos';
  const settingsOpen = useApp((s) => s.activeTab === VAULT_TAB && s.section === 'settings');
  // The active tab stays in view when the bar scrolls (a new tab, Ctrl+Tab…).
  const tabCount = tabs.length;
  useEffect(() => {
    const el = document.querySelector<HTMLElement>(
      `[data-tab-strip] [data-tab-id="${CSS.escape(activeTab)}"]`,
    );
    el?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeTab, tabCount]);
  const keymap = useKeymap((s) => s.keymap);
  const fmt = (id: ShortcutId) => {
    const k = primaryBinding(keymap, id);
    return k ? formatShortcut(platform, k) : null;
  };
  const newTabHint = [t('tabs.new'), fmt('connect') ? `(${fmt('connect') ?? ''})` : '']
    .filter(Boolean)
    .join(' ');
  const activeKind = tabs.find((x) => x.id === activeTab)?.kind;
  const splittable =
    activeKind === 'terminal' || activeKind === 'explorer' || activeKind === 'workspace';
  // The split dropdown also offers the other kind of pane than the one split.
  const focusedKind = useApp((s) => {
    const tab = s.tabs.find((x) => x.id === s.activeTab);
    const id = tab?.kind === 'workspace' ? (tab.focused ?? tab.panes[0]) : tab?.id;
    return s.tabs.find((x) => x.id === id)?.kind;
  });
  const other = focusedKind === 'explorer' ? 'terminal' : 'explorer';

  return (
    <header
      data-tauri-drag-region
      // F6 comes here (features/focus): to the active tab, whose neighbours the arrows reach.
      data-region="tabs"
      data-region-target='[role="tablist"] [role="tab"][aria-selected="true"]'
      className={cn(
        'drag-region border-border glass relative z-10 flex h-12 shrink-0 items-center gap-1 border-b bg-[var(--titlebar-bg)] select-none',
        mac ? 'pl-[84px]' : controls.start.length ? 'pl-0' : 'pl-2',
      )}
    >
      {controls.kind === 'linux' && controls.start.length > 0 ? (
        <LinuxControls actions={controls.start} />
      ) : null}

      <ExplorerToggle />
      <div data-tauri-drag-region className="flex min-w-0 flex-1 items-center gap-1">
        {/* The tabs in it take the keyboard (roving focus), not the list itself. */}
        {/* eslint-disable-next-line jsx-a11y/interactive-supports-focus */}
        <div
          role="tablist"
          aria-label={t('tabs.label')}
          data-tauri-drag-region
          // ←/→, Home and End move between the tabs; Enter or Space shows one, Delete closes
          // it, Shift+F10 opens its menu, Esc returns to the pane.
          onKeyDown={(e) => arrowFocus(e, e.currentTarget, '[role="tab"]', 'horizontal')}
          className="flex min-w-0 items-center gap-1"
        >
          <PinnedTab
            id={VAULT_TAB}
            label={t('tabs.vault')}
            icon={<House className="size-4" />}
            active={activeTab === VAULT_TAB}
          />
          {tabs.length > 0 && (
            <div className="bg-border-strong mx-1.5 h-4 w-px shrink-0" aria-hidden />
          )}
          <div
            data-tauri-drag-region
            data-tab-strip
            className="flex min-w-0 [scrollbar-width:none] items-center gap-1 overflow-x-auto"
            // The mouse wheel scrolls the tabs sideways (Shift+wheel and sideways swipes do so
            // by themselves).
            onWheel={(e) => {
              if (e.shiftKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
              const lines = e.deltaMode === WheelEvent.DOM_DELTA_LINE;
              e.currentTarget.scrollLeft += lines ? e.deltaY * 16 : e.deltaY;
            }}
          >
            {tabs.map((tab) =>
              isHiddenPane(tab) ? null : (
                <SessionTab
                  key={tab.id}
                  tab={tab}
                  active={activeTab === tab.id}
                  activity={activityOf(tab, tabs)}
                />
              ),
            )}
          </div>
        </div>
        <Tooltip content={newTabHint}>
          <button
            type="button"
            aria-label={t('tabs.new')}
            onMouseDown={keepFocus}
            onClick={() => setNewTabOpen(true)}
            className="no-drag text-muted hover:bg-text/[0.08] hover:text-text flex size-8 shrink-0 items-center justify-center rounded-full transition-colors"
          >
            <Plus className="size-4" />
          </button>
        </Tooltip>
        {platform.localTerminal ? <NewTabMenu /> : null}
        <div data-tauri-drag-region className="h-full min-w-6 flex-1" />
      </div>

      <div className="no-drag flex items-center gap-1 pr-1.5">
        <Tooltip
          content={[t('palette.open'), fmt('palette') ? `(${fmt('palette') ?? ''})` : '']
            .filter(Boolean)
            .join(' ')}
        >
          <button
            type="button"
            aria-label={t('palette.open')}
            onMouseDown={keepFocus}
            onClick={() => setPaletteOpen(true)}
            className="text-muted hover:bg-text/[0.08] hover:text-text flex size-8 items-center justify-center rounded-full transition-colors"
          >
            <Command className="size-4" />
          </button>
        </Tooltip>
        {splittable ? (
          <DropdownMenu
            items={[
              {
                label: t('shortcuts.splitRight'),
                icon: <Columns2 />,
                shortcut: fmt('splitRight') ?? undefined,
                onSelect: () => splitPane(activeTab, 'right'),
              },
              {
                label: t('shortcuts.splitDown'),
                icon: <Rows2 />,
                shortcut: fmt('splitDown') ?? undefined,
                onSelect: () => splitPane(activeTab, 'bottom'),
              },
              { separator: true },
              {
                label: t(
                  other === 'terminal' ? 'panes.splitRightTerminal' : 'panes.splitRightExplorer',
                ),
                icon: other === 'terminal' ? <SquareTerminal /> : <FolderOpen />,
                onSelect: () => splitPane(activeTab, 'right', other),
              },
              {
                label: t(
                  other === 'terminal' ? 'panes.splitDownTerminal' : 'panes.splitDownExplorer',
                ),
                icon: other === 'terminal' ? <SquareTerminal /> : <FolderOpen />,
                onSelect: () => splitPane(activeTab, 'bottom', other),
              },
            ]}
            trigger={
              <button
                type="button"
                aria-label={t('panes.split')}
                title={t('panes.split')}
                className="text-muted hover:bg-text/[0.08] hover:text-text flex size-8 items-center justify-center rounded-full transition-colors"
              >
                <Columns2 className="size-4" />
              </button>
            }
          />
        ) : null}
        <BroadcastButton />
        {activeKind === 'terminal' || activeKind === 'workspace' ? (
          <Tooltip
            content={[
              t('terminal.sidePanel'),
              fmt('sidePanel') ? `(${fmt('sidePanel') ?? ''})` : '',
            ]
              .filter(Boolean)
              .join(' ')}
          >
            <button
              type="button"
              aria-label={t('terminal.sidePanel')}
              aria-pressed={sidePanelOpen}
              onMouseDown={keepFocus}
              onClick={() => setSidePanelOpen(!sidePanelOpen)}
              className={cn(
                'hover:bg-text/[0.08] hover:text-text flex size-8 items-center justify-center rounded-full transition-colors',
                sidePanelOpen ? 'text-accent-text bg-accent-soft' : 'text-muted',
              )}
            >
              <PanelRight className="size-4" />
            </button>
          </Tooltip>
        ) : null}
        <Tooltip
          content={[t('nav.settings'), fmt('settings') ? `(${fmt('settings') ?? ''})` : '']
            .filter(Boolean)
            .join(' ')}
        >
          <button
            type="button"
            aria-label={t('nav.settings')}
            aria-pressed={settingsOpen}
            onMouseDown={keepFocus}
            onClick={toggleSettings}
            className={cn(
              'hover:bg-text/[0.08] hover:text-text flex size-8 items-center justify-center rounded-full transition-colors',
              settingsOpen ? 'text-accent-text bg-accent-soft' : 'text-muted',
            )}
          >
            <Settings className="size-4" />
          </button>
        </Tooltip>
      </div>

      {controls.kind === 'windows' ? <WindowsControls /> : null}
      {controls.kind === 'linux' ? <LinuxControls actions={controls.end} /> : null}
    </header>
  );
}

/**
 * The title bar without tabs or vault actions, for the screens shown before the vault is
 * unlocked (create, unlock, restore, pairing): a window drag region (double-click toggles
 * maximize) with the same window controls and macOS traffic-light inset as {@link TitleBar}.
 * Renders nothing where the OS draws the window frame (mobile, native decorations).
 */
export function WindowBar() {
  const platform = usePlatform();
  const controls = useWindowControls(platform);
  if (platform.mobile || platform.nativeDecorations) return null;
  const mac = platform.kind === 'macos';
  return (
    <header
      data-tauri-drag-region
      className={cn(
        'drag-region flex h-12 shrink-0 items-center gap-1 select-none',
        mac ? 'pl-[84px]' : controls.start.length ? 'pl-0' : 'pl-2',
      )}
    >
      {controls.kind === 'linux' && controls.start.length > 0 ? (
        <LinuxControls actions={controls.start} />
      ) : null}
      <div data-tauri-drag-region className="h-full min-w-6 flex-1" />
      {controls.kind === 'windows' ? <WindowsControls /> : null}
      {controls.kind === 'linux' ? <LinuxControls actions={controls.end} /> : null}
    </header>
  );
}
