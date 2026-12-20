// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A terminal pane: an xterm.js instance bound to a core session. Output arrives on a Tauri
 * channel (base64 chunks, batched by the core); keystrokes go back through `session_write`.
 */
import { Channel } from '@tauri-apps/api/core';
import { getCurrentWebview, type DragDropEvent } from '@tauri-apps/api/webview';
import { readText, writeText } from '@tauri-apps/plugin-clipboard-manager';
import { FitAddon } from '@xterm/addon-fit';
import { ImageAddon } from '@xterm/addon-image';
import { SearchAddon } from '@xterm/addon-search';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import { Terminal, type IDecoration, type IMarker, type IWindowsPty } from '@xterm/xterm';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowUpToLine,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Copy,
  Eraser,
  KeyRound,
  Lightbulb,
  Loader2,
  RotateCw,
  Search,
  TextSelect,
  Upload,
  X,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { createPortal, flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { askConfirm } from '@/components/ask';
import { PointMenu, type MenuItemDef } from '@/components/ui/overlay';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/cn';
import { EMPTY } from '@/lib/empty';
import i18n from '@/lib/i18n';
import {
  commands,
  errorMessage,
  isTauri,
  onCommandsChanged,
  type PathSource,
  type ProgramResumeMode,
  type SessionEvent,
} from '@/lib/ipc';
import { isLayoutDragging, onLayoutDragEnd } from '@/lib/layoutDrag';
import {
  formatShortcut,
  isApple,
  useBreakpoint,
  useCoarsePointer,
  usePlatform,
} from '@/lib/platform';
import { useFontsLoaded, useTerminalFont } from '@/features/appearance/fonts';
import { useActiveTheme } from '@/features/appearance/resolve';
import { useGroups, useHosts, useSaveHost, useSettings, useSnippets } from '@/lib/queries';
import { clearedTab, useApp, type TerminalTab } from '@/stores/app';

import { AccessoryBar, showsAccessoryBar } from './AccessoryBar';
import { atEmptyPrompt, idleEscape } from './idleEscape';
import { InlineAi, type AiRequest, type InlineKeys } from './InlineAi';
import { IntegrationPrompt, type ScriptShell } from './IntegrationPrompt';
import { PromptChips } from './PromptChips';
import {
  applyProperty,
  EMPTY_CONTEXT,
  homeOf,
  normalizeChips,
  type PromptContext,
} from './promptContext';
import { InlinePanel, InlineRoom, KeyHint, promptAnchor, type PromptAnchor } from './InlinePanel';
import { AutocompletePopup, GhostText } from './autocomplete/AutocompletePopup';
import {
  attachAutocomplete,
  type Autocomplete,
  type GhostView,
  type PopupView,
} from './autocomplete/controller';
import type { Placement } from './autocomplete/placement';
import { blockMenuItems, type BlockInfo, type BlockMenuState } from './blockView/blockMenu';
import { hideCaretWhen } from './blockView/caret';
import { JobsBar } from './JobsBar';
import { keepClosedOutput, takeClosedOutput } from './closedOutput';
import { PortNotice } from '../ports/PortNotice';
import { portsReach } from '../ports/actions';
import { findPorts } from '../ports/detect';
import { listeningSource, usePortsLiveness } from '../ports/liveness';
import { terminalPorts, usePorts } from '../ports/store';
import { ResumeNote, type ResumeNoteState } from './ResumeNote';
import { readResumeProgram, resumeDecision, resumeLine, type ResumeProgram } from './resume';
import { logDoc, logOf, restoredCards, savedAt } from './savedLog';
import {
  createJobScreen,
  createJobTracker,
  withEndedJob,
  type CommandOf,
  type Job,
  type Stop,
} from './jobs';
import { useRunningJobs } from './runningJobs';
import {
  BlockList,
  HeldPrompt,
  LiveHeader,
  PromptRows,
  type CardActions,
  type CardMatch,
  type ListingOf,
} from './blockView/BlockList';
import { attachBlockView, type BlockView, type Card, type ViewMode } from './blockView/controller';
import { searchCards, searchRows, type RowMatch } from './blockView/search';
import { colourCommand } from './blockView/commandColour';
import {
  cardColourScheme,
  textPalette,
  type SnapshotOptions,
  type StyledLine,
} from './blockView/snapshot';
import { blockMarkdown } from './blockTools';
import { newSnippet, SnippetEditor } from '../snippets/SnippetsView';
import {
  attachBlocks,
  badgeText,
  blockText,
  formatDuration,
  type Block,
  type BlockTracker,
} from './blocks';
import { Composer } from './Composer';
import { attachPromptEditor, type PromptEditor } from './promptEditor';
import { attachFreshLine } from './freshLine';
import { selectKey } from './lineEditor';
import { BootstrapMute, idleAtPrompt } from './bootstrapMute';
import { EditBellFilter } from './bell';
import { isZoomWheel, WheelZoom } from './wheelZoom';
import { ContextBar, shortenHome, type TermContextView } from './ContextBar';
import { useExplorer } from '../explorer/store';
import { inheritedTerminal } from '../hosts/model';
import { forgetTerminalCwd, setTerminalCwd } from './cwdStore';
import { baseName, uploadToSession } from './uploads';
import { physicalToClient } from '../sftp/dnd';
import { closestCommand, fixCommandLine, isNotFound } from './didYouMean';
import {
  clearLineKeys,
  guessWindowsDialect,
  isWindowsDialect,
  KnownCommands,
  pathOfCwdProperty,
  pathOfFileUrl,
  unescape633,
  type ShellDialect,
} from './shellDialect';
import { programKeeps } from './shellKeys';
import { HistoryPopup, placeHistory } from './HistoryPopup';
import type { SessionCommand } from './historyRank';
import { cellGeometry, HintOverlay, type CellGeometry } from './HintOverlay';
import { hintsFor, labelHints, screenLines, type Hint } from './hints';
import { cardHints } from './blockView/domHints';
import { TmuxClient } from './tmux/client';
import { ControlSplitter } from './tmux/protocol';
import { TmuxView } from './tmux/TmuxView';
import {
  copyKey,
  selectionLength,
  selectionRange,
  type CopyContext,
  type CopyState,
} from './copyMode';
import { CopyModeOverlay } from './CopyModeOverlay';
import { loaderFor, loaderLine } from './integrationBootstrap';
import { needsIntegrationLoader } from './profiles';
import { useTerminalThemeId } from './terminalTheme';
import { commandShapes } from './commandShapes';
import { gpuRenderers, type GpuRendererHandle } from './gpuRenderers';
import { KeyOrder, watchAnswers } from './keyOrder';
import { keyPlatform, keyReplay } from './keyReplay';
import { attachInputBox, boxLastRow, boxedSelection, type InputBox } from './inputBox';
import { attachInputHighlight, solidColor, type InputHighlighter } from './inputHighlight';
import { DEFAULT_AI_SETTINGS, type AiSettings } from '../ai/settings';
import { AuthPromptDialog, HostKeyDialog, type PendingPrompt } from './Prompts';
import { compileRules, highlightKeywords, recolourHighlights, type Rule } from './highlight';
import { confirmAndOpen, linkHandler } from './links';
import {
  forProgram,
  pasteKeys,
  plainTerminalText,
  sanitizePaste,
  stripControls,
  visibleControls,
} from './sanitize';
import { parseOsc777, parseOsc9, rateLimiter, type ProgramNotification } from './notify';
import { STATUS_QUERY_REPLY, useProgramStatus } from './programStatus';
import { isPasswordPrompt } from './passwordPrompt';
import { reviewPaste } from './pasteGuard';
import { DEFAULT_TERMINAL_SETTINGS, type InputPosition, type TerminalSettings } from './settings';
import { compileTriggers, matchLine, type CompiledTrigger, type TriggerHit } from './triggers';
import type { Vitals } from './vitals';
import { colourScheme, minimumContrast, terminalBackdrop, themeColors } from './themes';
import { mutedText } from './contrast';
import { terminalRegistry, type TerminalAction } from './registry';
import { disposeSoon } from './teardown';
import { broadcastTargets } from '../workspaces/broadcast';
import {
  cellAt,
  clickKeys,
  clipboardKey,
  decidedOnKeydown,
  deleteSelectionKeys,
  editorKey,
  historyOnArrowUp,
  isComposingKey,
  isMacSelectAll,
  isShiftEnter,
  layOut,
  macEditingKeys,
  newlineKey,
  nextWordStart,
  offsetAt,
  prevWordStart,
  selectionKey,
  stepGrapheme,
  type LineSelection,
} from './keys';
import { onTyped } from './deadKeys';
import { inputWriter } from './sessionInput';
import { heldOptionKeys, optionIsMeta } from './optionKey';
import { actionFor, isPassedThrough, useKeymap } from '../palette/shortcuts';
import { requestClose, splitPane } from './tabActions';
import { handleOpenReport, listingFor, openFromTerminal, registerFileLinks } from './fileLinks';
import { currentEditorSettings } from '../editor/settings';
import { newFile } from '../editor/open';

/** Where path suggestions can be listed for this tab. */
function pathSource(tab: TerminalTab): PathSource {
  if (tab.protocol === 'local') return 'local';
  // Remote files are read over an SFTP channel of the session's own connection (in a
  // container: through its shell).
  if (tab.protocol === 'ssh' || tab.protocol === 'mosh') return 'remote';
  if (tab.protocol === 'container' && tab.container?.action.type === 'shell') return 'remote';
  return 'none';
}

type Overlay =
  | {
      kind: 'history';
      query: string;
      session: SessionCommand[];
      cwd: string | null;
      placement: Placement;
      /**
       * Opened with ↑: the chosen command is on the prompt while the list is open, and this is
       * the prompt as it was, put back when the list is left with Esc. `null` (Ctrl+R): the
       * prompt changes only once a command is chosen.
       */
      original: string | null;
    }
  | { kind: 'composer'; initial: string };

/** Shell integration being loaded into a running shell (see `installIntegration`). */
interface IntegrationBoot {
  /** Holds back the loader's echo and the shell's replies. */
  mute: BootstrapMute;
  /** Keys typed meanwhile, sent once it is loaded. */
  queue: string[];
  /** The session it is loaded into. */
  sessionId: string;
  /** Its pending timeouts, cleared when it ends or is given up. */
  timers: Set<ReturnType<typeof setTimeout>>;
}

/** An AI request shown inline under the prompt; `id` remounts the panel for a new one. */
interface InlineAiState {
  id: number;
  request: AiRequest;
  selection: string;
}

/** Memory images may use per terminal, in MB (the oldest are dropped beyond it). */
const IMAGE_STORAGE_MB = 64;

/** How long a new session waits for an idle prompt to load shell integration into. */
const AUTO_INTEGRATION_MS = 120_000;

/** How often host vitals are read while the tab is on screen. */
const VITALS_INTERVAL_MS = 5000;

/** Keys that only modify others. */
/**
 * Termwire's prompt: lines between the chips and the line typed on (the scripts print a line
 * for the chips and one of space).
 */
const CHIP_ROWS = 2;
/** A prompt's chip row: where it is drawn, what it shows, and whether as chips (else text). */
interface ChipRow {
  host: HTMLElement;
  ctx: PromptContext;
  live: boolean;
}

/**
 * The prompt block rendering draws on its own at the prompt (see `surface`): Termwire's chips,
 * or the rows of the shell's own prompt as they were, with the command under or after them.
 */
type SurfaceModel = {
  /** The block of the prompt (`-1`: none is known). */
  key: number;
  /** Rows of the prompt above the command's first one, and the column the command starts at. */
  rows: number;
  col: number;
  /** Rows of the prompt and the command together. */
  total: number;
  /** Tells two models apart (what they show). */
  sig: string;
} & ({ kind: 'chips'; ctx: PromptContext } | { kind: 'lines'; lines: StyledLine[] });

/**
 * How far block rendering is scrolled away from the prompt: from the bottom, or from the top
 * when the input is pinned there.
 */
function fromPrompt(el: HTMLElement, pinTop: boolean): number {
  return pinTop ? el.scrollTop : el.scrollHeight - el.scrollTop - el.clientHeight;
}

const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'AltGraph']);

/** The live terminal's top and bottom padding (`.terminal-host .xterm`: 8px and 14px). */
const LIVE_TOP_PADDING = 8;
const LIVE_PADDING = 22;
/**
 * At the prompt the live part grows with the command up to this many
 * rows, or this share of the pane when that is less (but never under `LIVE_MIN_ROWS`); a
 * taller command scrolls inside it.
 */
const LIVE_MAX_ROWS = 12;
const LIVE_MAX_SHARE = 0.4;
const LIVE_MIN_ROWS = 4;

let audio: AudioContext | null = null;

/** A short, soft beep for the audible bell. */
function playBell(): void {
  try {
    audio ??= new AudioContext();
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.06, audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + 0.15);
    osc.connect(gain).connect(audio.destination);
    osc.start();
    osc.stop(audio.currentTime + 0.16);
  } catch {
    // No audio output.
  }
}

function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** xterm's description of the system ConPTY that local Windows terminals run through. */
function conPty(build: number | null | undefined): IWindowsPty {
  return build ? { backend: 'conpty', buildNumber: build } : { backend: 'conpty' };
}

/** What the block menu shows of a card. */
function cardInfo(c: Card, id: number): BlockInfo {
  return {
    id,
    command: c.command,
    cwd: c.cwd,
    exit: c.exit,
    startedAt: c.startedAt,
    finishedAt: c.finishedAt,
  };
}

/** A prompt's text without the command line at its end. */
function promptText(lines: StyledLine[], command: string): string {
  const text = lines
    .map((l) => l.runs.map((r) => r.text).join(''))
    .join('\n')
    .trimEnd();
  const cmd = command.trim();
  return (cmd && text.endsWith(cmd) ? text.slice(0, -cmd.length) : text).trimEnd();
}

/** A card as plain text: its prompt and command line, then its output. */
function cardText(c: Card): string {
  const prompt = c.prompt.map((l) => l.runs.map((r) => r.text).join('')).join('\n');
  return prompt && c.outputText ? `${prompt}\n${c.outputText}` : prompt || c.outputText;
}

