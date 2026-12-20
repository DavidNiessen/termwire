// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The main window layout. Desktop and tablet use the custom title bar with tabs; phones use a
 * bottom tab bar (Vault · Connections · Settings) and full-screen session tabs.
 */
import {
  ArrowLeft,
  Code2,
  FolderOpen,
  FolderTree,
  House,
  LayoutGrid,
  Lock,
  MoreVertical,
  PanelRight,
  Plus,
  Search,
  Settings,
  SquareTerminal,
  X,
} from 'lucide-react';
import {
  Suspense,
  lazy,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';

import { askText } from '@/components/ask';
import { OsIcon } from '@/components/OsIcon';
import { FRAME_GAP, PANE, PANE_SHAPE } from '@/components/ui/frame';
import { EmptyState } from '@/components/ui/misc';
import { DropdownMenu, Sheet, type MenuItemDef } from '@/components/ui/overlay';
import { ResizablePanel } from '@/components/ui/ResizablePanel';
import { ScrollStrip } from '@/components/ui/ScrollStrip';
import { cn } from '@/lib/cn';
import { EMPTY } from '@/lib/empty';
import type { VaultStatus } from '@/lib/ipc';
import { isApple, useBreakpoint, usePlatform, type Breakpoint } from '@/lib/platform';
import { useGroups, useHosts, useSettings } from '@/lib/queries';
import {
  VAULT_TAB,
  isHiddenPane,
  isPinnedTab,
  useApp,
  type Tab,
  type VaultSection,
} from '@/stores/app';
import { PANEL_LIMITS, usePanelWidth, usePanelWidths } from '@/stores/panelWidths';

import { GuideHost } from '../features/guide/GuideHost';
import { GroupInspector } from '../features/hosts/GroupInspector';
import { HostInspector } from '../features/hosts/HostInspector';
import { HostsView } from '../features/hosts/HostsView';
import { ImportDialog } from '../features/import/ImportDialog';
import { useLaunchRequests } from '../features/launch/launch';
import { CommandPalette } from '../features/palette/CommandPalette';
import { NewTabDialog } from '../features/palette/NewTabDialog';
import { placeOf, runEditorAction, runTerminalAction } from '../features/palette/keyTargets';
import {
  SequenceController,
  compile,
  type KeyContext,
  type SequenceEntry,
} from '../features/palette/sequences';
import { SequenceHint } from '../features/palette/SequenceHint';
import {
  DEFAULT_LEADER,
  LEADER_DOC,
  SHORTCUTS_DOC,
  actionFor,
  editorKeeps,
  leaderSettings,
  passKeyThrough,
  useKeymap,
  type LeaderSettings,
  type ShortcutId,
  type ShortcutOverrides,
} from '../features/palette/shortcuts';
import { ExplorerGlobals, ExplorerPane } from '../features/sftp/ExplorerView';
import { LOCAL, openExplorer } from '../features/sftp/store';
import { SnippetsView } from '../features/snippets/SnippetsView';
import { ExplorerSidebar, ProjectExplorer } from '../features/explorer/ProjectExplorer';
import { useExplorer } from '../features/explorer/store';
import { TerminalSidePanel } from '../features/terminal/SidePanel';
import { terminalAt, terminalRegistry } from '../features/terminal/registry';
import { preloadTerminal, TerminalLayer, TerminalSlot } from '../features/terminal/TerminalLayer';
import { AgentApprovals } from '../features/agents/AgentApprovals';
import { AiOffer } from '../features/ai/AiOffer';
import { useSessions } from '../features/terminal/sessions';
import {
  NeedsYouSection,
  useProgramStatusWatcher,
  useStatusShown,
} from '../features/terminal/NeedsYou';
import { useNeedsYou } from '../features/terminal/programStatus';
import { TabJobsMark } from '../features/terminal/JobsMark';
import { StatusIndicator } from '../features/terminal/StatusIndicator';
import {
  activeSplit,
  activeTerminal,
  currentTabId,
  cycleTab,
  duplicate,
  goToTab,
  moveActive,
  newTab,
  openProfileAt,
  requestClose,
  splitPane,
} from '../features/terminal/tabActions';
import { useProfileSetup } from '../features/terminal/profiles';
import { terminalPane, usePaneLook } from '../features/terminal/terminalTheme';
import { useTabRestore } from '../features/terminal/restore';
import { DEFAULT_TERMINAL_SETTINGS, type TerminalSettings } from '../features/terminal/settings';
import { useTerminalSettingsMigration } from '../features/terminal/settingsMigration';
import { useAppearanceSync } from '../features/appearance/sync';
import { useActiveTheme } from '../features/appearance/resolve';
import { ContainersDialog } from '../features/containers/ContainersDialog';
import { useTabTitles } from '../features/terminal/tabTitle';
import { toggleSettings, useFocusReturn } from '../features/focus/focusReturn';
import { cycleRegion, flashPane, focusProjectExplorer, inOverlay } from '../features/focus/regions';
import { setBroadcast } from '../features/workspaces/broadcast';
import { PaneDragLayer } from '../features/workspaces/PaneDragLayer';
import { focusedPane, terminalOfTab } from '../features/workspaces/paneFocus';
import type { Direction } from '../features/workspaces/paneTree';
import { reopenClosed, watchClosed } from '../features/workspaces/reopen';
import { WorkspaceView } from '../features/workspaces/WorkspaceView';
import { EditorPane, useEditorPaneLook } from '../features/editor/EditorPane';
import { EditorMenuHost } from '../features/editor/editorMenu';
import { NavigationPopupHost } from '../features/editor/navigation/NavigationPopup';
import { QuickOpen } from '../features/editor/QuickOpen';
import { GitHosts } from '../features/editor/git/GitHosts';
import { closeDoc, takeClosedFile } from '../features/editor/documents';
import { openInEditor } from '../features/editor/open';
import { watchEditorTabs } from '../features/editor/lifecycle';
import { useEditorRestore } from '../features/editor/restore';
import { useEditor } from '../features/editor/store';
import { SerialDialog } from '../features/terminal/SerialDialog';
import type { LockScreenStart } from '../features/vault-lock/LockScreen';
import { GlobalPrompts } from './GlobalPrompts';
import { WindowBar } from './WindowControls';
import { TitleBar, useTabMenu, useTabStatus } from './TitleBar';
import { SECTIONS, VaultBadge, VaultNav } from './VaultNav';

// The vault's sections other than the hosts and snippets (which terminals use too): each is
// loaded the first time it is opened, so they do not hold up the start.
const ForwardingView = lazy(() =>
  import('../features/forwarding/ForwardingView').then((m) => ({ default: m.ForwardingView })),
);
const KeychainView = lazy(() =>
  import('../features/keychain/KeychainView').then((m) => ({ default: m.KeychainView })),
);
const KnownHostsView = lazy(() =>
  import('../features/known-hosts/KnownHostsView').then((m) => ({ default: m.KnownHostsView })),
);
const LogsView = lazy(() =>
  import('../features/logs/LogsView').then((m) => ({ default: m.LogsView })),
);
const RunbooksView = lazy(() =>
  import('../features/runbooks/RunbooksView').then((m) => ({ default: m.RunbooksView })),
);
const SettingsView = lazy(() =>
  import('../features/settings/SettingsView').then((m) => ({ default: m.SettingsView })),
);
// A saved session log in a tab of its own (xterm, which the terminals load after the start).
const LogViewer = lazy(() =>
  import('../features/logs/LogViewer').then((m) => ({ default: m.LogViewer })),
);

interface ShellProps {
  status: VaultStatus;
  onStatus: (s: VaultStatus) => void;
  onLock: () => void;
  /** Switches to another vault (the current one is locked and closed first). */
  onSwitchVault: (name: string) => void;
  /** Locks the vault and opens the create, restore or pairing screen. */
  onVaultFlow: (start: LockScreenStart) => void;
}

const NO_OVERRIDES: ShortcutOverrides = {};

const PANE_DIRECTION: Record<
  | 'focusPaneLeft'
  | 'focusPaneRight'
  | 'focusPaneUp'
  | 'focusPaneDown'
  | 'resizePaneLeft'
  | 'resizePaneRight'
  | 'resizePaneUp'
  | 'resizePaneDown',
  Direction
> = {
  focusPaneLeft: 'left',
  focusPaneRight: 'right',
  focusPaneUp: 'up',
  focusPaneDown: 'down',
  resizePaneLeft: 'left',
  resizePaneRight: 'right',
  resizePaneUp: 'up',
  resizePaneDown: 'down',
};

function useShortcuts(onLock: () => void) {
  const platform = usePlatform();
  const sessions = useSessions();
  const { settings: overrides } = useSettings<ShortcutOverrides>(SHORTCUTS_DOC, NO_OVERRIDES);
  const { settings: terminal } = useSettings<TerminalSettings>(
    'terminal',
    DEFAULT_TERMINAL_SETTINGS,
  );
  const { settings: leaderDoc } = useSettings<LeaderSettings>(LEADER_DOC, DEFAULT_LEADER);
  const leader = useMemo(() => leaderSettings(leaderDoc), [leaderDoc]);
  const editorShortcuts = terminal.editorShortcuts;
  const apple = isApple(platform);
  // Layout effects: the keymap and the handler are there before the window shows the app for
  // the first time, so a shortcut pressed as soon as it shows (right after unlocking) works.
  useLayoutEffect(() => {
    useKeymap.getState().set(apple, overrides, editorShortcuts, leader);
  }, [apple, overrides, editorShortcuts, leader]);
  // Key sequences and the leader key (see `sequences.ts`), matched before anything else.
  const [sequences] = useState(() => new SequenceController());
  useLayoutEffect(() => {
    const configure = () => {
      const st = useKeymap.getState();
      sequences.configure(compile(st.keymap, st.apple, st.leader.key), st.leader.timeout);
    };
    configure();
    const unsubscribe = useKeymap.subscribe((st, prev) => {
      if (st.keymap !== prev.keymap || st.leader !== prev.leader) configure();
      else if (st.recording && !prev.recording) sequences.cancel();
    });
    // A click or the window losing focus ends a started sequence.
    const cancel = () => sequences.cancel();
    window.addEventListener('blur', cancel);
    window.addEventListener('pointerdown', cancel, { capture: true });
    return () => {
      unsubscribe();
      window.removeEventListener('blur', cancel);
      window.removeEventListener('pointerdown', cancel, { capture: true });
      sequences.dispose();
    };
  }, [sequences]);
  useLayoutEffect(() => {
    // The key press being handled, for `context` (one object for every press, so matching a
    // press against the sequences allocates nothing).
    let current: KeyboardEvent | null = null;
    const context: KeyContext = {
      inScope: (scope) => {
        if (scope === 'global' || !current) return true;
        const place = placeOf(current.target);
        return scope === 'terminal' ? place.terminal !== null : place.editor !== null;
      },
      // As for a single key: the code editor's editing keys and the keys a shell or program
      // in the terminal edits with stay theirs.
      mayStart: () => {
        const e = current;
        if (!e) return false;
        if (editorKeeps(e, apple)) return false;
        const at = e.target instanceof HTMLElement ? e.target : null;
        return !(at?.closest('.xterm') && terminalAt(at)?.keepsKey?.(e));
      },
    };
    const runSequence = (entry: SequenceEntry, e: KeyboardEvent) => {
      if (entry.scope === 'global') run(entry.id, null);
      else if (entry.scope === 'terminal') runTerminalAction(placeOf(e.target), entry.id);
      else runEditorAction(placeOf(e.target), entry.id);
    };
    const handler = (e: KeyboardEvent) => {
      if (e.type !== 'keydown') return;
      const { keymap, recording } = useKeymap.getState();
      if (recording) return;
      if (!sequences.idle) {
        current = e;
        const step = sequences.handle(e, apple, context);
        current = null;
        if (step.kind === 'pass') {
          // The leader twice: the key itself, to whatever has the keyboard.
          passKeyThrough(e);
          return;
        }
        if (step.kind !== 'none') {
          e.preventDefault();
          e.stopPropagation();
          if (step.kind === 'run') runSequence(step.entry, e);
          return;
        }
      }
      if (e.isComposing) return;
      // App shortcuts win over the code editor's own keys, except those it needs for editing
      // text (⌘D adds a cursor, Alt+↑/↓ move lines, Vim's control keys…).
      if (editorKeeps(e, apple)) return;
      // Find on a terminal tab opens the terminal's search wherever the keyboard is (its
      // blocks, a pane header…), not the webview's own find bar. In the terminal itself and in
      // text fields, they handle the key.
      const target = e.target instanceof HTMLElement ? e.target : null;
      const ownKeys = target?.closest(
        '.xterm, input, textarea, select, [contenteditable="true"], .monaco-editor',
      );
      if (!ownKeys && actionFor(e, keymap, apple, 'terminal') === 'search') {
        const term = activeTerminal();
        const handle = term ? terminalRegistry.get(term.id) : undefined;
        if (handle) {
          e.preventDefault();
          e.stopPropagation();
          handle.action('search');
          return;
        }
      }
      // In a terminal, the keys its shell or full-screen program edits with (Ctrl+W, Ctrl+K…
      // outside Apple platforms) are theirs; the app's actions have Ctrl+Shift keys too.
      if (target?.closest('.xterm') && terminalAt(target)?.keepsKey?.(e)) return;
      if (run(actionFor(e, keymap, apple, 'global'), e)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    /**
     * Runs global action `action`, for key press `e` (`null` from a key sequence); whether it
     * did anything (if not, the key goes on to the terminal, editor or list).
     */
    const run = (action: ShortcutId | null, e: KeyboardEvent | null): boolean => {
      const s = useApp.getState();
      let handled = true;
      switch (action) {
        case 'palette':
          s.setPaletteOpen(!s.paletteOpen);
          break;
        case 'newTab':
          newTab(platform.localTerminal);
          break;
        case 'connect':
          s.setNewTabOpen(true);
          break;
        case 'jump':
          s.setPaletteOpen(true);
          break;
        case 'local':
          if (platform.localTerminal) sessions.openLocal();
          break;
        case 'newExplorer':
          openExplorer(LOCAL);
          break;
        case 'closeTab': {
          const id = currentTabId();
          const tab = s.tabs.find((x) => x.id === id);
          const pane = id ? focusedPane(s.tabs, id) : null;
          const doc = pane?.kind === 'editor' ? useEditor.getState().panes[pane.id]?.active : null;
          // In an editor, Mod+W closes the file (the pane goes with its last file); in a split
          // it closes the focused pane, as in other terminal apps.
          if (pane && doc) {
            void closeDoc(pane.id, doc);
          } else if (tab?.kind === 'workspace' && tab.focused && tab.panes.length > 1) {
            requestClose(tab.id, tab.focused);
          } else if (id) requestClose(id);
          break;
        }
        case 'splitRight':
        case 'splitDown': {
          const id = currentTabId();
          const kind = s.tabs.find((x) => x.id === id)?.kind;
          if (
            id &&
            (kind === 'terminal' ||
              kind === 'explorer' ||
              kind === 'editor' ||
              kind === 'workspace')
          ) {
            splitPane(id, action === 'splitRight' ? 'right' : 'bottom');
          } else handled = false;
          break;
        }
        case 'nextPane':
        case 'prevPane': {
          const ws = activeSplit();
          if (ws) {
            s.cyclePane(ws.id, action === 'nextPane' ? 1 : -1);
            flashPane(ws.id);
          } else handled = false;
          break;
        }
        // Pane keys only act in a split with a pane that way; elsewhere the key goes to the
        // terminal (word movement), the editor or the file list.
        case 'focusPaneLeft':
        case 'focusPaneRight':
        case 'focusPaneUp':
        case 'focusPaneDown': {
          const ws = activeSplit();
          if (ws && s.focusDirection(ws.id, PANE_DIRECTION[action])) flashPane(ws.id);
          else handled = false;
          break;
        }
        case 'resizePaneLeft':
        case 'resizePaneRight':
        case 'resizePaneUp':
        case 'resizePaneDown': {
          const ws = activeSplit();
          if (ws) s.resizeFocused(ws.id, PANE_DIRECTION[action], 0.05);
          else handled = false;
          break;
        }
        case 'zoomPane': {
          const ws = activeSplit();
          if (ws) s.toggleZoom(ws.id);
          else handled = false;
          break;
        }
        case 'reopenTab': {
          // In an editor, the file closed last comes back first; elsewhere the tab or pane
          // closed last, else the file closed last (beside where you are).
          const id = currentTabId();
          const pane = id ? focusedPane(s.tabs, id) : null;
          if (pane?.kind === 'editor') {
            const ref = takeClosedFile();
            if (ref) {
              openInEditor({ ...ref, tabId: pane.id });
              break;
            }
          }
          if (!reopenClosed()) {
            const ref = takeClosedFile();
            if (ref) openInEditor(ref);
          }
          break;
        }
        case 'duplicateTab': {
          const term = activeTerminal();
          if (term) duplicate(term.id);
          break;
        }
        case 'renameTab': {
          const id = currentTabId();
          if (id) s.setRenaming(id);
          break;
        }
        case 'nextTab':
          cycleTab(1);
          break;
        case 'prevTab':
          cycleTab(-1);
          break;
        case 'moveTabLeft':
          moveActive(-1);
          break;
        case 'moveTabRight':
          moveActive(1);
          break;
        case 'sidePanel':
          s.setSidePanelOpen(!s.sidePanelOpen);
          break;
        case 'ports':
          s.showSidePanel('ports');
          break;
        case 'lock':
          onLock();
          break;
        case 'settings':
          toggleSettings();
          break;
        // F6 / Shift+F6: the next or previous region of the window (dialogs keep the keyboard).
        case 'nextRegion':
        case 'prevRegion':
          if (inOverlay(document.activeElement)) handled = false;
          else cycleRegion(action === 'nextRegion' ? 1 : -1);
          break;
        case 'focusExplorer':
          handled = focusProjectExplorer();
          break;
        case 'broadcast': {
          const ws = activeSplit();
          if (ws) setBroadcast(ws.id);
          break;
        }
        default: {
          if (!e) {
            handled = false;
            break;
          }
          // Mod+1…9 everywhere, and Alt+1…9 outside Apple platforms as before.
          const digit = /^Digit([1-9])$/.exec(e.code)?.[1];
          const mod = apple ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
          const alt = !apple && e.altKey && !e.ctrlKey && !e.metaKey;
          if (digit && !e.shiftKey && ((mod && !e.altKey) || alt)) goToTab(Number(digit));
          // Mod+Shift+1…9: a new tab with the n-th terminal profile.
          else if (digit && e.shiftKey && mod && !e.altKey && platform.localTerminal)
            openProfileAt(Number(digit));
          else handled = false;
        }
      }
      return handled;
    };
    window.addEventListener('keydown', handler, { capture: true });
    return () => window.removeEventListener('keydown', handler, { capture: true });
  }, [platform, apple, sessions, onLock, sequences]);
}

function SectionView({
  status,
  onStatus,
  onImport,
  onVaultFlow,
}: {
  status: VaultStatus;
  onStatus: (s: VaultStatus) => void;
  onImport: () => void;
  onVaultFlow: (start: LockScreenStart) => void;
}) {
  const section = useApp((s) => s.section);
  return (
    <Suspense fallback={null}>
      <Section section={section} {...{ status, onStatus, onImport, onVaultFlow }} />
    </Suspense>
  );
}

function Section({
  section,
  status,
  onStatus,
  onImport,
  onVaultFlow,
}: {
  section: VaultSection;
  status: VaultStatus;
  onStatus: (s: VaultStatus) => void;
  onImport: () => void;
  onVaultFlow: (start: LockScreenStart) => void;
}) {
  switch (section) {
    case 'hosts':
      return <HostsView onImport={onImport} />;
    case 'keychain':
      return <KeychainView />;
    case 'forwarding':
      return <ForwardingView />;
    case 'snippets':
      return <SnippetsView />;
    case 'runbooks':
      return <RunbooksView />;
    case 'knownHosts':
      return <KnownHostsView onImport={onImport} />;
    case 'logs':
      return <LogsView />;
    case 'settings':
      return <SettingsView status={status} onStatus={onStatus} onVaultFlow={onVaultFlow} />;
  }
}

function Inspector() {
  const selected = useApp((s) => s.selected);
  const hosts = useHosts().data ?? EMPTY;
  const groups = useGroups().data ?? EMPTY;
  if (!selected) return null;
  if (selected.kind === 'host') {
    const h = hosts.find((x) => x.id === selected.id);
    return h ? <HostInspector key={h.id} host={h} /> : null;
  }
  const g = groups.find((x) => x.id === selected.id);
  return g ? <GroupInspector key={g.id} group={g} /> : null;
}

/** All session tabs stay mounted (hidden when inactive) so terminals keep their state. */
function SessionArea({ tabs, activeTab }: { tabs: Tab[]; activeTab: string }) {
  const sidePanelOpen = useApp((s) => s.sidePanelOpen);
  const explorerOpen = useExplorer((s) => s.open);
  const all = useApp((s) => s.tabs);
  const bp = useBreakpoint();
  return (
    <>
      {tabs.map((tab) => {
        if (isHiddenPane(tab)) return null;
        const active = tab.id === activeTab;
        return (
          <SessionTabView
            key={tab.id}
            tab={tab}
            active={active}
            explorer={active && explorerOpen && bp !== 'phone'}
            sidePanel={active && sidePanelOpen && bp !== 'phone'}
            // Only the active tab shows the side panel: the others need not know its terminal.
            sidePanelTab={active ? (terminalOfTab(tab, all)?.id ?? tab.id) : null}
            bp={bp}
          />
        );
      })}
    </>
  );
}

/**
 * One session tab of the session area. It renders again only when its own tab (or what it
 * shows beside it) changes, not whenever another tab's title, status or activity does.
 */
const SessionTabView = memo(function SessionTabView({
  tab,
  active,
  explorer,
  sidePanel,
  sidePanelTab,
  bp,
}: {
  tab: Tab;
  active: boolean;
  /** The project explorer shows beside it. */
  explorer: boolean;
  /** The terminal side panel shows beside it (or over it on narrow windows). */
  sidePanel: boolean;
  /** The terminal the side panel is for. */
  sidePanelTab: string | null;
  bp: Breakpoint;
}) {
  // A terminal's or an editor's pane is drawn as its content asks (clear where its text is drawn
  // on a transparent backdrop); anything else is a panel.
  const terminalLook = usePaneLook(tab.kind === 'terminal' ? tab : null);
  const editorLook = useEditorPaneLook(tab.kind === 'editor');
  const own = terminalPane(terminalLook ?? editorLook);
  return (
    <div
      className={cn('absolute inset-0 flex min-h-0', FRAME_GAP, !active && 'invisible')}
      aria-hidden={!active}
    >
      {explorer &&
      (tab.kind === 'terminal' || tab.kind === 'workspace' || tab.kind === 'editor') ? (
        <ExplorerSidebar />
      ) : null}
      {/* The tab's panes: F6 gives the keyboard to the focused one (features/focus). The
          columns beside them give way before they get narrower than this. */}
      <div
        // A split's panes are panes of the frame themselves; anything else is drawn in one.
        className={cn(
          'min-w-[min(20rem,50%)] flex-1',
          tab.kind !== 'workspace' && own.className,
          bp === 'phone' && 'rounded-none',
        )}
        style={tab.kind === 'workspace' ? undefined : own.style}
        data-region="main"
        data-region-tab={tab.id}
      >
        {tab.kind === 'terminal' ? (
          // A tab or pane dragged onto a plain terminal tab splits it.
          <div data-drop-tab={tab.id} data-drop-pane={tab.id} className="h-full">
            <TerminalSlot id={tab.id} visible={active} className="h-full" />
          </div>
        ) : null}
        {tab.kind === 'workspace' ? <WorkspaceView ws={tab} active={active} /> : null}
        {tab.kind === 'log' ? (
          <Suspense fallback={null}>
            <LogViewer tab={tab} />
          </Suspense>
        ) : null}
        {tab.kind === 'explorer' ? (
          // A tab or pane dragged onto a plain file explorer tab splits it.
          <div data-drop-tab={tab.id} data-drop-pane={tab.id} className="flex h-full">
            <ExplorerPane pane={tab} active={active} />
          </div>
        ) : null}
        {tab.kind === 'editor' ? (
          // A tab or pane dragged onto an editor tab splits it.
          <div data-drop-tab={tab.id} data-drop-pane={tab.id} className="flex h-full">
            <EditorPane tab={tab} active={active} />
          </div>
        ) : null}
      </div>
      {sidePanel && sidePanelTab && (tab.kind === 'terminal' || tab.kind === 'workspace') ? (
        <SidePanelColumn
          tabId={sidePanelTab}
          hostId={tab.kind === 'terminal' ? tab.hostId : null}
          // Over the terminal on narrow windows, where it would otherwise be squeezed to a
          // few columns.
          over={bp !== 'desktop'}
        />
      ) : null}
    </div>
  );
});

/** The session tabs of the desktop and tablet layouts. */
function DesktopSessionArea() {
  const tabs = useApp((s) => s.tabs);
  const activeTab = useApp((s) => s.activeTab);
  return <SessionArea tabs={tabs} activeTab={activeTab} />;
}

/** The terminal side panel, in a column on the right that the user can resize. */
function SidePanelColumn({
  tabId,
  hostId,
  over,
}: {
  tabId: string;
  hostId: string | null;
  /** Over the terminal rather than beside it. */
  over: boolean;
}) {
  const { t } = useTranslation();
  const width = usePanelWidth('sidePanel');
  const setWidth = usePanelWidths((s) => s.setWidth);
  return (
    <ResizablePanel
      side="left"
      width={width}
      limits={PANEL_LIMITS.sidePanel}
      onWidth={(w) => setWidth('sidePanel', w)}
      label={t('panels.sidePanel')}
      data-region="sidePanel"
      className={cn(over && 'absolute inset-y-0 right-0 z-20 max-w-full')}
      pane={cn('flex', PANE, over && 'shadow-2xl')}
    >
      <TerminalSidePanel tabId={tabId} hostId={hostId} />
    </ResizablePanel>
  );
}

/** The selected host's or group's details, in a column on the right that the user can resize. */
function InspectorColumn() {
  const { t } = useTranslation();
  const width = usePanelWidth('inspector');
  const setWidth = usePanelWidths((s) => s.setWidth);
  return (
    <ResizablePanel
      as="aside"
      side="left"
      width={width}
      limits={PANEL_LIMITS.inspector}
      onWidth={(w) => setWidth('inspector', w)}
      label={t('panels.inspector')}
      data-region="inspector"
      className="animate-slide-in-right"
      pane={PANE}
    >
      <Inspector />
    </ResizablePanel>
  );
}

/**
 * What the desktop shell shows besides the session tabs. It subscribes to these alone, so a
 * tab opening, closing or changing its title renders the session area and the tab bar, not the
 * Vault's sections, the dialogs and the rest of the window.
 */
function DesktopShell({ status, onStatus, onLock, onSwitchVault, onVaultFlow }: ShellProps) {
  const bp = useBreakpoint();
  const inVault = useApp((s) => s.activeTab === VAULT_TAB);
  const selected = useApp((s) => s.selected);
  const select = useApp((s) => s.select);
  const [importOpen, setImportOpen] = useState(false);
  const openImport = useCallback(() => setImportOpen(true), []);
  const section = useApp((s) => s.section);
  const showInspector = inVault && selected && section === 'hosts';
  return (
    <div className="flex h-full flex-col">
      <TitleBar />
      {/* The window's frame: its panes are cards, apart by a gap of the window's colour. */}
      <main className="relative mx-[var(--frame-gap)] mb-[var(--frame-gap)] min-h-0 flex-1">
        <div
          className={cn('absolute inset-0 flex', FRAME_GAP, !inVault && 'invisible')}
          aria-hidden={!inVault}
        >
          <VaultNav
            compact={bp === 'tablet'}
            status={status}
            onLock={onLock}
            onSwitchVault={onSwitchVault}
            onVaultFlow={onVaultFlow}
            onStatus={onStatus}
          />
          {/* The section (F6 and the Home tab give it the keyboard; Tab moves on into it). The
              details beside it give way before it gets narrower than this. */}
          <div
            className={cn('min-w-[min(20rem,50%)] flex-1 outline-none', PANE)}
            data-region="main"
            tabIndex={-1}
          >
            <SectionView
              status={status}
              onStatus={onStatus}
              onImport={openImport}
              onVaultFlow={onVaultFlow}
            />
          </div>
          {showInspector && bp === 'desktop' ? <InspectorColumn /> : null}
        </div>
        <DesktopSessionArea />
        <TerminalLayer />
      </main>
      <PaneDragLayer />
      <ExplorerGlobals />
      {showInspector && bp !== 'desktop' ? (
        <Sheet open onOpenChange={(o) => !o && select(null)}>
          <Inspector />
        </Sheet>
      ) : null}
      <SidePanelSheet />
      <ExplorerSheet />
      <CommandPalette onLock={onLock} onImport={openImport} />
      <QuickOpen />
      <EditorMenuHost />
      <NavigationPopupHost />
      <NewTabDialog />
      <ImportDialog open={importOpen} onOpenChange={setImportOpen} />
      <SerialDialog />
      <ContainersDialog />
      <GlobalPrompts />
      <GitHosts />
      <AgentApprovals />
      <AiOffer />
    </div>
  );
}

type PhoneTab = 'vault' | 'connections' | 'settings';

/**
 * The terminal side panel (snippets, history, themes, AI) where there is no room for it beside
 * the terminal: a bottom sheet on phones and tablets. Desktop shows it as a column instead.
 */
function SidePanelSheet() {
  const { t } = useTranslation();
  const bp = useBreakpoint();
  const tab = useApp((s) => s.tabs.find((x) => x.id === s.activeTab));
  const terminal = useApp((s) => terminalOfTab(tab, s.tabs));
  const open = useApp((s) => s.sidePanelOpen);
  const setOpen = useApp((s) => s.setSidePanelOpen);
  // Phones only: wider screens show the panel beside or over the terminal (SessionArea).
  if (bp !== 'phone' || !open || !tab || (tab.kind !== 'terminal' && tab.kind !== 'workspace'))
    return null;
  return (
    <Sheet
      open
      onOpenChange={(o) => !o && setOpen(false)}
      title={t('terminal.sidePanel')}
      hideTitle
    >
      <TerminalSidePanel
        variant="sheet"
        tabId={terminal?.id ?? tab.id}
        hostId={tab.kind === 'terminal' ? tab.hostId : null}
      />
    </Sheet>
  );
}

/** The file explorer on phones: a bottom sheet (wider screens show it beside the terminal). */
function ExplorerSheet() {
  const { t } = useTranslation();
  const bp = useBreakpoint();
  const tab = useApp((s) => s.tabs.find((x) => x.id === s.activeTab));
  const open = useExplorer((s) => s.open);
  if (
    bp !== 'phone' ||
    !open ||
    !tab ||
    (tab.kind !== 'terminal' && tab.kind !== 'workspace' && tab.kind !== 'editor')
  )
    return null;
  return (
    <Sheet
      open
      onOpenChange={(o) => !o && useExplorer.getState().setOpen(false)}
      title={t('explorer.label')}
      hideTitle
    >
      <ProjectExplorer className="h-[70vh]" />
    </Sheet>
  );
}

/** A round icon button of the phone bars (44px touch target). */
function BarButton({
  label,
  onClick,
  pressed,
  children,
}: {
  label: string;
  onClick?: () => void;
  pressed?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        'flex size-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] transition-colors duration-150 [&>svg]:size-[18px]',
        pressed ? 'bg-accent-soft text-accent-text' : 'text-muted active:bg-text/[0.1]',
      )}
    >
      {children}
    </button>
  );
}

/** The session bar of the phone layout: back, the open tabs, the side panel and tab actions. */
function PhoneSessionBar({ onBack }: { onBack: () => void }) {
  const { t } = useTranslation();
  const tabs = useApp(useShallow(visibleSessionTabs));
  const activeTab = useApp((s) => s.activeTab);
  const activate = useApp((s) => s.activate);
  const setNewTabOpen = useApp((s) => s.setNewTabOpen);
  const setPaletteOpen = useApp((s) => s.setPaletteOpen);
  const renameTab = useApp((s) => s.renameTab);
  const sidePanelOpen = useApp((s) => s.sidePanelOpen);
  const setSidePanelOpen = useApp((s) => s.setSidePanelOpen);
  const explorerOpen = useExplorer((s) => s.open);
  const active = tabs.find((x) => x.id === activeTab);
  const rename = () => {
    if (!active) return;
    void askText({ title: t('tabs.rename'), label: t('tabs.rename'), initial: active.title }).then(
      (title) => {
        if (title) renameTab(active.id, title);
      },
    );
  };
  const tabItems = useTabMenu(active, rename);
  const items: MenuItemDef[] = [
    { label: t('tabs.new'), icon: <Plus />, onSelect: () => setNewTabOpen(true) },
    { label: t('palette.open'), icon: <Search />, onSelect: () => setPaletteOpen(true) },
    ...(active ? [{ separator: true as const }, ...tabItems] : []),
  ];
  const terminalLike = active?.kind === 'terminal' || active?.kind === 'workspace';
  const explorerHere = terminalLike || active?.kind === 'editor';
  return (
    <div className="safe-top relative z-10 flex shrink-0 items-center gap-1 px-1.5 py-1">
      <BarButton label={t('common.back')} onClick={onBack}>
        <ArrowLeft />
      </BarButton>
      <ScrollStrip
        role="tablist"
        aria-label={t('tabs.label')}
        className="flex min-w-0 flex-1 items-center gap-1.5 py-1"
      >
        {tabs.map((tab) => {
          const selected = tab.id === activeTab;
          return (
            <div
              key={tab.id}
              className={cn(
                'flex h-9 shrink-0 items-center rounded-[var(--radius-control)] text-[13px] font-medium transition-colors',
                selected ? 'bg-text/[0.09] text-text' : 'text-muted',
              )}
            >
              <button
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => activate(tab.id)}
                className="flex h-full max-w-40 min-w-0 items-center gap-1.5 pl-3"
              >
                <span className="truncate">{tab.title}</span>
                <TabJobsMark tab={tab} />
                {!selected ? <TabStatus tab={tab} /> : null}
              </button>
              <button
                type="button"
                aria-label={t('tabs.close', { title: tab.title })}
                onClick={() => requestClose(tab.id)}
                className="flex h-full w-9 items-center justify-center"
              >
                <X className="size-3.5" />
              </button>
            </div>
          );
        })}
      </ScrollStrip>
      {explorerHere ? (
        <BarButton
          label={t('explorer.toggle')}
          pressed={explorerOpen}
          onClick={() => useExplorer.getState().toggle()}
        >
          <FolderTree />
        </BarButton>
      ) : null}
      {terminalLike ? (
        <BarButton
          label={t('terminal.sidePanel')}
          pressed={sidePanelOpen}
          onClick={() => setSidePanelOpen(!sidePanelOpen)}
        >
          <PanelRight />
        </BarButton>
      ) : null}
      <DropdownMenu
        items={items}
        trigger={
          <button
            type="button"
            aria-label={t('tabs.actions')}
            className="text-muted active:bg-text/[0.1] flex size-11 shrink-0 items-center justify-center rounded-[var(--radius-control)]"
          >
            <MoreVertical className="size-[18px]" />
          </button>
        }
      />
    </div>
  );
}

