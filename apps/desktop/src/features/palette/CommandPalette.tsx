// SPDX-License-Identifier: GPL-3.0-or-later
/** ⌘K / Ctrl+K command palette: hosts, open and recently closed tabs, snippets and app actions. */
import { Command } from 'cmdk';
import {
  Archive,
  ArrowDown,
  ArrowUp,
  BookOpen,
  CloudDownload,
  Code2,
  Columns2,
  Container,
  Copy,
  Download,
  Equal,
  Eraser,
  EthernetPort,
  FileDiff,
  FilePlus,
  FileSearch,
  FolderOpen,
  FolderTree,
  GitBranch,
  GitFork,
  GitMerge,
  GitPullRequestArrow,
  GitPullRequestCreate,
  History,
  KeyRound,
  Link,
  ListChecks,
  ListTree,
  Lock,
  Maximize2,
  Moon,
  MousePointerClick,
  Network,
  PackageOpen,
  PanelLeft,
  PanelTop,
  Pencil,
  Play,
  Plug,
  Plus,
  Radio,
  RefreshCw,
  Replace,
  Rows2,
  Save,
  Search,
  Settings,
  Sparkles,
  SquarePen,
  SquareTerminal,
  Sun,
  Tag,
  TextCursor,
  TextCursorInput,
  TextSearch,
  Type,
  Undo2,
  Upload,
  Wand2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { OsIcon } from '@/components/OsIcon';
import { Kbd } from '@/components/ui/controls';
import { Dialog } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import { commands } from '@/lib/ipc';
import { useHosts, useSettings, useSnippets } from '@/lib/queries';
import { EMPTY } from '@/lib/empty';
import { formatShortcut, usePlatform } from '@/lib/platform';
import { useScheme } from '@/features/appearance/resolve';
import { useAppearance, type ThemeMode } from '@/features/appearance/store';
import {
  VAULT_TAB,
  closedKey,
  closedTitle,
  isHiddenPane,
  useApp,
  type TerminalTab,
} from '@/stores/app';

import { openContainersPicker } from '../containers/picker';
import { editorOfPane } from '../editor/CodeEditor';
import { openGuide } from '../guide/store';
import { DATA_COMMAND_LABELS, dataCommandsFor, runDataCommand } from '../editor/dataCommands';
import { dataFlavour } from '../editor/fileTypes';
import { setDataMode } from '../editor/viewers/dataMode';
import { saveAll, saveDoc } from '../editor/documents';
import { newFile, openFolder, openInEditor } from '../editor/open';
import { comparableWithHead, compareWithHead, openFileHistory } from '../editor/git/actions';
import { fileStatus, repoFor, useGit } from '../editor/git/status';
import {
  openBranchOnGitHub,
  openPathOnGitHub,
  openRepoOnGitHub,
  selectedLines,
  useGitHubOfKnown,
} from '../editor/github/github';
import { forkOnGitHub } from '../editor/github/fork';
import { publishToGitHub } from '../editor/github/publish';
import { GitHubMark } from '../editor/github/GitHubMark';
import { openNewPull } from '../editor/github/newPull';
import {
  fetchRepo,
  publishRepo,
  pullRepo,
  pushRepo,
  pushTags,
  syncRepo,
} from '../editor/git/remoteOps';
import { openClone } from '../editor/git/clone';
import { openBranchPicker } from '../editor/git/BranchPicker';
import { operationStep } from '../editor/git/branchOps';
import { showGraph } from '../editor/git/historyOps';
import { popLatestStash, stashChanges } from '../editor/git/stashOps';
import { openCreateTag } from '../editor/git/tagOps';
import { pickFile, pickFolder } from '../editor/pickers';
import { docKey, useEditor } from '../editor/store';
import { insertSnippet } from '../editor/snippets';
import { findUsages, renameSymbol } from '../editor/refactor/usages';
import { compareWithFile, openDiffWithClipboard } from '../editor/diff';
import { toggleEditorTerminal } from '../editor/terminal';
import { useExplorer } from '../explorer/store';
import { focusProjectExplorer } from '../focus/regions';
import { LOCAL, openExplorer } from '../sftp/store';
import { canBroadcast, setBroadcast } from '../workspaces/broadcast';
import { focusedPane } from '../workspaces/paneFocus';
import { ClosedIcon, useClosedDetail, useClosedItems } from '../workspaces/ReopenMenu';
import { reopenClosed } from '../workspaces/reopen';
import { equalize } from '../workspaces/paneTree';
import { useAiShown } from '../editor/ai/availability';
import { askAi, explainAi } from '../editor/ai/session';
import { EntryIcon } from '../files/fileIcons';
import { portsReach } from '../ports/actions';
import { ProfileIcon } from '../terminal/ProfileMenu';
import { needsIntegrationLoader, useProfiles, visibleProfiles } from '../terminal/profiles';
import { useQuickTerminal } from '../quick/status';
import { useSessions } from '../terminal/sessions';
import { useStatusShown } from '../terminal/NeedsYou';
import {
  programName,
  shownText,
  showTerminal,
  stateLabel,
  useNeedsYou,
} from '../terminal/programStatus';
import { StatusGlyph } from '../terminal/StatusIndicator';
import { DEFAULT_TERMINAL_SETTINGS, type TerminalSettings } from '../terminal/settings';
import { terminalRegistry, typeText, type TerminalAction } from '../terminal/registry';
import { renderSnippet, snippetVariables } from '../snippets/SnippetsView';
import {
  activeTerminal as activeTerminalTab,
  duplicate,
  openLocalTerminal,
  splitPane,
} from '../terminal/tabActions';
import { primaryBinding, useKeymap, type ShortcutId } from './shortcuts';

/*
 * Items take the text colour rather than the dim one of their group's heading. On the
 * highlighted item, secondary text (an address, a path) turns from subtle to muted: subtle is
 * only sure to read on the plain background, not on the highlight.
 */
const itemCls =
  'group text-text flex h-8 items-center gap-2.5 rounded-[var(--radius-tab)] px-2.5 text-[13px] data-[selected=true]:bg-text/[0.08] pointer-coarse:h-10 [&>svg]:size-4 [&>svg]:text-muted';
/** A group's heading: a quiet label in sentence case. */
const groupCls =
  'text-subtle [&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pt-2.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[12px] [&_[cmdk-group-heading]]:font-medium';
/** The palette's search field (as the shared field, a little taller). */
const paletteInputCls =
  'border-border-input bg-surface-2 text-text placeholder:text-subtle focus:border-accent focus:ring-accent-soft mx-2 mb-2 h-9 w-[calc(100%-1rem)] rounded-[var(--radius-control)] border px-2.5 text-[13px] outline-none focus:ring-2 pointer-coarse:h-11 pointer-coarse:text-[15px]';
const secondaryCls = 'text-subtle group-data-[selected=true]:text-muted';

interface PaletteProps {
  onLock: () => void;
  onImport: () => void;
}

/**
 * The command palette. Its commands are only built while it is open: not each time the app's
 * store changes (a tab's title, a split's layout once a divider is let go…).
 */
export function CommandPalette(props: PaletteProps) {
  const open = useApp((s) => s.paletteOpen);
  return open ? <Palette {...props} /> : null;
}

/**
 * Whether shell integration can be loaded into a terminal's shell from the palette: one on a host
 * or in a container (whose shells are not started with it), or a local one that needs a loader.
 */
function integrationLoadable(term: TerminalTab): boolean {
  if (term.protocol === 'ssh' || term.protocol === 'mosh') return true;
  if (term.protocol === 'container') return term.container?.action.type === 'shell';
  return needsIntegrationLoader(term);
}

function Palette({ onLock, onImport }: PaletteProps) {
  const { t } = useTranslation();
  const platform = usePlatform();
  // What the commands show; the store's other state (side panel, renaming…) does not render
  // the palette again.
  const tabs = useApp((s) => s.tabs);
  const activeTab = useApp((s) => s.activeTab);
  const { setPaletteOpen, activate, setSection, select, setNewTabOpen, setRenaming } =
    useApp.getState();
  const closed = useClosedItems();
  const closedDetail = useClosedDetail();
  const scheme = useScheme();
  const setMode = (mode: ThemeMode) => useAppearance.getState().setPrefs({ mode });
  const hosts = useHosts().data ?? EMPTY;
  const snippets = useSnippets().data ?? EMPTY;
  const sessions = useSessions();
  const profiles = visibleProfiles(useProfiles());
  const quickTerminal = useQuickTerminal(!platform.mobile && platform.localTerminal).data;
  const close = () => setPaletteOpen(false);
  const run = (fn: () => void) => () => {
    close();
    fn();
  };
  /** Runs a snippet in terminal `id`, its variables at their defaults (as the side panel does). */
  const runSnippet = (id: string, script: string) => {
    if (snippetVariables(script).some((v) => !v.default)) {
      toast.error(t('snippets.needsVariables'));
      return;
    }
    typeText([id], renderSnippet(script, {}), true);
  };
  const activeTerminal = tabs.find((x) => x.id === activeTab && x.kind === 'terminal');
  // Panes of splits and editor terminal panels are reached through their tab.
  const listed = tabs.filter((x) => !isHiddenPane(x));
  const recent = useEditor((st) => st.recent);
  const statusShown = useStatusShown();
  const needsYou = useNeedsYou();
  const keymap = useKeymap((st) => st.keymap);
  const current = tabs.find((x) => x.id === activeTab);
  const splittable =
    current?.kind === 'terminal' ||
    current?.kind === 'explorer' ||
    current?.kind === 'editor' ||
    current?.kind === 'workspace';
  // What a split adds besides a pane like the one split: the other kind.
  const focusedId = current?.kind === 'workspace' ? current.focused : current?.id;
  const focusedKind = tabs.find((x) => x.id === focusedId)?.kind;
  const other = focusedKind === 'terminal' ? 'explorer' : 'terminal';

  const action = (
    label: string,
    icon: ReactNode,
    fn: () => void,
    keywords?: string[],
    shortcut?: ShortcutId,
  ) => {
    const keys = shortcut ? primaryBinding(keymap, shortcut) : undefined;
    return (
      <Command.Item
        key={label}
        value={label}
        keywords={keywords}
        onSelect={run(fn)}
        className={itemCls}
      >
        {icon}
        <span className="flex-1">{label}</span>
        {keys ? <Kbd>{formatShortcut(platform, keys)}</Kbd> : null}
      </Command.Item>
    );
  };
  const term = activeTerminalTab();
  const { settings: terminalSettings } = useSettings<TerminalSettings>(
    'terminal',
    DEFAULT_TERMINAL_SETTINGS,
  );
  const portsShown = term !== null && terminalSettings.detectPorts && portsReach(term) !== null;
  // The editor pane you are in (the focused pane of a split, or an editor tab).
  const focused = useApp((s) => focusedPane(s.tabs, s.activeTab));
  const editorTab = focused?.kind === 'editor' ? focused : null;
  const group = useEditor((s) => (editorTab ? s.panes[editorTab.id] : undefined)) ?? null;
  const groupId = editorTab?.id ?? '';
  const doc = useEditor((s) => (group?.active ? s.docs[group.active] : undefined));
  // The code editor of the active document (snippets go in at its cursor).
  const textEditor =
    group && (doc?.viewer === 'text' || doc?.viewer === 'markdown') && !doc.readOnly
      ? editorOfPane(groupId)
      : null;
  const textDoc = doc && (doc.viewer === 'text' || doc.viewer === 'markdown') ? doc : null;
  // The repository of the current file, else of the pane's folder: what the git actions act on.
  const gitAt = doc?.ref ?? group?.root ?? editorTab?.root ?? null;
  const gitRepo = useGit((s) => (gitAt ? repoFor(gitAt.source, gitAt.path, s.repos) : null));
  const gitHubOf = useGitHubOfKnown(gitRepo);
  const onGitHub = Boolean(gitHubOf);
  /** The current file on GitHub, at the selected lines (or a link to it, with `copy`). */
  const fileOnGitHub = (copy: boolean) => {
    if (!doc?.ref) return;
    const ed = textDoc && editorTab ? editorOfPane(editorTab.id) : null;
    const sel = ed?.getSelection();
    void openPathOnGitHub(doc.ref, { copy, ...(sel ? { lines: selectedLines(sel) } : {}) });
  };
  // JSON and YAML documents: the data tree and the commands that rewrite them.
  const dataDoc = textDoc?.viewer === 'text' ? textDoc : null;
  const flavour = dataDoc ? dataFlavour(dataDoc.name, dataDoc.language) : null;
  const aiShown = useAiShown();
  /** Runs an AI entry in the focused editor once the palette has closed. */
  const aiAction = (label: string, fn: (paneId: string) => Promise<void>, shortcut?: ShortcutId) =>
    group && textDoc && aiShown
      ? action(
          label,
          <Sparkles />,
          () => {
            editorOfPane(groupId)?.focus();
            setTimeout(() => void fn(groupId), 0);
          },
          ['ai', 'local ai', 'model', 'generate', 'llm'],
          shortcut,
        )
      : null;
  /** Runs a Monaco action in the focused editor once the palette has closed. */
  const monacoAction = (id: string, label: string, icon: ReactNode, keywords: string[] = []) =>
    group && textDoc
      ? action(
          label,
          icon,
          () => {
            const ed = editorOfPane(groupId);
            ed?.focus();
            setTimeout(() => void ed?.getAction(id)?.run(), 0);
          },
          keywords,
        )
      : null;
  const localSource = { type: 'local' as const };
  const termAction = (id: TerminalAction & ShortcutId, icon: ReactNode, keywords?: string[]) =>
    term
      ? action(
          t(`shortcuts.${id}`),
          icon,
          () => {
            const h = terminalRegistry.get(term.id);
            h?.focus();
            // Let the palette close and the terminal take focus first.
            setTimeout(() => h?.action(id), 0);
          },
          keywords,
          id,
        )
      : null;

  return (
    <Dialog
      // (Mounted only while open, see CommandPalette.)
      open
      onOpenChange={setPaletteOpen}
      title={t('palette.title')}
      className="sm:top-[18%] sm:translate-y-0"
    >
      <Command label={t('palette.title')} className="-mx-2" loop>
        <Command.Input
          autoFocus
          placeholder={t('palette.placeholder')}
          className={paletteInputCls}
        />
        <Command.List className="max-h-[50vh] overflow-y-auto px-2">
          <Command.Empty className="text-subtle py-6 text-center text-[13px]">
            {t('palette.empty')}
          </Command.Empty>
          {statusShown && needsYou.length > 0 ? (
            <Command.Group heading={t('programStatus.needsYou.title')} className={groupCls}>
              {needsYou.map(({ tabId, record }) => {
                const title = tabs.find((x) => x.id === tabId)?.title ?? '';
                const detail = [
                  programName(record),
                  stateLabel(t, record),
                  shownText(record.msg, 120),
                ]
                  .filter(Boolean)
                  .join(' · ');
                return (
                  <Command.Item
                    key={tabId}
                    value={`needs ${title} ${detail} ${tabId}`}
                    keywords={['needs you', 'blocked', 'done', 'failed', 'status', 'agent']}
                    onSelect={run(() => showTerminal(tabId))}
                    className={itemCls}
                  >
                    <StatusGlyph record={record} className="size-4" />
                    <span className="truncate">{title}</span>
                    <span className={cn(secondaryCls, 'min-w-0 flex-1 truncate text-[12px]')}>
                      {detail}
                    </span>
                  </Command.Item>
                );
              })}
            </Command.Group>
          ) : null}
          {recent.length > 0 ? (
            <Command.Group heading={t('editor.recent')} className={groupCls}>
              {recent.slice(0, 8).map((r) => (
                <Command.Item
                  key={docKey(r)}
                  value={`recent ${r.path} ${docKey(r)}`}
                  keywords={['file', 'open', 'recent']}
                  onSelect={run(() => void openInEditor(r))}
                  className={itemCls}
                >
                  <EntryIcon name={r.path} kind="file" className="size-4" />
                  <span className="truncate">{r.path.split(/[\\/]/).pop()}</span>
                  <span className={cn(secondaryCls, 'min-w-0 flex-1 truncate text-[12px]')}>
                    {r.path}
                  </span>
                </Command.Item>
              ))}
            </Command.Group>
          ) : null}
          {listed.length > 0 ? (
            <Command.Group heading={t('palette.tabs')} className={groupCls}>
              {listed.map((tab) => (
                <Command.Item
                  key={tab.id}
                  value={`tab ${tab.title} ${tab.id}`}
                  onSelect={run(() => activate(tab.id))}
                  className={itemCls}
                >
                  {tab.kind === 'editor' ? (
                    <Code2 />
                  ) : tab.kind === 'explorer' ? (
                    <FolderOpen />
                  ) : (
                    <SquareTerminal />
                  )}
                  {tab.title}
                </Command.Item>
              ))}
            </Command.Group>
          ) : null}
          <Command.Group heading={t('palette.hosts')} className={groupCls}>
            {hosts.map((h) => (
              <Command.Item
                key={h.id}
                value={`host ${h.label} ${h.address} ${h.tags.join(' ')} ${h.id}`}
                onSelect={run(() => sessions.connectHost(h))}
                className={itemCls}
              >
                <OsIcon os={h.os} size="sm" />
                <span className="text-text flex-1 truncate">{h.label}</span>
                <span className={cn(secondaryCls, 'truncate text-xs')}>{h.address}</span>
              </Command.Item>
            ))}
          </Command.Group>
          {editorTab && textEditor && snippets.length > 0 ? (
            <Command.Group heading={t('palette.insertSnippet')} className={groupCls}>
              {snippets.map((s) => (
                <Command.Item
                  key={s.id}
                  value={`snippet ${s.label} ${s.script} ${s.id}`}
                  keywords={['insert', 'snippet']}
                  onSelect={run(() => insertSnippet(textEditor, s.script))}
                  className={itemCls}
                >
                  <Code2 />
                  <span className="text-text">{s.label}</span>
                </Command.Item>
              ))}
            </Command.Group>
          ) : null}
          {activeTerminal && snippets.length > 0 ? (
            <Command.Group heading={t('palette.snippets')} className={groupCls}>
              {snippets.map((s) => (
                <Command.Item
                  key={s.id}
                  value={`snippet ${s.label} ${s.script} ${s.id}`}
                  onSelect={run(() => runSnippet(activeTerminal.id, s.script))}
                  className={itemCls}
                >
                  <Code2 />
                  <span className="text-text">{s.label}</span>
                </Command.Item>
              ))}
            </Command.Group>
          ) : null}
          {term ? (
            <Command.Group heading={t('palette.terminal')} className={groupCls}>
              {termAction('historySearch', <History />, ['history', 'reverse'])}
              {termAction('aiCommand', <Sparkles />, ['ai', 'llm', 'natural language'])}
              {termAction('composer', <SquarePen />, ['multi-line', 'editor'])}
              {termAction('search', <Search />, ['find'])}
              {termAction('clear', <Eraser />, ['cls', 'reset'])}
              {termAction('prevBlock', <ArrowUp />, ['block', 'jump'])}
              {termAction('nextBlock', <ArrowDown />, ['block', 'jump'])}
              {termAction('copyLastOutput', <Copy />, ['block', 'clipboard'])}
              {termAction('hints', <MousePointerClick />, ['quick select', 'url', 'ip', 'hash'])}
              {termAction('copyMode', <TextCursor />, ['vi', 'select', 'keyboard', 'scrollback'])}
              {integrationLoadable(term)
                ? action(
                    t('terminal.installIntegration'),
                    <Wand2 />,
                    () => {
                      const h = terminalRegistry.get(term.id);
                      h?.focus();
                      setTimeout(() => h?.action('installIntegration'), 0);
                    },
                    ['shell integration', 'blocks'],
                  )
                : null}
              {termAction('zoomIn', <ZoomIn />, ['font', 'bigger'])}
              {termAction('zoomOut', <ZoomOut />, ['font', 'smaller'])}
              {termAction('zoomReset', <Type />, ['font'])}
              {portsShown
                ? action(
                    t('shortcuts.ports'),
                    <EthernetPort />,
                    () => useApp.getState().showSidePanel('ports'),
                    ['ports', 'forward', 'tunnel', 'listening', 'localhost', 'dev server', 'open'],
                    'ports',
                  )
                : null}
            </Command.Group>
          ) : null}
          {editorTab && group ? (
            <Command.Group heading={t('palette.editor')} className={groupCls}>
              {action(
                t('shortcuts.quickOpen'),
                <FileSearch />,
                () => useEditor.setState({ quickOpen: { tabId: editorTab.id, mode: 'files' } }),
                ['go to file', 'find file'],
                'quickOpen',
              )}
              {doc
                ? action(
                    t('shortcuts.save'),
                    <Save />,
                    () => void saveDoc(doc.id, { where: group.root ?? editorTab.root }),
                    ['write'],
                    'save',
                  )
                : null}
              {textDoc
                ? action(
                    t('shortcuts.saveAs'),
                    <Save />,
                    () =>
                      void saveDoc(textDoc.id, {
                        saveAs: true,
                        where: group.root ?? editorTab.root,
                      }),
                    [],
                    'saveAs',
                  )
                : null}
              {action(t('shortcuts.saveAll'), <Save />, () => void saveAll(), [], 'saveAll')}
              {action(
                t('shortcuts.toggleSidebar'),
                <PanelLeft />,
                () => useExplorer.getState().toggle(),
                ['explorer', 'tree', 'sidebar', 'files'],
                'toggleSidebar',
              )}
              {action(
                t('shortcuts.toggleTerminal'),
                <SquareTerminal />,
                () => toggleEditorTerminal(editorTab.id),
                ['terminal', 'shell', 'console', 'panel'],
                'toggleTerminal',
              )}
              {action(
                t('shortcuts.runTask'),
                <ListChecks />,
                () => useEditor.setState({ quickOpen: { tabId: editorTab.id, mode: 'tasks' } }),
                ['task', 'script', 'npm', 'make', 'build', 'test', 'cargo'],
                'runTask',
              )}
              {action(
                t('git.shortcut'),
                <GitBranch />,
                () => useExplorer.getState().show('git', true),
                ['git', 'source control', 'scm', 'diff', 'changes'],
                'sourceControl',
              )}
              {gitRepo
                ? [
                    action(t('git.paletteSync'), <RefreshCw />, () => void syncRepo(gitRepo), [
                      'git',
                      'sync',
                      'remote',
                    ]),
                    action(t('git.palettePull'), <ArrowDown />, () => void pullRepo(gitRepo), [
                      'git',
                      'pull',
                      'update',
                      'remote',
                    ]),
                    action(
                      t('git.palettePullRebase'),
                      <ArrowDown />,
                      () => void pullRepo(gitRepo, 'rebase'),
                      ['git', 'pull', 'rebase', 'remote'],
                    ),
                    action(t('git.palettePush'), <ArrowUp />, () => void pushRepo(gitRepo), [
                      'git',
                      'push',
                      'upload',
                      'remote',
                    ]),
                    action(t('git.paletteFetch'), <Download />, () => void fetchRepo(gitRepo), [
                      'git',
                      'fetch',
                      'remote',
                    ]),
                    gitRepo.status.branch
                      ? action(
                          t('git.ops.paletteMerge'),
                          <GitMerge />,
                          () => openBranchPicker(gitRepo, 'merge'),
                          ['git', 'merge', 'branch', 'integrate'],
                        )
                      : null,
                    gitRepo.status.branch
                      ? action(
                          t('git.ops.paletteRebase'),
                          <GitPullRequestArrow />,
                          () => openBranchPicker(gitRepo, 'rebase'),
                          ['git', 'rebase', 'branch', 'onto'],
                        )
                      : null,
                    action(
                      t('git.stash.paletteStash'),
                      <Archive />,
                      () => void stashChanges(gitRepo, false),
                      ['git', 'stash', 'save', 'shelve'],
                    ),
                    action(
                      t('git.stash.paletteStashUntracked'),
                      <Archive />,
                      () => void stashChanges(gitRepo, true),
                      ['git', 'stash', 'untracked', 'all', 'shelve'],
                    ),
                    action(t('git.tags.paletteCreate'), <Tag />, () => openCreateTag(gitRepo), [
                      'git',
                      'tag',
                      'create',
                      'release',
                      'version',
                    ]),
                    action(
                      t('git.tags.palettePushAll'),
                      <Upload />,
                      () => void pushTags(gitRepo, null),
                      ['git', 'tags', 'push', 'release'],
                    ),
                    action(
                      t('git.stash.palettePop'),
                      <PackageOpen />,
                      () => void popLatestStash(gitRepo),
                      ['git', 'stash', 'pop', 'unshelve', 'restore'],
                    ),
                    action(t('git.graph.show'), <Network />, () => showGraph(gitRepo), [
                      'git',
                      'graph',
                      'log',
                      'history',
                      'commits',
                      'tree',
                    ]),
                    gitRepo.status.operation
                      ? action(
                          t('git.ops.paletteAbort', {
                            what: t(`git.ops.kind.${gitRepo.status.operation.kind}`),
                          }),
                          <X />,
                          () => void operationStep(gitRepo, 'abort'),
                          ['git', 'abort', 'merge', 'rebase', 'cancel'],
                        )
                      : null,
                    gitRepo.status.operation && gitRepo.status.operation.kind !== 'merge'
                      ? action(
                          t('git.ops.paletteContinue', {
                            what: t(`git.ops.kind.${gitRepo.status.operation.kind}`),
                          }),
                          <Play />,
                          () => void operationStep(gitRepo, 'continue'),
                          ['git', 'continue', 'rebase', 'cherry-pick'],
                        )
                      : null,
                    gitRepo.status.branch && !gitRepo.status.upstream
                      ? action(
                          t('git.palettePublish'),
                          <Upload />,
                          () => void publishRepo(gitRepo),
                          ['git', 'publish', 'push', 'remote', 'branch'],
                        )
                      : null,
                    gitHubOf === null
                      ? action(
                          t('github.publish.palette'),
                          <GitHubMark />,
                          () => void publishToGitHub(gitRepo),
                          [
                            'github',
                            'publish',
                            'create',
                            'repository',
                            'upload',
                            'share',
                            'remote',
                          ],
                        )
                      : null,
                  ]
                : null}
              {textDoc?.ref
                ? action(t('git.fileHistory'), <History />, () => openFileHistory(editorTab.id), [
                    'git',
                    'log',
                    'history',
                    'revisions',
                    'commits',
                    'blame',
                  ])
                : null}
              {gitRepo && onGitHub
                ? [
                    action(
                      t('github.paletteOpenRepo'),
                      <GitHubMark />,
                      () => void openRepoOnGitHub(gitRepo),
                      ['github', 'repository', 'browser', 'web', 'open'],
                    ),
                    gitHubOf
                      ? action(
                          t('github.fork.palette'),
                          <GitFork />,
                          () => forkOnGitHub(gitRepo, gitHubOf),
                          ['github', 'fork', 'copy', 'repository', 'contribute'],
                        )
                      : null,
                    gitRepo.status.branch
                      ? action(
                          t('github.create.palette'),
                          <GitPullRequestCreate />,
                          () => openNewPull(editorTab.id, gitRepo),
                          ['github', 'pull request', 'pr', 'create', 'open', 'new', 'review'],
                        )
                      : null,
                    gitRepo.status.upstream
                      ? action(
                          t('github.paletteOpenBranch'),
                          <GitHubMark />,
                          () => void openBranchOnGitHub(gitRepo),
                          ['github', 'branch', 'browser', 'web', 'open'],
                        )
                      : null,
                    doc?.ref
                      ? action(
                          t('github.paletteOpenFile'),
                          <GitHubMark />,
                          () => fileOnGitHub(false),
                          ['github', 'file', 'browser', 'web', 'open', 'line'],
                        )
                      : null,
                    doc?.ref
                      ? action(t('github.paletteCopyLink'), <Link />, () => fileOnGitHub(true), [
                          'github',
                          'link',
                          'url',
                          'copy',
                          'permalink',
                          'share',
                        ])
                      : null,
                  ]
                : null}
              {textDoc && editorOfPane(editorTab.id)
                ? action(
                    t('refactor.findUsages'),
                    <TextSearch />,
                    () => {
                      const ed = editorOfPane(editorTab.id);
                      if (ed) void findUsages(ed, editorTab.id);
                    },
                    ['references', 'usages', 'callers', 'where used', 'symbol'],
                    'findUsages',
                  )
                : null}
              {textDoc && !textDoc.readOnly && editorOfPane(editorTab.id)
                ? action(
                    t('refactor.rename'),
                    <TextCursorInput />,
                    () => {
                      const ed = editorOfPane(editorTab.id);
                      if (ed) void renameSymbol(ed, editorTab.id);
                    },
                    ['refactor', 'rename', 'symbol', 'variable', 'function'],
                    'renameSymbol',
                  )
                : null}
              {textDoc?.ref &&
              comparableWithHead(
                fileStatus(repoFor(textDoc.ref.source, textDoc.ref.path), textDoc.ref.path),
              )
                ? action(
                    t('git.compareWithHead'),
                    <FileDiff />,
                    () => {
                      if (textDoc.ref) void compareWithHead(textDoc.ref, editorTab.id);
                    },
                    ['git', 'diff', 'original', 'changes', 'revision', 'compare', 'head'],
                  )
                : null}
              {doc
                ? action(
                    t('shortcuts.splitEditor'),
                    <Columns2 />,
                    () => splitPane(editorTab.id, 'right'),
                    ['split', 'side by side'],
                    'splitEditor',
                  )
                : null}
              {textDoc
                ? action(
                    t('editor.compareWithClipboard'),
                    <Columns2 />,
                    () => void openDiffWithClipboard(textDoc.id, editorTab.id),
                    ['diff', 'paste'],
                  )
                : null}
              {textDoc?.ref
                ? action(
                    t('editor.compareWithFile'),
                    <Columns2 />,
                    () => void compareWithFile(textDoc.id, editorTab.id),
                    ['diff'],
                  )
                : null}
              {textDoc && !textDoc.readOnly ? aiAction(t('editorAi.ask'), askAi, 'askAi') : null}
              {aiAction(t('editorAi.explain'), explainAi)}
              {monacoAction('editor.action.formatDocument', t('editor.format'), <Wand2 />, [
                'prettier',
                'beautify',
              ])}
              {monacoAction('actions.find', t('editor.find'), <Search />, ['search'])}
              {monacoAction(
                'editor.action.startFindReplaceAction',
                t('editor.replace'),
                <Replace />,
                ['substitute'],
              )}
              {monacoAction('editor.action.gotoLine', t('editor.goToLine'), <ArrowDown />, [
                'line',
                'jump',
              ])}
              {monacoAction('editor.action.quickOutline', t('editor.goToSymbol'), <ListTree />, [
                'outline',
                'function',
                'class',
              ])}
              {monacoAction(
                'editor.action.revealDefinition',
                t('editor.goToDefinition'),
                <Code2 />,
                ['declaration'],
              )}
              {monacoAction(
                'editor.action.referenceSearch.trigger',
                t('editor.findReferences'),
                <Search />,
                ['usages'],
              )}
              {monacoAction('editor.action.rename', t('editor.renameSymbol'), <Pencil />, [
                'refactor',
              ])}
              {monacoAction('editor.action.commentLine', t('editor.toggleComment'), <Code2 />, [
                'comment',
              ])}
              {monacoAction('editor.foldAll', t('editor.foldAll'), <ArrowUp />, ['collapse'])}
              {monacoAction('editor.unfoldAll', t('editor.unfoldAll'), <ArrowDown />, ['expand'])}
              {monacoAction('editor.action.quickCommand', t('editor.allCommands'), <Search />, [
                'monaco',
                'command',
              ])}
              {dataDoc && flavour
                ? action(t('data.showTree'), <ListTree />, () => setDataMode(dataDoc, 'split'), [
                    'json',
                    'yaml',
                    'tree',
                    'structure',
                  ])
                : null}
              {dataDoc && flavour && !dataDoc.readOnly
                ? dataCommandsFor(flavour).map((c) =>
                    action(
                      t(DATA_COMMAND_LABELS[c]),
                      <Wand2 />,
                      () => void runDataCommand(dataDoc.id, flavour, c, editorOfPane(groupId)),
                      ['json', 'yaml', 'pretty', 'compact', 'sort'],
                    ),
                  )
                : null}
              {textDoc
                ? action(
                    t('editor.changeLanguage'),
                    <Type />,
                    () =>
                      useEditor.setState({ quickOpen: { tabId: editorTab.id, mode: 'languages' } }),
                    ['syntax', 'mode', 'highlighting'],
                  )
                : null}
            </Command.Group>
          ) : null}
          <Command.Group heading={t('palette.actions')} className={groupCls}>
            {action(t('hosts.newHost'), <Plus />, () => {
              activate(VAULT_TAB);
              setSection('hosts');
              select(null);
              window.dispatchEvent(new CustomEvent('termwire:new-host'));
            })}
            {platform.localTerminal
              ? action(
                  t('shortcuts.newTab'),
                  <SquareTerminal />,
                  () => sessions.openLocal(),
                  ['local', 'shell'],
                  'newTab',
                )
              : null}
            {platform.localTerminal
              ? profiles.map((p) =>
                  action(
                    t('profiles.newTerminal', { name: p.name }),
                    <ProfileIcon kind={p.kind} />,
                    () => openLocalTerminal(undefined, p.id),
                    ['local', 'shell', 'profile', p.kind],
                  ),
                )
              : null}
            {quickTerminal?.supported && quickTerminal.settings.enabled
              ? action(
                  t('quickTerminal.paletteToggle'),
                  <PanelTop />,
                  () => void commands.quickTerminalToggle().catch(() => undefined),
                  ['quick', 'dropdown', 'drop-down', 'hotkey', 'quake', 'shell'],
                )
              : null}
            {action(
              t('shortcuts.newExplorer'),
              <FolderOpen />,
              () => openExplorer(LOCAL),
              ['files', 'local', 'sftp'],
              'newExplorer',
            )}
            {action(t('containers.open'), <Container />, () => openContainersPicker(), [
              'docker',
              'podman',
              'kubernetes',
              'kubectl',
              'pod',
              'compose',
              'logs',
            ])}
            {action(
              t('shortcuts.connect'),
              <Plug />,
              () => setNewTabOpen(true),
              ['ssh', 'host'],
              'connect',
            )}
            {current
              ? action(
                  t('shortcuts.renameTab'),
                  <Pencil />,
                  () => setRenaming(current.id),
                  [],
                  'renameTab',
                )
              : null}
            {splittable
              ? action(
                  t('shortcuts.splitRight'),
                  <Columns2 />,
                  () => splitPane(current.id, 'right'),
                  ['split', 'pane', 'vertical'],
                  'splitRight',
                )
              : null}
            {splittable
              ? action(
                  t('shortcuts.splitDown'),
                  <Rows2 />,
                  () => splitPane(current.id, 'bottom'),
                  ['split', 'pane', 'horizontal'],
                  'splitDown',
                )
              : null}
            {splittable
              ? action(
                  t(other === 'terminal' ? 'panes.splitRightTerminal' : 'panes.splitRightExplorer'),
                  other === 'terminal' ? <SquareTerminal /> : <FolderOpen />,
                  () => splitPane(current.id, 'right', other),
                  ['split', 'pane', 'files', 'sftp', 'shell'],
                )
              : null}
            {splittable
              ? action(
                  t(other === 'terminal' ? 'panes.splitDownTerminal' : 'panes.splitDownExplorer'),
                  other === 'terminal' ? <SquareTerminal /> : <FolderOpen />,
                  () => splitPane(current.id, 'bottom', other),
                  ['split', 'pane', 'files', 'sftp', 'shell'],
                )
              : null}
            {current?.kind === 'workspace' && current.panes.length > 1
              ? action(
                  t('panes.equalize'),
                  <Equal />,
                  () => useApp.getState().setLayout(current.id, equalize(current.layout)),
                  ['split', 'pane', 'equal', 'sizes', 'layout'],
                )
              : null}
            {current?.kind === 'workspace' && canBroadcast(current, tabs)
              ? action(
                  current.broadcast ? t('broadcast.stop') : t('broadcast.start'),
                  <Radio />,
                  () => setBroadcast(current.id),
                  ['broadcast', 'all', 'panes', 'type', 'sync', 'input'],
                  'broadcast',
                )
              : null}
            {current?.kind === 'workspace' && current.panes.length > 1
              ? action(
                  t('shortcuts.zoomPane'),
                  <Maximize2 />,
                  () => useApp.getState().toggleZoom(current.id),
                  ['split', 'pane', 'zoom', 'maximize'],
                  'zoomPane',
                )
              : null}
            {current?.kind === 'terminal'
              ? action(
                  t('shortcuts.duplicateTab'),
                  <Copy />,
                  () => duplicate(current.id),
                  [],
                  'duplicateTab',
                )
              : null}
            {closed.length > 0
              ? action(
                  t('shortcuts.reopenTab'),
                  <Undo2 />,
                  () => reopenClosed(),
                  ['restore', 'undo', 'pane', 'split'],
                  'reopenTab',
                )
              : null}
            {action(t('editor.newFile'), <FilePlus />, () => newFile(), [
              'editor',
              'untitled',
              'create',
            ])}
            {action(
              t('editor.openFile'),
              <FileSearch />,
              () => {
                const source = editorTab?.root?.source ?? localSource;
                void pickFile(source, editorTab?.root?.path).then((p) => {
                  if (p) openInEditor({ source, path: p });
                });
              },
              ['editor', 'open'],
            )}
            {action(
              t('editor.openFolder'),
              <FolderOpen />,
              () => {
                void pickFolder(localSource).then((p) => {
                  if (p) openFolder(localSource, p);
                });
              },
              ['editor', 'ide', 'project', 'workspace'],
            )}
            {action(
              t('git.clone.palette'),
              <CloudDownload />,
              () =>
                openClone({
                  source: editorTab?.root?.source ?? localSource,
                  parent: null,
                  near: editorTab?.id,
                }),
              ['git', 'clone', 'repository', 'github', 'download', 'project'],
            )}
            {action(
              t('github.clone.palette'),
              <GitHubMark />,
              () =>
                openClone({
                  source: editorTab?.root?.source ?? localSource,
                  parent: null,
                  near: editorTab?.id,
                  from: 'github',
                }),
              ['git', 'clone', 'repository', 'github', 'account', 'my', 'organization'],
            )}
            {current?.kind === 'terminal' ||
            current?.kind === 'workspace' ||
            current?.kind === 'editor'
              ? action(
                  t('shortcuts.fileExplorer'),
                  <FolderTree />,
                  () => useExplorer.getState().toggle(),
                  ['explorer', 'files', 'browse', 'folders', 'tree', 'sidebar'],
                  'fileExplorer',
                )
              : null}
            {current?.kind === 'terminal' ||
            current?.kind === 'workspace' ||
            current?.kind === 'editor'
              ? action(
                  t('shortcuts.focusExplorer'),
                  <FolderTree />,
                  // Once the palette has given the keyboard back to the pane it came from.
                  () => setTimeout(focusProjectExplorer, 100),
                  ['explorer', 'files', 'tree', 'sidebar', 'keyboard', 'focus'],
                  'focusExplorer',
                )
              : null}
            {action(t('nav.keychain'), <KeyRound />, () => setSection('keychain'))}
            {action(t('nav.snippets'), <Code2 />, () => setSection('snippets'))}
            {action(t('nav.runbooks'), <ListChecks />, () => setSection('runbooks'))}
            {action(t('hosts.import'), <Upload />, onImport)}
            {action(t('nav.settings'), <Settings />, () => setSection('settings'))}
            {action(
              t('guide.paletteOpen'),
              <BookOpen />,
              // Once the palette has closed.
              () => setTimeout(() => openGuide(), 100),
              ['guide', 'tour', 'help', 'tutorial', 'introduction', 'basics', 'how'],
            )}
            {action(
              scheme === 'light' ? t('palette.darkTheme') : t('palette.lightTheme'),
              scheme === 'light' ? <Moon /> : <Sun />,
              () => setMode(scheme === 'light' ? 'dark' : 'light'),
            )}
            {action(t('lock.lockNow'), <Lock />, onLock)}
          </Command.Group>
          {closed.length > 0 ? (
            <Command.Group heading={t('palette.closed')} className={groupCls}>
              {closed.map((item) => {
                const key = closedKey(item);
                const detail = closedDetail(item);
                return (
                  <Command.Item
                    key={key}
                    value={`closed ${closedTitle(item)} ${key}`}
                    keywords={['reopen', 'closed', 'restore', 'undo']}
                    onSelect={run(() => void reopenClosed(key))}
                    className={itemCls}
                  >
                    <ClosedIcon item={item} />
                    <span className="truncate">{closedTitle(item)}</span>
                    <span className={cn(secondaryCls, 'min-w-0 flex-1 truncate text-[12px]')}>
                      {detail}
                    </span>
                  </Command.Item>
                );
              })}
            </Command.Group>
          ) : null}
          {/* After the actions: equal matches go to "Open file", "Open folder"… first. */}
          <Command.Group heading={t('explorerTab.label')} className={groupCls}>
            {hosts.map((h) => (
              <Command.Item
                key={`files ${h.id}`}
                value={`${t('explorerTab.onNamed', { name: h.label })} ${h.address} ${h.id}`}
                keywords={['files', 'sftp']}
                onSelect={run(() => openExplorer({ kind: 'remote', hostId: h.id, path: null }))}
                className={itemCls}
              >
                <FolderOpen />
                <span className="text-text flex-1 truncate">
                  {t('explorerTab.onNamed', { name: h.label })}
                </span>
                <span className={cn(secondaryCls, 'truncate text-xs')}>{h.address}</span>
              </Command.Item>
            ))}
          </Command.Group>
        </Command.List>
      </Command>
    </Dialog>
  );
}
