// SPDX-License-Identifier: GPL-3.0-or-later
import type { OptionKey } from './optionKey';
import { DEFAULT_CHIPS, type ChipId } from './promptContext';
import type { TriggerRule } from './triggers';

/** Terminal preferences stored (encrypted) in the vault settings document `terminal`. */
export interface TerminalSettings {
  /** Version of the stored document (see [`migrateTerminalSettings`]). */
  version: number;
  /** A colour scheme over the app theme's own (features/terminal/themes.ts); null: the theme's. */
  theme: string | null;
  /** A font over the app theme's monospace font (a family or `asset:<id>`); null: the theme's. */
  fontFamily: string | null;
  fontSize: number;
  /** Line height, as a multiple of the font size. */
  lineHeight: number;
  /** Extra space between characters, in pixels. */
  letterSpacing: number;
  cursorStyle: 'bar' | 'block' | 'underline';
  cursorBlink: boolean;
  scrollback: number;
  brightBold: boolean;
  copyOnSelect: boolean;
  rightClickPaste: boolean;
  /** What Option does on a Mac: types the layout's characters or is Meta (see `optionKey.ts`). */
  optionKey: OptionKey;
  /**
   * Windows and Linux: Ctrl+A selects everything, Ctrl+Backspace / Ctrl+Delete delete a word
   * and Ctrl+←/→ move by word, as in a text field.
   */
  editorShortcuts: boolean;
  highlightKeywords: boolean;
  autoReconnect: boolean;
  /** What a terminal tab is called (see [`TabTitleMode`]); a renamed tab keeps its name. */
  tabTitle: TabTitleMode;
  bell: 'none' | 'visual' | 'sound';
  osc52: 'allow' | 'ask' | 'deny';
  termType: string;
  shellIntegration: boolean;
  autocomplete: boolean;
  importHistory: boolean;
  detectOs: boolean;
  /** `auto`: the suggestion list opens while typing; `tab`: only on Tab / Ctrl+Space. */
  suggestMode: 'auto' | 'tab';
  /** The rest of the best history match, dimmed after the cursor. */
  ghostText: boolean;
  /** ↑ at an empty prompt opens the command history instead of the shell's. */
  historyOnArrowUp: boolean;
  /** Colour the command line while typing. */
  syntaxHighlight: boolean;
  /** Separators, exit status and duration per command (needs shell integration). */
  commandBlocks: boolean;
  /**
   * Block rendering: finished commands leave the terminal and show as cards above it, each
   * with its prompt as a header (needs shell integration).
   */
  blockRendering: boolean;
  /** Exit status and duration at the right of each block (block rendering). */
  blockStatus: boolean;
  /**
   * When a background job ends, what it wrote becomes a background block above the prompt
   * (block rendering). While it runs, its pinned row shows it, and none of it is put between the
   * blocks (see `jobs.ts`).
   */
  endedJobOutput: boolean;
  /** Where the prompt sits in block rendering (see [`InputPosition`]). */
  inputPosition: InputPosition;
  /** Tell when a command that ran at least this many seconds finishes in the background. */
  notifyAfterSeconds: number;
  /** `# what you want` at the prompt asks the local AI (when it is on). */
  aiHashPrompt: boolean;
  /** Reopen the terminal tabs that were open, after unlocking. */
  restoreTabs: boolean;
  /** Reopened terminals show the blocks of their last session (see `savedLog.ts`). */
  restoreOutput: boolean;
  /**
   * Reopened terminals run the program that was running in them again, if it registered how
   * (`OSC 7577`, see `resume.ts`). Read by the core when a session starts: it offers the
   * session's programs to register only while this and `restoreTabs` are on.
   */
  resumePrograms: boolean;
  /** Ask in the terminal before running a program again (hosts can say otherwise). */
  resumeAsk: boolean;
  /**
   * Desktop: local terminals run in the session host and keep running when Termwire closes or
   * the vault locks; reopened tabs attach to them again. Read by the core when a local terminal
   * starts, and only while `restoreTabs` is on too.
   */
  keepRunning: boolean;
  /** Working directory, git branch and last exit status under the terminal. */
  contextBar: boolean;
  /** Extra output highlighting rules. */
  highlightRules: HighlightRule[];
  /** Ask before pasting a command the core rates as high or critical risk at a shell prompt. */
  pasteGuard: boolean;
  /** Show the notifications programs send with OSC 9 / OSC 777. */
  programNotifications: boolean;
  /**
   * Show what programs report they are doing (OSC 7501, OSC 9;4) on tabs and pane headers, and
   * the terminals that need you (see `programStatus.ts`).
   */
  programStatus: boolean;
  /** Notify when a program in a terminal you are not looking at needs you (it is blocked). */
  notifyWhenBlocked: boolean;
  /** Notify when a program in a terminal you are not looking at is done or failed. */
  notifyWhenDone: boolean;
  /** Load, CPU, memory, disk and uptime of Linux hosts in the context bar (read from /proc). */
  hostVitals: boolean;
  /**
   * Find the ports programs say they listen on in the output (`http://localhost:5173`,
   * `listening on port 3000`) and list them in the side panel (see `features/ports`).
   */
  detectPorts: boolean;
  /** Offer a port found in the output in a notice in the terminal: forward and open it. */
  notifyPorts: boolean;
  /**
   * List the ports a Linux SSH host listens on, read from `/proc/net/tcp` over the session's
   * SFTP channel while the Ports panel is open.
   */
  hostPorts: boolean;
  /** Keep an accessible copy of the output for screen readers (xterm's screen reader mode). */
  screenReader: boolean;
  /** Draw Sixel and iTerm2 (IIP) images in the terminal. */
  inlineImages: boolean;
  /** Rules that act on matching lines of output. */
  triggers: TriggerRule[];
  /** Offer the host's saved password at a password prompt (`[sudo] password for me:`). */
  passwordAutofill: boolean;
  /** Draw `tmux -CC` windows and panes natively. */
  tmuxIntegration: boolean;
  /**
   * Who draws the prompt: Termwire, with context chips above the line typed on, or
   * the shell (`PS1`). Read by the core when a session starts (needs shell integration).
   */
  prompt: 'termwire' | 'shell';
  /** The context chips of Termwire's prompt, in order. */
  promptChips: ChipId[];
}