/** The status a program in a tab reported (see `programStatus.ts`), as a mark, if shown. */
function TabStatus({ tab }: { tab: Tab }) {
  const status = useTabStatus(tab);
  return status ? <StatusIndicator record={status} where={tab.title} /> : null;
}

/** The session tabs shown in the tab bar (the panes of split tabs are inside those). */
function visibleSessionTabs(s: { tabs: Tab[] }): Tab[] {
  return s.tabs.filter((x) => !isHiddenPane(x));
}

/** Whether a session tab (not the Vault) is the active one. */
function sessionActive(s: { tabs: Tab[]; activeTab: string }): boolean {
  return !isPinnedTab(s.activeTab) && s.tabs.some((x) => x.id === s.activeTab && !isHiddenPane(x));
}

/** The open connections of the phone layout: each tab, to switch to it or close it. */
function PhoneConnections() {
  const { t } = useTranslation();
  const sessionTabs = useApp(useShallow(visibleSessionTabs));
  const activate = useApp((s) => s.activate);
  const setNewTabOpen = useApp((s) => s.setNewTabOpen);
  const hosts = useHosts().data ?? EMPTY;
  return (
    <div className="flex h-full flex-col overflow-y-auto px-4 pt-5 pb-4">
      <div className="mb-4 flex items-center gap-2">
        <h1 className="font-display min-w-0 flex-1 text-[26px] leading-tight">
          {t('nav.connections')}
        </h1>
        <BarButton label={t('tabs.new')} onClick={() => setNewTabOpen(true)}>
          <Plus />
        </BarButton>
      </div>
      <NeedsYouSection />
      {sessionTabs.length === 0 ? (
        <EmptyState
          icon={<SquareTerminal />}
          title={t('nav.noConnections')}
          description={t('nav.noConnectionsHint')}
        />
      ) : (
        <div className="grid gap-2.5">
          {sessionTabs.map((tab) => {
            const host =
              tab.kind === 'terminal' ? hosts.find((h) => h.id === tab.hostId) : undefined;
            return (
              <div
                key={tab.id}
                className="bg-surface-2 border-border glass-edge flex items-center gap-1 rounded-[var(--radius-card)] border pr-1"
              >
                <button
                  type="button"
                  onClick={() => activate(tab.id)}
                  className="flex min-w-0 flex-1 items-center gap-3 p-3.5 text-left"
                >
                  {tab.kind === 'workspace' ? (
                    <LayoutGrid className="text-muted size-5" />
                  ) : tab.kind === 'editor' ? (
                    <Code2 className="text-muted size-5" />
                  ) : tab.kind === 'explorer' ? (
                    <FolderOpen className="text-muted size-5" />
                  ) : (
                    <OsIcon os={host?.os} />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate font-semibold">{tab.title}</span>
                      <TabJobsMark tab={tab} />
                      <TabStatus tab={tab} />
                    </span>
                    <span className="text-subtle block text-xs">
                      {tab.kind === 'terminal'
                        ? t(`status.${tab.status}`)
                        : t(`tabs.kinds.${tab.kind}`)}
                    </span>
                  </span>
                </button>
                <BarButton
                  label={t('tabs.close', { title: tab.title })}
                  onClick={() => requestClose(tab.id)}
                >
                  <X />
                </BarButton>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** The session tabs of the phone layout (none is shown while the Vault is). */
function PhoneSessionArea({ inSession }: { inSession: boolean }) {
  const sessionTabs = useApp(useShallow(visibleSessionTabs));
  const activeTab = useApp((s) => s.activeTab);
  return <SessionArea tabs={sessionTabs} activeTab={inSession ? activeTab : ''} />;
}

function PhoneShell({ status, onStatus, onLock, onSwitchVault, onVaultFlow }: ShellProps) {
  const { t } = useTranslation();
  const activate = useApp((s) => s.activate);
  const section = useApp((s) => s.section);
  const setSection = useApp((s) => s.setSection);
  const selected = useApp((s) => s.selected);
  const select = useApp((s) => s.select);
  const setPaletteOpen = useApp((s) => s.setPaletteOpen);
  const [importOpen, setImportOpen] = useState(false);
  const openImport = useCallback(() => setImportOpen(true), []);
  const [selectedPhoneTab, setPhoneTab] = useState<PhoneTab>('vault');
  const inSession = useApp(sessionActive);
  const sessionCount = useApp((s) => visibleSessionTabs(s).length);
  // Terminals on a transparent backdrop show the window's background through their pane: the
  // session's own panes (SessionTabView, WorkspaceView) are drawn in this one, which must not
  // cover it with a panel of its own then.
  const clearTerminals = useActiveTheme().terminal.backdrop === 'transparent';
  const statusShown = useStatusShown();
  const needsYou = useNeedsYou().length;
  const waiting = statusShown ? needsYou : 0;

  // Opening Settings from elsewhere (palette, shortcuts) switches to that tab.
  const phoneTab: PhoneTab = section === 'settings' ? 'settings' : selectedPhoneTab;

  const go = (id: PhoneTab) => {
    setPhoneTab(id);
    if (id !== 'settings' && section === 'settings') setSection('hosts');
    if (id === 'settings') setSection('settings');
  };

  return (
    <div className="flex h-full flex-col">
      {/*
       * A desktop window made narrower than a tablet shows this layout too. Its frame is drawn by
       * the app (decorations are off), so it keeps a bar to move, resize and close the window
       * by, which also keeps the vault switcher clear of the macOS traffic lights.
       */}
      <WindowBar className="relative z-10" />
      {inSession ? (
        <PhoneSessionBar
          onBack={() => {
            activate(VAULT_TAB);
            setPhoneTab('connections');
          }}
        />
      ) : (
        <header className="safe-top relative z-10 flex shrink-0 items-center gap-1 px-2 py-1.5">
          <div className="min-w-0 flex-1">
            <VaultBadge
              status={status}
              compact={false}
              className="mb-0 w-auto max-w-full min-w-0 py-1.5 pr-2 pl-1.5"
              onLock={onLock}
              onSwitchVault={onSwitchVault}
              onVaultFlow={onVaultFlow}
              onStatus={onStatus}
            />
          </div>
          <BarButton label={t('palette.open')} onClick={() => setPaletteOpen(true)}>
            <Search />
          </BarButton>
          <BarButton label={t('lock.lockNow')} onClick={onLock}>
            <Lock />
          </BarButton>
        </header>
      )}
      {/* As on wider screens, the content is a pane on the window's frame. */}
      <main
        className={cn(
          'relative mx-[var(--frame-gap)] min-h-0 flex-1',
          inSession && clearTerminals ? PANE_SHAPE : PANE,
          inSession && 'mb-[max(env(safe-area-inset-bottom),var(--frame-gap))]',
        )}
      >
        {!inSession ? (
          <div className="absolute inset-0 flex flex-col">
            {phoneTab === 'vault' ? (
              <>
                <ScrollStrip
                  role="tablist"
                  aria-label={t('nav.label')}
                  className="flex shrink-0 gap-2 px-4 pt-3 pb-1"
                >
                  {SECTIONS.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      role="tab"
                      aria-selected={section === s.id}
                      onClick={() => setSection(s.id)}
                      className={cn(
                        'flex h-9 shrink-0 items-center gap-2 rounded-[var(--radius-control)] px-3 text-[13px] font-medium transition-colors [&>svg]:size-4',
                        section === s.id
                          ? 'bg-text/[0.09] text-text [&>svg]:text-accent-text'
                          : 'text-muted',
                      )}
                    >
                      {s.icon}
                      {t(s.key)}
                    </button>
                  ))}
                </ScrollStrip>
                <div className="min-h-0 flex-1">
                  {section === 'settings' ? (
                    <HostsView onImport={openImport} />
                  ) : (
                    <SectionView
                      status={status}
                      onStatus={onStatus}
                      onImport={openImport}
                      onVaultFlow={onVaultFlow}
                    />
                  )}
                </div>
              </>
            ) : phoneTab === 'connections' ? (
              <PhoneConnections />
            ) : (
              <Suspense fallback={null}>
                <SettingsView status={status} onStatus={onStatus} onVaultFlow={onVaultFlow} />
              </Suspense>
            )}
          </div>
        ) : null}
        <PhoneSessionArea inSession={inSession} />
        <TerminalLayer />
      </main>
      {!inSession ? (
        <nav
          aria-label={t('nav.main')}
          className="relative z-10 shrink-0 px-1.5 pt-1 pb-[max(env(safe-area-inset-bottom),0.375rem)]"
        >
          <div className="grid grid-cols-3 gap-1">
            {(
              [
                ['vault', <House key="v" />, t('tabs.vault')],
                ['connections', <SquareTerminal key="c" />, t('nav.connections')],
                ['settings', <Settings key="s" />, t('nav.settings')],
              ] as const
            ).map(([id, icon, label]) => (
              <button
                key={id}
                type="button"
                aria-current={phoneTab === id ? 'page' : undefined}
                onClick={() => go(id)}
                className={cn(
                  'relative flex h-13 flex-col items-center justify-center gap-0.5 rounded-[var(--radius-pane)] text-[11px] font-medium transition-colors duration-150 [&>svg]:size-5',
                  phoneTab === id
                    ? 'text-text [&>svg]:text-accent-text'
                    : 'text-muted active:bg-text/[0.08]',
                )}
              >
                {icon}
                {label}
                {id === 'connections' && sessionCount > 0 ? (
                  <span className="bg-accent text-accent-fg absolute top-1.5 left-[calc(50%+6px)] flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] leading-none tabular-nums">
                    <span aria-hidden>{sessionCount}</span>
                    <span className="sr-only">
                      {t('nav.openConnections', { count: sessionCount })}
                    </span>
                  </span>
                ) : null}
                {id === 'connections' && waiting > 0 ? (
                  // A terminal needs you: a dot by the count (the list is on that page).
                  <span
                    data-needs-you-dot
                    className="bg-warning ring-bg absolute top-1.5 right-[calc(50%+8px)] size-2.5 rounded-full ring-2"
                  >
                    <span className="sr-only">
                      {t('programStatus.needsYou.open', { count: waiting })}
                    </span>
                  </span>
                ) : null}
              </button>
            ))}
          </div>
        </nav>
      ) : null}
      {selected ? (
        <Sheet open onOpenChange={(o) => !o && select(null)}>
          <Inspector />
        </Sheet>
      ) : null}
      <SidePanelSheet />
      <ExplorerSheet />
      <ExplorerGlobals />
      <CommandPalette onLock={onLock} onImport={openImport} />
      <QuickOpen />
      <EditorMenuHost />
      <NavigationPopupHost />
      <NewTabDialog />
      <ImportDialog open={importOpen} onOpenChange={setImportOpen} />
      <SerialDialog />
      <ContainersDialog />
      <GlobalPrompts />
      <GitHosts />
      <AgentApprovals />
      <AiOffer />
    </div>
  );
}

export function Shell(props: ShellProps) {
  const bp = useBreakpoint();
  const platform = usePlatform();
  useShortcuts(props.onLock);
  useTerminalSettingsMigration();
  useAppearanceSync();
  useFocusReturn();
  useTabRestore();
  useTabTitles();
  useProfileSetup(platform.localTerminal);
  useLaunchRequests();
  useEffect(() => watchEditorTabs(), []);
  useEffect(() => watchClosed(), []);
  useEffect(() => preloadTerminal(), []);
  useEditorRestore();
  useProgramStatusWatcher();
  return (
    <>
      {bp === 'phone' ? <PhoneShell {...props} /> : <DesktopShell {...props} />}
      {/* Per vault: another vault decides about the tour again. */}
      <GuideHost key={props.status.active ?? ''} />
      <SequenceHint />
    </>
  );
}