export function TerminalView({ tab, active }: { tab: TerminalTab; active: boolean }) {
  const { t } = useTranslation();
  const rootRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const acRef = useRef<Autocomplete | null>(null);
  const [acView, setAcView] = useState<PopupView | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const sessionRef = useRef<string | null>(null);
  /**
   * What goes to the shell while its session is opening (its id not known yet): keys, and the
   * terminal's answers to what the shell asks at its start (`ESC [ 6 n`, which it waits for).
   * Sent once the id is there; `null` when no session is opening.
   */
  const pendingInputRef = useRef<string[] | null>(null);
  /** Keys read against the output that came before them (see `keyOrder.ts`). */
  const keyOrderRef = useRef<KeyOrder | null>(null);
  /** Writes to a session, a long input in parts and all of it in order (see `sessionInput.ts`). */
  const [sendInput] = useState(() => inputWriter((id, data) => commands.sessionWrite(id, data)));
  /**
   * Writes `data` to the session now (or holds it while the session opens). A paste's bracketed
   * paste marks are dropped here unless the program asked for them (see `pasteKeys`).
   */
  const writeNow = useCallback(
    (data: string) => {
      const id = sessionRef.current;
      if (!id) {
        pendingInputRef.current?.push(data);
        return;
      }
      const keys = forProgram(data, termRef.current?.modes.bracketedPasteMode ?? false);
      if (keys) sendInput(id, keys);
    },
    [sendInput],
  );
  /**
   * Sends `data` to the session: the one way keys reach the program. After the terminal's
   * answer to what the program asked it before (see `KeyOrder.toSession`).
   */
  const toSession = useCallback(
    (data: string) => {
      const order = keyOrderRef.current;
      if (order) order.toSession(data, () => writeNow(data));
      else writeNow(data);
    },
    [writeNow],
  );
  /** The session's shell integration nonce: command lines the shell reports carry it. */
  const nonceRef = useRef<string | null>(null);
  const [prompt, setPrompt] = useState<PendingPrompt | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  /** Where the terminal's right-click menu is open. */
  const [termMenu, setTermMenu] = useState<{
    x: number;
    y: number;
    selection: boolean;
    /** Text selected in the cards of block rendering (copied instead of the terminal's). */
    text?: string;
  } | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [searchOpts, setSearchOpts] = useState({
    caseSensitive: false,
    regex: false,
    wholeWord: false,
  });
  const [searchResults, setSearchResults] = useState<{ index: number; count: number } | null>(null);
  const [attempt, setAttempt] = useState(0);
  /**
   * A tab that attaches to a terminal in the session host: `pending` until it knows whether it
   * did (`attached`: the host shows its screen again) or the terminal is gone (`none`).
   */
  const [hostedAttach, setHostedAttach] = useState<'pending' | 'attached' | 'none'>(() =>
    tab.hosted ? 'pending' : 'none',
  );
  /**
   * The session host is drawing the screen and scrollback of the terminal attached to again:
   * shown, but not news (no detected ports, triggers or unread mark for it).
   */
  const replayingRef = useRef(false);
  const [closedReason, setClosedReason] = useState<string | null>(null);
  const [ghost, setGhost] = useState<GhostView | null>(null);
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  /** The block menu: where it is open, and its items (built when it opens). */
  const [blockMenu, setBlockMenu] = useState<{
    x: number;
    y: number;
    items: MenuItemDef[];
  } | null>(null);
  /** Opens the block menu (set each render: the items use the latest state). */
  const openBlockMenuRef = useRef<(m: BlockMenuState) => void>(() => undefined);
  /** A command being saved as a snippet (from the block menu). */
  const [snippetDraft, setSnippetDraft] = useState<string | null>(null);
  /** Bookmarked cards, and cards whose output is filtered (with the filter text), by key. */
  const [bookmarks, setBookmarks] = useState<ReadonlySet<number>>(() => new Set());
  const [filters, setFilters] = useState<ReadonlyMap<number, string>>(() => new Map());
  /** Find within one card (block menu), by key. */
  const [searchScope, setSearchScope] = useState<number | null>(null);
  const searchScopeRef = useRef<number | null>(null);
  /** The latest context bar view: the git branch a command ran on. */
  const contextViewRef = useRef<TermContextView | null>(null);
  /** The command header pinned at the top while its output fills the screen. */
  const [sticky, setSticky] = useState<{
    id: number;
    command: string;
    /** `null` while it runs. */
    status: string | null;
    failed: boolean;
  } | null>(null);
  const [context, setContext] = useState<TermContextView | null>(null);
  /** Load, memory and disk of the machine, polled while the tab is on screen. */
  const [vitals, setVitals] = useState<Vitals | null>(null);
  /** Refreshes the context bar (directory changed, a command finished). */
  const contextRef = useRef<() => void>(() => undefined);
  /** A password prompt is showing and the host has a saved password to offer. */
  const [passwordOffer, setPasswordOffer] = useState(false);
  // A port a program in the terminal started listening on, offered in a notice.
  const portNotice = usePorts(
    (s) => terminalPorts(s.terminals, tab.id, tab.sessionId)?.notice ?? null,
  );
  /** Whether the session's host has a saved password (`null`: not known yet). */
  const hasPasswordRef = useRef<boolean | null>(null);
  /** The row of a password prompt the user dismissed the offer for. */
  const passwordDismissedRef = useRef<number | null>(null);
  /** A corrected command line after "command not found". */
  const [didYouMean, setDidYouMean] = useState<string | null>(null);
  /** The AI request answered inline under the prompt. */
  const [inlineAi, setInlineAi] = useState<InlineAiState | null>(null);
  const inlineAiId = useRef(0);
  /** Hint mode: the labelled matches on screen and what was typed of a label. */
  const [hintMode, setHintMode] = useState<{
    hints: Hint[];
    typed: string;
    geometry: CellGeometry;
  } | null>(null);
  /** tmux in control mode (`tmux -CC`) in this session, drawn natively. */
  const [tmux, setTmux] = useState<{ client: TmuxClient; cell: CellGeometry } | null>(null);
  const tmuxRef = useRef<TmuxClient | null>(null);
  /** Separates tmux control mode from what the terminal shows, per session. */
  const splitterRef = useRef(new ControlSplitter());
  /** Files from the OS dragged over this terminal: where they would be uploaded. */
  const [dropDir, setDropDir] = useState<string | null>(null);
  /** Copy mode: a cursor and selection moved through the scrollback with the keyboard. */
  const [copyMode, setCopyMode] = useState<CopyState | null>(null);
  /** Where copy mode's cursor is drawn (screen row and column). */
  const [copyView, setCopyView] = useState<{
    row: number;
    col: number;
    geometry: CellGeometry;
  } | null>(null);
  /**
   * While a mode takes over the keyboard (hints, copy mode), every key goes to it and none
   * to the shell.
   */
  const modalKeysRef = useRef<((e: KeyboardEvent) => void) | null>(null);
  /** Keys for the inline panel shown under the prompt (AI or "did you mean"), if any. */
  const inlineKeysRef = useRef<InlineKeys | null>(null);
  /** Selected text when the AI shortcut started a question, given to the model as context. */
  const aiSelectionRef = useRef('');
  /** The AI shortcut put `# ` on the prompt: Enter asks even with the `#` prompt turned off. */
  const aiArmedRef = useRef(false);
  /** Where the prompt line is, while an inline panel is shown. */
  const [anchor, setAnchor] = useState<PromptAnchor | null>(null);
  /** The panel under the prompt is hidden: its prompt is scrolled out of view. */
  const inlineHiddenRef = useRef(false);
  useLayoutEffect(() => {
    inlineHiddenRef.current = anchor?.shown === false;
  }, [anchor]);
  /** How far the terminal is moved up to make room for a panel under the prompt, in px. */
  const [inlineRoom, setInlineRoom] = useState(0);
  const makeRoom = useCallback((short: number | null) => {
    setInlineRoom((r) => (short === null ? 0 : Math.max(0, Math.round(r + short))));
  }, []);
  /** When the visual bell last rang (restarts the flash animation). */
  const [bellFlash, setBellFlash] = useState(0);
  const blocksRef = useRef<BlockTracker | null>(null);
  const imagesRef = useRef<ImageAddon | null>(null);
  /** Block rendering: finished commands as cards above the live terminal. */
  const blockViewRef = useRef<BlockView | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>('classic');
  const viewModeRef = useRef<ViewMode>('classic');
  /** What is laid out: copy mode shows the whole terminal (classic) while it runs. */
  const layoutRef = useRef<ViewMode>('classic');
  const [cards, setCards] = useState<Card[]>([]);
  const cardsRef = useRef<Card[]>([]);
  /**
   * Background blocks (`cmd &`, run by the core in hidden shells of their own; see `jobs.ts`),
   * pinned while they run.
   */
  const jobTrackerRef = useRef(createJobTracker());
  const [jobs, setJobs] = useState<readonly Job[]>([]);
  /** Keys of the cards made of what ended background blocks wrote (the block view's are positive). */
  const jobCardKeyRef = useRef(0);
  /** The selected card (click, or Ctrl/⌘+Shift+↑/↓), which the keyboard acts on. */
  const [selectedCard, setSelectedCard] = useState<number | null>(null);
  const selectedCardRef = useRef<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  /** The card whose header is stuck to the top (what scrolls under it is clipped away). */
  const stuckCardRef = useRef<HTMLElement | null>(null);
  /** Cards folded to their header, by key. */
  const [folded, setFolded] = useState<ReadonlySet<number>>(() => new Set());
  /** Rows of the live terminal in use, and the height of one, in block rendering. */
  const [live, setLive] = useState({ skip: 0, rows: 0, total: 0, cell: 0, cellWidth: 0 });
  /** The command that runs while its output fills the screen: its header over the terminal. */
  const [running, setRunning] = useState<{
    id: number;
    prompt: StyledLine[];
    startedAt: number | null;
  } | null>(null);
  /** The height of that header while it shows: the live terminal makes room for it. */
  const [liveHeadHeight, setLiveHeadHeight] = useState(0);
  const liveHeadRef = useCallback((el: HTMLButtonElement | null) => {
    if (!el) return;
    const measure = () => {
      const h = Math.ceil(el.getBoundingClientRect().height);
      setLiveHeadHeight((cur) => (cur === h ? cur : h));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      ro.disconnect();
      setLiveHeadHeight(0);
    };
  }, []);
  /**
   * The prompt as it was before background output came through it, shown until the shell
   * draws it again under the output; and whether the shell waits at its prompt (nothing runs).
   */
  const [heldPrompt, setHeldPrompt] = useState<StyledLine[] | null>(null);
  const [atPrompt, setAtPrompt] = useState(false);
  /**
   * Termwire's prompt: what each block's chips show (by block id), and the rows the chips are
   * drawn on (decorations over the empty line the scripts leave above the line typed on).
   */
  const promptContextsRef = useRef(new Map<number, PromptContext>());
  /** `live`: the prompt being typed at (chips); earlier ones show text. */
  const [chipRows, setChipRows] = useState<ReadonlyMap<number, ChipRow>>(new Map());
  /**
   * At the prompt in block rendering, the prompt and the command are drawn by the app itself,
   * from what it knows (the chips, the command edited), not on the terminal's cells: nothing
   * the terminal does to its rows (a screen cleared, painted again, a mark lost) takes them
   * away. The terminal stays under it, hidden.
   */
  const [surface, setSurface] = useState<SurfaceModel | null>(null);
  /** Where the surface's rows are drawn (row 0 at its top), and its pointer handling. */
  const surfaceRef = useRef<HTMLDivElement>(null);
  const surfacePointerRef = useRef<(e: MouseEvent) => void>(() => undefined);
  /** Draws the command again (on the terminal's cells, or on the surface). */
  const renderBoxesRef = useRef<() => void>(() => undefined);
  /**
   * Block rendering is scrolled back from the bottom (the prompt floats over the blocks). Set
   * from where the view is whenever it may have changed (see `noteScroll`), not only when it
   * scrolls: content growing above the prompt moves it away without a scroll event.
   */
  const [scrolledUp, setScrolledUp] = useState(false);
  /** Height of the terminal area (the terminal keeps it while only part of it shows). */
  const [paneHeight, setPaneHeight] = useState<number | null>(null);
  /** The scroll container of block rendering, and whether it follows the bottom. */
  const scrollRef = useRef<HTMLDivElement>(null);
  const liveRef = useRef<HTMLDivElement>(null);
  const stuckRef = useRef(true);
  /**
   * The view was at the prompt when last looked at: at the bottom, or at the top with the input
   * pinned there (it stays there when the blocks grow).
   */
  const atPromptRef = useRef(true);
  /** The input is pinned to the top of block rendering (the `inputPosition` setting). */
  const pinTopRef = useRef(false);
  /** When the user last scrolled block rendering (wheel, touch), and a pointer is down. */
  const userScrollRef = useRef(0);
  const pointerDownRef = useRef(false);
  /**
   * The user scrolled block rendering (a wheel, Shift+PageUp/Down) and the scroll it makes has
   * not come yet: it is the user's however late it comes (a busy machine draws it well after
   * the wheel).
   */
  const scrollPendingRef = useRef(false);
  /**
   * Scrolls block rendering to the prompt (the bottom, or the top with the input pinned there),
   * when it follows the prompt (with `keep`, also when it was there before what changed).
   */
  const followBottomRef = useRef<(keep?: boolean) => void>(() => undefined);
  /** Back down to the prompt, even when scrolled away from it (a command is run). */
  const jumpToPromptRef = useRef<() => void>(() => undefined);
  const markStuckRef = useRef<() => void>(() => undefined);
  /** Notes whether block rendering is at the bottom or scrolled back (`scrolledUp`). */
  const noteScrollRef = useRef<(el: HTMLElement) => void>(() => undefined);
  /** Search matches in the cards, and the selected one (`index` counts cards first). */
  const [cardMatches, setCardMatches] = useState<CardMatch[]>([]);
  /**
   * Find in block rendering: matches in the cards, then in the live terminal (a running
   * command's output); `index` counts through both.
   */
  const cardSearchRef = useRef<{ matches: CardMatch[]; live: RowMatch[]; index: number }>({
    matches: [],
    live: [],
    index: -1,
  });
  const [currentMatch, setCurrentMatch] = useState<CardMatch | null>(null);
  /** The terminal's own search results (the search addon's). */
  const termResultsRef = useRef({ index: -1, count: 0 });
  /** Shows the search position over the cards' matches and the terminal's. */
  const publishResultsRef = useRef<() => void>(() => undefined);
  const highlightRef = useRef<InputHighlighter | null>(null);
  /** Commands that exist on the machine (null: not known yet). */
  const knownRef = useRef<KnownCommands | null>(null);
  /** The shell `knownRef` was loaded for (the shell may only be recognised at its prompt). */
  const knownShellRef = useRef<ShellDialect | null>(null);
  const loadKnownRef = useRef<() => Promise<void>>(() => Promise.resolve());
  /** Commands the shell itself reported (PowerShell aliases and functions). */
  const reportedRef = useRef<string[]>([]);
  /** The shell's quoting rules (from its integration marks, else guessed). */
  const dialectRef = useRef<() => ShellDialect>(() => 'posix');
  const platform = usePlatform();
  const windowsRef = useRef(false);
  useEffect(() => {
    windowsRef.current = platform.kind === 'windows';
  }, [platform.kind]);
  // A local terminal on Windows runs through the system's ConPTY: xterm must resize the way it
  // does (no pulling scrollback into view; reflow only on builds whose ConPTY reflows),
  // otherwise their cursor rows drift apart and the cursor jumps away from the prompt.
  useEffect(() => {
    const term = termRef.current;
    if (!term || tab.protocol !== 'local' || platform.kind !== 'windows') return;
    term.options.windowsPty = conPty(platform.windowsBuild);
  }, [tab.protocol, platform.kind, platform.windowsBuild]);
  /**
   * Resolves when the shell answers the integration bootstrap (with `null` when the loading is
   * given up: no answer, or its session ended).
   */
  const readyRef = useRef<((shell: string | null) => void) | null>(null);
  const saveHost = useSaveHost();
  /** The host asks whether to load shell integration (its setting is Ask). */
  /** The integration dialog is open, showing the script of this shell first. */
  const [integrationAsk, setIntegrationAsk] = useState<ScriptShell | false>(false);
  /** Loads shell integration at the session's next idle prompt (set by the session effect). */
  const integrateRef = useRef<() => void>(() => undefined);
  /** The note about the program a reopened terminal runs again (see `resume.ts`). */
  const [resumeNote, setResumeNote] = useState<ResumeNoteState | null>(null);
  /** Answers the question whether to run it again (set by the session effect). */
  const resumeAnswerRef = useRef<(yes: boolean) => void>(() => undefined);
  /**
   * A program the user agreed to run in place of a local terminal's shell (it was its first
   * process): the session opened next starts it, once.
   */
  const firstResumeRef = useRef<ResumeProgram | null>(null);
  const closeResumeNote = useCallback(() => setResumeNote(null), []);
  /**
   * While a loader is typed into a running shell: its output is held back (see
   * `BootstrapMute`) and what the user types waits until the integration's prompt shows.
   */
  const bootRef = useRef<IntegrationBoot | null>(null);
  /**
   * Gives up loading integration (its session ended or is being replaced): its timers stop, a
   * loader waiting for the shell's answer gets none, and nothing it held back reaches the next
   * session.
   */
  const cancelBoot = useCallback(() => {
    const boot = bootRef.current;
    bootRef.current = null;
    if (boot) for (const timer of boot.timers) clearTimeout(timer);
    const ready = readyRef.current;
    readyRef.current = null;
    ready?.(null);
  }, []);
  /** When the user last typed and output last arrived, to load integration only when idle. */
  const lastTypedRef = useRef(0);
  /** The command at a bash or zsh prompt, edited in the app (see `promptEditor.ts`). */
  const promptEditorRef = useRef<PromptEditor | null>(null);
  /** The terminal's selected text, with the input box over it (see `inputBox.ts`). */
  const selectionTextRef = useRef<() => string>(() => '');
  /** Pastes text from the clipboard (see `safePaste`), to every pane typing here reaches. */
  const pasteRef = useRef<(text: string) => void>(() => undefined);
  const lastOutputRef = useRef(0);
  const { settings: ai } = useSettings<AiSettings>('ai', DEFAULT_AI_SETTINGS);
  const aiRef = useRef(ai);
  useEffect(() => {
    aiRef.current = ai;
  }, [ai]);
  const agents = useQuery({
    queryKey: ['agentStatus'],
    queryFn: () => commands.agentStatus(),
    staleTime: 30_000,
  });
  const agentsEnabled = agents.data?.settings.enabled ?? false;
  const updateTab = useApp((s) => s.updateTab);
  const appTheme = useActiveTheme();
  const fontStack = useTerminalFont();
  const bp = useBreakpoint();
  const coarsePointer = useCoarsePointer();
  const hosts = useHosts().data ?? EMPTY;
  const groups = useGroups().data ?? EMPTY;
  const snippets = useSnippets().data ?? EMPTY;
  /** Snippets, for triggers that offer one. */
  const snippetsRef = useRef(snippets);
  useEffect(() => {
    snippetsRef.current = snippets;
  }, [snippets]);
  const host = hosts.find((h) => h.id === tab.hostId);
  const { settings, loading: loadingSettings } = useSettings<TerminalSettings>(
    'terminal',
    DEFAULT_TERMINAL_SETTINGS,
  );
  const settingsRef = useRef(settings);
  // Ports no running command accounts for are kept to those the machine still listens on.
  usePortsLiveness(tab, settings);
  /** Whether the machine's listening ports can tell which found ports are still there. */
  const portsCheckedRef = useRef<() => boolean>(() => false);
  useEffect(() => {
    portsCheckedRef.current = () =>
      listeningSource(portsReach(tab), sessionRef.current, settingsRef.current) !== null;
  }, [tab]);
  /** Triggers that apply to this terminal, compiled (see `triggers.ts`). */
  const triggersRef = useRef<CompiledTrigger[]>([]);
  /** Runs what a trigger does (kept current by an effect). */
  const triggerHitRef = useRef<(hit: TriggerHit) => void>(() => undefined);
  /** The user's output highlighting rules, compiled. */
  const rulesRef = useRef<Rule[]>([]);
  useEffect(() => {
    settingsRef.current = settings;
    rulesRef.current = compileRules(settings.highlightRules);
  }, [settings]);

  /** Runs a terminal action; returns `false` when it does not apply right now. */
  const runActionRef = useRef<(action: TerminalAction, e?: KeyboardEvent) => boolean>(() => false);
  /**
   * Opens the command history at the prompt (`browse`: as ↑ does, with the chosen command on
   * the prompt); `false` when there is no prompt (kept current by an effect).
   */
  const openHistoryRef = useRef<(browse: boolean) => boolean>(() => false);
  /** Called when a command block finishes (kept current by an effect). */
  const blockFinishedRef = useRef<(b: Block) => void>(() => undefined);

  // A host's theme and font size, its own or the closest group's that sets one.
  const inherited = useMemo(() => (host ? inheritedTerminal(host, groups) : null), [host, groups]);
  // The host's theme, else (local shells) the theme of the tab's profile, else the default.
  const themeId = useTerminalThemeId(tab);
  /** The colour scheme's colours, which the built-in output highlights are drawn in. */
  const scheme = useMemo(() => themeColors(themeId, appTheme), [themeId, appTheme]);
  const schemeRef = useRef(scheme);
  // Search matches use the cursor colour of the current colour scheme.
  const match = scheme.cursor ?? '#888888';
  const [zoom, setZoom] = useState(0);
  const baseFontSize = inherited?.fontSize ?? settings.fontSize;
  const fontSize = Math.min(40, Math.max(6, baseFontSize + zoom));

  /** Whether the terminal is on screen, for the GPU renderer it is created with. */
  const activeRef = useRef(active);
  /** Its place among the terminals that draw with the GPU. */
  const gpuRef = useRef<GpuRendererHandle | null>(null);
  // Shown, it takes the GPU renderer before it is drawn (and fitted, below); hidden, it may
  // give it to another.
  useLayoutEffect(() => {
    activeRef.current = active;
    gpuRef.current?.show(active);
  }, [active]);

  // Create the terminal once.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const term = new Terminal({
      allowProposedApi: true,
      // The default Pulse theme has a transparent background.
      allowTransparency: true,
      minimumContrastRatio: minimumContrast(themeId, appTheme),
      fontFamily: fontStack,
      fontSize,
      lineHeight: settingsRef.current.lineHeight,
      letterSpacing: settingsRef.current.letterSpacing,
      cursorBlink: settingsRef.current.cursorBlink,
      cursorStyle: settingsRef.current.cursorStyle,
      // No hollow box where the cursor is while another pane or field has the keyboard.
      cursorInactiveStyle: 'none',
      scrollback: settingsRef.current.scrollback,
      drawBoldTextInBrightColors: settingsRef.current.brightBold,
      // Decided for each key as it is pressed (see the key handler below).
      macOptionIsMeta: settingsRef.current.optionKey === 'meta',
      screenReaderMode: settingsRef.current.screenReader,
      rightClickSelectsWord: false,
      overviewRuler: { width: 8 },
      ...(tab.protocol === 'local' && platform.kind === 'windows'
        ? { windowsPty: conPty(platform.windowsBuild) }
        : {}),
      theme: themeColors(themeId, appTheme),
      linkHandler,
    });
    const fit = new FitAddon();
    const search = new SearchAddon();
    search.onDidChangeResults(({ resultIndex, resultCount }) => {
      termResultsRef.current = { index: resultIndex, count: resultCount };
      publishResultsRef.current();
    });
    term.loadAddon(fit);
    term.loadAddon(search);
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = '11';
    term.loadAddon(
      new WebLinksAddon((event, uri) => {
        // Require Ctrl/Cmd+click to avoid accidental navigation.
        if (event.ctrlKey || event.metaKey) void confirmAndOpen(uri);
      }),
    );
    // File names in the output open in the editor (disposed with the terminal).
    registerFileLinks(term, tab.id, () => blocksRef.current);
    term.open(el);
    // The GPU renderer while the terminal is on screen or among the last shown (see
    // `gpuRenderers.ts`); xterm's DOM renderer otherwise, or without WebGL (e.g. WebKitGTK).
    let webgl: WebglAddon | null = null;
    const gpu = gpuRenderers.add(
      {
        attach: (lost) => {
          const addon = new WebglAddon();
          addon.onContextLoss(lost);
          try {
            term.loadAddon(addon);
          } catch (e) {
            // No WebGL: the addon is given up (xterm keeps it until then).
            addon.dispose();
            throw e;
          }
          webgl = addon;
          return true;
        },
        detach: () => {
          webgl?.dispose();
          webgl = null;
        },
      },
      activeRef.current,
    );
    gpuRef.current = gpu;

    // OSC 52 clipboard writes, gated by user policy. Clipboard *reads* are never allowed.
    term.parser.registerOscHandler(52, (data) => {
      const [, payload] = data.split(';', 2);
      if (!payload || payload === '?') return true;
      const policy = settingsRef.current.osc52;
      if (policy === 'deny') return true;
      let text: string;
      try {
        text = new TextDecoder().decode(decodeBase64(payload));
      } catch {
        return true;
      }
      const write = () => {
        void writeText(text).then(() => toast.success(t('terminal.copiedByRemote')));
      };
      if (policy === 'allow') write();
      else
        // Shows what would be copied, control characters made visible, so nothing that
        // would run when pasted hides in it.
        toast(t('terminal.osc52Request', { count: text.length }), {
          description: (
            <span className="block max-h-24 overflow-hidden font-mono text-[12px] break-all whitespace-pre-wrap">
              {visibleControls(text, 200)}
            </span>
          ),
          action: { label: t('common.allow'), onClick: write },
        });
      return true;
    });

    // Notifications programs ask for (OSC 9 / OSC 777), as plain text and rate-limited.
    const allowNotification = rateLimiter();
    const notify = (n: ProgramNotification | null) => {
      if (!n || !settingsRef.current.programNotifications || !allowNotification(Date.now())) {
        return false;
      }
      const self = useApp.getState().tabs.find((x) => x.id === tab.id);
      const where = self?.title ?? tab.title;
      toast(n.title ?? where, {
        description: n.title ? `${n.body} · ${where}` : n.body,
        action: {
          label: t('terminal.block.show'),
          onClick: () => useApp.getState().activate(tab.id),
        },
      });
      const { activeTab, tabs } = useApp.getState();
      const ws = tabs.find((x) => x.id === activeTab);
      const visible =
        activeTab === tab.id || (ws?.kind === 'workspace' && ws.panes.includes(tab.id));
      if (self?.kind === 'terminal' && self.activity !== 'running' && !visible) {
        updateTab(tab.id, { activity: 'bell' });
      }
      return false;
    };
    // Other handlers (the working directory in ConEmu's `OSC 9 ; 9`) still see the sequence.
    term.parser.registerOscHandler(9, (data) => notify(parseOsc9(data)));
    term.parser.registerOscHandler(777, (data) => notify(parseOsc777(data)));

    // Program status (OSC 7501): the core keeps the records (see `programStatus.ts`); the
    // terminal answers whether it supports them (`OSC 7501 ; ?`) as it answers other questions,
    // to this session only. Only a bare `?` asks (a reply echoed back must not loop), and at
    // most a few answers a second go out.
    const allowStatusReply = rateLimiter(4, 1000);
    term.parser.registerOscHandler(7501, (data) => {
      if (data === '?' && allowStatusReply(Date.now())) writeNow(STATUS_QUERY_REPLY);
      return true;
    });

    // The browser's paste event (Ctrl+Shift+V, ⌘V, middle click) goes through safePaste:
    // caught on the way down, before xterm's own handlers on its textarea and element.
    const onPaste = (e: ClipboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const text = e.clipboardData?.getData('text/plain') ?? '';
      if (text) pasteRef.current(text);
    };
    el.addEventListener('paste', onPaste, true);

    // xterm leaves what was typed in its hidden textarea (only Enter and Ctrl+C empty it), and
    // after a key an input method took (keyCode 229: a dead key such as ~ on a German Mac, an
    // accent) it compares the whole textarea with what was there before and can send earlier
    // text again (xtermjs/xterm.js#6078). It is emptied once nothing is being composed and
    // xterm has read it; with a screen reader it stays, which reads it.
    const ta = term.textarea;
    let sweep: ReturnType<typeof setTimeout> | undefined;
    if (ta) {
      let composing = false;
      const later = () => {
        clearTimeout(sweep);
        sweep = setTimeout(() => {
          if (!composing && ta.value && !term.options.screenReaderMode) ta.value = '';
        }, 50);
      };
      ta.addEventListener('compositionstart', () => {
        composing = true;
        clearTimeout(sweep);
      });
      ta.addEventListener('compositionend', () => {
        composing = false;
        later();
      });
      // A key going down cancels it: xterm may be about to compare the textarea (see above).
      ta.addEventListener('keydown', () => clearTimeout(sweep), true);
      ta.addEventListener('keyup', later);
    }
    // A pane of a workspace becomes the focused pane when its terminal gets focus.
    term.textarea?.addEventListener('focus', () => {
      const { tabs } = useApp.getState();
      const self = tabs.find((x) => x.id === tab.id);
      const ws =
        self?.kind === 'terminal' && self.workspace
          ? tabs.find((x) => x.id === self.workspace)
          : null;
      if (ws?.kind === 'workspace' && ws.focused !== tab.id) updateTab(ws.id, { focused: tab.id });
    });
    /** The command edited in the app, drawn over the terminal (set below). */
    let box: InputBox | null = null;
    /** The prompt block rendering draws on its own (see `surface`), and its command. */
    let surfaceModel: SurfaceModel | null = null;
    let surfaceBox: InputBox | null = null;
    /** The prompt shows drawn on its own now (its element is there, the terminal hidden). */
    const surfaceOn = () =>
      surfaceModel !== null && layoutRef.current === 'blocks' && surfaceRef.current !== null;
    /** The selected text: the input box's cells are empty in the terminal's grid. */
    const selectionText = () =>
      box?.shown() ? boxedSelection(term, box.cells(), box.text()) : term.getSelection();
    selectionTextRef.current = selectionText;
    term.onSelectionChange(() => {
      if (settingsRef.current.copyOnSelect && term.hasSelection()) {
        void writeText(selectionText());
      }
    });
    const broadcastPanes = () => broadcastTargets(tab.id);
    /** Sends to the session as it is (but see `toSession`). */
    const sendRaw = toSession;
    /** Keys for the shell: the command edited at the prompt takes them, else the session. */
    const typeKeys = (data: string) => {
      if (!promptEditorRef.current?.input(data)) sendRaw(data);
    };
    /**
     * Whether a paste reaches this terminal whole: the command edited at the prompt takes it,
     * or the program asked for bracketed paste. Otherwise each line break runs a line.
     */
    const pastesWhole = () =>
      term.modes.bracketedPasteMode || (promptEditorRef.current?.line() ?? null) !== null;
    pasteRef.current = (text) => {
      const panes = broadcastPanes() ?? [tab.id];
      const whole = panes.every((p) =>
        p === tab.id ? pastesWhole() : (terminalRegistry.get(p)?.pastesWhole?.() ?? false),
      );
      void safePaste(term, text, settingsRef.current.pasteGuard, whole);
    };
    /**
     * Keys typed wait behind a key that waits for the output before it (see `keyOrder.ts`), so
     * they reach the shell in the order they were typed.
     */
    const keyOrder = new KeyOrder();
    keyOrder.questionAfterPrompt = () => promptEditorRef.current?.asksAfterPrompt() ?? false;
    keyOrderRef.current = keyOrder;
    /** Tells the terminal's answers from keys typed. */
    const answers = watchAnswers(term);
    /** Handles a key that waited (see `keyReplay.ts`); `null`: keys never wait. */
    const replayKey = keyReplay(term);
    /** Keys that waited, handled now. */
    const replayed = new WeakSet<KeyboardEvent>();
    const keyboard = keyPlatform();
    // Starts following which Option key is down, before one is (see `optionKey.ts`).
    if (keyboard.mac) heldOptionKeys();
    // Sends input to the session, or to every terminal of the split when broadcasting.
    const send = (data: string) => keyOrder.inOrder(() => sendNow(data));
    const sendNow = (data: string) => {
      const panes = broadcastPanes();
      if (panes) {
        for (const pane of panes) {
          if (pane === tab.id) typeKeys(data);
          else terminalRegistry.get(pane)?.write(data);
        }
        return;
      }
      typeKeys(data);
    };
    const ac = attachAutocomplete(term, {
      // Other panes have different lines, so completing while broadcasting would garble them.
      enabled: () => settingsRef.current.autocomplete && !broadcastPanes(),
      mode: () => settingsRef.current.suggestMode,
      ghost: () => settingsRef.current.ghostText,
      request: async (input, cwd, shell) =>
        (
          await commands.termComplete({
            hostId: tab.hostId ?? null,
            sessionId: sessionRef.current,
            line: input.line,
            cursor: input.cursor,
            cwd,
            paths: pathSource(tab),
            shell: shell ?? dialectRef.current(),
          })
        ).items,
      send,
      onView: setAcView,
      onGhost: setGhost,
      root: () => rootRef.current,
      edited: () => {
        const l = promptEditorRef.current?.line();
        return l ? { line: l.text, cursor: l.cursor } : null;
      },
      caret: () => box?.caret() ?? null,
      caretRect: () => (surfaceOn() ? (surfaceBox?.caretRect() ?? null) : null),
    });
    acRef.current = ac;
    // The line editor beeping at a key that had nothing to do (Backspace on an empty line) is
    // not a notification (bell.ts). Noted before the key goes to the shell (below), which can
    // answer right away.
    const editBell = new EditBellFilter();
    onTyped(term, (data) => {
      const atPrompt = term.buffer.active.type === 'normal' && ac.phase() !== 'running';
      editBell.noteKey(data, atPrompt, Date.now());
    });
    // The shell, as its integration names it. A local Windows terminal without integration is
    // told apart by its prompt (`PS C:\…>` or `C:\…>`); everything else is a POSIX shell (SSH
    // sessions from Windows included).
    dialectRef.current = () => {
      const named = ac.shell();
      if (named) return named;
      if (tab.protocol !== 'local' || !windowsRef.current) return 'posix';
      const buf = term.buffer.active;
      return guessWindowsDialect(
        buf.getLine(buf.baseY + buf.cursorY)?.translateToString(true) ?? '',
      );
    };

    const colors = () => {
      const th = term.options.theme ?? {};
      return {
        ok: solidColor(th.green) ?? '#31d78c',
        fail: solidColor(th.red) ?? '#f75b6b',
        separator: solidColor(th.foreground) ?? '#888888',
      };
    };
    // Termwire's prompt: the scripts report what its chips show before each prompt.
    const promptCtx: PromptContext = { ...EMPTY_CONTEXT };
    let promptReported = false;
    /** Each block's chip row (a decoration). */
    const chipDecos = new Map<number, IDecoration>();
    /** The block whose prompt is being typed at: its chips show as chips. */
    const liveChips = new Set<number>();
    /** The chip rows `liveChips` says show as chips do, the others as text. */
    const markLive = (m: ReadonlyMap<number, ChipRow>): ReadonlyMap<number, ChipRow> => {
      let changed = false;
      const next = new Map(m);
      for (const [k, row] of m) {
        const live = liveChips.has(k);
        if (row.live !== live) {
          next.set(k, { ...row, live });
          changed = true;
        }
      }
      return changed ? next : m;
    };
    /** Chip rows the terminal has drawn (see `drawChips`). */
    const drawnChips = new Set<number>();
    /**
     * Only `id` shows chips now (`null`: none, a command runs). A row not drawn yet takes over
     * once it is: the chips do not leave the screen for a frame meanwhile.
     */
    const setLiveChips = (id: number | null) => {
      liveChips.clear();
      if (id !== null) liveChips.add(id);
      if (id !== null && !drawnChips.has(id)) return;
      setChipRows(markLive);
    };
    /** The chips of block `b`, on the empty line above its command line (`row`). */
    const drawChips = (b: Block, row: IMarker) => {
      const deco = term.registerDecoration({ marker: row, x: 0, width: term.cols, height: 1 });
      if (!deco) return;
      const old = chipDecos.get(b.id);
      chipDecos.set(b.id, deco);
      old?.dispose();
      // The row goes with its block (cleared, or trimmed from the scrollback).
      const gone = b.prompt.onDispose(() => deco.dispose());
      deco.onRender((el) => {
        if (el.dataset.vpChips) return;
        el.dataset.vpChips = '1';
        el.classList.add('vp-chip-row');
        const ctx = promptContextsRef.current.get(b.id);
        if (!ctx) return;
        drawnChips.add(b.id);
        // In the frame the terminal draws the row in, not one later (an empty row meanwhile).
        flushSync(() =>
          setChipRows((m) =>
            markLive(new Map(m).set(b.id, { host: el, ctx, live: liveChips.has(b.id) })),
          ),
        );
      });
      deco.onDispose(() => {
        gone.dispose();
        if (row !== b.prompt) row.dispose();
        // Replaced by a row placed again (see `onInput`).
        if (chipDecos.get(b.id) !== deco) return;
        chipDecos.delete(b.id);
        drawnChips.delete(b.id);
        promptContextsRef.current.delete(b.id);
        setChipRows((m) => {
          if (!m.has(b.id)) return m;
          const next = new Map(m);
          next.delete(b.id);
          return next;
        });
      });
    };
    /**
     * A command whose chips still show as chips: Enter was just pressed, and its prompt shows
     * as it was meanwhile (see `BlockView.starting`).
     */
    let heldChips: Block | null = null;
    /** The block whose input start (OSC 133;B) was last seen. */
    let inputOf: Block | null = null;
    /**
     * Where the line typed on starts (OSC 133;B) for `inputOf`: its chips go `CHIP_ROWS` lines
     * above it. Not where the cursor is when what they show is reported: PowerShell reports it
     * once its prompt is drawn (git takes a while), and a process in the background may have
     * written meanwhile (the children of a command stopped with Ctrl+C), the cursor below that.
     */
    let inputRow: IMarker | null = null;
    /** Draws the chips of `b`, the prompt being typed at, over its line typed on (`inputRow`). */
    const placeChips = (b: Block) => {
      if (!promptReported || b.prompt.isDisposed || !inputRow || inputRow.isDisposed) return;
      snapshotContext(b, promptCtx);
      // The prompt being typed at (its chips were not drawn at its mark: none reported yet).
      if (!liveChips.has(b.id)) setLiveChips(b.id);
      const row = inputRow.line - CHIP_ROWS;
      if (row < 0 || chipDecos.get(b.id)?.marker.line === row) return;
      const buf = term.buffer.active;
      drawChips(b, term.registerMarker(row - (buf.baseY + buf.cursorY)));
    };
    /**
     * Where input starts (OSC 133;B): the chips are `CHIP_ROWS` lines above it. Windows' ConPTY can
     * pass the prompt mark on before the empty line it draws, which would put them elsewhere;
     * and PowerShell reports its directory only after the prompt mark.
     */
    const onInput = () => {
      const all = blocksRef.current?.blocks() ?? [];
      const b = all[all.length - 1];
      if (!b || b.output) return;
      inputOf = b;
      inputRow?.dispose();
      inputRow = term.registerMarker(0);
      placeChips(b);
    };
    term.parser.registerOscHandler(633, (data) => {
      if (data === 'B' || data.startsWith('B;')) {
        onInput();
        return false;
      }
      if (!data.startsWith('P;')) return false;
      const eq = data.indexOf('=');
      if (eq < 0) return false;
      const key = data.slice(2, eq);
      const value = data.slice(eq + 1);
      let known = true;
      if (key === 'Cwd') {
        promptCtx.cwd = pathOfCwdProperty(value) ?? promptCtx.cwd;
      } else if (applyProperty(promptCtx, key, unescape633(value))) {
        if (key === 'User') promptReported = true;
      } else known = false;
      // Reported once input started (PowerShell works out its chips meanwhile, the prompt
      // already drawn): the chips of the prompt being typed at show it, where its input starts.
      const all = blocksRef.current?.blocks() ?? [];
      if (known && inputOf && inputOf === all[all.length - 1] && !inputOf.output) {
        placeChips(inputOf);
      }
      return false;
    });
    term.parser.registerOscHandler(133, (data) => {
      if (data === 'B' || data.startsWith('B;')) onInput();
      return false;
    });
    term.parser.registerOscHandler(7, (data) => {
      promptCtx.cwd = pathOfFileUrl(data) ?? promptCtx.cwd;
      return false;
    });
    const snapshotContext = (b: Block, base: PromptContext) => {
      const cwd = base.cwd ?? b.cwd;
      const ctx = { ...base, cwd, home: homeOf(base.user, cwd), at: Date.now() };
      promptContextsRef.current.set(b.id, ctx);
      // The chips of the prompt drawn on its own (see `surface`).
      measureLive();
      setChipRows((m) => {
        const row = m.get(b.id);
        return row ? new Map(m).set(b.id, { ...row, ctx }) : m;
      });
    };
    /**
     * The prompt was put again where the shell or ConPTY drew it (`input`: its line typed on):
     * its chips go with it, `CHIP_ROWS` above that line (as in `placeChips`).
     */
    const moveChips = (b: Block, input: number) => {
      const buf = term.buffer.active;
      if (b === inputOf && inputRow?.line !== input) {
        inputRow?.dispose();
        inputRow = term.registerMarker(input - (buf.baseY + buf.cursorY));
      }
      if (!promptReported) return;
      const row = input - CHIP_ROWS;
      if (row < 0 || chipDecos.get(b.id)?.marker.line === row) return;
      snapshotContext(b, promptCtx);
      drawChips(b, term.registerMarker(row - (buf.baseY + buf.cursorY)));
    };
    const blocks = attachBlocks(term, {
      // Block rendering draws its own cards: no decorations in the terminal meanwhile.
      enabled: () => settingsRef.current.commandBlocks && blockViewRef.current?.mode() !== 'blocks',
      nonce: () => nonceRef.current,
      colors,
      onPrompt: (b) => {
        if (!promptReported) return;
        snapshotContext(b, promptCtx);
        setLiveChips(b.id);
        drawChips(b, b.prompt);
      },
      // Drawn again after the screen was erased under it (Ctrl+L, Clear-Host).
      onPromptMoved: (b, input) => moveChips(b, input),
      onStarted: (b) => {
        updateTab(tab.id, { activity: 'running', running: b.command || undefined });
        if (blockViewRef.current?.starting() === b) heldChips = b;
        else setLiveChips(null);
        // As it was when the command ran (PowerShell reports its directory after the prompt).
        const ctx = promptContextsRef.current.get(b.id);
        if (ctx) snapshotContext(b, ctx);
        // The line of a background block that started before its block was known.
        if (jobTrackerRef.current.blockStarted(b)) setJobs(jobTrackerRef.current.running());
      },
      onFinished: (b) => {
        if (jobTrackerRef.current.blockFinished(b)) setJobs(jobTrackerRef.current.running());
        // What it said it listens on may end with it.
        usePorts
          .getState()
          .commandEnded(tab.id, sessionRef.current, b.id, portsCheckedRef.current());
        blockViewRef.current?.finished(b);
        blockFinishedRef.current(b);
      },
      onBadge: (b, rect) => {
        openBlockMenuRef.current({
          x: rect.left,
          y: rect.bottom + 2,
          block: b,
          output: () => blocks.outputOf(b),
          prompt: () => promptText(blockViewRef.current?.promptOf(b) ?? [], b.command),
          branch: contextViewRef.current?.gitHead ?? null,
          card: null,
          selection: selectionText(),
        });
      },
    });
    blocksRef.current = blocks;
    const snapshotOptions = (): SnapshotOptions => {
      const images = imagesRef.current;
      return {
        brightBold: settingsRef.current.brightBold,
        // Images go with their block into the card.
        ...(images && images.storageUsage > 0
          ? { imageAt: (x: number, y: number) => images.getImageAtBufferCell(x, y) }
          : {}),
      };
    };
    let liveFrame = 0;
    /**
     * The prompt to draw on its own now (see `surface`), `prev` the one drawn so far: at the
     * prompt in block rendering, from the moment the shell's editor was reported for it until
     * its command starts. Not while the prompt is held (`BlockView.held`).
     */
    const surfaceNow = (prev: SurfaceModel | null): SurfaceModel | null => {
      const editor = promptEditorRef.current;
      const view = blockViewRef.current;
      const buf = term.buffer.active;
      if (!editor || !view || layoutRef.current !== 'blocks' || buf.type !== 'normal') return null;
      if (view.held() || !term.cols) return null;
      const shown = editor.surface();
      if (!shown) return null;
      const starting = view.starting();
      // After Enter: until the command starts (or the prompt is no longer held as it was).
      if (shown.sent && editor.state() !== 'submitted' && !starting) return null;
      // Text on the terminal's cells from where the command started at this prompt: output
      // that came where it came (a screen another program paints, where the prompt is not
      // moved), or a line typed ahead into the shell. The terminal shows, as it is. Not output
      // of a process in the background the shell is to draw the prompt under: it goes above it.
      const anchor = editor.view()?.anchor ?? null;
      const start = editor.inputStart() ?? anchor;
      if (!shown.sent && start && !editor.backgroundFrom()) {
        const end = Math.max(start.line, anchor?.line ?? 0, buf.baseY + buf.cursorY);
        for (let y = start.line; y <= end; y++) {
          const text = buf.getLine(y)?.translateToString(true, y === start.line ? start.col : 0);
          if (text?.trim()) return null;
        }
      }
      const last = blocksRef.current?.blocks().at(-1);
      const b = starting ?? (last && !last.output ? last : null);
      const key = b?.id ?? -1;
      const done = (
        m: { rows: number; col: number } & (
          { kind: 'chips'; ctx: PromptContext } | { kind: 'lines'; lines: StyledLine[] }
        ),
      ): SurfaceModel => {
        const total = boxLastRow(shown.text, { line: m.rows, col: m.col }, term.cols) + 1;
        const what = m.kind === 'chips' ? m.ctx : m.lines;
        const sig = JSON.stringify([key, m.kind, m.rows, m.col, total, what]);
        if (prev?.sig === sig) return prev;
        return { ...m, key, total, sig };
      };
      // Termwire's prompt: its chips, then an empty row, and the command at the start of a row.
      const ctx =
        (b ? promptContextsRef.current.get(b.id) : undefined) ??
        (promptReported ? promptCtx : null);
      if (ctx) return done({ kind: 'chips', ctx: { ...ctx }, rows: CHIP_ROWS, col: 0 });
      // The shell's own prompt: its rows as the terminal shows them, up to where the command
      // starts. Not known yet (the prompt still being drawn, or not painted yet): as it was.
      if (!anchor && prev?.kind === 'lines') {
        return done({ kind: 'lines', lines: prev.lines, rows: prev.rows, col: prev.col });
      }
      // The first prompt: where the shell's cursor is meanwhile.
      const at =
        anchor ?? (shown.sent ? null : { line: buf.baseY + buf.cursorY, col: buf.cursorX });
      let lines: StyledLine[] | null = null;
      if (at) {
        const from =
          b && !b.prompt.isDisposed && b.prompt.line <= at.line && at.line - b.prompt.line < 50
            ? b.prompt.line
            : at.line;
        lines = view.promptRows(from, at);
      }
      const blank = !lines?.some((l) => l.runs.some((r) => r.text.trim()));
      // Not drawn yet (being painted, or cleared and not drawn again): as it was.
      if (blank && prev?.kind === 'lines' && prev.key === key) {
        return done({ kind: 'lines', lines: prev.lines, rows: prev.rows, col: prev.col });
      }
      if (!lines || lines.length === 0) lines = [{ runs: [] }];
      return done({ kind: 'lines', lines, rows: lines.length - 1, col: at?.col ?? 0 });
    };
    /** What block rendering shows of the terminal, from its state now. */
    const measureNow = () => {
      if (liveFrame) cancelAnimationFrame(liveFrame);
      liveFrame = 0;
      {
        const view = blockViewRef.current;
        if (!view) return;
        const nextSurface = surfaceNow(surfaceModel);
        if (nextSurface !== surfaceModel) {
          const was = surfaceModel;
          surfaceModel = nextSurface;
          setSurface(nextSurface);
          // The command goes from the terminal's cells to the surface, or back (once the
          // surface is there or gone, see `renderBoxesRef`).
          if ((was === null) !== (nextSurface === null)) box?.render();
        }
        const screen = term.element?.querySelector('.xterm-screen');
        const cell = screen && term.rows ? screen.clientHeight / term.rows : 0;
        const cellWidth =
          screen && term.cols ? screen.getBoundingClientRect().width / term.cols : 0;
        const { skip, rows } = view.window();
        // Not over the cursor (a program drawing at the top of the screen).
        const buf = term.buffer.active;
        const cursorRow = buf.baseY + buf.cursorY - buf.viewportY;
        const b = cursorRow >= 2 ? view.runningOutOfView() : null;
        setRunning((cur) =>
          b
            ? cur?.id === b.id
              ? cur
              : { id: b.id, prompt: view.promptOf(b), startedAt: b.startedAt }
            : null,
        );
        setHeldPrompt(view.held());
        const all = blocks.blocks();
        const last = all[all.length - 1];
        setAtPrompt(Boolean(last && !last.output && !last.prompt.isDisposed));
        const total = term.rows;
        setLive((cur) =>
          cur.rows === rows &&
          cur.skip === skip &&
          cur.cell === cell &&
          cur.total === total &&
          cur.cellWidth === cellWidth
            ? cur
            : { skip, rows, total, cell, cellWidth },
        );
      }
    };
    const measureLive = () => {
      if (!liveFrame) liveFrame = requestAnimationFrame(measureNow);
    };
    // The terminal draws its rows in an animation frame: the part of it shown, and its height,
    // change in that same frame. A frame later, a command's new line or a new prompt would show
    // for a moment where the rows shown before still are (a blank row, the prompt twice).
    /**
     * A command taller than the live part scrolls in it (see `LIVE_MAX_ROWS`): the line typed
     * on stays in view.
     */
    const revealCursor = () => {
      const part = liveRef.current;
      const screen = term.element?.querySelector('.xterm-screen');
      const view = blockViewRef.current;
      if (!part || !screen || !view || !term.rows) return;
      if (part.scrollHeight <= part.clientHeight + 1) return;
      const buf = term.buffer.active;
      const cell = screen.clientHeight / term.rows;
      // The input box's caret, which may be below the terminal's last row; on the prompt
      // drawn on its own, a row of that.
      const on = surfaceOn();
      const caret = on ? surfaceBox?.caret() : box?.caret();
      const row = on
        ? (caret?.row ?? 0)
        : (caret ? caret.row : buf.baseY + buf.cursorY) - buf.viewportY - view.window().skip;
      const top = LIVE_TOP_PADDING + row * cell;
      const bottom = top + cell + (LIVE_PADDING - LIVE_TOP_PADDING);
      if (top - LIVE_TOP_PADDING < part.scrollTop) part.scrollTop = top - LIVE_TOP_PADDING;
      else if (bottom > part.scrollTop + part.clientHeight) {
        part.scrollTop = bottom - part.clientHeight;
      }
    };
    term.onRender(() => {
      if (layoutRef.current === 'classic') return;
      flushSync(measureNow);
      revealCursor();
    });
    const blockView = attachBlockView(term, {
      // cmd reports no command lines: its output could not be told from its prompts.
      enabled: () =>
        settingsRef.current.blockRendering &&
        settingsRef.current.shellIntegration &&
        dialectRef.current() !== 'cmd',
      tracker: blocks,
      options: snapshotOptions,
      onCards: (captured) => {
        const limit = settingsRef.current.scrollback;
        // The command line as it was coloured while typed.
        const dialect = dialectRef.current();
        const branch = contextViewRef.current?.gitHead ?? null;
        const withContext = (c: Card): Card => {
          const context = c.blockId === null ? undefined : promptContextsRef.current.get(c.blockId);
          return context ? { ...c, context } : c;
        };
        const added = captured.map(withContext).map((c) =>
          c.kind === 'command' && settingsRef.current.syntaxHighlight
            ? {
                ...c,
                branch,
                prompt: colourCommand(c.prompt, c.command, dialect, {
                  shapes: (name) => commandShapes(dialect, () => undefined)?.[name],
                }),
              }
            : { ...c, branch },
        );
        let next = [...cardsRef.current];
        // A card captured again (background output that grew) replaces the one it was.
        for (const c of added) {
          const at = next.findIndex((x) => x.key === c.key);
          if (at >= 0) next[at] = c;
          else next.push(c);
        }
        // The cards keep as many lines as the terminal's scrollback would.
        let lines = next.reduce((n, c) => n + c.output.length + c.prompt.length, 0);
        while (next.length > 1 && lines > limit) {
          const [first, ...rest] = next;
          lines -= (first?.output.length ?? 0) + (first?.prompt.length ?? 0);
          next = rest;
        }
        cardsRef.current = next;
        // In place before the terminal draws the prompt under them (see `onRender` above).
        flushSync(() => setCards(next));
      },
      onClear: () => {
        cardsRef.current = [];
        setCards([]);
        setFolded(new Set());
        selectedCardRef.current = null;
        setSelectedCard(null);
        setBookmarks(new Set());
        setFilters(new Map());
      },
      onMode: (m) => {
        viewModeRef.current = m;
        setViewMode(m);
        measureLive();
      },
      onChange: () => {
        // The prompt no longer shows as it was after Enter: a command still running shows its
        // chips as text (a finished one became a card, the next prompt has chips of its own).
        if (heldChips && blockViewRef.current?.starting() !== heldChips) {
          const b = heldChips;
          heldChips = null;
          if (liveChips.has(b.id)) setLiveChips(null);
        }
        box?.render();
        measureLive();
        followBottomRef.current();
      },
      inputEnd: () => box?.lastRow() ?? ac.lastRow(),
      boxEnd: () => box?.lastRow() ?? null,
      inputBox: () => box?.cells() ?? [],
      // A local terminal on Windows (see `conPty`).
      repaints: () => term.options.windowsPty?.backend === 'conpty',
      onPromptMoved: (b, input) => moveChips(b, input),
    });
    blockViewRef.current = blockView;
    /** Shows the selection of the command edited in the app (set below, with the keys). */
    let showEditorSelection: () => void = () => undefined;
    const promptEditor = attachPromptEditor(term, {
      send: sendRaw,
      nonce: () => nonceRef.current,
      history: () => {
        // The commands of the cards, then those of blocks not cards yet.
        const carded = new Set<number>();
        const list: string[] = [];
        for (const c of cardsRef.current) {
          if (c.kind !== 'command' || !c.command) continue;
          list.push(c.command);
          if (c.blockId !== null) carded.add(c.blockId);
        }
        for (const b of blocks.blocks()) {
          if (b.command && b.output && !carded.has(b.id)) list.push(b.command);
        }
        return list;
      },
      allowed: () => settingsRef.current.blockRendering && settingsRef.current.shellIntegration,
      // The screen is painted by the PTY (ConPTY) or by Mosh: the app writes nothing into it.
      repaints: () => term.options.windowsPty?.backend === 'conpty' || tab.protocol === 'mosh',
      onPromptMoved: (line, input, background, from) => {
        blocks.movePrompt(line, input);
        const b = blocks.blocks().at(-1);
        if (b && !b.output) moveChips(b, input);
        if (background) blockView.background(from ? { from, input } : undefined);
      },
      onBackground: () => blockView.holdForBackground(),
      onRedraw: (from) => blockView.noteBackground(from),
      onComplete: () => ac.open(),
      onSubmit: () => {
        // An empty line typed ahead is a block of its own as well.
        blockViewRef.current?.entered();
        aiArmedRef.current = false;
        jumpToPromptRef.current();
      },
      onChange: () => {
        showEditorSelection();
        box?.render();
        surfaceBox?.render();
        // The terminal's caret hides while the input box shows (see `hideCaretWhen` below).
        const shown = box?.shown() ?? false;
        if (shown !== boxShown) {
          boxShown = shown;
          const buf = term.buffer.active;
          const row = buf.baseY + buf.cursorY - buf.viewportY;
          if (row >= 0 && row < term.rows) term.refresh(row, row);
        }
        ac.changed();
        // The live part as tall as the command, the line typed on in view (as after a write).
        cancelAnimationFrame(editorFrame);
        editorFrame = requestAnimationFrame(() => {
          editorFrame = 0;
          if (layoutRef.current === 'classic') return;
          flushSync(measureNow);
          revealCursor();
        });
      },
    });
    let boxShown = false;
    /** Measures the live part after the command changed (see `onChange` above). */
    let editorFrame = 0;
    promptEditorRef.current = promptEditor;
    // Block rendering hides the caret where it does not belong (see `BlockView.caretHidden`).
    const showCaret = hideCaretWhen(
      term,
      () => boxShown || (layoutRef.current === 'blocks' && blockView.caretHidden()),
    );
    term.onResize(measureLive);
    let reloadingKnown = false;
    const highlighter = attachInputHighlight(term, {
      enabled: () => settingsRef.current.syntaxHighlight,
      ac,
      known: (name) => {
        const shell = dialectRef.current();
        // Loaded before the shell was recognised (cmd and PowerShell are, at their prompt).
        if (knownRef.current && knownShellRef.current !== shell && !reloadingKnown) {
          reloadingKnown = true;
          void loadKnownRef.current().finally(() => (reloadingKnown = false));
        }
        return knownRef.current?.has(name, shell) ?? null;
      },
      dialect: () => dialectRef.current(),
      shapes: (name) => commandShapes(dialectRef.current(), () => highlighter.refresh())?.[name],
      aiPrompt: () =>
        aiRef.current.enabled && (settingsRef.current.aiHashPrompt || aiArmedRef.current),
      boxed: () => box?.shown() ?? false,
      onBoxStyles: () => box?.render(),
    });
    highlightRef.current = highlighter;
    box = attachInputBox(term, {
      content: () => promptEditor.view(),
      styles: (line, cursor) => highlighter.styles(line, cursor),
      caretHidden: () => layoutRef.current === 'blocks' && blockView.caretHidden(),
      // The prompt is drawn on its own: the command with it (`surfaceBox`).
      suspended: surfaceOn,
    });
    surfaceBox = attachInputBox(term, {
      content: () => {
        const m = surfaceModel;
        const shown = m && surfaceOn() ? promptEditor.surface() : null;
        if (!m || !shown) return null;
        const sel = shown.selection;
        return {
          text: shown.text,
          cursor: shown.cursor,
          anchor: { line: m.rows, col: m.col },
          selection:
            sel && sel.anchor !== sel.focus
              ? { start: Math.min(sel.anchor, sel.focus), end: Math.max(sel.anchor, sel.focus) }
              : null,
        };
      },
      styles: (line, cursor) => highlighter.styles(line, cursor),
      target: () =>
        surfaceOn() && surfaceRef.current ? { el: surfaceRef.current, origin: 0 } : null,
    });
    renderBoxesRef.current = () => {
      box?.render();
      surfaceBox?.render();
    };
    // The answer to the shell integration bootstrap, and freezing colours of a line that runs.
    term.parser.registerOscHandler(633, (data) => {
      const reported = 'P;TermwireCommands=';
      if (data.startsWith(reported)) {
        reportedRef.current = unescape633(data.slice(reported.length))
          .split(',')
          .filter((n) => n.length > 0);
        for (const n of reportedRef.current) knownRef.current?.add(n);
        return false;
      }
      // `tw open …` of the shell integration (nonce-checked).
      const open = 'P;TermwireOpen=';
      if (data.startsWith(open)) {
        handleOpenReport(tab.id, data.slice(open.length), nonceRef.current);
        return true;
      }
      const ready = 'P;TermwireReady=';
      if (data.startsWith(ready)) {
        readyRef.current?.(data.slice(ready.length));
        readyRef.current = null;
        return true;
      }
      return false;
    });
    term.parser.registerOscHandler(133, (data) => {
      // Keep the colours of a line that runs, or that was abandoned for a new prompt.
      if (data.startsWith('C') || data.startsWith('A')) highlighter.freeze();
      return false;
    });
    // Directory changes (OSC 7 / 633 P) refresh the context bar once the handlers above ran.
    let contextTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleContext = () => {
      if (contextTimer) clearTimeout(contextTimer);
      contextTimer = setTimeout(() => contextRef.current(), 120);
    };
    term.parser.registerOscHandler(7, () => {
      scheduleContext();
      return false;
    });
    term.parser.registerOscHandler(633, (data) => {
      if (data.startsWith('P;Cwd=')) scheduleContext();
      return false;
    });
    // After every other handler of the prompt marks, so it runs first: they see the prompt on
    // the line it starts on.
    attachFreshLine(term, {
      // Where the PTY (ConPTY) or Mosh paints the screen, the scripts do it.
      enabled: () => term.options.windowsPty?.backend !== 'conpty' && tab.protocol !== 'mosh',
      ownPrompt: () => promptReported,
    });
    /** Pixels the sticky command header covers at the top of the terminal (`h-7`). */
    const STICKY_HEIGHT = 28;
    /** Whether the cursor is on one of the rows the sticky header would cover. */
    const cursorUnderSticky = () => {
      const buf = term.buffer.active;
      const row = buf.baseY + buf.cursorY - buf.viewportY;
      const screen = term.element?.querySelector('.xterm-screen');
      const cell = screen && term.rows ? screen.clientHeight / term.rows : 0;
      const covered = cell > 0 ? Math.ceil(STICKY_HEIGHT / cell) : 2;
      return row >= 0 && row < covered;
    };
    const updateSticky = () => {
      const found =
        settingsRef.current.commandBlocks && layoutRef.current === 'classic' && !cursorUnderSticky()
          ? blocks.stickyAt()
          : null;
      // At the bottom, a finished command needs no header (its end and the prompt are on
      // screen, and a header there reads as if it were still running): it shows while
      // scrolling back through it, or while it runs.
      const buf = term.buffer.active;
      const b = found && found.finishedAt !== null && buf.viewportY >= buf.baseY ? null : found;
      const status =
        b && b.finishedAt !== null
          ? badgeText(b.exit, b.startedAt !== null ? b.finishedAt - b.startedAt : null)
          : null;
      const failed = b?.exit !== null && b?.exit !== undefined && b.exit !== 0;
      setSticky((cur) =>
        b
          ? cur?.id === b.id && cur.status === status
            ? cur
            : { id: b.id, command: b.command, status, failed }
          : cur
            ? null
            : cur,
      );
    };
    // Re-checked after every write, not only while scrolled back: clearing the screen
    // (`clear`, `cls`, Ctrl+L) puts the prompt on the top row without scrolling, and the header
    // must not cover the line being typed.
    let stickyFrame = 0;
    const scheduleSticky = () => {
      if (stickyFrame) return;
      stickyFrame = requestAnimationFrame(() => {
        stickyFrame = 0;
        updateSticky();
      });
    };
    term.onScroll(updateSticky);
    term.onWriteParsed(scheduleSticky);
    term.onCursorMove(scheduleSticky);
    term.onResize(scheduleSticky);
    // The command edited at the prompt is drawn again where the terminal put its prompt.
    term.onResize(() => promptEditor.refresh());

    onTyped(term, (data) => {
      // The terminal's answer to what the program asked (where the cursor is): for this
      // session only, at once (keys sent meanwhile wait for it), and not typing. While
      // integration loads, it waits with the keys (see `typed`).
      if (!bootRef.current && answers.answer()) {
        writeNow(data);
        return;
      }
      lastTypedRef.current = Date.now();
      // Typing keeps where block rendering is scrolled to: the prompt stays in view at the
      // bottom.
      if (selectedCardRef.current !== null) {
        selectedCardRef.current = null;
        setSelectedCard(null);
      }
      // After a key that waits for the output before it (see `keyOrder.ts`).
      keyOrder.inOrder(() => typed(data));
    });
    /** Keys typed (or pasted), in the order they were typed. */
    const typed = (data: string) => {
      // Integration is being loaded: keys wait until its prompt shows.
      if (bootRef.current) {
        bootRef.current.queue.push(data);
        return;
      }
      setDidYouMean(null);
      // Typing at the prompt answers it: the offer goes away.
      setPasswordOffer(false);
      // Typing or pasting edits the line again: an answer under it no longer applies.
      setInlineAi(null);
      if (data === '\r') aiArmedRef.current = false;
      // Enter runs the line: the view goes back down to the prompt.
      if (data.includes('\r')) jumpToPromptRef.current();
      ac.noteInput(data);
      // Enter: the line as coloured now is the command that runs.
      if (data === '\r') highlighter.freeze();
      else highlighter.noteTyping();
      sendNow(data);
    };
    term.onBinary((data) => {
      const id = sessionRef.current;
      if (id) sendInput(id, data);
      else pendingInputRef.current?.push(data);
    });
    term.onResize(({ cols, rows }) => {
      const id = sessionRef.current;
      if (id) void commands.sessionResize(id, cols, rows).catch(() => undefined);
      // The core resizes the hidden terminals of its background blocks with it.
      for (const job of jobTrackerRef.current.running()) job.screen.resize(cols, rows);
    });
    let lastBell = 0;
    term.onBell(() => {
      const now = Date.now();
      if (editBell.fromLineEditor(now)) return;
      if (now - lastBell < 300) return;
      lastBell = now;
      const mode = settingsRef.current.bell;
      if (mode === 'none') return;
      if (mode === 'sound') playBell();
      else setBellFlash(now);
      const current = useApp.getState().tabs.find((x) => x.id === tab.id);
      const { activeTab, tabs } = useApp.getState();
      const ws = tabs.find((x) => x.id === activeTab);
      const visible =
        activeTab === tab.id || (ws?.kind === 'workspace' && ws.panes.includes(tab.id));
      if (current?.kind === 'terminal' && current.activity !== 'running' && !visible) {
        updateTab(tab.id, { activity: 'bell' });
      }
    });
    // Triggers and detected ports: complete lines of output are matched once, after they are
    // written. A marker remembers where the next unchecked line starts (rows shift when the
    // scrollback is full).
    let scanFrom: IMarker | null = null;
    const fired = new Map<number, number>();
    // Only terminals whose ports can be reached (not Telnet or serial) look for them.
    const portsReachable = portsReach(tab) !== null;
    const scanTriggers = () => {
      const triggers = triggersRef.current;
      const ports = portsReachable && settingsRef.current.detectPorts;
      const buf = term.buffer.active;
      // Lines drawn again on attaching were checked when they were new (or while no tab showed
      // them): the next check starts below them.
      if ((triggers.length === 0 && !ports) || buf.type !== 'normal' || replayingRef.current) {
        scanFrom?.dispose();
        scanFrom = null;
        return;
      }
      const cursorRow = buf.baseY + buf.cursorY;
      let y = scanFrom && !scanFrom.isDisposed ? scanFrom.line : cursorRow;
      // The cursor's row may still be written to: only rows before it are done.
      while (y < cursorRow) {
        let end = y + 1;
        while (end < cursorRow && buf.getLine(end)?.isWrapped) end++;
        if (end === cursorRow && buf.getLine(end)?.isWrapped) break;
        if (!blocksRef.current?.isPromptRow(y)) {
          let text = '';
          for (let r = y; r < end; r++) text += buf.getLine(r)?.translateToString(true) ?? '';
          for (const hit of matchLine(triggers, text, Date.now(), fired)) {
            triggerHitRef.current(hit);
          }
          if (ports) {
            const found = findPorts(text);
            if (found.length > 0) {
              // The command whose output it is: its ports go when it ends (see ports/store).
              const b = blocksRef.current?.at(y);
              const command = b?.output && b.command ? b : null;
              const checked = portsCheckedRef.current();
              // A command that already ended said it: kept only while the machine confirms.
              if (!command?.end || checked) {
                usePorts
                  .getState()
                  .found(tab.id, sessionRef.current, found, settingsRef.current.notifyPorts, {
                    command: command?.id ?? null,
                    ended: Boolean(command?.end),
                  });
              }
            }
          }
        }
        y = end;
      }
      scanFrom?.dispose();
      scanFrom = term.registerMarker(y - cursorRow);
    };
    term.onWriteParsed(scanTriggers);
    // A password prompt on the cursor's line: offer the host's saved password.
    let passwordFrame = 0;
    const checkPassword = () => {
      passwordFrame = 0;
      const buf = term.buffer.active;
      const row = buf.baseY + buf.cursorY;
      const show =
        settingsRef.current.passwordAutofill &&
        hasPasswordRef.current === true &&
        buf.type === 'normal' &&
        passwordDismissedRef.current !== row &&
        isPasswordPrompt(buf.getLine(row)?.translateToString(true, 0, buf.cursorX) ?? '');
      setPasswordOffer((cur) => (cur === show ? cur : show));
    };
    term.onWriteParsed(() => {
      if (!passwordFrame) passwordFrame = requestAnimationFrame(checkPassword);
    });
    // The tab's title follows it with the "Shell title" setting (see `useTabTitles`).
    term.onTitleChange((title) => updateTab(tab.id, { shellTitle: title || undefined }));
    /**
     * The command at the prompt with where it starts on screen (absolute cell index), for
     * text-field style selections. `null` when there is no prompt line to edit.
     */
    const promptLine = () => {
      if (term.buffer.active.type !== 'normal') return null;
      // The command edited in the app: laid out as the input box shows it (see `inputBox.ts`).
      const edited = promptEditorRef.current?.line();
      const view = edited ? promptEditorRef.current?.view() : null;
      if (edited && view) {
        const first = { row: view.anchor.line, col: view.anchor.col };
        return {
          input: {
            line: edited.text,
            cursor: edited.cursor,
            starts: layOut(edited.text, first, term.cols),
          },
          cols: term.cols,
        };
      }
      const layout = ac.layout();
      if (!layout) return null;
      return { input: layout, cols: term.cols };
    };
    type PromptLine = NonNullable<ReturnType<typeof promptLine>>;
    /** A selection made with the keyboard: its fixed and moving ends, as offsets into the line. */
    let keySel: { anchor: number; focus: number } | null = null;
    let selecting = false;
    /** The terminal shows the selection of the command edited in the app. */
    let editorSelShown = false;
    term.onSelectionChange(() => {
      if (selecting) return;
      keySel = null;
      // Selected with the mouse: the command's own selection goes.
      editorSelShown = false;
      promptEditorRef.current?.deselect();
    });
    /** The command is edited in the app, or is about to be (what was typed ahead is taken). */
    const appEdits = () => {
      const state = promptEditorRef.current?.state();
      return state === 'editing' || state === 'taking';
    };
    /** Shows the part of the command between offsets `a` and `b` as selected. */
    const showSelection = (p: PromptLine, a: number, b: number) => {
      const from = Math.min(a, b);
      const to = Math.max(a, b);
      selecting = true;
      if (from === to) {
        term.clearSelection();
      } else {
        const cell = cellAt(p.input, from, p.cols);
        term.select(cell % p.cols, Math.floor(cell / p.cols), cellAt(p.input, to, p.cols) - cell);
      }
      selecting = false;
    };
    showEditorSelection = () => {
      const sel = promptEditorRef.current?.selection();
      const p = sel ? promptLine() : null;
      if (sel && p) {
        showSelection(p, sel.anchor, sel.focus);
        editorSelShown = true;
      } else if (editorSelShown) {
        editorSelShown = false;
        selecting = true;
        term.clearSelection();
        selecting = false;
      }
    };
    /** The selected part of the command, if the selection (keyboard or mouse) lies inside it. */
    const selectionInLine = (p: PromptLine): LineSelection | null => {
      const edited = promptEditorRef.current?.selection();
      if (edited) {
        return {
          start: Math.min(edited.anchor, edited.focus),
          end: Math.max(edited.anchor, edited.focus),
        };
      }
      if (!term.hasSelection()) return null;
      if (keySel) {
        const start = Math.min(keySel.anchor, keySel.focus);
        const end = Math.max(keySel.anchor, keySel.focus);
        return start === end ? null : { start, end };
      }
      const pos = term.getSelectionPosition();
      const text = selectionText();
      if (!pos || !text) return null;
      const { line } = p.input;
      // xterm has reported these positions both 0- and 1-based: accept the one that matches.
      for (const base of [0, 1]) {
        const start = offsetAt(p.input, pos.start.y - base, pos.start.x - base, p.cols);
        if (start === null) continue;
        if (line.startsWith(text, start)) return { start, end: start + text.length };
      }
      return null;
    };
    /** Selects the command being typed, or everything when there is none. */
    const selectInput = () => {
      if (appEdits()) {
        send(selectKey('all'));
        return;
      }
      const p = promptLine();
      // A command of empty lines is one too (Delete takes them away).
      if (!p?.input.line) {
        term.selectAll();
        return;
      }
      showSelection(p, 0, p.input.line.length);
      keySel = { anchor: 0, focus: p.input.line.length };
    };
    /**
     * The command at the prompt edits like a text field: always on macOS, elsewhere with
     * Settings → Terminal → Text-editor shortcuts.
     */
    const editing = () => useKeymap.getState().apple || settingsRef.current.editorShortcuts;
    /**
     * Shift+Enter at a prompt: a new line into the command, if the shell's integration reported
     * how it takes one. `false` where it is Enter.
     */
    const shiftEnter = (): boolean => {
      const nl = newlineKey({
        fullScreen: term.buffer.active.type === 'alternate',
        atPrompt: ac.phase() === 'input',
        newline: ac.newline(),
      });
      if (!nl) return false;
      // Over a selected part of the command, the new line replaces it.
      const p = promptLine();
      const sel = p ? selectionInLine(p) : null;
      if (p && sel) deleteSelection(p, sel);
      term.input(nl);
      return true;
    };
    /** Deletes the selected part of the command (as Backspace presses). */
    const deleteSelection = (p: PromptLine, sel: LineSelection) => {
      // The command edited in the app deletes its own selection with Backspace.
      const keys = promptEditorRef.current?.selection()
        ? '\x7f'
        : deleteSelectionKeys(p.input, sel);
      keySel = null;
      ac.noteInput(keys, { toEnd: sel.end >= p.input.line.length });
      send(keys);
      // After the keys: clearing it drops the line editor's selection too.
      term.clearSelection();
    };
    /** Whether Option is Meta for a key, decided when it went down (a key that waits keeps it). */
    const optionMeta = new WeakMap<KeyboardEvent, boolean>();
    term.attachCustomKeyEventHandler((e) => {
      // Option on a Mac: Meta, or the character the keyboard layout puts on it (`|` on Option+7
      // in German), for each key by Settings → Terminal → Option key. xterm.js reads it from
      // its option while it handles this key and the input that follows.
      if (keyboard.mac && e.type === 'keydown' && e.altKey && !MODIFIER_KEYS.has(e.key)) {
        let meta = optionMeta.get(e);
        if (meta === undefined) {
          meta = optionIsMeta(e, settingsRef.current.optionKey, heldOptionKeys());
          optionMeta.set(e, meta);
        }
        if (term.options.macOptionIsMeta !== meta) term.options.macOptionIsMeta = meta;
      }
      // An input method composing (Japanese, Chinese, Korean, a dead key): the keys are its own
      // (↑ picks a candidate, Enter commits, Esc cancels), never a shortcut, list or panel's.
      // xterm.js asks this handler before its composition helper sees the key.
      if (isComposingKey(e)) return true;
      // Hint mode or copy mode: every key is theirs.
      const modal = modalKeysRef.current;
      if (modal) {
        if (e.type === 'keydown') modal(e);
        e.preventDefault();
        return false;
      }
      // A panel under the prompt (AI answer, "did you mean") takes its keys first, while it
      // shows: scrolled away from the prompt, the keys are the terminal's (Esc goes back down).
      if (e.type === 'keydown' && !inlineHiddenRef.current && inlineKeysRef.current?.(e)) {
        e.preventDefault();
        return false;
      }
      // Output that may change what this key means has come and is not parsed yet (the prompt
      // after a command: Ctrl+R searches the history there and goes to the command before; a
      // full-screen program starting or ending): the key is decided once it is, and keys typed
      // meanwhile wait for it (see `keyOrder.ts`).
      if (
        replayKey &&
        !replayed.has(e) &&
        (keyOrder.pending() || keyOrder.waiting()) &&
        decidedOnKeydown(e, { ...keyboard, optionIsMeta: term.options.macOptionIsMeta ?? false })
      ) {
        e.preventDefault();
        keyOrder.afterOutput(() => {
          replayed.add(e);
          replayKey(e);
        });
        return false;
      }
      // The leader key pressed twice (see `sequences.ts`): the key itself, as if no shortcut
      // used it (Ctrl+A to the shell, or to tmux in it).
      if (isPassedThrough(e)) return true;
      if (ac.handleKey(e)) return false;
      if (e.type !== 'keydown') return true;
      // ↑ at an empty prompt opens the command history (Settings → Terminal);
      // with a command typed, or in a command of several lines, ↑ stays the shell's.
      if (
        settingsRef.current.historyOnArrowUp &&
        ac.phase() === 'input' &&
        historyOnArrowUp(e, ac.input()?.line) &&
        openHistoryRef.current(true)
      ) {
        e.preventDefault();
        return false;
      }
      // Block rendering: Shift+PageUp/PageDown scroll through the cards.
      const sc = scrollRef.current;
      if (
        sc &&
        layoutRef.current === 'blocks' &&
        e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        (e.key === 'PageUp' || e.key === 'PageDown') &&
        (blockViewRef.current?.firstLiveRow() ?? 0) >= term.buffer.active.baseY
      ) {
        e.preventDefault();
        const page = sc.clientHeight * 0.9;
        userScrollRef.current = Date.now();
        const from = sc.scrollTop;
        sc.scrollTop += e.key === 'PageUp' ? -page : page;
        scrollPendingRef.current = sc.scrollTop !== from;
        return false;
      }
      // Escape, scrolled back through the blocks: back to the prompt (the shell does not get it).
      if (
        sc &&
        layoutRef.current === 'blocks' &&
        e.key === 'Escape' &&
        !e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        fromPrompt(sc, pinTopRef.current) > 2
      ) {
        e.preventDefault();
        // At once (a smooth scroll counts as scrolled away while it runs, so what grows
        // meanwhile would not be followed).
        jumpToPromptRef.current();
        return false;
      }
      // Esc at an empty prompt, where the shell has no use for it: the window may use it (the
      // quick terminal hides). Programs, a typed command and the lists above took theirs first.
      if (
        e.key === 'Escape' &&
        !e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        atEmptyPrompt(ac.phase(), ac.input()?.line, term.buffer.active.type === 'alternate') &&
        idleEscape()
      ) {
        e.preventDefault();
        return false;
      }
      // `# what you want` + Enter asks the local AI instead of running a comment.
      if (
        e.key === 'Enter' &&
        !e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        aiRef.current.enabled &&
        (settingsRef.current.aiHashPrompt || aiArmedRef.current)
      ) {
        // Only at a prompt the shell marked (shell integration): a heredoc or a Python REPL
        // line can start with `#` too.
        const line = ac.phase() === 'input' ? (ac.input()?.line.trim() ?? '') : '';
        if (/^#\s*\S/.test(line)) {
          e.preventDefault();
          // The question stays on the prompt line; the answer appears right under it.
          ac.close();
          const selection = aiSelectionRef.current;
          aiSelectionRef.current = '';
          aiArmedRef.current = false;
          setInlineAi({
            id: ++inlineAiId.current,
            request: { mode: 'ask', prompt: line.replace(/^#\s*/, '') },
            selection,
          });
          return false;
        }
      }
      const { keymap, apple, recording } = useKeymap.getState();
      if (recording) return true;
      // A full-screen program (vim, tmux, less…) keeps its control keys: Ctrl+F pages there.
      const fullScreen = term.buffer.active.type === 'alternate';
      const action =
        fullScreen && programKeeps(e, { apple, fullScreen, posix: true })
          ? null
          : actionFor(e, keymap, apple, 'terminal');
      if (action && runActionRef.current(action as TerminalAction, e)) {
        e.preventDefault();
        return false;
      }
      // Find in files (the project explorer's search) works from a terminal too.
      if (!action && actionFor(e, keymap, apple, 'editor') === 'findInFiles') {
        useExplorer.getState().findInFiles();
        e.preventDefault();
        return false;
      }
      // Shift+Enter at a prompt puts a new line into the command, as in a text editor (only
      // where the shell's integration reported how it takes one).
      if (editing() && isShiftEnter(e) && shiftEnter()) {
        e.preventDefault();
        return false;
      }
      // Only a selection with text in it counts: a click that moved a little selects a few
      // blank cells, and Ctrl+C would then copy nothing instead of interrupting.
      const selected = term.hasSelection() && /\S/.test(selectionText());
      switch (clipboardKey(e, apple, selected, fullScreen)) {
        case 'copy':
          // Never also sent to the shell; without a selection the next Ctrl+C interrupts.
          e.preventDefault();
          void writeText(selectionText());
          term.clearSelection();
          return false;
        case 'paste': {
          // Not typed as ^V: the browser's paste event follows, and safePaste pastes it (with
          // bracketed paste when the program asked for it). Over a selected part of the
          // command, that part goes first.
          const p = editing() ? promptLine() : null;
          const sel = p ? selectionInLine(p) : null;
          if (p && sel) deleteSelection(p, sel);
          // A key that waited for output (see above) had its default prevented, so no paste
          // event follows it: it pastes from the clipboard itself, as the Paste shortcut does.
          if (replayed.has(e)) {
            void readText()
              .then((text) => {
                if (text) pasteRef.current(text);
              })
              .catch(() => undefined);
          }
          return false;
        }
        default:
          break;
      }
      // The command at the prompt edits like a text field: Shift with the arrows, Home and End
      // selects in it (see selectionKey); typing replaces the selection, Backspace and Delete
      // remove it, Ctrl+X (⌘X) cuts it and Escape drops it.
      const step = editing() ? selectionKey(e, apple) : null;
      if (step && appEdits()) {
        // Selected by the line editor, in order with the keys before it (even those it has
        // not seen yet), and shown once it has (`showEditorSelection`).
        send(selectKey(step.by, step.dir));
        e.preventDefault();
        return false;
      }
      const p = editing() ? promptLine() : null;
      if (p) {
        const { line, cursor } = p.input;
        const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
        if (step) {
          const anchor = keySel?.anchor ?? cursor;
          const from = keySel?.focus ?? cursor;
          const focus =
            step.by === 'line'
              ? step.dir < 0
                ? 0
                : line.length
              : step.by === 'word'
                ? step.dir < 0
                  ? prevWordStart(line, from)
                  : nextWordStart(line, from)
                : stepGrapheme(line, from, step.dir);
          showSelection(p, anchor, focus);
          keySel = { anchor, focus };
          e.preventDefault();
          return false;
        }
        const sel = selectionInLine(p);
        if (sel) {
          const printable = plain && e.key.length === 1;
          const cut =
            (apple ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) &&
            !e.shiftKey &&
            !e.altKey &&
            (e.key === 'x' || e.code === 'KeyX');
          if (printable || cut || (plain && (e.key === 'Backspace' || e.key === 'Delete'))) {
            if (cut) void writeText(line.slice(sel.start, sel.end));
            deleteSelection(p, sel);
            if (printable) return true;
            e.preventDefault();
            return false;
          }
          if (plain && e.key === 'Escape') {
            keySel = null;
            term.clearSelection();
            e.preventDefault();
            return false;
          }
        }
      }
      // ⌘A at the prompt selects the command, not the whole screen (xterm's own ⌘A), so
      // Delete takes it away; with no command typed it still selects everything.
      if (
        apple &&
        isMacSelectAll(e) &&
        term.buffer.active.type === 'normal' &&
        ac.phase() === 'input'
      ) {
        e.preventDefault();
        selectInput();
        return false;
      }
      if (!apple && settingsRef.current.editorShortcuts) {
        const k = editorKey(e, {
          fullScreen: term.buffer.active.type === 'alternate',
          input: ac.phase() === 'input' ? ac.input() : null,
          posix: !isWindowsDialect(dialectRef.current()),
        });
        if (k) {
          e.preventDefault();
          if ('selectAll' in k) {
            selectInput();
          } else if (k.send) {
            ac.noteInput(k.send);
            send(k.send);
          }
          return false;
        }
      }
      const seq = apple ? macEditingKeys(e) : null;
      if (seq) {
        e.preventDefault();
        ac.noteInput(seq);
        send(seq);
        return false;
      }
      return true;
    });

    // A click on the command at the prompt moves the shell's cursor there, as in a text editor
    // (with arrow keys, see `clickKeys`). Not a drag (that selects), a double click or a click
    // with a modifier, and only where the text-editor keys apply and no program asked for the
    // mouse.
    let clickFrom: { x: number; y: number } | null = null;
    const onClickDown = (e: MouseEvent) => {
      const plain = !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey;
      clickFrom = e.button === 0 && e.detail <= 1 && plain ? { x: e.clientX, y: e.clientY } : null;
    };
    const onClickUp = (e: MouseEvent) => {
      const from = clickFrom;
      clickFrom = null;
      if (!from || e.button !== 0) return;
      if (Math.abs(e.clientX - from.x) > 3 || Math.abs(e.clientY - from.y) > 3) return;
      if (!editing() || term.modes.mouseTrackingMode !== 'none') return;
      const screen = term.element?.querySelector('.xterm-screen');
      if (!screen || !term.cols || !term.rows) return;
      const r = screen.getBoundingClientRect();
      const row = Math.floor(((e.clientY - r.top) / r.height) * term.rows);
      if (row < 0 || row >= term.rows) return;
      const col = Math.max(
        0,
        Math.min(term.cols, Math.round(((e.clientX - r.left) / r.width) * term.cols)),
      );
      // A selection made since (a drag xterm took as one) is left alone.
      if (term.hasSelection()) return;
      const p = promptLine();
      const keys = p ? clickKeys(p.input, term.buffer.active.viewportY + row, col, p.cols) : null;
      if (keys) term.input(keys);
    };
    el.addEventListener('mousedown', onClickDown, true);
    window.addEventListener('mouseup', onClickUp, true);

    /**
     * The offset in the command of a pointer on the prompt drawn on its own (see `surface`):
     * `null` above the command or before it on its first row, unless `clamp` (a drag: its
     * start then).
     */
    const surfaceOffset = (e: MouseEvent, clamp: boolean): number | null => {
      const m = surfaceModel;
      const host = surfaceRef.current;
      const shown = promptEditor.surface();
      const screen = term.element?.querySelector<HTMLElement>('.xterm-screen');
      if (!m || !host || !shown || !screen || !term.cols || !term.rows) return null;
      const cw = screen.clientWidth / term.cols;
      const ch = screen.clientHeight / term.rows;
      if (!cw || !ch) return null;
      const r = host.getBoundingClientRect();
      const row = Math.floor((e.clientY - r.top) / ch);
      const col = Math.max(0, Math.min(term.cols, Math.round((e.clientX - r.left) / cw)));
      const input = {
        line: shown.text,
        cursor: shown.cursor ?? shown.text.length,
        starts: layOut(shown.text, { row: m.rows, col: m.col }, term.cols),
      };
      return offsetAt(input, row, col, term.cols) ?? (clamp ? 0 : null);
    };
    /** Ends the drag selecting in the prompt drawn on its own, while one goes on. */
    let endSelectDrag: (() => void) | null = null;
    /**
     * A press on the prompt drawn on its own: the keyboard stays with the terminal; on the
     * command, a click puts the caret there, a drag selects, a double click a word and a triple
     * click all of it, as in a text field (Shift extends the selection).
     */
    surfacePointerRef.current = (e: MouseEvent) => {
      if (e.button !== 0) return;
      // Not a selection of the page's text.
      e.preventDefault();
      term.focus();
      if (promptEditor.state() !== 'editing') return;
      const at = surfaceOffset(e, false);
      if (at === null) return;
      const { text, cursor } = promptEditor.line() ?? { text: '', cursor: 0 };
      if (e.detail >= 3) {
        promptEditor.selectRange(0, text.length);
        return;
      }
      if (e.detail === 2) {
        const word = (c: string | undefined) => c !== undefined && /\S/u.test(c);
        let a = at;
        let b = at;
        // On a space: the word before it, if any.
        if (!word(text[a]) && word(text[a - 1])) a -= 1;
        if (!word(text[a])) return;
        while (a > 0 && word(text[a - 1])) a--;
        b = Math.max(b, a);
        while (b < text.length && word(text[b])) b++;
        promptEditor.selectRange(a, b);
        return;
      }
      const from = e.shiftKey ? (promptEditor.selection()?.anchor ?? cursor) : at;
      promptEditor.selectRange(from, at);
      const move = (ev: MouseEvent) => {
        const to = surfaceOffset(ev, true);
        if (to !== null) promptEditor.selectRange(from, to);
      };
      const up = () => {
        window.removeEventListener('mousemove', move, true);
        window.removeEventListener('mouseup', up, true);
        if (endSelectDrag === up) endSelectDrag = null;
      };
      endSelectDrag?.();
      endSelectDrag = up;
      window.addEventListener('mousemove', move, true);
      window.addEventListener('mouseup', up, true);
    };

    termRef.current = term;
    fitRef.current = fit;
    searchRef.current = search;
    terminalRegistry.set(tab.id, {
      term,
      write: typeKeys,
      pastesWhole,
      focus: () => term.focus(),
      sessionId: () => sessionRef.current,
      cwd: () => ac.cwd(),
      action: (a) => {
        runActionRef.current(a);
      },
      cardsText: () => cardsRef.current.map(cardText).join('\n'),
      // Where the command is on the terminal's cells (the prompt drawn on its own shows it on
      // the same rows when the live part is the prompt).
      inputBox: () => (box?.shown() ? { cells: box.cells(), caret: box.cellCaret() } : null),
      handled: () => promptEditorRef.current?.handled() ?? Promise.resolve(),
      keepsKey: (e) =>
        programKeeps(e, {
          apple: useKeymap.getState().apple,
          fullScreen: term.buffer.active.type === 'alternate',
          posix: !isWindowsDialect(dialectRef.current()),
        }),
    });
    // Fitting reflows the whole buffer, reallocates and redraws the renderer's canvas and
    // resizes the PTY (the shell or program redraws): far too much for every frame. A single
    // change (a split, a panel opening) fits at once; while a divider or the explorer's edge
    // is dragged, the terminal fits when the drag ends, and while the size keeps changing
    // otherwise (the window resized) once it has been still for SETTLE_MS. Meanwhile it is
    // clipped, or shows its background at the edge.
    const SETTLE_MS = 100;
    let lastChange = -Infinity;
    let fitFrame = 0;
    let fitTimer: ReturnType<typeof setTimeout> | undefined;
    let fitAfterDrag = false;
    const fitNow = () => {
      fitFrame = 0;
      if (el.offsetParent !== null) fit.fit();
    };
    const fitLater = () => {
      cancelAnimationFrame(fitFrame);
      fitFrame = requestAnimationFrame(fitNow);
    };
    const ro = new ResizeObserver(() => {
      const now = performance.now();
      const settled = now - lastChange > SETTLE_MS;
      lastChange = now;
      clearTimeout(fitTimer);
      cancelAnimationFrame(fitFrame);
      fitFrame = 0;
      if (isLayoutDragging()) fitAfterDrag = true;
      else if (settled) fitNow();
      else fitTimer = setTimeout(fitLater, SETTLE_MS);
    });
    const offDragEnd = onLayoutDragEnd(() => {
      if (!fitAfterDrag) return;
      fitAfterDrag = false;
      fitLater();
    });
    ro.observe(el);
    const firstFit = requestAnimationFrame(() => fit.fit());
    return () => {
      ro.disconnect();
      offDragEnd();
      cancelAnimationFrame(firstFit);
      cancelAnimationFrame(fitFrame);
      clearTimeout(fitTimer);
      // Nothing scheduled runs on the terminal once it is gone.
      clearTimeout(sweep);
      if (contextTimer) clearTimeout(contextTimer);
      cancelAnimationFrame(passwordFrame);
      cancelAnimationFrame(editorFrame);
      endSelectDrag?.();
      el.removeEventListener('paste', onPaste, true);
      el.removeEventListener('mousedown', onClickDown, true);
      window.removeEventListener('mouseup', onClickUp, true);
      cancelAnimationFrame(stickyFrame);
      cancelAnimationFrame(liveFrame);
      box?.dispose();
      box = null;
      surfaceBox?.dispose();
      surfaceBox = null;
      renderBoxesRef.current = () => undefined;
      surfacePointerRef.current = () => undefined;
      highlighter.dispose();
      promptEditor.dispose();
      promptEditorRef.current = null;
      // Keys still waiting go with the terminal.
      keyOrder.dispose();
      keyOrderRef.current = null;
      answers.dispose();
      showCaret();
      blockView.dispose();
      blockViewRef.current = null;
      blocks.dispose();
      blocksRef.current = null;
      highlightRef.current = null;
      ac.dispose();
      acRef.current = null;
      terminalRegistry.delete(tab.id);
      forgetTerminalCwd(tab.id);
      usePorts.getState().forget(tab.id);
      // The terminal is out of the page and its session is closing: disposing the instance
      // (and its WebGL context with it) waits until the window has painted the tab gone.
      // Its element leaves the container now (StrictMode mounts the effect again in it).
      gpu.release();
      gpuRef.current = null;
      termRef.current = null;
      term.element?.remove();
      disposeSoon(() => term.dispose());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- created once per tab
  }, [tab.id]);

  /**
   * Writes to this terminal's session only (never broadcast): to the command edited at the
   * prompt, if one is.
   */
  const writeSession = useCallback(
    (data: string) => {
      if (!promptEditorRef.current?.input(data)) toSession(data);
    },
    [toSession],
  );

  /**
   * Replaces the line at the prompt with `text`, and runs it when `run` is set. Only `run`
   * sends Enter: control characters in `text` are dropped, and a multi-line command is only
   * kept as such when it runs (inserted, its lines are joined).
   */
  /** Replaces the prompt line with `raw` (and runs it). The AI line stays with `keepAi`. */
  /** A command waiting to be typed at the prompt (cmd: after the Escape that cleared it). */
  const typingRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * The command the history popup (opened with ↑) last put on the prompt, `null` while the
   * prompt is as it was.
   */
  const historyShownRef = useRef<string | null>(null);

  /**
   * Replaces the command at the prompt with `raw` (`run`: and runs it), and nothing else: what
   * is open stays open and the focus stays where it is (see `putLine`).
   */
  const replaceLine = useCallback(
    (raw: string, run: boolean) => {
      // A line still waiting to be typed (cmd) is replaced by this one: only its clearing went out.
      if (typingRef.current !== null) {
        clearTimeout(typingRef.current);
        typingRef.current = null;
      }
      const lines = raw.replace(/\r\n?/g, '\n').trim();
      const text = run ? lines : stripControls(lines.replace(/\s*\n\s*/g, ' '));
      // The command edited at the prompt is replaced in the app.
      const edited = run ? text.split('\n').map(stripControls).join('\n') : text;
      if (promptEditorRef.current?.put(edited, run)) {
        if (run) jumpToPromptRef.current();
        return;
      }
      const dialect = dialectRef.current();
      writeSession(clearLineKeys(dialect));
      const type = () => {
        if (text.includes('\n')) {
          // As one paste, which keeps a multi-line command together where the shell uses
          // bracketed paste (see `pasteKeys`); to this terminal only, Enter right after it.
          writeSession(`${pasteKeys(sanitizePaste(text))}\r`);
          jumpToPromptRef.current();
        } else {
          const line = stripControls(text);
          writeSession(run ? `${line}\r` : line);
          if (run) jumpToPromptRef.current();
        }
      };
      // cmd clears with a lone Escape: text right after it would read as Alt+key.
      if (dialect === 'cmd') {
        typingRef.current = setTimeout(() => {
          typingRef.current = null;
          type();
        }, 60);
      } else type();
    },
    [writeSession],
  );

  /**
   * Puts `raw` on the prompt (`run`: and runs it), closing what is open over the prompt (the
   * history, the composer, "did you mean" and, unless `keepAi`, the AI panel) and giving the
   * terminal the focus.
   */
  const putLine = useCallback(
    (raw: string, run: boolean, keepAi = false) => {
      setOverlay(null);
      setDidYouMean(null);
      if (!keepAi) setInlineAi(null);
      termRef.current?.focus();
      replaceLine(raw, run);
    },
    [replaceLine],
  );

  /**
   * Loads shell integration into the running bash, zsh, fish, PowerShell or cmd (see
   * `term_integration_bootstrap`).
   */
  const installIntegration = useCallback(
    async (quiet: boolean) => {
      if (blocksRef.current?.active()) {
        if (!quiet) toast.success(t('terminal.integration.already'));
        return;
      }
      // The loader is typed at the prompt; anywhere else it would go to a running program.
      const term = termRef.current;
      const input = acRef.current?.input();
      /** Integration is being loaded (by this call or another). */
      const loading = () => bootRef.current !== null;
      if (term?.buffer.active.type !== 'normal' || !input || loading()) {
        if (!quiet) toast.error(t('terminal.integration.notAtPrompt'));
        return;
      }
      // Never typed into a command being written: it would run with the loader.
      if (input.line.trim()) {
        if (!quiet) toast.error(t('terminal.integration.lineNotEmpty'));
        return;
      }
      const sid = sessionRef.current;
      if (!sid) return;
      /** This loading, once it starts (see `bootRef`). */
      let boot: IntegrationBoot | null = null;
      /**
       * Whether this loading still goes on: not ended, and its session is still the terminal's
       * (a reconnect gives up a loading in flight, see `cancelBoot`).
       */
      const current = () =>
        boot !== null && bootRef.current === boot && sessionRef.current === boot.sessionId;
      /** Shows what was held back and gives the user's keys to the shell again. */
      const release = () => {
        if (!boot || !current()) return;
        for (const timer of boot.timers) clearTimeout(timer);
        const r = boot.mute.release();
        if (r.show) term.write(r.show);
        bootRef.current = null;
        if (boot.queue.length > 0) writeSession(boot.queue.join(''));
      };
      try {
        const b = await commands.termIntegrationBootstrap(sid);
        // The session ended, or another loading started, meanwhile.
        if (sessionRef.current !== sid || loading()) return;
        const buf = term.buffer.active;
        const kind = loaderFor(buf.getLine(buf.baseY + buf.cursorY)?.translateToString(true) ?? '');
        // From here on the loader and the shell's replies are not shown, and keys wait: the
        // integration's first prompt takes the place of this one.
        const started: IntegrationBoot = {
          mute: new BootstrapMute(kind !== 'cmd'),
          queue: [],
          sessionId: sid,
          timers: new Set(),
        };
        boot = started;
        bootRef.current = started;
        if (kind === 'cmd') {
          // cmd has no script: the loader adds the marks to its prompt, which names the shell.
          writeSession(b.cmd);
          const named = await new Promise<boolean>((resolve) => {
            const since = Date.now();
            const poll = setInterval(() => {
              const ok = acRef.current?.shell() === 'cmd';
              if (ok || !current() || Date.now() - since > 4000) {
                clearInterval(poll);
                resolve(ok);
              }
            }, 100);
          });
          if (!current()) return;
          release();
          if (quiet) return;
          if (named) toast.success(t('terminal.integration.enabled', { shell: 'cmd' }));
          else toast.error(t('terminal.integration.noAnswer'));
          return;
        }
        const shell = await new Promise<string | null>((resolve) => {
          readyRef.current = resolve;
          started.timers.add(
            setTimeout(() => {
              if (readyRef.current === resolve) {
                readyRef.current = null;
                resolve(null);
              }
            }, 6000),
          );
          writeSession(loaderLine(b, kind));
        });
        // Given up as its session ended: nothing more goes to the shell there is now.
        if (!current()) return;
        if (shell === null) {
          // If the shell reads the loader late, it would wait (with echo off) for a lone `.`:
          // send it now so typing never disappears.
          writeSession('.\n');
          release();
          if (!quiet) toast.error(t('terminal.integration.noAnswer'));
          return;
        }
        // The core sends the script: it carries the session's key for `tw` and may start with
        // its program resume token, neither of which passes through here.
        const sent = await commands.termIntegrationSend(sid, shell).catch(() => {
          if (current()) writeSession('.\n');
          return false;
        });
        if (!current()) return;
        if (!sent) {
          release();
          if (!quiet) toast.error(t('terminal.integration.unsupported'));
          return;
        }
        // The integration's prompt ends the hiding; if it never comes, show what there is.
        started.timers.add(setTimeout(release, 5000));
        if (!quiet) toast.success(t('terminal.integration.enabled', { shell }));
      } catch (e) {
        release();
        if (!quiet) toast.error(errorMessage(e));
      }
    },
    [t, writeSession],
  );

  /**
   * Fetches the commands of the shell on the machine, for highlighting unknown ones: what is
   * on its `PATH`, the shell's builtins and what the user ran there before (the core leaves out
   * commands typed into other shells, as local terminals share their history).
   */
  const loadKnownCommands = useCallback(async () => {
    for (let attempt = 0; attempt < 8; attempt++) {
      const id = sessionRef.current;
      const shell = dialectRef.current();
      const res = await commands
        .termCommands({
          hostId: tab.hostId ?? null,
          sessionId: id,
          paths: pathSource(tab),
          shell,
        })
        .catch(() => null);
      if (res?.complete) {
        const set = new KnownCommands(res.names);
        for (const n of reportedRef.current) set.add(n);
        for (const b of blocksRef.current?.blocks() ?? []) {
          const first = b.command.trim().split(/\s+/)[0];
          if (first && b.exit === 0) set.add(first);
        }
        knownRef.current = set;
        knownShellRef.current = shell;
        return;
      }
      if (pathSource(tab) === 'none') return;
      await new Promise((r) => setTimeout(r, 1500 + attempt * 1000));
    }
  }, [tab]);
  useEffect(() => {
    loadKnownRef.current = loadKnownCommands;
  }, [loadKnownCommands]);
  // A script put in a folder on `PATH` (or made executable there) is known at once.
  useEffect(() => {
    let gone = false;
    let unlisten: (() => void) | null = null;
    void onCommandsChanged(() => {
      if (knownRef.current) void loadKnownRef.current();
    })
      .then((u) => {
        if (gone) u();
        else unlisten = u;
      })
      .catch(() => undefined);
    return () => {
      gone = true;
      unlisten?.();
    };
  }, []);

  const refreshContext = async (last?: TermContextView['last']) => {
    const cwd = acRef.current?.cwd() ?? null;
    if (cwd) setTerminalCwd(tab.id, cwd);
    if (!cwd || !settingsRef.current.contextBar) {
      setContext(null);
      return;
    }
    const res = await commands
      .termContext({
        hostId: tab.hostId ?? null,
        sessionId: sessionRef.current,
        paths: pathSource(tab),
        cwd,
      })
      .catch(() => null);
    setContext((cur) => ({
      cwd,
      gitHead: res?.gitHead ?? null,
      last: last === undefined ? (cur?.last ?? null) : last,
    }));
  };

  /** Whether this terminal is on screen (its tab, or the workspace it is a pane of). */
  const isVisible = () => {
    const { activeTab, tabs } = useApp.getState();
    if (activeTab === tab.id) return true;
    const ws = tabs.find((x) => x.id === activeTab);
    return ws?.kind === 'workspace' && ws.panes.includes(tab.id);
  };

  const onBlockFinished = (b: Block) => {
    const away = !document.hasFocus() || !isVisible();
    const failedRun = b.exit !== null && b.exit !== 0;
    updateTab(tab.id, {
      activity: away ? (failedRun ? 'failed' : 'done') : undefined,
      running: undefined,
    });
    void refreshContext({
      exit: b.exit,
      ms: b.startedAt !== null && b.finishedAt !== null ? b.finishedAt - b.startedAt : null,
    });
    const first = b.command.trim().split(/\s+/)[0];
    if (first && b.exit === 0) knownRef.current?.add(first);
    const known = knownRef.current;
    if (first && known?.has(first, dialectRef.current()) === false) {
      const output = blocksRef.current?.outputOf(b) ?? '';
      const fixed = isNotFound(b.exit, output) ? closestCommand(first, known.names()) : null;
      setDidYouMean(fixed ? fixCommandLine(b.command.trim(), fixed) : null);
    } else setDidYouMean(null);
    const secs = settingsRef.current.notifyAfterSeconds;
    const ms = b.startedAt !== null && b.finishedAt !== null ? b.finishedAt - b.startedAt : 0;

    if (secs > 0 && ms >= secs * 1000 && away) {
      const failed = b.exit !== null && b.exit !== 0;
      const title = failed
        ? t('terminal.block.failedIn', { title: tab.title, code: b.exit ?? 1 })
        : t('terminal.block.finishedIn', { title: tab.title });
      const description = `${b.command} · ${formatDuration(ms)}`;
      const show = {
        label: t('terminal.block.show'),
        onClick: () => useApp.getState().activate(tab.id),
      };
      if (failed) toast.error(title, { description, action: show });
      else toast.success(title, { description, action: show });
    }
  };

  const currentLine = () => acRef.current?.input()?.line ?? '';
  const selection = () =>
    aiRef.current.useSelection ? (termRef.current?.getSelection() ?? '') : '';

  /**
   * The finished commands of the session, oldest first: the cards of block rendering, then
   * the blocks still in the terminal.
   */
  const finishedCommands = (): { info: BlockInfo; output: () => string }[] => {
    const tracker = blocksRef.current;
    const fromCards = cardsRef.current.flatMap((c) =>
      c.kind === 'command' && c.blockId !== null
        ? [{ info: cardInfo(c, c.blockId), output: () => c.outputText }]
        : [],
    );
    const seen = new Set(fromCards.map((e) => e.info.id));
    const fromTerminal = (tracker?.blocks() ?? [])
      .filter((b) => b.finishedAt !== null && !seen.has(b.id))
      .map((b) => ({ info: b, output: () => tracker?.outputOf(b) ?? '' }));
    return [...fromCards, ...fromTerminal].sort((a, b) => a.info.id - b.info.id);
  };
  /**
   * Hints for what is on screen: the terminal's rows, and in block rendering the cards' lines
   * in view and only the terminal rows in view under them.
   */
  const screenHints = (term: Terminal, geometry: CellGeometry): Hint[] => {
    const lines = screenLines(term.buffer.active, term.rows);
    const sc = scrollRef.current;
    const root = rootRef.current;
    if (layoutRef.current !== 'blocks' || !sc || !root) return hintsFor(lines, term.rows);
    const viewport = sc.getBoundingClientRect();
    const origin = root.getBoundingClientRect();
    const onScreen = (row: number) => {
      const y = origin.top + geometry.top + row * geometry.ch;
      return y >= viewport.top - 1 && y + geometry.ch <= viewport.bottom + 1;
    };
    // Rows above the live part are cards (hidden in the terminal).
    const skip = blockViewRef.current?.window().skip ?? 0;
    const terminal = hintsFor(lines, term.rows).filter((h) => h.row >= skip && onScreen(h.row));
    return labelHints([
      ...cardHints(sc, viewport, origin),
      ...terminal.map((h) => ({
        m: { start: 0, end: h.text.length, kind: h.kind, text: h.text },
        row: h.row,
        col: h.col,
      })),
    ]);
  };

  /** Pixels of block rendering the prompt covers while it sticks to the edge of the view. */
  const promptCover = () => {
    const live = liveRef.current;
    return live?.classList.contains('vp-live-sticky') ? live.offsetHeight : 0;
  };

  /**
   * Selects a card (`null`: none, back to the prompt) and, from the keyboard (`reveal`), shows
   * it. A click selects the card where it is: the view does not move under the mouse.
   */
  const selectCard = (key: number | null, reveal = true) => {
    selectedCardRef.current = key;
    setSelectedCard(key);
    const sc = scrollRef.current;
    if (key === null) {
      stuckRef.current = true;
      followBottomRef.current();
      termRef.current?.focus();
      return;
    }
    stuckRef.current = false;
    listRef.current?.focus({ preventScroll: true });
    const el = sc?.querySelector<HTMLElement>(
      `[data-testid="block-card"][data-key="${String(key)}"]`,
    );
    if (!sc || !el || !reveal) return;
    // Into view, not under the prompt: a block taller than the view shows from its start.
    const cover = promptCover();
    const above = pinTopRef.current ? cover : 0;
    const view = sc.clientHeight - cover;
    const top = el.offsetTop;
    const bottom = top + el.offsetHeight;
    if (el.offsetHeight > view || top < sc.scrollTop + above) sc.scrollTop = top - above;
    else if (bottom > sc.scrollTop + above + view) sc.scrollTop = bottom - above - view;
  };

  /**
   * Selects the card above / below the selected one on screen (`onScreen`: -1 / 1), from the
   * prompt the one next to it; past the newest one, back to the prompt.
   */
  const stepCard = (onScreen: -1 | 1): boolean => {
    const list = cardsRef.current;
    if (list.length === 0) return false;
    // In time: -1 is the one before (above it, or under it with the input pinned to the top).
    const dir = pinTopRef.current ? (-onScreen as -1 | 1) : onScreen;
    const cur = list.findIndex((c) => c.key === selectedCardRef.current);
    if (cur < 0) {
      selectCard(dir < 0 ? (list[list.length - 1]?.key ?? null) : null);
      return true;
    }
    const next = cur + dir;
    selectCard(next >= list.length ? null : (list[Math.max(0, next)]?.key ?? null));
    return true;
  };

  /** Copies a card: its command line and output (a text card: its text). */
  /**
   * The output of the session this tab was restored from: its blocks above the new session,
   * under a line telling when it was (see `savedLog.ts`). A closed terminal brought back has
   * it in memory (see `closedOutput.ts`), one reopened on start in the vault.
   */
  const restoredLogRef = useRef<string | null>(null);
  useEffect(() => {
    const from = tab.log;
    if (!from || loadingSettings || !settings.restoreOutput || restoredLogRef.current !== null)
      return;
    if (hostedAttach === 'pending') return;
    restoredLogRef.current = from;
    // The terminal kept running in the session host, which shows its screen and scrollback
    // again: the saved blocks would repeat them (they go once this tab's own are saved).
    if (hostedAttach === 'attached') return;
    const closed = takeClosedOutput(from);
    void (closed ? Promise.resolve(closed) : commands.getSettings(logDoc(from)))
      .then((v) => {
        const restored = restoredCards(v);
        if (!restored || restored.length === 0) return;
        const at = savedAt(v);
        const marker: Card = {
          key: -2_000_000,
          blockId: null,
          kind: 'text',
          command: '',
          cwd: null,
          exit: null,
          startedAt: null,
          finishedAt: null,
          prompt: [],
          output: [
            {
              runs: [
                {
                  text: t('terminal.restoredLog', {
                    when: at ? new Date(at).toLocaleString() : '',
                  }),
                  style: { dim: true, italic: true },
                },
              ],
            },
          ],
          outputText: '',
        };
        const next = [...restored, marker, ...cardsRef.current];
        cardsRef.current = next;
        setCards(next);
      })
      .catch(() => undefined);
  }, [tab.log, loadingSettings, settings.restoreOutput, hostedAttach, t]);

  // The blocks are kept for the next start (see `savedLog.ts`), shortly after they change; a
  // closed tab's go with it.
  useEffect(() => {
    if (loadingSettings) return;
    const doc = logDoc(tab.id);
    if (!settings.restoreTabs || !settings.restoreOutput) {
      void commands.deleteSettings(doc).catch(() => undefined);
      return;
    }
    const save = () => {
      void commands
        .saveSettings(doc, logOf(cardsRef.current, Date.now()), true)
        .then(() => {
          // Saved under this tab's id now: the restored session's document is not needed.
          const from = restoredLogRef.current;
          if (from && from !== tab.id) {
            restoredLogRef.current = tab.id;
            void commands.deleteSettings(logDoc(from)).catch(() => undefined);
          }
        })
        .catch(() => undefined);
    };
    const timer = setTimeout(save, 1500);
    return () => clearTimeout(timer);
  }, [cards, tab.id, loadingSettings, settings.restoreTabs, settings.restoreOutput]);
  useEffect(
    () => () => {
      // Closed, not taken away by locking the vault or opening another (it reopens from the
      // saved tabs then); its output was only saved while the option is on.
      if (useApp.getState().tabs.some((x) => x.id === tab.id) || clearedTab(tab.id)) return;
      const { restoreTabs, restoreOutput } = settingsRef.current;
      // Kept for "Reopen closed" while it remembers this terminal.
      if (restoreOutput) keepClosedOutput(tab.id, logOf(cardsRef.current, Date.now()));
      if (restoreTabs && restoreOutput) {
        void commands.deleteSettings(logDoc(tab.id)).catch(() => undefined);
      }
    },
    [tab.id],
  );

  /**
   * Stops a background block (see `jobs.ts`): at any time, whatever runs in the terminal. Its
   * row stays until the core says it ended.
   */
  const stopJob = useCallback((job: Job, how: Stop) => {
    const id = sessionRef.current;
    if (!id) return;
    const tracker = jobTrackerRef.current;
    if (!tracker.stopping(job.id, how)) return;
    setJobs(tracker.running());
    void commands.jobStop(id, job.id, how).catch(() => undefined);
  }, []);

  /**
   * A background block ended: its row goes. What it wrote is a background block above the
   * prompt, headed with its command and its exit status, if the setting says so (and the
   * terminal shows blocks), once all of it was taken in.
   */
  const endJob = useCallback((id: string, code: number | null) => {
    const tracker = jobTrackerRef.current;
    const job = tracker.ended(id);
    if (!job) return;
    setJobs(tracker.running());
    const keep = settingsRef.current.endedJobOutput && blockViewRef.current?.mode() !== 'classic';
    void job.screen.settled().then(() => {
      if (keep) {
        jobCardKeyRef.current -= 1;
        const list = cardsRef.current;
        const next = withEndedJob(
          list,
          jobCardKeyRef.current,
          job,
          job.screen.lines(),
          code,
          Date.now(),
        );
        if (next !== list) {
          cardsRef.current = next;
          setCards(next);
        }
      }
      job.screen.dispose();
    });
  }, []);

  // Each terminal's tab and pane header show how many run in it; a closed one has none.
  useEffect(() => {
    useRunningJobs.getState().set(tab.id, jobs.length);
  }, [tab.id, jobs.length]);
  useEffect(() => {
    const tracker = jobTrackerRef.current;
    return () => {
      for (const job of tracker.endAll()) job.screen.dispose();
      useRunningJobs.getState().set(tab.id, 0);
    };
  }, [tab.id]);
  useEffect(() => {
    for (const job of jobs) job.screen.setScrollback(settings.scrollback);
  }, [jobs, settings.scrollback]);

  const copyCard = (card: Card) => {
    const text =
      card.kind === 'command' ? blockText(card.command, card.outputText) : card.outputText;
    void writeText(text).then(() => toast.success(t('terminal.block.copied')));
  };

  /**
   * The stuck header has no background of its own: it shows the card's, so it looks the same
   * stuck as not (a background painted over it would differ from what the card sits on, which
   * the theme or the app's backdrop can make anything). Instead, what of the card scrolls up
   * under the header is clipped away (`on`: false takes the clip off again).
   */
  const clipUnderHead = (card: HTMLElement, on: boolean) => {
    const head = card.querySelector<HTMLElement>(':scope > .vp-card-head');
    const edge = on && head ? head.getBoundingClientRect().bottom : null;
    for (const child of card.children) {
      if (child === head || !(child instanceof HTMLElement)) continue;
      const under = edge === null ? 0 : Math.ceil(edge - child.getBoundingClientRect().top);
      const clip = under > 0 ? `inset(${String(under)}px 0 0 0)` : '';
      if (child.style.clipPath !== clip) child.style.clipPath = clip;
    }
  };

  /** Marks the card whose header is stuck to the top while scrolling through it. */
  const markStuck = () => {
    const sc = scrollRef.current;
    if (!sc) return;
    // Under the input pinned to the top, the headers stick under it.
    const top = sc.scrollTop + (pinTopRef.current ? promptCover() : 0);
    const els = sc.querySelectorAll<HTMLElement>('[data-testid="block-card"]');
    let found: HTMLElement | null = null;
    let lo = 0;
    let hi = els.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const el = els[mid];
      if (el && el.offsetTop < top) {
        found = el;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    if (found && found.offsetTop + found.offsetHeight <= top) found = null;
    const prev = stuckCardRef.current;
    if (prev !== found) {
      if (prev) {
        prev.removeAttribute('data-stuck');
        clipUnderHead(prev, false);
      }
      found?.setAttribute('data-stuck', '');
      stuckCardRef.current = found;
    }
    if (found) clipUnderHead(found, true);
  };

  /** Closes the history popup, leaving the prompt as it is. */
  const closeHistory = () => {
    // At once: the next key (↑ again) goes to the terminal.
    setOverlay(null);
    historyShownRef.current = null;
    termRef.current?.focus();
  };

  /** See `openHistoryRef`. */
  const openHistory = (browse: boolean): boolean => {
    const term = termRef.current;
    if (!term) return false;
    // Full-screen programs and running commands keep their own ↑ and Ctrl+R.
    if (term.buffer.active.type !== 'normal' || acRef.current?.phase() === 'running') return false;
    acRef.current?.close();
    historyShownRef.current = null;
    const line = currentLine();
    setOverlay({
      kind: 'history',
      query: browse ? '' : line.trim(),
      session: finishedCommands().map(({ info }) => ({
        command: info.command,
        exit: info.exit,
        cwd: info.cwd,
        at: info.finishedAt,
      })),
      cwd: acRef.current?.cwd() ?? null,
      placement: placeHistory(term, rootRef.current, acRef.current?.inputMark() ?? null),
      original: browse ? line : null,
    });
    return true;
  };

  const runAction = (action: TerminalAction): boolean => {
    const term = termRef.current;
    if (!term) return false;
    const atPrompt = term.buffer.active.type === 'normal' && acRef.current?.phase() !== 'running';
    /**
     * Clears the screen and the scrollback. A local Windows terminal runs through ConPTY,
     * which keeps its own copy of the screen and places the cursor absolutely: clearing only
     * here (which moves the prompt line to the top) would make the cursor jump back down to
     * where ConPTY has it. There the shell is asked to clear instead, or, while a program
     * runs, the screen is erased without moving the cursor.
     */
    const clearScreen = (t: typeof term) => {
      if (tab.protocol !== 'local' || !windowsRef.current) {
        t.clear();
        return;
      }
      const ac = acRef.current;
      if (t.buffer.active.type === 'normal' && ac?.phase() === 'input') {
        if (dialectRef.current() === 'cmd') {
          // cmd has no key for it: clear the line, run cls, then type the line again.
          writeSession(`${clearLineKeys('cmd')}cls\r${ac.input()?.line ?? ''}`);
        } else {
          // PSReadLine, readline, zsh and fish clear the screen on Ctrl+L and keep the line.
          writeSession('\x0c');
        }
        t.write('\x1b[3J');
        return;
      }
      t.write('\x1b[2J\x1b[3J');
    };
    switch (action) {
      case 'search':
        setSearchOpen(true);
        return true;
      case 'bookmarkBlock': {
        // The selected block (block rendering); without one, at a prompt, Ctrl/⌘+B shows or
        // hides the project explorer, as in the editor. While a command runs the key is its
        // (tmux's prefix, for one).
        const key = selectedCardRef.current;
        if (key === null) {
          if (!atPrompt) return false;
          // The keyboard stays in the terminal (F6 or "Focus project explorer" moves it there).
          useExplorer.getState().toggle();
          return true;
        }
        setBookmarks((cur) => {
          const next = new Set(cur);
          if (!next.delete(key)) next.add(key);
          return next;
        });
        return true;
      }
      case 'clear':
        acRef.current?.close();
        blockViewRef.current?.clearCards();
        clearScreen(term);
        return true;
      case 'zoomIn':
        setZoom((z) => z + 1);
        return true;
      case 'zoomOut':
        setZoom((z) => z - 1);
        return true;
      case 'zoomReset':
        setZoom(0);
        return true;
      case 'paste':
        void readText()
          .then((text) => {
            if (text) pasteRef.current(text);
          })
          .catch(() => undefined);
        return true;
      case 'suggest':
        if (!atPrompt) return false;
        acRef.current?.open();
        return true;
      case 'historySearch':
        return openHistory(false);
      case 'aiCommand': {
        if (!atPrompt) return false;
        acRef.current?.close();
        if (!aiRef.current.enabled) {
          // Says inline how to turn it on.
          setInlineAi({
            id: ++inlineAiId.current,
            request: { mode: 'ask', prompt: '' },
            selection: '',
          });
          return true;
        }
        // Ask right at the prompt: `# ` goes in front of the line, Enter asks.
        aiSelectionRef.current = selection();
        aiArmedRef.current = true;
        const line = currentLine();
        if (/^\s*#/.test(line)) return true;
        if (line.trim()) putLine(`# ${line.trim()}`, false);
        else writeSession('# ');
        return true;
      }
      case 'fileExplorer':
        useExplorer.getState().toggle();
        return true;
      case 'composer':
        if (!atPrompt) return false;
        acRef.current?.close();
        setOverlay({ kind: 'composer', initial: currentLine() });
        return true;
      case 'prevBlock':
      case 'nextBlock': {
        if (layoutRef.current === 'blocks') return stepCard(action === 'prevBlock' ? -1 : 1);
        const tracker = blocksRef.current;
        const b = tracker?.step(action === 'prevBlock' ? -1 : 1);
        if (!tracker || !b) {
          if (action === 'nextBlock' && tracker?.active()) term.scrollToBottom();
          return tracker?.active() ?? false;
        }
        tracker.reveal(b);
        return true;
      }
      case 'copyLastOutput': {
        const last = finishedCommands().at(-1);
        if (!last) {
          toast(t('terminal.block.noBlocks'));
          return true;
        }
        void writeText(last.output()).then(() => toast.success(t('terminal.block.copied')));
        return true;
      }
      case 'installIntegration':
        void installIntegration(false);
        return true;
      case 'hints': {
        const geometry = cellGeometry(term, rootRef.current);
        const hints = geometry ? screenHints(term, geometry) : [];
        if (!geometry || hints.length === 0) {
          toast(t('terminal.hints.none'));
          return true;
        }
        acRef.current?.close();
        setHintMode({ hints, typed: '', geometry });
        return true;
      }
      case 'copyMode': {
        if (term.buffer.active.type !== 'normal') return false;
        const buf = term.buffer.active;
        // Start at the cursor, or at the bottom of the screen when scrolled back.
        const cursorRow = buf.baseY + buf.cursorY;
        const bottom = buf.viewportY + term.rows - 1;
        const start =
          cursorRow <= bottom ? { row: cursorRow, col: buf.cursorX } : { row: bottom, col: 0 };
        acRef.current?.close();
        setHintMode(null);
        setCopyMode({ cursor: start, anchor: null, lines: false });
        return true;
      }
      default:
        return false;
    }
  };

  useEffect(() => {
    markStuckRef.current = markStuck;
    publishResultsRef.current = () => {
      const cs = cardSearchRef.current;
      const tr = termResultsRef.current;
      setSearchResults(
        layoutRef.current === 'blocks'
          ? { index: cs.index, count: cs.matches.length + cs.live.length }
          : { index: tr.index, count: Math.max(0, tr.count) },
      );
    };
    runActionRef.current = runAction;
    openHistoryRef.current = openHistory;
    blockFinishedRef.current = onBlockFinished;
    contextRef.current = () => void refreshContext();
  });

  useEffect(() => {
    contextViewRef.current = context;
  }, [context]);

  // Block rendering: the terminal keeps the height of the whole area (its size for the
  // shell does not change), while only its rows in use show under the cards.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => {
      if (el.offsetParent === null) return;
      setPaneHeight((cur) => (cur === el.clientHeight ? cur : el.clientHeight));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The font's own character width, to line the cards' text up with the terminal's cells
  // (measured again once web fonts have loaded).
  const fontFamily = fontStack;
  const fontsLoaded = useFontsLoaded();
  const [naturalWidth, setNaturalWidth] = useState(0);
  useEffect(() => {
    let current = true;
    const measure = () => {
      const ctx = document.createElement('canvas').getContext('2d');
      if (!ctx || !current) return;
      ctx.font = `${String(fontSize)}px ${fontFamily}`;
      setNaturalWidth(ctx.measureText('W'.repeat(50)).width / 50);
    };
    measure();
    void document.fonts.ready.then(measure);
    return () => {
      current = false;
    };
  }, [fontFamily, fontSize, fontsLoaded]);
  const cardFont = useMemo(() => {
    const spacing = live.cellWidth > 0 && naturalWidth > 0 ? live.cellWidth - naturalWidth : 0;
    return {
      family: fontFamily,
      size: fontSize,
      lineHeight: live.cell > 0 ? live.cell : Math.ceil(fontSize * settings.lineHeight),
      // Only a rounding difference (and the chosen spacing) is evened out, not a font the
      // terminal could not use.
      letterSpacing:
        Math.abs(spacing - settings.letterSpacing) < 3
          ? Math.round(spacing * 1000) / 1000
          : settings.letterSpacing,
    };
  }, [
    fontFamily,
    fontSize,
    live.cell,
    live.cellWidth,
    naturalWidth,
    settings.lineHeight,
    settings.letterSpacing,
  ]);
  /** The theme's colours, which the cards are drawn in (a theme change recolours them). */
  const cardScheme = useMemo(
    () => cardColourScheme(colourScheme(themeId, appTheme)),
    [themeId, appTheme],
  );
  /** The palette as the cards draw text in it (chips are text in the palette's colours). */
  const chipPalette = useMemo(() => textPalette(cardScheme), [cardScheme]);
  /**
   * The theme's colours for the inline AI line, its ANSI colours as the cards draw them (at the
   * terminal's minimum contrast): it is drawn by the app, not by the terminal, which would
   * enforce it.
   */
  const inlineTheme = useMemo(() => {
    const th = themeColors(themeId, appTheme);
    const at = (i: number, own: string | undefined) => chipPalette[i] ?? own;
    return {
      ...th,
      red: at(1, th.red),
      green: at(2, th.green),
      yellow: at(3, th.yellow),
      magenta: at(5, th.magenta),
      brightBlack: at(8, th.brightBlack),
    };
  }, [themeId, appTheme, chipPalette]);
  /**
   * Text drawn dimmer than the terminal's (`mutedText`), readable on its background: the cards'
   * prompt chips and the suggestion to complete the command. `null` without an opaque text colour.
   */
  const muted = useMemo(() => {
    const { foreground, behind, minimumContrast: minimum } = cardScheme;
    if (!/^#[0-9a-f]{6}$/i.test(foreground)) return null;
    return {
      chips: mutedText(foreground, behind, minimum, 0.55),
      suggestion: mutedText(foreground, behind, minimum, 0.45),
    };
  }, [cardScheme]);
  const blockColors = useMemo(() => {
    const th = themeColors(themeId, appTheme);
    return {
      '--vp-fg': solidColor(th.foreground) ?? undefined,
      '--vp-muted': muted?.chips,
      // Opaque, for muted text mixed towards it (see-through text loses ClearType).
      '--vp-bg': solidColor(th.background) ?? undefined,
      '--vp-fail': solidColor(th.red) ?? '#f75b6b',
      '--vp-sep': solidColor(th.foreground) ?? '#888888',
      // The selected block, in the theme's blue.
      '--vp-select': solidColor(th.blue) ?? '#3b82f6',
      '--vp-bookmark': solidColor(th.yellow) ?? '#e5b84a',
    } as CSSProperties;
  }, [themeId, appTheme, muted]);
  const layout: ViewMode = copyMode ? 'classic' : viewMode;
  const blockMode = layout === 'blocks';
  const promptChips = useMemo(() => normalizeChips(settings.promptChips), [settings.promptChips]);
  const held = blockMode ? heldPrompt : null;
  /**
   * At the prompt, the live part is as tall as the rows the prompt and the command use (its
   * chips, its lines, a completion list the shell prints under it).
   */
  /** The prompt drawn on its own (see `surface`), over the terminal. */
  const surfaceShown = blockMode && !held ? surface : null;
  const inputRows = blockMode && (atPrompt || surfaceShown !== null) && !held && !running;
  /** A running command's header, over its rows: they come under it (it covers none). */
  const headHeight = blockMode && running ? liveHeadHeight : 0;
  const liveContent =
    paneHeight !== null && live.cell > 0
      ? held
        ? Math.min(paneHeight, Math.ceil(Math.max(1, held.length) * live.cell) + LIVE_PADDING)
        : surfaceShown
          ? Math.ceil(surfaceShown.total * live.cell) + LIVE_PADDING
          : !inputRows && live.skip + live.rows >= live.total && live.skip === 0
            ? paneHeight
            : Math.min(paneHeight, Math.ceil(live.rows * live.cell) + LIVE_PADDING + headHeight)
      : null;
  /** Up to `LIVE_MAX_ROWS` rows (or `LIVE_MAX_SHARE` of the pane); beyond, it scrolls. */
  const liveCap =
    inputRows && paneHeight !== null && live.cell > 0
      ? Math.min(
          paneHeight,
          Math.ceil(
            Math.max(
              LIVE_MIN_ROWS,
              Math.min(LIVE_MAX_ROWS, Math.floor((paneHeight * LIVE_MAX_SHARE) / live.cell)),
            ) * live.cell,
          ) + LIVE_PADDING,
        )
      : paneHeight;
  const liveHeight =
    liveContent === null || liveCap === null ? liveContent : Math.min(liveContent, liveCap);
  /** The command is taller than the live part may be: it scrolls (and only then). */
  const liveScrolls =
    inputRows && liveContent !== null && liveHeight !== null && liveContent > liveHeight + 1;
  /**
   * Where the prompt sits in block rendering: at the bottom of the pane, at its top with the
   * newest block under it, or following the output down (see `InputPosition`).
   */
  const inputPosition: InputPosition = blockMode ? settings.inputPosition : 'classic';
  const pinTop = inputPosition === 'top';
  /** The cards in the order shown: newest first with the input pinned to the top. */
  const shownCards = useMemo(() => (pinTop ? [...cards].reverse() : cards), [cards, pinTop]);
  /**
   * At the prompt, the line being typed stays at the bottom (the top, pinned there) while the
   * blocks scroll (not while a command runs: its output is the live part
   * then).
   */
  const stickyPrompt =
    blockMode &&
    (atPrompt || surfaceShown !== null) &&
    cards.length > 0 &&
    liveHeight !== null &&
    liveHeight < (paneHeight ?? 0);
  /** The rows above the live part are cards: the terminal is moved up to hide them. */
  // On whole device pixels: a terminal moved by a fraction of one is drawn blurred.
  const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
  const liveShift = blockMode && live.cell > 0 ? Math.round(live.skip * live.cell * dpr) / dpr : 0;
  /**
   * The rows that do not fit under the header (the output fills the pane): whole rows at the
   * top go, under its edge, so the newest ones (the cursor's) stay in view. They are in the
   * terminal's scrollback.
   */
  const liveOver = (() => {
    if (!headHeight || liveHeight === null || live.cell <= 0) return 0;
    const need = Math.ceil(live.rows * live.cell) + LIVE_PADDING + headHeight - liveHeight;
    return need > 0 ? Math.round(Math.ceil(need / live.cell) * live.cell * dpr) / dpr : 0;
  })();
  /**
   * Where the rows shown end in the terminal: what is under them (a command's output while the
   * prompt shows as it was after Enter) does not show in the padding under the last one. Rows
   * of the input box past the terminal's last one show (the clip reaches below it).
   */
  const liveBottom =
    blockMode && live.cell > 0 && live.skip + live.rows !== live.total
      ? Math.ceil(LIVE_TOP_PADDING + liveShift + live.rows * live.cell)
      : null;
  /** The terminal's menu (or a paste, with right-click paste on). */
  const onTermContextMenu = (e: ReactMouseEvent) => {
    e.preventDefault();
    if (settingsRef.current.rightClickPaste) {
      void readText()
        .then((text) => {
          if (text) pasteRef.current(text);
        })
        .catch(() => undefined);
      return;
    }
    setTermMenu({
      x: e.clientX,
      y: e.clientY,
      selection: termRef.current?.hasSelection() ?? false,
    });
  };
  // The command is drawn on the prompt drawn on its own once that is there.
  useLayoutEffect(() => {
    renderBoxesRef.current();
  }, [surfaceShown, live.cell, layout]);
  /** Everything moves up to make room for a panel under the prompt (see `InlineRoom`). */
  const roomShift: CSSProperties | undefined = inlineRoom
    ? { transform: `translateY(${String(-inlineRoom)}px)` }
    : undefined;
  useLayoutEffect(() => {
    layoutRef.current = layout;
    // The caret is drawn again as this layout has it (see `BlockView.caretHidden`).
    const term = termRef.current;
    term?.refresh(0, term.rows - 1);
  }, [layout]);
  // Another input position: to the prompt, where it is now.
  useLayoutEffect(() => {
    pinTopRef.current = pinTop;
    stuckRef.current = true;
  }, [pinTop]);
  // Leaving copy mode: back down to the prompt (the blocks come back scrolled to their top).
  useLayoutEffect(() => {
    if (copyMode || viewModeRef.current !== 'blocks') return;
    termRef.current?.scrollToBottom();
    stuckRef.current = true;
  }, [copyMode]);

  // Block rendering follows the prompt (the bottom, or the top) unless scrolled away from it.
  useEffect(() => {
    noteScrollRef.current = (el) => {
      const away = fromPrompt(el, pinTopRef.current) > 2;
      atPromptRef.current = !away;
      setScrolledUp(away);
    };
    followBottomRef.current = (keep = false) => {
      const el = scrollRef.current;
      if (!el || layoutRef.current !== 'blocks') return;
      if (stuckRef.current || (keep && atPromptRef.current)) {
        el.scrollTop = pinTopRef.current ? 0 : el.scrollHeight;
      }
      // Also when it did not scroll: the prompt sticks to the edge over the blocks while they
      // reach past it, and has a background of its own then (`vp-live-floating`).
      noteScrollRef.current(el);
    };
    jumpToPromptRef.current = () => {
      stuckRef.current = true;
      // Back at the prompt by a key: a wheel just before no longer counts as scrolling away.
      // The blocks laid out as they come into view move the view a moment later, which would
      // otherwise read as the user scrolling and leave the prompt again.
      userScrollRef.current = 0;
      scrollPendingRef.current = false;
      if (selectedCardRef.current !== null) {
        selectedCardRef.current = null;
        setSelectedCard(null);
      }
      termRef.current?.scrollToBottom();
      followBottomRef.current();
    };
  }, []);
  // What was at the prompt stays there when the blocks change size (a block unfolded or
  // expanded above the prompt), or come back after copy mode.
  useLayoutEffect(() => {
    followBottomRef.current(true);
    markStuckRef.current();
  }, [cards, liveHeight, paneHeight, viewMode, folded, blockMode, inputPosition]);
  // A pointer pressed in block rendering is released anywhere (also outside of it).
  useEffect(() => {
    const up = () => {
      pointerDownRef.current = false;
    };
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
  }, []);
  // The cards also grow after they are rendered (bodies laid out when they come into view,
  // images loading, a block unfolded): the bottom is followed then too. The list is a new
  // element each time it shows again (after copy mode).
  const hasCards = cards.length > 0;
  useEffect(() => {
    const list = listRef.current;
    const live = liveRef.current;
    if (!list || !blockMode) return;
    const ro = new ResizeObserver(() => {
      followBottomRef.current(true);
      markStuckRef.current();
    });
    ro.observe(list);
    if (live) ro.observe(live);
    return () => ro.disconnect();
  }, [hasCards, viewMode, blockMode]);
  // Leaving block rendering (a full-screen program, or the setting): the terminal fills it.
  useLayoutEffect(() => {
    if (viewMode !== 'blocks') stuckRef.current = true;
  }, [viewMode]);

  // The empty space under the prompt (and around the blocks) is the terminal too: a click
  // there gives it the keyboard, as it would in a classic terminal.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      const term = termRef.current;
      if (e.button !== 0 || !term) return;
      if (target.closest('[role="log"]') || term.element?.contains(target)) return;
      e.preventDefault();
      if (selectedCardRef.current !== null) {
        selectedCardRef.current = null;
        setSelectedCard(null);
      }
      term.focus();
    };
    el.addEventListener('mousedown', onDown);
    return () => el.removeEventListener('mousedown', onDown);
  }, []);

  // The wheel over the live terminal scrolls the terminal while it has scrollback to show
  // (a long command running), else the cards above it.
  useEffect(() => {
    const el = liveRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const term = termRef.current;
      const sc = scrollRef.current;
      if (layoutRef.current !== 'blocks' || !term || !sc) return;
      if (term.modes.mouseTrackingMode !== 'none') return;
      const buf = term.buffer.active;
      const atPrompt = fromPrompt(sc, pinTopRef.current) <= 2;
      const up = e.deltaY < 0;
      // A command taller than the live part scrolls in it first (not the terminal's rows).
      if (el.scrollHeight > el.clientHeight + 1) {
        const room = up ? el.scrollTop > 0 : el.scrollTop + el.clientHeight < el.scrollHeight - 1;
        if (room) {
          // Not the blocks that scroll.
          scrollPendingRef.current = false;
          e.stopPropagation();
          return;
        }
      }
      // Not above the first row that is not a card.
      const first = blockViewRef.current?.firstLiveRow() ?? 0;
      const terminalCanScroll = up ? buf.viewportY > first : buf.viewportY < buf.baseY;
      if (atPrompt && terminalCanScroll) {
        scrollPendingRef.current = false;
        return;
      }
      // Not to the terminal: the browser scrolls the blocks, as the wheel does over them
      // (smoothly, at the same speed; set by hand it went in jumps, and slower).
      e.stopPropagation();
      userScrollRef.current = Date.now();
    };
    el.addEventListener('wheel', onWheel, { capture: true, passive: false });
    return () => el.removeEventListener('wheel', onWheel, { capture: true });
  }, []);

  // Ctrl+wheel (⌘+wheel on macOS, a trackpad pinch) zooms the font as Ctrl+Plus/Minus do, one
  // step a notch (wheelZoom.ts); the page itself does not zoom.
  const apple = isApple(platform);
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const zoom = new WheelZoom();
    const onWheel = (e: WheelEvent) => {
      if (!isZoomWheel(e, apple)) return;
      e.preventDefault();
      e.stopPropagation();
      const step = zoom.step(e, Date.now());
      if (step !== 0) runActionRef.current(step > 0 ? 'zoomIn' : 'zoomOut');
    };
    el.addEventListener('wheel', onWheel, { capture: true, passive: false });
    return () => el.removeEventListener('wheel', onWheel, { capture: true });
  }, [apple]);

  // Inline images (Sixel, iTerm2): loaded while the setting is on, dropped with their memory
  // when it is turned off.
  useEffect(() => {
    const term = termRef.current;
    if (!term || !settings.inlineImages) return;
    const images = new ImageAddon({ storageLimit: IMAGE_STORAGE_MB });
    term.loadAddon(images);
    imagesRef.current = images;
    return () => {
      imagesRef.current = null;
      images.dispose();
    };
  }, [settings.inlineImages]);

  // Live theme / font updates.
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.theme = themeColors(themeId, appTheme);
    term.options.minimumContrastRatio = minimumContrast(themeId, appTheme);
    term.options.fontSize = fontSize;
    term.options.fontFamily = fontStack;
    term.options.lineHeight = settings.lineHeight;
    term.options.letterSpacing = settings.letterSpacing;
    term.options.cursorBlink = settings.cursorBlink;
    term.options.cursorStyle = settings.cursorStyle;
    term.options.screenReaderMode = settings.screenReader;
    fitRef.current?.fit();
  }, [themeId, appTheme, fontSize, fontStack, settings]);

  // Output already highlighted takes the new colour scheme's colours.
  useEffect(() => {
    schemeRef.current = scheme;
    const term = termRef.current;
    if (term) recolourHighlights(term, scheme);
  }, [scheme]);

  // An imported or newly installed font finished loading: xterm measures its cells again.
  useEffect(() => {
    const term = termRef.current;
    if (!term || fontsLoaded === 0) return;
    term.options.fontFamily = '';
    term.options.fontFamily = fontStack;
    fitRef.current?.fit();
  }, [fontsLoaded, fontStack]);

  // Open (and re-open) the session.
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    let disposed = false;
    /** The session ended (its `closed` event can come before `sessionOpen` answers). */
    let closed = false;
    /** Reconnects after the network dropped the session (see `closed`). */
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    setClosedReason(null);
    nonceRef.current = null;
    pendingInputRef.current = [];
    updateTab(tab.id, { status: 'connecting' });
    splitterRef.current = new ControlSplitter();
    /** UTF-8 of the session, read as it comes (a character can be split between writes). */
    const decoder = new TextDecoder();
    /** Colours keywords in new output (see `showOutput`), at most once a frame. */
    let highlightFrame = 0;
    const highlightSoon = () => {
      if (highlightFrame !== 0) return;
      highlightFrame = requestAnimationFrame(() => {
        highlightFrame = 0;
        if (disposed || !settingsRef.current.highlightKeywords) return;
        highlightKeywords(term, {
          scheme: schemeRef.current,
          rules: rulesRef.current,
          isPromptRow: (row) => blocksRef.current?.isPromptRow(row) ?? false,
        });
      });
    };
    /** Output for the terminal itself (not tmux control mode). */
    const showOutput = (raw: Uint8Array, shown?: () => void) => {
      lastOutputRef.current = Date.now();
      let bytes = raw;
      const boot = bootRef.current;
      if (boot) {
        // Loading integration: the loader's echo and replies are held back.
        const r = boot.mute.feed(raw);
        if (r.ready) {
          readyRef.current?.(r.ready);
          readyRef.current = null;
        }
        if (r.done) endBoot();
        if (!r.show) {
          if (shown) term.write('', shown);
          return;
        }
        bytes = r.show;
      }
      // Through the command edited at the prompt (see `promptEditor.ts`). Highlighting reads the
      // buffer, so it waits until xterm has parsed the write (which it does in a later task),
      // and runs at most once a frame however much output arrives.
      const highlighted = settingsRef.current.highlightKeywords ? highlightSoon : undefined;
      const editor = promptEditorRef.current;
      const text = editor ? decoder.decode(bytes, { stream: true }) : null;
      // Keys whose meaning depends on what this draws (Ctrl+R at the prompt) wait until it is
      // parsed (see `keyOrder.ts`).
      const parsed = keyOrderRef.current?.output(text ?? bytes);
      const done = () => {
        parsed?.();
        highlighted?.();
        shown?.();
      };
      if (editor && text !== null) editor.write(text, done);
      else term.write(bytes, done);
    };
    /** Loading integration is over: what the user typed meanwhile goes to the shell. */
    const endBoot = () => {
      const boot = bootRef.current;
      bootRef.current = null;
      if (!boot) return;
      for (const timer of boot.timers) clearTimeout(timer);
      if (boot.queue.length > 0) writeSession(boot.queue.join(''));
    };
    /**
     * Waits for the shell's prompt: output has settled and the line is empty (the loader is
     * never typed into a command being written or a question the login files ask). `false`
     * when the shell has integration already (from the user's own dotfiles), or never got
     * there.
     */
    const waitForPrompt = async (gone: () => boolean): Promise<boolean> => {
      const until = Date.now() + AUTO_INTEGRATION_MS;
      while (Date.now() < until) {
        await new Promise((r) => setTimeout(r, 150));
        if (gone() || blocksRef.current?.active()) return false;
        if (term.buffer.active.type !== 'normal') continue;
        if (Date.now() - lastOutputRef.current < 300) continue;
        const line = acRef.current?.input()?.line ?? null;
        if (idleAtPrompt(line, lastTypedRef.current, Date.now(), 300)) return true;
      }
      return false;
    };
    /** Loads shell integration into the running shell, at its prompt. */
    const integrate = async (gone: () => boolean) => {
      if (await waitForPrompt(gone)) void installIntegration(true);
    };
    integrateRef.current = () => void integrate(() => disposed);
    /** `tmux -CC` started: its windows and panes are drawn natively over the terminal. */
    const startTmux = () => {
      tmuxRef.current?.dispose();
      const geometry = cellGeometry(term, rootRef.current);
      const client = new TmuxClient((text) => {
        const id = sessionRef.current;
        if (id) sendInput(id, text);
      });
      tmuxRef.current = client;
      acRef.current?.close();
      setTmux({
        client,
        cell: geometry ?? { left: 0, top: 0, cw: 9, ch: 18, cols: term.cols },
      });
    };
    const endTmux = () => {
      if (!tmuxRef.current) return;
      tmuxRef.current.dispose();
      tmuxRef.current = null;
      setTmux(null);
      toast(t('terminal.tmux.ended'));
      requestAnimationFrame(() => term.focus());
    };
    /** The program this reopened tab is to run again, if it has one (see `resume.ts`). */
    const pendingResume = (): ResumeProgram | null => {
      const t = useApp.getState().tabs.find((x) => x.id === tab.id);
      return t?.kind === 'terminal' ? (t.resumePending ?? null) : null;
    };
    /** Takes it: whatever happens next, it is not tried again. */
    const takeResume = (): ResumeProgram | null => {
      const p = pendingResume();
      if (p) updateTab(tab.id, { resumePending: undefined });
      return p;
    };
    /**
     * Waits for the shell's first prompt with shell integration loaded (and done loading): the
     * program is typed there, as a job of the user's shell. `false` if it never gets there.
     */
    const waitForShell = async (): Promise<boolean> => {
      const until = Date.now() + AUTO_INTEGRATION_MS;
      while (Date.now() < until) {
        await new Promise((r) => setTimeout(r, 150));
        if (disposed) return false;
        if (!blocksRef.current?.active() || bootRef.current) continue;
        if (term.buffer.active.type !== 'normal') continue;
        if (Date.now() - lastOutputRef.current < 300) continue;
        const line = acRef.current?.input()?.line ?? null;
        if (idleAtPrompt(line, lastTypedRef.current, Date.now(), 300)) return true;
      }
      return false;
    };
    /** Runs the pending program at the shell's first prompt. */
    const runResume = async () => {
      const program = takeResume();
      setResumeNote(null);
      if (!program) return;
      if (!(await waitForShell())) {
        if (!disposed) setResumeNote({ kind: 'failed', program });
        return;
      }
      const line = resumeLine(program, dialectRef.current());
      if (!line) {
        setResumeNote({ kind: 'failed', program });
        return;
      }
      replaceLine(line, true);
      setResumeNote({ kind: 'resumed', program });
    };
    /** Runs the pending program again, asks first or drops it, as the settings say. */
    const startResume = (host: ProgramResumeMode | null) => {
      const program = pendingResume();
      if (!program) return;
      const decision = resumeDecision(settingsRef.current, host);
      if (decision === 'off') {
        takeResume();
        return;
      }
      if (decision === 'on') {
        void runResume();
        return;
      }
      resumeAnswerRef.current = (yes) => {
        if (yes) void runResume();
        else {
          takeResume();
          setResumeNote(null);
        }
      };
      setResumeNote({ kind: 'ask', program });
    };
    // A terminal that kept running in the session host: attached to again, if it still runs.
    const current = useApp.getState().tabs.find((x) => x.id === tab.id);
    const attachTo =
      tab.protocol === 'local' && current?.kind === 'terminal' ? (current.hosted ?? null) : null;
    /** Attached to a terminal that was running already: its shell needs nothing typed in. */
    let reattached = false;
    /** Bytes of the output still to come that draw its screen again (see `hosted`). */
    let replayLeft = 0;
    // A program that was the local terminal's first process starts in place of its shell. Asked
    // first (where the settings say so), the session opens once answered.
    let firstResume: ResumeProgram | null = null;
    const waiting = pendingResume();
    if (attachTo) {
      // Tried once the attaching is known to have failed (the effect runs again then).
    } else if (firstResumeRef.current) {
      firstResume = firstResumeRef.current;
      firstResumeRef.current = null;
    } else if (waiting?.first && tab.protocol === 'local') {
      const decision = resumeDecision(settingsRef.current, null);
      if (decision === 'ask') {
        resumeAnswerRef.current = (yes) => {
          const program = takeResume();
          setResumeNote(null);
          firstResumeRef.current = yes ? program : null;
          setAttempt((a) => a + 1);
        };
        setResumeNote({ kind: 'ask', program: waiting });
        return () => {
          disposed = true;
        };
      }
      firstResume = takeResume();
      if (decision === 'off') firstResume = null;
    }
    const events = new Channel<SessionEvent>();
    /** Names this session's status records (see `programStatus.ts`). */
    const statusSession = crypto.randomUUID();
    events.onmessage = (ev) => {
      if (disposed) return;
      switch (ev.type) {
        case 'programStatus':
          useProgramStatus.getState().apply(tab.id, statusSession, ev.version, ev.records);
          break;
        case 'output': {
          const bytes = decodeBase64(ev.data);
          // The screen drawn again on attaching (see `hosted`), up to its last byte.
          const replayed = Math.min(replayLeft, bytes.length);
          replayLeft -= replayed;
          const replayEnd =
            replayed > 0 && replayLeft === 0
              ? () => {
                  replayingRef.current = false;
                }
              : undefined;
          const splitter = splitterRef.current;
          if (settingsRef.current.tmuxIntegration || splitter.active) {
            for (const part of splitter.feed(bytes)) {
              if (part.kind === 'terminal') showOutput(part.data);
              else if (part.kind === 'line') tmuxRef.current?.handleLine(part.line);
              else if (part.kind === 'enter') startTmux();
              else endTmux();
            }
            if (replayEnd) term.write('', replayEnd);
          } else showOutput(bytes, replayEnd);
          if (
            replayed < bytes.length &&
            (!document.hasFocus() || useApp.getState().activeTab !== tab.id)
          ) {
            updateTab(tab.id, { unread: true });
          }
          break;
        }
        case 'status':
          if (ev.status === 'connected') {
            updateTab(tab.id, { status: 'connected' });
            void loadKnownCommands();
            if (reattached) break;
            // Local shells that cannot be started with it (WSL) get it typed in; SSH sessions
            // follow their host's setting (the `shellIntegration` event).
            if (settingsRef.current.shellIntegration && needsIntegrationLoader(tab)) {
              void integrate(() => disposed);
            }
            // A reopened terminal runs its program again: locally now, over SSH once the
            // host's setting is known (the `resumeMode` event); elsewhere it cannot.
            if (tab.protocol === 'local') startResume(null);
            else if (tab.protocol !== 'ssh') takeResume();
            if (firstResume) setResumeNote({ kind: 'resumed', program: firstResume });
            const initial = useApp.getState().tabs.find((x) => x.id === tab.id);
            if (initial?.kind === 'terminal' && initial.initialInput) {
              const text = initial.initialInput;
              updateTab(tab.id, { initialInput: undefined });
              // As typed: to the command edited at the prompt, if one is.
              setTimeout(() => writeSession(text), 400);
            }
          }
          break;
        case 'shellNonce':
          nonceRef.current = ev.nonce || null;
          break;
        case 'jobStarted': {
          // In a terminal of its own, the size of this one (see `jobs.ts`).
          const screen = createJobScreen({
            cols: term.cols,
            rows: term.rows,
            scrollback: settingsRef.current.scrollback,
            options: () => ({ brightBold: settingsRef.current.brightBold }),
          });
          const blocks: CommandOf[] = [...(blocksRef.current?.blocks() ?? [])].reverse();
          const tracker = jobTrackerRef.current;
          tracker.started(ev.job, screen, blocks);
          setJobs(tracker.running());
          break;
        }
        case 'jobOutput':
          jobTrackerRef.current
            .running()
            .find((j) => j.id === ev.id)
            ?.screen.write(decodeBase64(ev.data));
          break;
        case 'jobEnded':
          endJob(ev.id, ev.code);
          break;
        case 'hosted':
          // Kept with the open tabs, to attach to it again after a restart or unlock.
          updateTab(tab.id, { hosted: ev.hostedId });
          if (ev.reattached) {
            reattached = true;
            replayLeft = ev.screen;
            replayingRef.current = ev.screen > 0;
            // Still running there: nothing to run again.
            takeResume();
            setResumeNote(null);
            setHostedAttach('attached');
          }
          break;
        case 'programResume':
          updateTab(tab.id, { resume: ev.program ? readResumeProgram(ev.program) : null });
          break;
        case 'resumeMode':
          startResume(ev.mode ?? null);
          break;
        case 'shellIntegration':
          if (!settingsRef.current.shellIntegration || ev.mode === 'off') break;
          if (ev.mode === 'on') {
            void integrate(() => disposed);
            break;
          }
          // Ask once the prompt shows, unless the shell has integration already.
          void waitForPrompt(() => disposed).then((ready) => {
            if (!ready || disposed) return;
            // A Windows prompt (`PS C:\…>`, `C:\…>`): PowerShell first.
            const buf = term.buffer.active;
            const row = buf.getLine(buf.baseY + buf.cursorY)?.translateToString(true) ?? '';
            setIntegrationAsk(guessWindowsDialect(row) === 'posix' ? 'bash' : 'powershell');
          });
          break;
        case 'banner':
          // Sent by the server before login: shown as plain text, never as escape sequences
          // (which could fake a prompt, set the title or answer for the terminal).
          term.write(`\x1b[2m${plainTerminalText(ev.message)}\x1b[0m\r\n`);
          break;
        case 'hostKey':
          setPrompt({ kind: 'hostKey', event: ev });
          break;
        case 'auth':
          setPrompt({ kind: 'auth', event: ev });
          break;
        case 'closed': {
          closed = true;
          replayingRef.current = false;
          // Nothing waits for it any more: keys typed now go nowhere.
          pendingInputRef.current = null;
          // Integration that was loading into it is given up; what it held back is shown.
          const boot = bootRef.current;
          cancelBoot();
          const held = boot?.mute.release().show;
          if (held) term.write(held);
          // Its programs ended with it; what they finished stays until it is seen.
          useProgramStatus.getState().ended(tab.id);
          setIntegrationAsk(false);
          if (splitterRef.current.active) endTmux();
          sessionRef.current = null;
          updateTab(tab.id, {
            status: ev.error ? 'error' : 'disconnected',
            sessionId: null,
            // Ended, or taken over by another tab: reconnecting starts a new shell.
            hosted: undefined,
          });
          // Its background blocks ended with it (the core ends them): their rows go.
          {
            const ended = jobTrackerRef.current.endAll();
            for (const job of ended) job.screen.dispose();
            if (ended.length > 0) setJobs([]);
          }
          setClosedReason(ev.reason ?? null);
          {
            // Block rendering closes off what the session printed.
            const ended = () => blockViewRef.current?.sessionEnded();
            const text = ev.error
              ? `\r\n\x1b[31m${ev.reason ?? t('terminal.connectionFailed')}\x1b[0m\r\n`
              : `\r\n\x1b[2m${t('terminal.sessionClosed')}\x1b[0m\r\n`;
            // After what the session wrote last, the line edited at its prompt gone.
            const editor = promptEditorRef.current;
            if (editor) {
              editor.end();
              editor.write(text, ended);
            } else term.write(text, ended);
          }
          if (!ev.error && settingsRef.current.autoReconnect && ev.reason === 'network') {
            clearTimeout(reconnect);
            reconnect = setTimeout(() => setAttempt((a) => a + 1), 1500);
          }
          break;
        }
      }
    };
    const target =
      tab.protocol === 'serial' && tab.serial
        ? ({ type: 'serial', ...tab.serial } as const)
        : tab.protocol === 'container' && tab.container
          ? ({
              type: 'container',
              place: tab.container.place,
              container: tab.container.container,
              action: tab.container.action,
            } as const)
          : tab.protocol === 'local'
            ? ({
                type: 'local',
                attach: attachTo,
                cwd: firstResume?.cwd ?? tab.cwd ?? null,
                profileId: tab.profileId ?? null,
                command: firstResume
                  ? {
                      program: firstResume.argv[0] ?? '',
                      args: firstResume.argv.slice(1),
                      env: [],
                    }
                  : tab.command
                    ? { ...tab.command, env: [] }
                    : null,
              } as const)
            : tab.hostId
              ? ({ type: 'host', hostId: tab.hostId } as const)
              : ({
                  type: 'quick',
                  host: tab.quick?.host ?? '',
                  port: tab.quick?.port ?? null,
                  username: tab.quick?.username ?? null,
                } as const);
    // Opened once the mount has stuck: a mount undone at once (React's StrictMode mounts twice
    // in development) would otherwise start a shell or connection only to close it again,
    // leaving an empty session log behind.
    const opening = setTimeout(() => {
      const { cols, rows } = term;
      // A terminal `tw run` or an agent asked for: the core matches it to the request (once).
      const control = tab.control ?? null;
      if (control) updateTab(tab.id, { control: undefined });
      commands
        .sessionOpen(
          { target, cols, rows, control },
          events as unknown as Parameters<typeof commands.sessionOpen>[1],
        )
        .then((id) => {
          if (disposed) {
            void commands.sessionClose(id);
            return;
          }
          // It ended before its id came (a shell that exits at once): the tab stays
          // disconnected, with nothing to send to.
          if (closed) return;
          sessionRef.current = id;
          // The programs of an earlier session (before a reconnect) are not this one's; one
          // attached to again tells its own.
          updateTab(tab.id, attachTo ? { sessionId: id } : { sessionId: id, resume: null });
          // What was typed or answered meanwhile, in order (a shell may be waiting for it).
          const pending = forProgram(
            pendingInputRef.current?.join('') ?? '',
            term.modes.bracketedPasteMode,
          );
          pendingInputRef.current = null;
          if (pending) sendInput(id, pending);
          // Resized while it opened (fitted to its pane): otherwise the PTY keeps the old size
          // until the next resize, and ConPTY would paint the screen at it.
          if (term.cols !== cols || term.rows !== rows) {
            void commands.sessionResize(id, term.cols, term.rows).catch(() => undefined);
          }
        })
        .catch((e: unknown) => {
          if (control) void commands.agentRunTerminalFailed(control, errorMessage(e));
          if (disposed) return;
          if (attachTo) {
            // It ended meanwhile (or the computer restarted): a new shell, as a reopened tab.
            updateTab(tab.id, { hosted: undefined });
            setHostedAttach('none');
            term.write(`\x1b[2m${t('terminal.hostedGone')}\x1b[0m\r\n`);
            setAttempt((a) => a + 1);
            return;
          }
          pendingInputRef.current = null;
          if (firstResume) setResumeNote({ kind: 'failed', program: firstResume });
          updateTab(tab.id, { status: 'error' });
          setClosedReason(errorMessage(e));
          term.write(`\r\n\x1b[31m${errorMessage(e)}\x1b[0m\r\n`);
        });
    }, 0);
    return () => {
      disposed = true;
      // Its session (closed here) takes its programs with it.
      useProgramStatus.getState().ended(tab.id);
      clearTimeout(opening);
      clearTimeout(reconnect);
      // Integration loading into it is given up: it never mutes or types into the next one.
      cancelBoot();
      cancelAnimationFrame(highlightFrame);
      pendingInputRef.current = null;
      tmuxRef.current?.dispose();
      tmuxRef.current = null;
      setTmux(null);
      const id = sessionRef.current;
      sessionRef.current = null;
      if (id) void commands.sessionClose(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reconnect via `attempt`
  }, [tab.id, attempt]);

  useEffect(() => {
    if (!active || !settings.autocomplete) acRef.current?.close();
  }, [active, settings.autocomplete]);

  // Whether the host has a saved password to offer at password prompts (asked per session).
  useEffect(() => {
    hasPasswordRef.current = null;
    const sid = tab.sessionId;
    if (!sid || !tab.hostId) return;
    let stale = false;
    void commands
      .sessionHasPassword(sid)
      .then((v) => {
        if (!stale) hasPasswordRef.current = v;
      })
      .catch(() => undefined);
    return () => {
      stale = true;
    };
  }, [tab.sessionId, tab.hostId]);

  /** Types the saved password at the prompt (the core does, straight from the vault). */
  const fillPassword = () => {
    const sid = sessionRef.current;
    setPasswordOffer(false);
    termRef.current?.focus();
    if (!sid) return;
    void commands.sessionFillPassword(sid).catch((e: unknown) => toast.error(errorMessage(e)));
  };

  // Files dropped from the OS on an SSH terminal on screen are uploaded into the shell's
  // working directory, over the session's own SFTP channel.
  const uploadsOn =
    active && !platform.mobile && tab.protocol === 'ssh' && tab.status === 'connected';
  useEffect(() => {
    if (!uploadsOn) return;
    let unlisten: (() => void) | null = null;
    let disposed = false;
    const inside = (position: { x: number; y: number }) => {
      const rect = rootRef.current?.getBoundingClientRect();
      const { x, y } = physicalToClient(position, window.devicePixelRatio);
      return rect ? x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom : false;
    };
    const target = () => acRef.current?.cwd() ?? null;
    const onEvent = (ev: DragDropEvent) => {
      if (ev.type === 'leave') {
        setDropDir(null);
        return;
      }
      const hit = inside(ev.position);
      if (ev.type !== 'drop') {
        setDropDir(hit ? (target() ?? '~') : null);
        return;
      }
      setDropDir(null);
      if (!hit || ev.paths.length === 0) return;
      const sid = sessionRef.current;
      if (!sid) {
        toast.error(t('terminal.upload.notConnected'));
        return;
      }
      // Without shell integration the directory is unknown: SFTP starts in the home directory.
      const cwd = target();
      const dir = cwd ?? '.';
      const shown = cwd ? shortenHome(cwd) : t('terminal.upload.home');
      const name = baseName(ev.paths[0] ?? '');
      const count = ev.paths.length;
      const id = toast.loading(t('terminal.upload.started', { count, name, dir: shown }));
      void uploadToSession(sid, [...ev.paths], dir).then((r) => {
        if (r.ok) {
          toast.success(t('terminal.upload.done', { count, name, dir: shown }), { id });
        } else {
          toast.error(t('terminal.upload.failed', { name: r.name }), {
            id,
            description: r.error,
          });
        }
      });
    };
    try {
      void getCurrentWebview()
        .onDragDropEvent((e) => onEvent(e.payload))
        .then((u) => {
          if (disposed) u();
          else unlisten = u;
        })
        .catch(() => undefined);
    } catch {
      // Not inside Tauri (a plain browser without the mock).
    }
    return () => {
      disposed = true;
      unlisten?.();
      setDropDir(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- per tab and session
  }, [uploadsOn, tab.id]);

  // Host vitals: read every few seconds from /proc over the session's own SFTP channel, only
  // while the tab is on screen.
  const vitalsOn =
    settings.hostVitals &&
    settings.contextBar &&
    active &&
    bp !== 'phone' &&
    tab.status === 'connected' &&
    pathSource(tab) !== 'none';
  useEffect(() => {
    if (!vitalsOn) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      const v = await commands
        .termVitals({
          hostId: tab.hostId ?? null,
          sessionId: sessionRef.current,
          paths: pathSource(tab),
          cwd: acRef.current?.cwd() ?? null,
        })
        .catch(() => null);
      if (stopped) return;
      setVitals(v);
      timer = setTimeout(() => void poll(), VITALS_INTERVAL_MS);
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- restarts per session
  }, [vitalsOn, tab.id, tab.sessionId]);

  useEffect(() => {
    if (active) {
      requestAnimationFrame(() => {
        fitRef.current?.fit();
        // In a split, only the focused pane takes the keyboard.
        const { tabs } = useApp.getState();
        const self = tabs.find((x) => x.id === tab.id);
        const ws =
          self?.kind === 'terminal' && self.workspace
            ? tabs.find((x) => x.id === self.workspace)
            : null;
        if (ws?.kind === 'workspace' && ws.focused && ws.focused !== tab.id) return;
        termRef.current?.focus();
      });
    }
  }, [active, tab.id]);

  const clearCardSearch = () => {
    const cs = cardSearchRef.current;
    // A match in the terminal is selected there.
    if (cs.index >= cs.matches.length) termRef.current?.clearSelection();
    cardSearchRef.current = { matches: [], live: [], index: -1 };
    setCardMatches([]);
    setCurrentMatch(null);
    searchScopeRef.current = null;
    setSearchScope(null);
  };

  // The selected match in the cards is scrolled into view.
  useEffect(() => {
    if (!currentMatch) return;
    const el = scrollRef.current?.querySelector('.vp-card-current');
    el?.scrollIntoView({ block: 'center' });
  }, [currentMatch]);

  const runSearch = useCallback(
    (dir: 'next' | 'prev' | 'live', term = searchTerm, options = searchOpts) => {
      const s = searchRef.current;
      if (!s) return;
      const cs = cardSearchRef.current;
      if (!term) {
        s.clearDecorations();
        cardSearchRef.current = { matches: [], live: [], index: -1 };
        setCardMatches([]);
        setCurrentMatch(null);
        setSearchResults(null);
        return;
      }
      // Block rendering: the terminal's rows above the prompt are cards, which are searched
      // instead.
      if (layoutRef.current === 'blocks') {
        s.clearDecorations();
        termResultsRef.current = { index: -1, count: 0 };
        let { matches, live, index } = cs;
        const xterm = termRef.current;
        if (dir === 'live') {
          // Within one block (its menu), or all of them.
          const scope = searchScopeRef.current;
          matches = searchCards(
            scope === null ? cardsRef.current : cardsRef.current.filter((c) => c.key === scope),
            term,
            options,
          );
          // The live part: the output of a command that runs (not the prompt being typed).
          live = [];
          const runningBlock = scope === null ? blocksRef.current?.blocks().at(-1) : undefined;
          const output = runningBlock?.finishedAt === null ? runningBlock.output : null;
          if (xterm && output && !output.isDisposed) {
            const buf = xterm.buffer.active;
            const first = Math.max(output.line, blockViewRef.current?.firstLiveRow() ?? 0);
            const rows: string[] = [];
            for (let y = first; y < buf.length; y++) {
              rows.push(buf.getLine(y)?.translateToString(true) ?? '');
            }
            live = searchRows(rows, first, term, options);
          }
          // Start at the match closest to the prompt.
          index = matches.length + live.length - 1;
          setCardMatches(matches);
        } else if (matches.length + live.length > 0) {
          const n = matches.length + live.length;
          index = (index + (dir === 'next' ? 1 : n - 1)) % n;
        }
        cardSearchRef.current = { matches, live, index };
        const inLive = live[index - matches.length];
        setCurrentMatch(inLive ? null : (matches[index] ?? null));
        if (inLive && xterm) {
          // In the terminal: selected, and the terminal scrolled to it.
          xterm.select(inLive.start, inLive.row, inLive.end - inLive.start);
          const buf = xterm.buffer.active;
          if (inLive.row < buf.viewportY || inLive.row >= buf.viewportY + xterm.rows) {
            xterm.scrollToLine(Math.min(buf.baseY, Math.max(0, inLive.row - (xterm.rows >> 1))));
          }
          stuckRef.current = true;
          followBottomRef.current();
        } else {
          xterm?.clearSelection();
          if (matches.length > 0) stuckRef.current = false;
        }
        publishResultsRef.current();
        return;
      }
      const color = solidColor(match) ?? '#888888';
      const opts = {
        ...options,
        // Typing searches from the current match instead of jumping to the next one.
        incremental: dir === 'live',
        decorations: {
          matchOverviewRuler: '#888888',
          activeMatchColorOverviewRuler: color,
          matchBackground: `${color}55`,
          activeMatchBackground: color,
        },
      };
      try {
        if (dir === 'prev') s.findPrevious(term, opts);
        else s.findNext(term, opts);
      } catch {
        // An incomplete regular expression while typing.
        termResultsRef.current = { index: -1, count: 0 };
      }
      publishResultsRef.current();
    },
    [searchTerm, searchOpts, match],
  );

  const respond = (accept: boolean, extra?: { remember?: boolean; answers?: string[] }) => {
    const id = sessionRef.current;
    const p = prompt;
    setPrompt(null);
    if (!id || !p) return;
    const response =
      p.kind === 'hostKey'
        ? ({ type: 'hostKey', accept, remember: extra?.remember ?? true } as const)
        : ({ type: 'auth', answers: accept ? (extra?.answers ?? []) : null } as const);
    void commands
      .sessionRespond(id, p.event.promptId, response)
      .catch((e: unknown) => toast.error(errorMessage(e)));
  };

  // While a panel sits under the prompt, follow the prompt line: it moves as the shell redraws
  // it, the terminal scrolls or resizes, the blocks scroll, or the window changes size.
  const showsInline = inlineAi !== null || didYouMean !== null || passwordOffer;
  useEffect(() => {
    const term = termRef.current;
    const root = rootRef.current;
    const sc = scrollRef.current;
    if (!showsInline || !term || !root) {
      setAnchor(null);
      return;
    }
    let frame = 0;
    const update = () => {
      frame = 0;
      const next = promptAnchor(term, root);
      setAnchor((cur) =>
        next &&
        cur?.left === next.left &&
        cur.width === next.width &&
        cur.rowTop === next.rowTop &&
        cur.height === next.height &&
        cur.shown === next.shown
          ? cur
          : next,
      );
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    const subs = [
      term.onRender(schedule),
      term.onScroll(schedule),
      term.onResize(schedule),
      term.onCursorMove(schedule),
    ];
    const ro = new ResizeObserver(schedule);
    ro.observe(root);
    sc?.addEventListener('scroll', schedule, { passive: true });
    return () => {
      if (frame) cancelAnimationFrame(frame);
      for (const d of subs) d.dispose();
      ro.disconnect();
      sc?.removeEventListener('scroll', schedule);
    };
  }, [showsInline, inlineRoom]);

  // The triggers that apply here, recompiled when they or the host change.
  useEffect(() => {
    triggersRef.current = compileTriggers(
      settings.triggers,
      host ? { label: host.label, tags: host.tags } : null,
    );
  }, [settings.triggers, host]);

  /** Does what a trigger asks when it matched a line of this terminal's output. */
  const onTriggerHit = ({ trigger, line }: TriggerHit) => {
    const self = useApp.getState().tabs.find((x) => x.id === tab.id);
    const title = self?.title ?? tab.title;
    const away = !document.hasFocus() || !isVisible();
    if (away && self?.kind === 'terminal' && self.activity !== 'running') {
      updateTab(tab.id, { activity: 'bell' });
    }
    const show = {
      label: t('terminal.block.show'),
      onClick: () => useApp.getState().activate(tab.id),
    };
    switch (trigger.rule.action) {
      case 'bell':
        // Rings like the terminal's own bell (flash or tone, as set).
        termRef.current?.write('\x07');
        break;
      case 'snippet': {
        const snippet = snippetsRef.current.find((x) => x.id === trigger.rule.snippetId);
        if (!snippet) break;
        toast(t('terminal.triggers.matched', { title }), {
          description: line,
          action: {
            label: t('terminal.triggers.offer', { name: snippet.label }),
            onClick: () => {
              useApp.getState().activate(tab.id);
              putLine(snippet.script, false);
            },
          },
        });
        break;
      }
      default:
        toast(t('terminal.triggers.matched', { title }), { description: line, action: show });
    }
  };

  useEffect(() => {
    triggerHitRef.current = onTriggerHit;
  });

  const cardActionsRef = useRef<{
    copy: (card: Card) => void;
    select: (key: number) => void;
    filter: (key: number, value: string | null) => void;
  }>({ copy: () => undefined, select: () => undefined, filter: () => undefined });
  /** Opens the block menu of a card at a point (client coordinates). */
  const openCardMenu = useCallback((card: Card, x: number, y: number) => {
    if (card.blockId === null) return;
    openBlockMenuRef.current({
      x,
      y,
      block: cardInfo(card, card.blockId),
      output: () => card.outputText,
      prompt: () => promptText(card.prompt, card.command),
      branch: card.branch ?? null,
      card: card.key,
      selection: window.getSelection()?.toString() ?? '',
    });
  }, []);
  const toggleFold = useCallback((key: number) => {
    setFolded((cur) => {
      const next = new Set(cur);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }, []);
  const toggleBookmark = (key: number) =>
    setBookmarks((cur) => {
      const next = new Set(cur);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  /** Reads a folder of a card (stable: the cards are memoised). */
  const cardListing = useCallback<ListingOf>(
    (cwd, folders) => listingFor(tab.id, cwd, folders),
    [tab.id],
  );
  /** The cards' actions: a stable object (the cards are memoised), calling the latest code. */
  const cardActions = useMemo<CardActions>(
    () => ({
      onToggle: toggleFold,
      onMenu: (card, anchor) => openCardMenu(card, anchor.right - 4, anchor.bottom + 2),
      onCopy: (card) => cardActionsRef.current.copy(card),
      onSelect: (key) => cardActionsRef.current.select(key),
      onFilter: (key, value) => cardActionsRef.current.filter(key, value),
    }),
    [toggleFold, openCardMenu],
  );

  useEffect(() => {
    cardActionsRef.current = {
      copy: copyCard,
      // A click: the block is where the mouse is, the view stays.
      select: (key) => selectCard(key, false),
      filter: (key, value) =>
        setFilters((cur) => {
          const next = new Map(cur);
          if (value === null) next.delete(key);
          else next.set(key, value);
          return next;
        }),
    };
  });

  /** The card element of `key`, in block rendering. */
  const cardElement = (key: number) =>
    scrollRef.current?.querySelector<HTMLElement>(
      `[data-testid="block-card"][data-key="${String(key)}"]`,
    ) ?? null;

  /** The shortcut of an action as menus show it. */
  const shortcutLabel = (id: string): string | undefined => {
    // Copy is the system's; the rest follow Settings → Shortcuts.
    const fixed: Record<string, string> = { copy: 'Mod+C' };
    const keys =
      fixed[id] ?? (useKeymap.getState().keymap as Partial<Record<string, string[]>>)[id]?.[0];
    return keys ? formatShortcut(platform, keys) : undefined;
  };

  /** The block menu's items for its block. */
  const blockMenuEntries = (m: BlockMenuState) => {
    const key = m.card;
    const back = () => termRef.current?.focus();
    const copy = (text: string) => {
      void writeText(text).then(() => toast.success(t('terminal.block.copied')));
      back();
    };
    const liveBlock = () => blocksRef.current?.blocks().find((x) => x.id === m.block.id) ?? null;
    return blockMenuItems(m, {
      t,
      shortcut: shortcutLabel,
      aiEnabled: ai.enabled,
      agentsEnabled,
      inSplit: Boolean(tab.workspace),
      folded: key !== null && folded.has(key),
      filtering: key !== null && filters.has(key),
      bookmarked: key !== null && bookmarks.has(key),
      copy,
      copyMarkdown: () =>
        void writeText(
          blockMarkdown({ command: m.block.command, output: m.output(), exit: m.block.exit }),
        ).then(() => toast.success(t('terminal.block.markdownCopied'))),
      paste: () => {
        back();
        runActionRef.current('paste');
      },
      saveSnippet: () => setSnippetDraft(m.block.command),
      openInEditor: (text) => newFile('log', text),
      fix: () => {
        back();
        setInlineAi({ id: ++inlineAiId.current, request: { mode: 'fix' }, selection: '' });
      },
      agentPrompt: () =>
        void writeText(
          t('terminal.block.agentPrompt', {
            title: tab.title,
            id: tab.sessionId ?? '',
            command: m.block.command,
          }),
        ).then(() => toast.success(t('terminal.block.agentPromptCopied'))),
      find: () => {
        if (key === null) return;
        searchScopeRef.current = key;
        setSearchScope(key);
        setSearchOpen(true);
        if (searchTerm) runSearch('live', searchTerm);
      },
      toggleFilter: () => {
        if (key !== null) cardActionsRef.current.filter(key, filters.has(key) ? null : '');
      },
      toggleBookmark: () => {
        if (key !== null) toggleBookmark(key);
      },
      scrollTop: () => {
        if (key !== null) {
          const el = cardElement(key);
          const sc = scrollRef.current;
          if (el && sc) {
            stuckRef.current = false;
            sc.scrollTop = el.offsetTop - (pinTopRef.current ? promptCover() : 0);
          }
          return;
        }
        const b = liveBlock();
        if (b) blocksRef.current?.reveal(b);
      },
      scrollBottom: () => {
        if (key !== null) {
          const el = cardElement(key);
          const sc = scrollRef.current;
          if (el && sc) {
            stuckRef.current = false;
            // Its last line at the bottom, not under the prompt.
            const view = sc.clientHeight - (pinTopRef.current ? 0 : promptCover());
            sc.scrollTop = Math.max(0, el.offsetTop + el.offsetHeight - view);
          }
          return;
        }
        const b = liveBlock();
        const term = termRef.current;
        if (b?.end && !b.end.isDisposed && term) {
          term.scrollToLine(Math.max(0, b.end.line - term.rows + 1));
        }
      },
      toggleFold: () => {
        if (key !== null) toggleFold(key);
      },
      rerun: () => {
        back();
        putLine(m.block.command, true);
      },
      clear: () => {
        back();
        runActionRef.current('clear');
      },
      split: (side) => splitPane(tab.id, side),
      maximize: () => {
        if (tab.workspace) useApp.getState().toggleZoom(tab.workspace, tab.id);
      },
      closePane: () => {
        if (tab.workspace) requestClose(tab.workspace, tab.id);
        else requestClose(tab.id);
      },
    });
  };

  useEffect(() => {
    openBlockMenuRef.current = (m) => setBlockMenu({ x: m.x, y: m.y, items: blockMenuEntries(m) });
  });

  /** Uses a hint: copies its text, or with `alternate` opens a link / types it at the prompt. */
  const pickHint = (hint: Hint, alternate: boolean) => {
    setHintMode(null);
    termRef.current?.focus();
    if (alternate && hint.kind === 'url') {
      // The terminal gets the keyboard back once the question is answered.
      void confirmAndOpen(hint.text).finally(() => termRef.current?.focus());
    } else if (alternate) {
      writeSession(stripControls(hint.text));
    } else {
      void writeText(hint.text).then(() =>
        toast.success(t('terminal.hints.copied', { text: hint.text.slice(0, 60) })),
      );
    }
  };

  // Hint mode takes the keyboard: letters narrow down the labels, Backspace takes one back,
  // Escape leaves. Scrolling or resizing moves the text away from the labels, so it ends too.
  useEffect(() => {
    const term = termRef.current;
    if (!hintMode || !term) return;
    modalKeysRef.current = (e) => {
      if (MODIFIER_KEYS.has(e.key)) return;
      if (e.key === 'Escape') {
        setHintMode(null);
        return;
      }
      if (e.key === 'Backspace') {
        setHintMode((h) => (h ? { ...h, typed: h.typed.slice(0, -1) } : h));
        return;
      }
      if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) return;
      const typed = hintMode.typed + e.key.toLowerCase();
      const exact = hintMode.hints.find((h) => h.label === typed);
      if (exact) {
        pickHint(exact, e.shiftKey);
        return;
      }
      if (hintMode.hints.some((h) => h.label.startsWith(typed))) {
        setHintMode({ ...hintMode, typed });
      }
    };
    const subs = [term.onScroll(() => setHintMode(null)), term.onResize(() => setHintMode(null))];
    return () => {
      modalKeysRef.current = null;
      for (const d of subs) d.dispose();
    };
  });

  // Copy mode takes the keyboard: the cursor moves, the selection follows it, `y` copies.
  useEffect(() => {
    const term = termRef.current;
    if (!copyMode || !term) return;
    const ctx = (): CopyContext => {
      const buf = term.buffer.active;
      return {
        text: (row) => buf.getLine(row)?.translateToString(false) ?? '',
        length: buf.length,
        cols: term.cols,
        viewportY: buf.viewportY,
        rows: term.rows,
      };
    };
    const leave = () => {
      term.clearSelection();
      setCopyMode(null);
      setCopyView(null);
    };
    // The selection on screen follows the state.
    const c = ctx();
    if (copyMode.anchor) {
      const r = selectionRange(c, copyMode);
      term.select(r.start.col, r.start.row, selectionLength(c, r));
    } else {
      term.clearSelection();
    }
    // Keep the cursor on screen.
    const { row } = copyMode.cursor;
    if (row < c.viewportY) term.scrollToLine(row);
    else if (row >= c.viewportY + c.rows) term.scrollToLine(row - c.rows + 1);
    const geometry = cellGeometry(term, rootRef.current);
    const view = geometry
      ? { row: row - term.buffer.active.viewportY, col: copyMode.cursor.col, geometry }
      : null;
    setCopyView((cur) =>
      view && cur?.row === view.row && cur.col === view.col && cur.geometry.cw === view.geometry.cw
        ? cur
        : view,
    );
    modalKeysRef.current = (e) => {
      if (MODIFIER_KEYS.has(e.key)) return;
      const result = copyKey(ctx(), copyMode, { key: e.key, ctrl: e.ctrlKey || e.metaKey });
      switch (result.kind) {
        case 'move':
          setCopyMode(result.state);
          break;
        case 'copy': {
          const r = selectionRange(ctx(), result.state);
          term.select(r.start.col, r.start.row, selectionLength(ctx(), r));
          // Rows are padded to the terminal's width: trailing blanks are not copied.
          const text = term
            .getSelection()
            .split('\n')
            .map((l) => l.replace(/\s+$/, ''))
            .join('\n');
          leave();
          void writeText(text).then(() =>
            toast.success(t('terminal.copyMode.copied', { count: r.end.row - r.start.row + 1 })),
          );
          break;
        }
        case 'exit':
          leave();
          break;
        case 'ignore':
          break;
      }
    };
    // Scrolling with the mouse moves the text under the cursor box: draw it again.
    const sub = term.onScroll(() => setCopyMode((m) => (m ? { ...m } : m)));
    return () => {
      modalKeysRef.current = null;
      sub.dispose();
    };
  }, [copyMode, t]);

  // The password offer: Mod+Enter fills it, Escape dismisses it for this prompt.
  useEffect(() => {
    if (!passwordOffer || inlineAi || didYouMean) return;
    const handler: InlineKeys = (e) => {
      if (MODIFIER_KEYS.has(e.key)) return false;
      const mod = isApple(platform) ? e.metaKey : e.ctrlKey;
      if (e.key === 'Enter' && mod) {
        fillPassword();
        return true;
      }
      if (e.key === 'Escape') {
        const buf = termRef.current?.buffer.active;
        passwordDismissedRef.current = buf ? buf.baseY + buf.cursorY : null;
        setPasswordOffer(false);
        return true;
      }
      return false;
    };
    inlineKeysRef.current = handler;
    return () => {
      if (inlineKeysRef.current === handler) inlineKeysRef.current = null;
    };
  });

  // "Did you mean": Mod+Enter runs the correction, Tab puts it on the prompt to edit, Esc
  // dismisses it. Typing anything else dismisses it as well (see `onData`).
  useEffect(() => {
    if (!didYouMean || inlineAi) return;
    const handler: InlineKeys = (e) => {
      if (MODIFIER_KEYS.has(e.key)) return false;
      const mod = isApple(platform) ? e.metaKey : e.ctrlKey;
      if (e.key === 'Escape') {
        setDidYouMean(null);
        return true;
      }
      if (e.key === 'Enter' && mod) {
        putLine(didYouMean, true);
        return true;
      }
      // Only on an empty prompt: otherwise Tab completes what is being typed.
      if (e.key === 'Tab' && !e.shiftKey && !mod && !currentLine().trim()) {
        putLine(didYouMean, false);
        return true;
      }
      return false;
    };
    inlineKeysRef.current = handler;
    return () => {
      if (inlineKeysRef.current === handler) inlineKeysRef.current = null;
    };
  });

  const background = terminalBackdrop(themeId, appTheme);
  /** Gives the terminal the keyboard after a dialog closed (once it has restored focus). */
  const refocusTerminal = () => {
    setTimeout(() => termRef.current?.focus(), 60);
  };
  /**
   * Keeps the answer to the integration prompt on the saved host (not on a quick connection,
   * nor for a container: its shell is not the host's).
   */
  const rememberIntegration = (mode: 'on' | 'off') => {
    if (!host || tab.protocol === 'container') return;
    saveHost.mutate({
      ...host,
      config: { ...host.config, ssh: { ...host.config.ssh, shellIntegration: mode } },
    });
  };
  const closeOverlay = () => {
    setOverlay(null);
    requestAnimationFrame(() => termRef.current?.focus());
  };
  /**
   * A click on a link in a block or a background block's output: a URL opens with Ctrl/⌘ (as in the terminal),
   * a file name in the editor, relative to the block's directory.
   */
  const openLinkAt = (e: ReactMouseEvent) => {
    const target = e.target as HTMLElement;
    const link = target.closest<HTMLElement>('[data-url]');
    if (link?.dataset.url && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void confirmAndOpen(link.dataset.url).finally(() => termRef.current?.focus());
      return;
    }
    // File names open in the editor, relative to the block's directory.
    const file = target.closest<HTMLElement>('[data-path]');
    const mode = currentEditorSettings().terminalLinks;
    if (!file?.dataset.path || mode === 'off') return;
    if (mode === 'modifier' && !(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    const cwd =
      file.closest<HTMLElement>('[data-cwd]')?.dataset.cwd ??
      terminalRegistry.get(tab.id)?.cwd() ??
      null;
    const m = /^(.*?)(?::(\d+)(?::(\d+))?)?$/.exec(file.dataset.path);
    void openFromTerminal(
      tab.id,
      m?.[1] ?? file.dataset.path,
      cwd,
      m?.[2] ? Number(m[2]) : undefined,
      m?.[3] ? Number(m[3]) : undefined,
    );
  };

  return (
    <InlineRoom.Provider value={makeRoom}>
      <div ref={rootRef} className="relative flex h-full min-h-0 flex-col" style={{ background }}>
        {searchOpen ? (
          <div className="glass-pop rounded-menu absolute top-2 right-3 z-10 flex max-w-[calc(100%-1.5rem)] items-center gap-1 border p-1 max-sm:left-3 max-sm:flex-wrap">
            {searchScope !== null ? (
              <button
                type="button"
                data-testid="search-scope"
                title={t('terminal.blockMenu.searchAll')}
                onClick={() => {
                  searchScopeRef.current = null;
                  setSearchScope(null);
                  runSearch('live');
                }}
                className="bg-text/[0.08] text-muted hover:text-text rounded-menu-item flex h-7 items-center gap-1 px-2 text-[11px] font-medium whitespace-nowrap"
              >
                {t('terminal.blockMenu.inBlock')}
                <X className="size-3" />
              </button>
            ) : null}
            <Input
              autoFocus
              aria-label={t('terminal.search')}
              placeholder={t('terminal.search')}
              className="rounded-menu-item h-7 w-48 min-w-0 font-mono max-sm:grow max-sm:basis-[calc(100%-5rem)]"
              spellCheck={false}
              value={searchTerm}
              onChange={(e) => {
                setSearchTerm(e.target.value);
                runSearch('live', e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') runSearch(e.shiftKey ? 'prev' : 'next');
                if (e.key === 'Escape') {
                  searchRef.current?.clearDecorations();
                  clearCardSearch();
                  setSearchOpen(false);
                  termRef.current?.focus();
                }
              }}
            />
            <span
              className="text-subtle min-w-12 text-center text-[12px] tabular-nums max-sm:mr-auto"
              aria-live="polite"
            >
              {searchTerm && searchResults
                ? searchResults.count === 0
                  ? t('terminal.searchNone')
                  : `${String(searchResults.index + 1)}/${String(searchResults.count)}`
                : ''}
            </span>
            {(
              [
                ['caseSensitive', 'Aa', t('terminal.searchCase')],
                ['wholeWord', 'ab', t('terminal.searchWord')],
                ['regex', '.*', t('terminal.searchRegex')],
              ] as const
            ).map(([key, label, title]) => (
              <button
                key={key}
                type="button"
                title={title}
                aria-label={title}
                aria-pressed={searchOpts[key]}
                onClick={() => {
                  const next = { ...searchOpts, [key]: !searchOpts[key] };
                  setSearchOpts(next);
                  runSearch('live', searchTerm, next);
                }}
                className={cn(
                  'rounded-menu-item flex h-7 min-w-7 items-center justify-center px-1 font-mono text-[12px] pointer-coarse:h-10 pointer-coarse:min-w-10',
                  searchOpts[key]
                    ? 'bg-text/[0.08] text-accent-text'
                    : 'text-muted hover:bg-text/[0.05] hover:text-text',
                  key === 'wholeWord' && 'underline decoration-dotted underline-offset-2',
                )}
              >
                {label}
              </button>
            ))}
            <Button
              size="icon-sm"
              variant="ghost"
              className="rounded-menu-item"
              aria-label={t('terminal.previous')}
              onClick={() => runSearch('prev')}
            >
              <ChevronUp className="size-4" />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              className="rounded-menu-item"
              aria-label={t('terminal.next')}
              onClick={() => runSearch('next')}
            >
              <ChevronDown className="size-4" />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              className="rounded-menu-item"
              aria-label={t('common.close')}
              onClick={() => {
                searchRef.current?.clearDecorations();
                clearCardSearch();
                setSearchOpen(false);
                termRef.current?.focus();
              }}
            >
              <X className="size-4" />
            </Button>
          </div>
        ) : null}

        <div className="relative flex min-h-0 flex-1 flex-col">
          <div
            ref={scrollRef}
            data-testid="terminal-scroll"
            data-view={viewMode}
            data-input={inputPosition}
            className={cn(
              'vp-scroll relative min-h-0 flex-1',
              blockMode ? 'overflow-x-hidden overflow-y-auto' : 'overflow-hidden',
              inputPosition !== 'classic' && 'flex flex-col',
              pinTop && 'vp-input-top',
            )}
            style={
              pinTop && stickyPrompt
                ? ({ ...blockColors, '--vp-cover': `${String(liveHeight)}px` } as CSSProperties)
                : blockColors
            }
            onWheelCapture={(e) => {
              userScrollRef.current = Date.now();
              // Whether it scrolls the blocks: not at their edge it goes towards, and not a
              // zoom. (Over the live terminal, that may take it instead: see its wheel.)
              const el = e.currentTarget;
              scrollPendingRef.current =
                !isZoomWheel(e.nativeEvent, apple) &&
                (e.deltaY < 0
                  ? el.scrollTop > 0
                  : e.deltaY > 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 1);
            }}
            onTouchMoveCapture={() => {
              userScrollRef.current = Date.now();
            }}
            onPointerDownCapture={() => {
              pointerDownRef.current = true;
            }}
            onScroll={(e) => {
              const el = e.currentTarget;
              markStuck();
              noteScrollRef.current(el);
              // Only the user scrolling (wheel, touch, the scrollbar, selecting text) leaves
              // the bottom: content growing or shrinking keeps following the prompt.
              // Typing since then takes back to the prompt (a smooth scroll still running does
              // not count).
              // The scroll a wheel makes counts however late it comes; after it, the scrolls of
              // a smooth scroll or a fling going on.
              const now = Date.now();
              const user =
                pointerDownRef.current ||
                (userScrollRef.current > lastTypedRef.current &&
                  (scrollPendingRef.current || now - userScrollRef.current < 500));
              if (!user) {
                followBottomRef.current();
                return;
              }
              scrollPendingRef.current = false;
              if (!pointerDownRef.current) userScrollRef.current = now;
              stuckRef.current = fromPrompt(el, pinTopRef.current) <= 2;
            }}
          >
            {/* Pinned to the bottom: the room above the blocks while they do not fill it. */}
            {inputPosition === 'bottom' ? <div aria-hidden className="vp-spacer" /> : null}
            {blockMode && cards.length > 0 ? (
              // The cards forward clicks and typing to the terminal, which has the keyboard.
              // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
              <div
                ref={listRef}
                role="log"
                tabIndex={-1}
                aria-label={t('terminal.blockView.label')}
                className="flex-none outline-none"
                style={roomShift}
                onMouseUp={() => {
                  const text = window.getSelection()?.toString() ?? '';
                  if (text && settingsRef.current.copyOnSelect) void writeText(text);
                }}
                onClick={openLinkAt}
                onKeyDown={(e) => {
                  const mod = e.ctrlKey || e.metaKey;
                  const selected = cardsRef.current.find((c) => c.key === selectedCardRef.current);
                  // The selected block: ↑/↓ move, Ctrl/⌘+C copies it, Escape goes back.
                  if (selected && !mod && !e.altKey && !e.shiftKey) {
                    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                      e.preventDefault();
                      stepCard(e.key === 'ArrowUp' ? -1 : 1);
                      return;
                    }
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      selectCard(null);
                      return;
                    }
                  }
                  if (
                    selected &&
                    mod &&
                    !e.shiftKey &&
                    e.key.toLowerCase() === 'c' &&
                    !window.getSelection()?.toString()
                  ) {
                    e.preventDefault();
                    copyCard(selected);
                    return;
                  }
                  // The terminal's shortcuts (find, jumping between blocks, …) work here too.
                  const { keymap, apple } = useKeymap.getState();
                  const action = actionFor(e.nativeEvent, keymap, apple, 'terminal');
                  if (action && runActionRef.current(action as TerminalAction, e.nativeEvent)) {
                    e.preventDefault();
                    return;
                  }
                  // Typing on a card types at the prompt.
                  if (mod || e.altKey) return;
                  if (e.key.length === 1 || e.key === 'Enter' || e.key === 'Backspace') {
                    e.preventDefault();
                    const term = termRef.current;
                    term?.focus();
                    term?.input(e.key === 'Enter' ? '\r' : e.key === 'Backspace' ? '\x7f' : e.key);
                  }
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  // Over a block: its menu; elsewhere the terminal's.
                  const el = (e.target as HTMLElement).closest<HTMLElement>(
                    '[data-testid="block-card"]',
                  );
                  const card = cardsRef.current.find((c) => String(c.key) === el?.dataset.key);
                  if (card && card.blockId !== null) {
                    openCardMenu(card, e.clientX, e.clientY);
                    return;
                  }
                  const text = window.getSelection()?.toString() ?? '';
                  setTermMenu({ x: e.clientX, y: e.clientY, selection: Boolean(text), text });
                }}
              >
                <BlockList
                  cards={shownCards}
                  font={cardFont}
                  scheme={cardScheme}
                  folded={folded}
                  selected={selectedCard}
                  bookmarks={bookmarks}
                  filters={filters}
                  showStatus={settings.blockStatus}
                  chips={promptChips}
                  matches={cardMatches}
                  current={currentMatch}
                  actions={cardActions}
                  listingOf={cardListing}
                />
              </div>
            ) : null}
            <div
              ref={liveRef}
              className={cn(
                'vp-live',
                blockMode && 'vp-live-blocks',
                blockMode && cards.length > 0 && 'vp-live-sep',
                stickyPrompt && 'vp-live-sticky',
                stickyPrompt && scrolledUp && 'vp-live-floating',
                liveScrolls && 'vp-live-scrolls',
              )}
              data-scrolls={liveScrolls || undefined}
              style={{
                height: blockMode && liveHeight !== null ? liveHeight : '100%',
                ...roomShift,
              }}
            >
              {held ? <HeldPrompt lines={held} font={cardFont} scheme={cardScheme} /> : null}
              {blockMode && running ? (
                <LiveHeader
                  ref={liveHeadRef}
                  prompt={running.prompt}
                  startedAt={running.startedAt}
                  font={cardFont}
                  scheme={cardScheme}
                  onClick={() => {
                    const term = termRef.current;
                    const b = blocksRef.current?.blocks().find((x) => x.id === running.id);
                    if (term && b && !b.prompt.isDisposed) term.scrollToLine(b.prompt.line);
                    term?.focus();
                  }}
                />
              ) : null}
              {/* The rows in use: taller than the live part (a long command), they scroll in it. */}
              <div
                className="vp-live-rows"
                style={{
                  height: liveScrolls
                    ? liveContent
                    : headHeight
                      ? `calc(100% - ${String(headHeight)}px)`
                      : '100%',
                  marginTop: headHeight || undefined,
                }}
              >
                {surfaceShown ? (
                  <div
                    className="vp-prompt-surface"
                    data-testid="prompt-surface"
                    role="presentation"
                    onMouseDown={(e) => surfacePointerRef.current(e.nativeEvent)}
                    onContextMenu={onTermContextMenu}
                  >
                    <div
                      ref={surfaceRef}
                      className="vp-surface-rows"
                      style={{ height: Math.ceil(surfaceShown.total * live.cell) }}
                    >
                      {surfaceShown.kind === 'chips' ? (
                        <div
                          className="vp-surface-chips"
                          data-testid="surface-chips"
                          style={{ height: live.cell }}
                        >
                          <PromptChips
                            chips={promptChips}
                            ctx={surfaceShown.ctx}
                            palette={chipPalette}
                            variant="pill"
                            style={{
                              fontFamily: cardFont.family,
                              fontSize: Math.max(10, Math.round(fontSize * 0.86)),
                            }}
                          />
                        </div>
                      ) : (
                        <PromptRows
                          lines={surfaceShown.lines}
                          font={cardFont}
                          scheme={cardScheme}
                        />
                      )}
                    </div>
                  </div>
                ) : null}
                <div
                  ref={containerRef}
                  data-testid="terminal-host"
                  className={cn('terminal-host', surfaceShown && 'vp-under-surface')}
                  style={{
                    height: paneHeight ?? '100%',
                    // Under the held prompt (hidden, not removed: it keeps the keyboard).
                    opacity: held ? 0 : undefined,
                    // Moved up by the rows that are cards, which are cut off above its top padding,
                    // and cut off under the rows shown (see `liveBottom`).
                    transform:
                      liveShift || liveOver
                        ? `translateY(${String(-(liveShift + liveOver))}px)`
                        : undefined,
                    clipPath:
                      liveShift || liveOver || liveBottom !== null
                        ? `inset(${String(LIVE_TOP_PADDING + liveShift + liveOver)}px 0 ${
                            liveBottom === null ? '0' : `calc(100% - ${String(liveBottom)}px)`
                          } 0)`
                        : undefined,
                  }}
                  onContextMenu={onTermContextMenu}
                />
              </div>
            </div>
          </div>
          <JobsBar
            jobs={jobs}
            font={cardFont}
            scheme={cardScheme}
            onStop={stopJob}
            onLinkClick={openLinkAt}
            offset={searchOpen ? 44 : sticky ? 28 : 0}
          >
            {portNotice !== null && settings.detectPorts && settings.notifyPorts && !tmux ? (
              <PortNotice tab={tab} port={portNotice} />
            ) : null}
          </JobsBar>
          {tmux ? (
            <TmuxView
              client={tmux.client}
              background={background}
              look={{
                fontFamily: fontStack,
                fontSize,
                theme: themeColors(themeId, appTheme),
                cell: { width: tmux.cell.cw, height: tmux.cell.ch },
                scrollback: settings.scrollback,
              }}
            />
          ) : null}
          {/*
            Hints, copy mode and the command editor: over the terminal's own area (its origin is
            the root's, see cellGeometry), so their bars stay above the context and keys bars.
          */}
          {hintMode ? (
            <HintOverlay
              hints={hintMode.hints}
              typed={hintMode.typed}
              geometry={hintMode.geometry}
              fontFamily={fontStack}
              fontSize={fontSize}
              onPick={pickHint}
            />
          ) : null}
          {copyMode && copyView ? (
            <CopyModeOverlay
              row={copyView.row}
              col={copyView.col}
              geometry={copyView.geometry}
              selecting={copyMode.anchor !== null}
            />
          ) : null}
          {overlay?.kind === 'composer' ? (
            <Composer
              initial={overlay.initial}
              fontFamily={fontStack}
              onInsert={(c) => putLine(c, false)}
              onRun={(c) => putLine(c, true)}
              onClose={closeOverlay}
            />
          ) : null}
        </div>
        {termMenu ? (
          <PointMenu
            x={termMenu.x}
            y={termMenu.y}
            onClose={() => {
              setTermMenu(null);
              termRef.current?.focus();
            }}
            items={[
              {
                label: t('menu.copy'),
                icon: <Copy />,
                disabled: !termMenu.selection,
                onSelect: () => {
                  const text = termMenu.text ?? selectionTextRef.current();
                  if (text) void writeText(text);
                },
              },
              {
                label: t('menu.paste'),
                icon: <ClipboardPaste />,
                onSelect: () =>
                  void readText()
                    .then((text) => {
                      if (text) pasteRef.current(text);
                    })
                    .catch(() => undefined),
              },
              {
                label: t('menu.selectAll'),
                icon: <TextSelect />,
                onSelect: () => termRef.current?.selectAll(),
              },
              { separator: true },
              {
                label: t('menu.find'),
                icon: <Search />,
                onSelect: () => runActionRef.current('search'),
              },
              {
                label: t('menu.clear'),
                icon: <Eraser />,
                onSelect: () => runActionRef.current('clear'),
              },
            ]}
          />
        ) : null}

        {dropDir ? (
          <div
            data-testid="upload-drop"
            className="border-accent bg-accent/10 pointer-events-none absolute inset-2 z-30 flex items-center justify-center rounded-[var(--radius-card)] border-2 border-dashed"
          >
            <span className="glass-pop text-text flex items-center gap-2 rounded-[10px] border px-3 py-2 text-[13px] font-medium">
              <Upload className="size-4" aria-hidden />
              {t('terminal.upload.drop', { dir: dropDir === '~' ? '~' : shortenHome(dropDir) })}
            </span>
          </div>
        ) : null}

        {bellFlash ? (
          <div
            key={bellFlash}
            aria-hidden
            className="vp-bell-flash pointer-events-none absolute inset-0 z-10"
            onAnimationEnd={() => setBellFlash(0)}
          />
        ) : null}

        {sticky && !searchOpen ? (
          <button
            type="button"
            data-testid="sticky-command"
            onClick={() => {
              const b = blocksRef.current?.blocks().find((x) => x.id === sticky.id);
              if (b) blocksRef.current?.reveal(b);
            }}
            className="glass-pop text-muted hover:text-text absolute top-0 right-4 left-2 z-10 flex h-7 items-center gap-2 truncate rounded-b-lg border border-t-0 px-3 text-left font-mono text-[12px]"
            title={t('terminal.block.jumpToCommand')}
          >
            <ArrowUpToLine className="size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1 truncate">{sticky.command}</span>
            {sticky.status === null ? (
              <span className="text-subtle flex shrink-0 items-center gap-1 font-sans text-[11px]">
                <Loader2 className="size-3 animate-spin" aria-hidden />
                {t('terminal.block.running')}
              </span>
            ) : (
              <span
                className={cn(
                  'shrink-0 font-sans text-[11px] tabular-nums',
                  sticky.failed ? 'text-danger' : 'text-success',
                )}
              >
                {sticky.status}
              </span>
            )}
          </button>
        ) : null}

        {didYouMean && !inlineAi && !overlay && anchor ? (
          <InlinePanel
            anchor={anchor}
            tone="warning"
            label={t('terminal.didYouMean')}
            testId="did-you-mean"
          >
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5">
              {/* Wraps the actions onto a second row before the command gets cut short. */}
              <div className="flex min-w-0 flex-[1_1_16rem] items-center gap-2">
                <Lightbulb className="text-warning size-4 shrink-0" aria-hidden />
                <span className="text-muted shrink-0">{t('terminal.didYouMean')}</span>
                <span className="text-muted min-w-0 truncate" title={didYouMean}>
                  <code className="text-text font-mono">{didYouMean}</code>?
                </span>
              </div>
              <div className="-mr-1 flex shrink-0 items-center gap-0.5">
                <KeyHint
                  primary
                  testId="did-you-mean-run"
                  keys={formatShortcut(platform, 'Mod+↵')}
                  label={t('terminal.run')}
                  onClick={() => putLine(didYouMean, true)}
                />
                <KeyHint
                  testId="did-you-mean-edit"
                  keys="Tab"
                  label={t('terminal.edit')}
                  onClick={() => putLine(didYouMean, false)}
                />
                <KeyHint
                  keys="Esc"
                  label={t('terminal.dismiss')}
                  onClick={() => {
                    setDidYouMean(null);
                    termRef.current?.focus();
                  }}
                />
              </div>
            </div>
          </InlinePanel>
        ) : null}

        {passwordOffer && !inlineAi && !didYouMean && !overlay && anchor ? (
          <InlinePanel
            anchor={anchor}
            tone="accent"
            label={t('terminal.password.label')}
            testId="password-offer"
          >
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5">
              <div className="flex min-w-0 flex-[1_1_16rem] items-center gap-2">
                <KeyRound className="text-accent-text size-4 shrink-0" aria-hidden />
                <span className="text-muted min-w-0 truncate">
                  {t('terminal.password.offer', { host: host?.label ?? tab.title })}
                </span>
              </div>
              <div className="-mr-1 flex shrink-0 items-center gap-0.5">
                <KeyHint
                  primary
                  testId="password-fill"
                  keys={formatShortcut(platform, 'Mod+↵')}
                  label={t('terminal.password.fill')}
                  onClick={fillPassword}
                />
                <KeyHint
                  keys="Esc"
                  label={t('terminal.dismiss')}
                  onClick={() => {
                    const buf = termRef.current?.buffer.active;
                    passwordDismissedRef.current = buf ? buf.baseY + buf.cursorY : null;
                    setPasswordOffer(false);
                    termRef.current?.focus();
                  }}
                />
              </div>
            </div>
          </InlinePanel>
        ) : null}

        {ghost && !overlay && !inlineAi && !didYouMean ? (
          <GhostText
            {...ghost}
            fontFamily={fontStack}
            fontSize={fontSize}
            color={muted?.suggestion ?? themeColors(themeId, appTheme).foreground ?? '#888888'}
            dimmed={!muted}
          />
        ) : null}

        {acView && !overlay && !inlineAi ? (
          <AutocompletePopup
            view={acView}
            onPick={(i) => acRef.current?.pick(i)}
            onHover={(i) => acRef.current?.hover(i)}
          />
        ) : null}

        {overlay?.kind === 'history' ? (
          <HistoryPopup
            hostId={tab.hostId}
            session={overlay.session}
            cwd={overlay.cwd}
            initialQuery={overlay.query}
            placement={overlay.placement}
            onPreview={
              overlay.original === null
                ? undefined
                : (c) => {
                    if (c === historyShownRef.current) return;
                    historyShownRef.current = c;
                    replaceLine(c ?? overlay.original ?? '', false);
                  }
            }
            onInsert={(c) => {
              // Already on the prompt (opened with ↑): only the list closes.
              if (c === historyShownRef.current) closeHistory();
              else putLine(c, false);
            }}
            onRun={(c) => putLine(c, true)}
            onCancel={() => {
              // The prompt as it was before ↑ put a command on it.
              if (overlay.original !== null && historyShownRef.current !== null) {
                replaceLine(overlay.original, false);
              }
              closeHistory();
            }}
            onClose={closeHistory}
          />
        ) : null}
        {[...chipRows].map(([id, { host, ctx, live }]) =>
          createPortal(
            <PromptChips
              chips={promptChips}
              ctx={ctx}
              palette={chipPalette}
              variant={live ? 'pill' : 'text'}
              style={{
                fontFamily: cardFont.family,
                fontSize: Math.max(10, Math.round(fontSize * 0.86)),
              }}
            />,
            host,
            String(id),
          ),
        )}
        {inlineAi && anchor ? (
          <InlineAi
            key={inlineAi.id}
            request={inlineAi.request}
            enabled={ai.enabled}
            sessionId={tab.sessionId}
            selection={inlineAi.selection}
            anchor={anchor}
            keysRef={inlineKeysRef}
            look={{
              fontFamily: fontStack,
              fontSize,
              // The terminal's own background, so the line reads as part of it.
              background,
            }}
            theme={inlineTheme}
            onPlace={(c) => putLine(c, false, true)}
            onRunLine={() => writeSession('\r')}
            onRestore={() => {
              const r = inlineAi.request;
              putLine(r.mode === 'ask' && r.prompt ? `# ${r.prompt}` : '', false);
            }}
            onClose={() => {
              setInlineAi(null);
              termRef.current?.focus();
            }}
            onOpenSettings={() => {
              setInlineAi(null);
              useApp.getState().setSection('settings');
            }}
          />
        ) : null}
        {blockMenu ? (
          <PointMenu
            x={blockMenu.x}
            y={blockMenu.y}
            items={blockMenu.items}
            dense
            onClose={() => setBlockMenu(null)}
          />
        ) : null}
        {integrationAsk ? (
          <IntegrationPrompt
            host={tab.title}
            shell={integrationAsk}
            saved={Boolean(host)}
            sessionId={tab.sessionId ?? null}
            onEnable={() => {
              setIntegrationAsk(false);
              rememberIntegration('on');
              integrateRef.current();
              refocusTerminal();
            }}
            onDecline={() => {
              setIntegrationAsk(false);
              rememberIntegration('off');
              refocusTerminal();
            }}
            onClose={() => {
              setIntegrationAsk(false);
              refocusTerminal();
            }}
          />
        ) : null}
        {snippetDraft !== null ? (
          <SnippetEditor
            snippet={newSnippet(snippetDraft)}
            onClose={() => {
              setSnippetDraft(null);
              termRef.current?.focus();
            }}
          />
        ) : null}

        {resumeNote ? (
          <ResumeNote
            note={resumeNote}
            onAnswer={(yes) => {
              resumeAnswerRef.current(yes);
              refocusTerminal();
            }}
            onClose={closeResumeNote}
          />
        ) : null}

        {tab.status === 'connecting' && !prompt && resumeNote?.kind !== 'ask' ? (
          <div className="pointer-events-none absolute inset-x-0 top-0 flex justify-center pt-6">
            <div className="glass-pop text-muted flex items-center gap-2 rounded-[10px] border px-3 py-1.5 text-[13px]">
              <Loader2 className="size-4 animate-spin" />
              {t('terminal.connecting', { target: tab.title })}
            </div>
          </div>
        ) : null}

        {/* Space is kept from the start so the terminal does not resize when the bar fills in. */}
        {settings.contextBar &&
        bp !== 'phone' &&
        tab.protocol !== 'serial' &&
        tab.protocol !== 'telnet' ? (
          <ContextBar view={context} vitals={settings.hostVitals ? vitals : null} />
        ) : null}

        {(tab.status === 'disconnected' || tab.status === 'error') && (
          <div
            className={cn(
              'border-border bg-surface-1 flex items-center justify-between gap-3 border-t px-4 py-2',
              tab.status === 'error' && 'bg-danger-soft',
            )}
          >
            <span className="text-muted min-w-0 truncate text-[13px]">
              {tab.status === 'error'
                ? (closedReason ?? t('terminal.connectionFailed'))
                : t('terminal.disconnected')}
            </span>
            <Button size="sm" variant="primary" onClick={() => setAttempt((a) => a + 1)}>
              <RotateCw className="size-4" />
              {t('terminal.reconnect')}
            </Button>
          </div>
        )}

        {showsAccessoryBar(bp, { mobile: platform.mobile, tauri: isTauri(), coarsePointer }) ? (
          <AccessoryBar
            onKey={(seq) => {
              writeSession(seq);
              termRef.current?.focus();
            }}
            onFontSize={(delta) => setZoom((z) => z + delta)}
          />
        ) : null}

        {prompt?.kind === 'hostKey' ? (
          <HostKeyDialog
            event={prompt.event}
            onAccept={(remember) => respond(true, { remember })}
            onReject={() => respond(false)}
          />
        ) : null}
        {prompt?.kind === 'auth' ? (
          <AuthPromptDialog
            event={prompt.event}
            onSubmit={(answers) => respond(true, { answers })}
            onCancel={() => respond(false)}
          />
        ) : null}
      </div>
    </InlineRoom.Provider>
  );
}

/**
 * Pastes `raw` (from the clipboard) into `term`, the only way text is pasted: without
 * bracketed paste marks and control characters (see `sanitizePaste`), as one paste (see
 * `pasteKeys`) that each pane it reaches takes as it can. The user sees the text and confirms
 * first when a pane takes it line by line (`whole` is false: the program does not use bracketed
 * paste and the command is not edited here, so every line break runs what is before it), and,
 * with the paste guard on, when the core rates it as a high-risk command pasted at a shell.
 */
async function safePaste(
  term: Terminal,
  raw: string,
  guard: boolean,
  whole: boolean,
): Promise<void> {
  const text = sanitizePaste(raw);
  if (!text) return;
  // Rated only where it would run: at a shell, not inside a full-screen program.
  const atShell = guard && term.buffer.active.type === 'normal';
  const risk = atShell ? await commands.termAssessRisk(text).catch(() => null) : null;
  const review = reviewPaste(text, whole, risk);
  if (review) {
    const preview = (
      <span className="bg-text/[0.06] text-text mt-2 block max-h-48 overflow-auto rounded-[6px] p-2 font-mono text-[12px] whitespace-pre">
        {visibleControls(text)}
      </span>
    );
    const ok = await askConfirm(
      review.risk
        ? {
            title: i18n.t('terminal.pasteRisk.title'),
            description: (
              <>
                {i18n.t('terminal.pasteRisk.description')}
                <span className="text-danger mt-2 block text-[12px] font-medium">
                  {i18n.t(`terminal.pasteRisk.level_${review.risk.level}`)}
                </span>
                <span className="mt-1 block">
                  {review.risk.reasons.map((r) => (
                    <span key={r} className="block text-[13px]">
                      • {r}
                    </span>
                  ))}
                </span>
                {review.runsLines ? (
                  <span className="mt-2 block">{i18n.t('terminal.pasteLines.description')}</span>
                ) : null}
                {preview}
              </>
            ),
            confirm: i18n.t('terminal.pasteRisk.confirm'),
            danger: true,
          }
        : {
            title: i18n.t('terminal.pasteLines.title', { count: review.lines }),
            description: (
              <>
                {i18n.t('terminal.pasteLines.description')}
                {preview}
              </>
            ),
            confirm: i18n.t('terminal.pasteLines.confirm'),
          },
    );
    term.focus();
    if (!ok) return;
  }
  // Typed in, as xterm's own paste is: it goes where typed keys go, in order with them.
  term.input(pasteKeys(text), true);
}