/**
 * What a terminal tab shows as its title: `name` the saved host's label (`user@host` for a quick
 * connection), the terminal profile's name for a local shell or the port for serial; `cwd` the
 * working directory's last segment; `shell` the title the shell or program sets (OSC 0/2);
 * `program` the program running (shell integration). Each falls back to `name`.
 */
export type TabTitleMode = 'name' | 'cwd' | 'shell' | 'program';

/**
 * Where the prompt sits in block rendering ("Input position"): `classic` starts at the
 * top and follows the output down, as a plain terminal does; `bottom` keeps it at the bottom of
 * the pane with the blocks above it (newest right above it); `top` keeps it at the top with the
 * blocks under it, newest first. Full-screen programs take the whole pane in every one.
 */
export type InputPosition = 'classic' | 'bottom' | 'top';

/** A user-defined output highlighting rule. */
export interface HighlightRule {
  /** Regular expression (JavaScript syntax). */
  pattern: string;
  /** `#rrggbb`. */
  color: string;
  caseSensitive: boolean;
}

/** The version of the terminal settings document this build writes. */
export const TERMINAL_SETTINGS_VERSION = 5;

export const DEFAULT_TERMINAL_SETTINGS: TerminalSettings = {
  version: TERMINAL_SETTINGS_VERSION,
  theme: null,
  fontFamily: null,
  fontSize: 14,
  lineHeight: 1.15,
  letterSpacing: 0,
  cursorStyle: 'bar',
  cursorBlink: true,
  scrollback: 10_000,
  brightBold: true,
  copyOnSelect: false,
  rightClickPaste: false,
  optionKey: 'auto',
  editorShortcuts: true,
  highlightKeywords: true,
  autoReconnect: true,
  tabTitle: 'name',
  bell: 'visual',
  osc52: 'ask',
  termType: 'xterm-256color',
  shellIntegration: true,
  autocomplete: true,
  importHistory: false,
  detectOs: true,
  suggestMode: 'auto',
  ghostText: true,
  historyOnArrowUp: true,
  syntaxHighlight: true,
  commandBlocks: true,
  blockRendering: true,
  blockStatus: false,
  endedJobOutput: false,
  inputPosition: 'bottom',
  notifyAfterSeconds: 10,
  aiHashPrompt: true,
  contextBar: false,
  restoreTabs: false,
  restoreOutput: true,
  resumePrograms: true,
  resumeAsk: false,
  keepRunning: true,
  highlightRules: [],
  pasteGuard: true,
  programNotifications: true,
  programStatus: true,
  notifyWhenBlocked: true,
  notifyWhenDone: true,
  hostVitals: true,
  detectPorts: true,
  notifyPorts: true,
  hostPorts: true,
  screenReader: false,
  inlineImages: true,
  triggers: [],
  passwordAutofill: true,
  tmuxIntegration: true,
  prompt: 'termwire',
  promptChips: DEFAULT_CHIPS,
};

/**
 * The stored terminal settings brought up to date, or `null` when they are.
 *
 * Version 1 documents hold every setting with the defaults of their time (saving a change saved
 * them all), so defaults changed since were frozen in: the cursor (now a bar) comes along; a
 * deliberate choice of the old default is reset once.
 */
export function migrateTerminalSettings(
  stored: Record<string, unknown>,
): Record<string, unknown> | null {
  const version = typeof stored.version === 'number' ? stored.version : 1;
  if (version >= TERMINAL_SETTINGS_VERSION) return null;
  const next: Record<string, unknown> = { ...stored, version: TERMINAL_SETTINGS_VERSION };
  if (version < 2 && next.cursorStyle === 'block') next.cursorStyle = 'bar';
  // Version 3: the context bar is off by default (it was on, and stored as such).
  if (version < 3 && next.contextBar === true) next.contextBar = false;
  // Version 4: the colour scheme and font follow the app theme unless chosen. The old defaults
  // (stored as such) mean "the theme's".
  if (version < 4) {
    if (next.theme === 'pulse') next.theme = null;
    if (next.fontFamily === 'JetBrains Mono') next.fontFamily = null;
  }
  // Version 5: "Option as Meta" (on by default, so stored as on by everyone who kept it)
  // became a choice whose default types the layout's characters (`|` on Option+7) and is Meta
  // for the rest. Turned off, it was a choice: Option types characters.
  if (version < 5 && 'optionAsMeta' in next) {
    next.optionKey = next.optionAsMeta === false ? 'characters' : 'auto';
    delete next.optionAsMeta;
  }
  return next;
}
