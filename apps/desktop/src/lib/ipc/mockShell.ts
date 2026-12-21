// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A tiny fake shell used by the browser mock backend so terminal UI can be developed, tested
 * and screenshotted without a real server. It is never part of the Tauri runtime path.
 */
import { findPorts } from '../../features/ports/detect';
import { KEY_SETS, PUT_PART, type IntegrationKeys } from '../../features/terminal/integrationKeys';
import type { ContainerPlace, ContainerRef, SessionEvent } from './index';
import { ConPtyScreen } from './mockConpty';
import { encodeFrame } from '../../features/terminal/outputFlow';
import {
  mockCopyContent,
  mockCreateFile,
  mockMakeDir,
  mockExists,
  mockIsDir,
  mockList,
  mockRemoveTree,
  type MockFsSource,
} from './mockFs';
import { mockStatusOutput, mockStatusSeen } from './mockStatus';
import { servingHere } from './mockPorts';
import { MockTmux } from './mockTmux';

interface MockChannel {
  /** Events, and output raw as the core sends it (see `outputFlow.ts`). */
  onmessage: (msg: SessionEvent | ArrayBuffer) => void;
}

interface FakeSession {
  channel: MockChannel;
  line: string;
  host: string;
  /** The saved host it is connected to (`null`: a local shell or another place). */
  hostId: string | null;
  user: string;
  cwd: string;
  /** The mock file system the shell's commands see. */
  files: MockFsSource;
  /** What ends the prompt: `$`, or `#` for root in a container. */
  sigil: string;
  /** A container's logs, followed: what is typed goes nowhere. */
  logs: boolean;
  /** Inside an escape sequence sent by the terminal. */
  escape: boolean;
  /** The escape sequence being read (after ESC). */
  seq: string;
  /** Shell integration nonce, appended to reported command lines. */
  nonce: string;
  /** A `sudo` command waiting for its password (typed without echo). */
  sudo: string | null;
  /** `tmux -CC` in control mode: what is typed are tmux commands. */
  tmux: MockTmux | null;
  /** `tail -f` printing a line now and then until Ctrl+C. */
  follow: ReturnType<typeof setInterval> | null;
  /** Ports the server running in a local shell listens on until it stops (`serve`). */
  serving: number[];
  /**
   * The session offers programs to register how to resume them (`OSC 7577`; the core gives the
   * shell a token when the settings say so).
   */
  resumes: boolean;
  /** A (stand-in) editor runs, full screen, until `:q`: it registered itself for resuming. */
  editor: boolean;
  /** Background blocks running, by id (see [`startJob`]). */
  jobs: Map<string, MockJob>;
  /**
   * After the key that empties the line in PowerShell (see `integrationKeys.ts`): the command
   * put into it follows as data keys, up to the key that runs the line; the half bytes they
   * stood for so far.
   */
  pending: { what: 'put'; got: number[] } | null;
  /** Played by a test (see [`mockScriptedShell`]): what is typed, unanswered. */
  scripted: string[] | null;
  /**
   * Whether the shell emits integration marks. [`PLAIN_SHELLS`] start without them until the
   * loader is typed: its start line, then script lines up to a lone `.`.
   */
  marks: boolean;
  loading: 'script' | null;
  /** Termwire draws the prompt: the scripts' empty line, and what its chips show. */
  chips: boolean;
  /**
   * A local shell on Windows: it runs through ConPTY, whose view of the screen this is (it
   * paints the screen again on a resize), and answers as PowerShell does.
   */
  screen: ConPtyScreen | null;
  /** The shell waits at its prompt (it draws the line typed on again on a resize). */
  prompted: boolean;
  /**
   * The command just run ends this many ms after its output (its end mark and the next prompt
   * in a frame of their own, as through ConPTY); 0: right away.
   */
  late: number;
  /**
   * PowerShell's Clear-Host ran: ConPTY passes the next prompt's marks on first and paints the
   * cleared screen after them (escape sequences go through at once, the screen in its next frame).
   */
  cleared: boolean;
  /**
   * Through ConPTY: what the shell writes is collected here and passed on as one frame (see
   * `framed`); `null` otherwise.
   */
  frame: string | null;
  /** Where the cursor is in `line`, and on which of its lines on screen (as readline keeps it). */
  cursor: number;
  row: number;
  /** The terminal's width (a line wider than it takes more rows). */
  cols: number;
  /**
   * The shell asked the terminal where its cursor is (`ESC [ 6 n`) and reads the answer before
   * its first prompt: what came so far (`null`: not asking).
   */
  query: string | null;
  /** What the shell wrote, without escape sequences (the last lines): for `tw capture`. */
  transcript: string;
  /** A `tw` control command the app answers: its exit status, once it has (see `setMockControl`). */
  waiting: Promise<number> | null;
  /** A local terminal in the (mock) session host: its id there (see `mockHostedList`). */
  hostedId: string | null;
}

/** A local terminal in the mock session host: it keeps running with no tab attached. */
interface HostedTerminal {
  session: FakeSession;
  /** The vault it belongs to. */
  owner: string;
  label: string;
  startedAt: number;
  /** The app session attached to it, if one is. */
  attached: string | null;
  /** What it wrote (the newest part), shown again on attaching, as the host keeps its screen. */
  transcript: string;
}

/** How much of a hosted terminal's output the mock keeps to show again. */
const TRANSCRIPT_MAX = 64 * 1024;
const hosted = new Map<string, HostedTerminal>();

/** The vault and settings the mock session host follows (see `mockSessionOpen`). */
export interface MockHosting {
  /** The open vault. */
  owner: () => string;
  /** New local terminals run in the host ("Keep local terminals running"). */
  keep: () => boolean;
}

/** The password `sudo` accepts in the mock (the one saved for every mock host). */
export const MOCK_SUDO_PASSWORD = 'hunter22';

const sessions = new Map<string, FakeSession>();
const enc = new TextEncoder();

function b64(s: string): string {
  const bytes = enc.encode(s);
  let bin = '';
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin);
}

/** What the shell writes (through ConPTY's buffer on Windows). */
function out(s: FakeSession, text: string) {
  s.screen?.write(text);
  if (s.frame !== null) s.frame += text;
  else send(s, text);
}

/**
 * Runs `f`; through ConPTY (Windows), what it writes comes as one frame, as ConPTY's renderer
 * passes on what the console drew: the cursor hidden while it paints, then put where the
 * console has it (`CSI row;col H`) and shown again. As after PSReadLine accepts a line: it
 * writes a line break, and ConPTY passes on `CSI ?25l`, CR LF, `CSI row;1H` and `CSI ?25h`.
 */
function framed(s: FakeSession, f: () => void) {
  if (!s.screen || s.frame !== null) {
    f();
    return;
  }
  s.frame = '';
  try {
    f();
  } finally {
    const text = s.frame;
    s.frame = null;
    if (text) {
      const { x, y } = s.screen.cursor();
      send(s, `\x1b[?25l${text}\x1b[${String(y + 1)};${String(x + 1)}H\x1b[?25h`);
    }
  }
}

function send(s: FakeSession, text: string) {
  s.transcript = (s.transcript + plain(text)).slice(-16_000);
  if (s.hostedId) {
    const h = hosted.get(s.hostedId);
    if (h) h.transcript = (h.transcript + text).slice(-TRANSCRIPT_MAX);
  }
  s.channel.onmessage(encodeFrame(enc.encode(text)));
  // The core reads the output for program status (after it passes it on).
  mockStatusOutput(s.channel, text);
  outputHook?.(text);
}

/** `text` without escape sequences and carriage returns. */
function plain(text: string): string {
  return (
    text
      // eslint-disable-next-line no-control-regex -- escape sequences are what goes
      .replace(/\x1b\][^\x07]*\x07|\x1b\[[0-9;?]*[A-Za-z~]|\x1b./g, '')
      .replace(/\r/g, '')
  );
}

/** The ports a local shell's server listens on from now on (none: it stopped). */
function serveHere(s: FakeSession, ports: number[]) {
  for (const p of s.serving) servingHere.delete(p);
  s.serving = ports;
  for (const p of ports) servingHere.add(p);
}

/** A `tw` control command (`tw run`, `tw capture`, …) typed in a mock shell. */
export interface MockControlCall {
  /** The session it was typed in. */
  session: string;
  /** The shell's host (`localhost` for a local one). */
  host: string;
  /** Its saved host's id, if it is one. */
  hostId: string | null;
  /** The arguments after `tw`. */
  argv: string[];
  /** Prints to the terminal (`\n` becomes CR LF). */
  write: (text: string) => void;
}

/** Answers `tw` control commands in the mock (the app's side, see `mockControl.ts`). */
let controlHook: ((call: MockControlCall) => Promise<number>) | null = null;

/** The commands of `tw` the app answers (the rest open files). */
const CONTROL_COMMANDS = ['run', 'send', 'key', 'keys', 'capture', 'wait', 'events', 'ls'];

export function setMockControl(f: ((call: MockControlCall) => Promise<number>) | null): void {
  controlHook = f;
}

/** The last `lines` lines mock session `id` showed, `null` if it is not open. */
export function mockTranscript(id: string, lines: number): string | null {
  const s = sessions.get(id);
  if (!s) return null;
  const all = s.transcript.replace(/\n+$/, '').split('\n');
  return all.slice(-lines).join('\n');
}

/** Whether mock session `id` waits at its prompt. */
export function mockAtPrompt(id: string): boolean {
  return sessions.get(id)?.prompted ?? false;
}

/** Called as each piece of output reaches the app (see `mockOnOutput`). */
let outputHook: ((text: string) => void) | null = null;

/**
 * Calls `f` with each piece of output a session sends, right after the app got it (before the
 * terminal parsed it): `window.__mockOnOutput(f)` in tests, to act at that moment. `null` stops.
 */
export function mockOnOutput(f: ((text: string) => void) | null): void {
  outputHook = f;
}

/** Shell integration marks, as Termwire's bash/zsh scripts emit them. */
const OSC = (body: string) => `\x1b]${body}\x07`;

const promptText = (s: FakeSession) =>
  `\x1b[1;32m${s.user}@${s.host}\x1b[0m:\x1b[1;34m${s.cwd}\x1b[0m${s.sigil} ${mark(s, 'B')}`;
/**
 * The keys the scripts bind (see `integrationKeys.ts`): PowerShell's, keys a keyboard has, or
 * bash's, keys no keyboard sends. Reported at each prompt, before the editor's mark.
 */
const keySet = (s: FakeSession): IntegrationKeys => (s.screen ? KEY_SETS.ps : KEY_SETS.csi);
/**
 * As the scripts in editor mode (`TERMWIRE_EDITOR=1`): Termwire edits the line, each drawing of
 * the prompt marked where it starts. `?editor=0`: without it.
 */
const editorMode = (_s: FakeSession) =>
  new URLSearchParams(window.location.search).get('editor') !== '0';
const editorMark = (s: FakeSession) =>
  OSC(`633;P;Keys=${s.nonce};${keySet(s).name}`) +
  (editorMode(s) ? OSC(`633;P;Editor=${s.nonce}${s.screen ? ';paints' : ''}`) : '');
/** A prompt or command mark: OSC 633 from PowerShell's integration, OSC 133 from the others. */
const mark = (s: FakeSession, kind: string) => OSC(`${s.screen ? '633' : '133'};${kind}`);
const drawMark = (s: FakeSession) => (editorMode(s) ? OSC('133;P;k=i') : '');
/** The prompt as it shows (without colours and marks). */
const visiblePrompt = (s: FakeSession) => `${s.user}@${s.host}:${s.cwd}${s.sigil} `;
/**
 * How the integration takes a new line in the command (bash: its key, PowerShell: Alt+Enter)
 * and, in PowerShell, its continuation prompt.
 */
const lineMarks = (s: FakeSession) =>
  s.screen
    ? `${OSC('633;P;Newline=alt')}${OSC(`633;P;Continuation=${continuation(s)}`)}`
    : OSC('633;P;Newline=key');

/** `p` as an absolute path: `~` is the user's home, relative paths start at the cwd. */
function absolute(s: FakeSession, p: string): string {
  const home = `/home/${s.user}`;
  const cwd = s.cwd === '~' ? home : s.cwd.startsWith('~/') ? `${home}${s.cwd.slice(1)}` : s.cwd;
  if (p === '~') return home;
  if (p.startsWith('~/')) return `${home}${p.slice(1)}`;
  const raw = p.startsWith('/') ? p : `${cwd}/${p}`;
  const out: string[] = [];
  for (const part of raw.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return `/${out.join('/')}`;
}

/** What PowerShell draws before each line of a command after the first (`>> `). */
const continuation = (s: FakeSession) => (s.screen && !s.chips ? '>> ' : '');

/** Where offset `i` of the line is on screen: its row (from the first) and column. */
function place(s: FakeSession, i: number): { row: number; col: number } {
  const lines = s.line.slice(0, i).split('\n');
  const row = lines.length - 1;
  const start = row > 0 ? continuation(s).length : s.chips ? 0 : visiblePrompt(s).length;
  return { row, col: start + (lines[row]?.length ?? 0) };
}

/** Moves the cursor to offset `i` of the line, as the arrow keys do. */
function moveTo(s: FakeSession, i: number) {
  const from = place(s, s.cursor);
  const to = place(s, i);
  let o = '';
  if (to.row < from.row) o += `\x1b[${String(from.row - to.row)}A`;
  if (to.row > from.row) o += `\x1b[${String(to.row - from.row)}B`;
  o += `\r${to.col > 0 ? `\x1b[${String(to.col)}C` : ''}`;
  s.cursor = i;
  s.row = to.row;
  out(s, o);
}

/** Draws the line again from where it starts, with the cursor at `s.cursor`. */
function redrawLine(s: FakeSession) {
  const start = place(s, 0).col;
  let o = s.row > 0 ? `\x1b[${String(s.row)}A` : '';
  o += `\r${start > 0 ? `\x1b[${String(start)}C` : ''}\x1b[J`;
  o += s.line.split('\n').join(`\r\n${continuation(s)}`);
  const end = place(s, s.line.length);
  const at = place(s, s.cursor);
  if (end.row > at.row) o += `\x1b[${String(end.row - at.row)}A`;
  o += `\r${at.col > 0 ? `\x1b[${String(at.col)}C` : ''}`;
  s.row = at.row;
  out(s, o);
}

/** Types `text` at the cursor (a line break with Shift+Enter). */
function insert(s: FakeSession, text: string) {
  s.cursor = Math.min(s.cursor, s.line.length);
  const atEnd = s.cursor === s.line.length;
  s.line = s.line.slice(0, s.cursor) + text + s.line.slice(s.cursor);
  s.cursor += text.length;
  if (s.sudo !== null) return;
  if (!atEnd) redrawLine(s);
  else if (text.includes('\n')) {
    // Each line after the first on a row of its own, after the continuation prompt.
    const lines = text.split('\n');
    s.row += lines.length - 1;
    out(s, lines.join(`\r\n${continuation(s)}`));
  } else out(s, text);
}

/** Deletes `n` characters at offset `at` of the line (Backspace, Delete). */
function remove(s: FakeSession, at: number) {
  if (at < 0 || at >= s.line.length) return;
  const simple = at === s.line.length - 1 && s.cursor === s.line.length && s.line[at] !== '\n';
  s.line = s.line.slice(0, at) + s.line.slice(at + 1);
  if (s.cursor > at) s.cursor -= 1;
  if (simple) out(s, '\b \b');
  else redrawLine(s);
}

function prompt(s: FakeSession) {
  // What was typed before the prompt (while the shell started or a command ran) waits for
  // readline, which reads it once its prompt is drawn: the line then, the cursor at its end.
  const ahead = s.line;
  s.line = '';
  drawPrompt(s);
  if (ahead) insert(s, ahead);
}

/** The prompt, with the marks and reports of the integration where the shell has it. */
function drawPrompt(s: FakeSession) {
  s.prompted = true;
  s.cursor = 0;
  s.row = 0;
  const path = absolute(s, '.');
  if (!s.marks) {
    out(s, `${s.user}@${s.host}:${s.cwd}${s.sigil} `);
    return;
  }
  if (s.chips) {
    // As the scripts with TERMWIRE_PROMPT: what the chips show, an empty line for them.
    const shell = s.screen ? 'powershell' : 'bash';
    const props = { User: s.user, Host: s.host, Shell: shell, Git: 'main', GitChanges: '2' };
    const report = Object.entries(props)
      .map(([k, v]) => OSC(`633;P;${k}=${v}`))
      .join('');
    // `?conpty=1`: the prompt mark after the empty line, as Windows' ConPTY can pass it on.
    const conpty = new URLSearchParams(window.location.search).get('conpty') === '1';
    // PowerShell's script names the shell again after the prompt mark (which forgets it).
    const marks = `${mark(s, 'A')}${s.screen ? `${OSC('633;P;Shell=powershell')}${editorMark(s)}` : editorMark(s)}${lineMarks(s)}`;
    // What the chips show comes after the prompt mark (git takes a while): in PowerShell once
    // reading the line starts.
    const bash = s.screen ? '' : report;
    const after = s.screen ? report : '';
    if (s.screen && s.cleared) {
      s.cleared = false;
      out(s, `${OSC(`7;file://${s.host}${path}`)}${marks}${drawMark(s)}${mark(s, 'B')}`);
      out(s, `\x1b[H\x1b[2J\r\n\r\n${after}`);
      return;
    }
    out(
      s,
      `${OSC(`7;file://${s.host}${path}`)}${conpty ? `\r\n\r\n${marks}${bash}` : `${marks}${bash}${drawMark(s)}\r\n\r\n`}${mark(s, 'B')}${after}`,
    );
    return;
  }
  out(
    s,
    `${OSC(`7;file://${s.host}${path}`)}${mark(s, 'A')}${editorMark(s)}${lineMarks(s)}${drawMark(s)}${promptText(s)}`,
  );
}

/** The prompt drawn again where the line starts, with the line (readline's redraw). */
function drawPromptAgain(s: FakeSession) {
  // Termwire's prompt in editor mode: all of it, from its first row (the chips' rows above).
  if (s.chips && editorMode(s)) {
    out(s, `\x1b[2A\r${drawMark(s)}\x1b[K\r\n\x1b[K\r\n\x1b[K${mark(s, 'B')}${s.line}`);
    return;
  }
  out(s, `\r\x1b[K${drawMark(s)}${s.chips ? mark(s, 'B') : promptText(s)}${s.line}`);
}

/**
 * The key the scripts in editor mode bind to reporting the line (`TAKE_KEY`): its text, with
 * the nonce, then the line emptied and the prompt drawn again (as bash does).
 */
function takeLine(s: FakeSession, run = false, flag = run ? ';run' : '') {
  const text = s.line.replace(/\\/g, '\\x5c').replace(/;/g, '\\x3b').replace(/\n/g, '\\x0a');
  if (s.screen) {
    // PowerShell's script reports it and empties PSReadLine's line (RevertLine), which draws
    // the line again: the prompt stays.
    out(s, OSC(`633;P;Line=${s.nonce};${text}${flag}`));
    s.line = '';
    s.cursor = 0;
    redrawLine(s);
    return;
  }
  // As bash (readline) clears the line before a key's command runs: every row it takes on
  // screen, a line wider than the terminal too, up to the prompt's last row.
  const up = rowsUp(s);
  s.line = '';
  s.cursor = 0;
  s.row = 0;
  out(s, `\r\x1b[K${'\r\x1b[A\x1b[K'.repeat(up)}\r${OSC(`633;P;Line=${s.nonce};${text}${flag}`)}`);
  drawPromptAgain(s);
}

/**
 * How many rows the cursor is below the row the line starts on (the prompt's last row): its
 * lines', and those each takes where it is wider than the terminal.
 */
function rowsUp(s: FakeSession): number {
  const lines = s.line.slice(0, s.cursor).split('\n');
  let up = 0;
  lines.forEach((text, i) => {
    const start = i > 0 ? continuation(s).length : s.chips ? 0 : visiblePrompt(s).length;
    const width = start + text.length;
    if (i < lines.length - 1) up += Math.max(1, Math.ceil(width / s.cols));
    // The cursor stays on a full row's last column until something is written after it.
    else up += Math.floor(Math.max(0, width - 1) / s.cols);
  });
  return up;
}

/**
 * The key the scripts in editor mode bind to running the line (Enter only reports it), as one
 * character while the keys are read (from the Unicode private use area).
 */
const ACCEPT_CHAR = '\uf8ff';

/**
 * A data key came: its half byte goes to the command put into the line (after the key that
 * empties it; none: it does nothing).
 */
function dataKey(s: FakeSession, n: number) {
  const p = s.pending;
  if (!p) return;
  p.got.push(n);
  // A command comes in parts of PUT_PART keys, each acknowledged (see `commandParts`).
  if (p.got.length % PUT_PART === 0) {
    out(s, OSC(`633;P;Got=${s.nonce};${String(p.got.length)}`));
  }
}

/**
 * The command put into PowerShell's line as data keys (its length in bytes as 8 half bytes, then
 * its UTF-8 bytes): `null` unless all of it came.
 */
function takePut(s: FakeSession): string | null {
  const p = s.pending;
  s.pending = null;
  if (p?.what !== 'put' || p.got.length < 8) return null;
  const length = p.got.slice(0, 8).reduce((v, n) => v * 16 + n, 0);
  if (p.got.length !== 8 + 2 * length) return null;
  const bytes = new Uint8Array(length);
  bytes.forEach((_, i) => (bytes[i] = (p.got[8 + 2 * i] ?? 0) * 16 + (p.got[9 + 2 * i] ?? 0)));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** Hosts whose shell has no integration of its own (a quick connection and a saved host). */
const PLAIN_SHELLS = ['gateway', 'raspberry-pi'];

const MOTD = (host: string) =>
  [
    '',
    `\x1b[1mWelcome to ${host}\x1b[0m (GNU/Linux 6.8.0-49-generic x86_64)`,
    '',
    ' * System load:  0.08              Processes:             142',
    ' * Usage of /:   37.4% of 78.15GB  Users logged in:       1',
    ' * Memory usage: 23%               IPv4 address for eth0: 10.20.1.11',
    '',
    '\x1b[33m3 updates can be applied immediately.\x1b[0m',
    '',
  ].join('\r\n');

/** Most of bash's `help` (two columns, wider than half a screen, taller than one). */
const BASH_HELP = [
  'GNU bash, version 5.2.21(1)-release (x86_64-pc-linux-gnu)',
  "These shell commands are defined internally.  Type `help' to see this list.",
  "Type `help name' to find out more about the function `name'.",
  "Use `info bash' to find out more about the shell in general.",
  "Use `man -k' or `info' to find out more about commands not in this list.",
  '',
  'A star (*) next to a name means that the command is disabled.',
  '',
  // Two columns; bash cuts the first with `>` where it goes on.
  ...[
    ['job_spec [&]', 'history [-c] [-d offset] [n] or history -anr>'],
    ['(( expression ))', 'if COMMANDS; then COMMANDS; [ elif COMMANDS;>'],
    ['. filename [arguments]', 'jobs [-lnprs] [jobspec ...] or jobs -x comma>'],
    [':', 'kill [-s sigspec | -n signum | -sigspec] pid>'],
    ['[ arg... ]', 'let arg [arg ...]'],
    ['[[ expression ]]', 'local [option] name[=value] ...'],
    ['alias [-p] [name[=value] ... ]', 'logout [n]'],
    ['bg [job_spec ...]', 'mapfile [-d delim] [-n count] [-O origin] [->'],
    ['bind [-lpsvPSVX] [-m keymap] [-f filename] [->', 'popd [-n] [+N | -N]'],
    ['break [n]', 'printf [-v var] format [arguments]'],
    ['builtin [shell-builtin [arg ...]]', 'pushd [-n] [+N | -N | dir]'],
    ['caller [expr]', 'pwd [-LP]'],
    [
      'case WORD in [PATTERN [| PATTERN]...) COMMAND>',
      'read [-ers] [-a array] [-d delim] [-i text] >',
    ],
    ['cd [-L|[-P [-e]] [-@]] [dir]', 'readarray [-d delim] [-n count] [-O origin] >'],
    ['command [-pVv] command [arg ...]', 'readonly [-aAf] [name[=value] ...] or readon>'],
    ['compgen [-abcdefgjksuv] [-o option] [-A ac>', 'return [n]'],
    [
      'complete [-abcdefgjksuv] [-pr] [-DEI] [-o o>',
      'select NAME [in WORDS ... ;] do COMMANDS; do>',
    ],
    ['compopt [-o|+o option] [-DEI] [name ...]', 'set [-abefhkmnptuvxBCEHPT] [-o option-name] >'],
    ['continue [n]', 'shift [n]'],
    ['coproc [NAME] command [redirections]', 'shopt [-pqsu] [-o] [optname ...]'],
    ['declare [-aAfFgiIlnrtux] [name[=value] ...] >', 'source filename [arguments]'],
    ['dirs [-clpv] [+N] [-N]', 'suspend [-f]'],
    ['disown [-h] [-ar] [jobspec ... | pid ...]', 'test [expr]'],
    ['echo [-neE] [arg ...]', 'time [-p] pipeline'],
    ['enable [-a] [-dnps] [-f filename] [name ...]', 'times'],
    ['exec [-cl] [-a name] [command [argument ...]>', 'true'],
    ['exit [n]', 'type [-afptP] name [name ...]'],
    ['export [-fn] [name[=value] ...] or export -p', 'typeset [-aAfFgiIlnrtux] name[=value] ...'],
    ['false', 'ulimit [-SHabcdefiklmnpqrstuvxPRT] [limit]'],
    ['fc [-e ename] [-lnr] [first] [last] or fc ->', 'umask [-p] [-S] [mode]'],
    ['fg [job_spec]', 'unalias [-a] name [name ...]'],
    ['for NAME [in WORDS ... ] ; do COMMANDS; don>', 'unset [-f] [-v] [-n] [name ...]'],
    ['for (( exp1; exp2; exp3 )); do COMMANDS; do>', 'until COMMANDS; do COMMANDS-2; done'],
    [
      'function name { COMMANDS ; } or name () { C>',
      'variables - Names and meanings of some shell>',
    ],
    ['getopts optstring name [arg ...]', 'wait [-fn] [-p var] [id ...]'],
    ['hash [-lr] [-p pathname] [-dt] [name ...]', 'while COMMANDS; do COMMANDS-2; done'],
    ['help [-dms] [pattern ...]', '{ COMMANDS ; }'],
    ['eval [arg ...]', 'trap [-lp] [[arg] signal_spec ...]'],
  ].map(([a = '', b = '']) => ` ${(a.length > 43 ? `${a.slice(0, 42)}>` : a).padEnd(44)}${b}`),
];

/** A background block of the mock core: a command in a hidden shell (see [`startJob`]). */
interface MockJob {
  id: string;
  command: string;
  cwd: string;
  startedAt: number;
  /** What it wrote (the newest part): its screen, shown again on attaching to its terminal. */
  written: string;
  /** Its timers, cleared when it ends. */
  timers: Set<ReturnType<typeof setTimeout>>;
  interrupted: boolean;
  /** It ignores Ctrl+C (`trap '' INT`): only a kill ends it. */
  deaf: boolean;
  interrupt: () => void;
  kill: () => void;
}

let jobCount = 0;

/**
 * The commands of `line` sent to the background (each ending in a `&` of the line itself, not
 * `&&`, a redirection or one in quotes or brackets), and what is left of it to run here.
 */
function splitBackground(line: string): { background: string[]; rest: string } {
  const background: string[] = [];
  let start = 0;
  let quote = '';
  let depth = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line.charAt(i);
    if (quote) {
      if (c === quote) quote = '';
      continue;
    }
    if (c === "'" || c === '"') quote = c;
    else if (c === '(' || c === '{') depth++;
    else if (c === ')' || c === '}') depth = Math.max(0, depth - 1);
    else if (c === '&' && depth === 0) {
      if (line.charAt(i + 1) === '&') {
        i++;
        continue;
      }
      if (/[<>|]/.test(line.charAt(i - 1)) || line.charAt(i + 1) === '>') continue;
      const part = line.slice(start, i).trim();
      if (part) background.push(part);
      start = i + 1;
    }
  }
  return { background, rest: line.slice(start) };
}

/** What a background block's program does: it writes, waits and ends. */
interface JobIo {
  write: (text: string) => void;
  after: (ms: number, f: () => void) => void;
  end: (code: number) => void;
  /** From now on Ctrl+C does nothing (`trap '' INT`). */
  ignoreInterrupt: () => void;
}

/** A dev server (`pnpm dev`): Vite's banner, then a line now and then until it is stopped. */
function devServer(io: JobIo, pnpm: boolean) {
  const time = () => new Date().toTimeString().slice(0, 8);
  if (pnpm) io.write('\r\n> web@0.4.2 dev /home/you/web\r\n> vite\r\n\r\n');
  io.after(400, () => {
    io.write(
      '\r\n  \x1b[32m\x1b[1mVITE\x1b[22m v6.0.7\x1b[39m  \x1b[2mready in \x1b[0m\x1b[1m412\x1b[22m\x1b[2m ms\x1b[22m\r\n\r\n' +
        '  \x1b[32m➜\x1b[39m  \x1b[1mLocal\x1b[22m:   \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[39m\r\n' +
        '  \x1b[32m➜\x1b[39m  \x1b[1mNetwork\x1b[22m: \x1b[2muse \x1b[22m\x1b[1m--host\x1b[22m\x1b[2m to expose\x1b[22m\r\n',
    );
    const files = ['src/App.tsx', 'src/main.tsx', 'src/index.css', 'src/routes/home.tsx'];
    let n = 0;
    const tick = () => {
      const file = files[n % files.length] ?? '';
      n += 1;
      io.write(
        n % 5 === 0
          ? `\x1b[2m${time()}\x1b[22m \x1b[36m\x1b[1m[vite]\x1b[22m\x1b[39m \x1b[33mpage reload \x1b[39m\x1b[2m${file}\x1b[22m\r\n`
          : `\x1b[2m${time()}\x1b[22m \x1b[36m\x1b[1m[vite]\x1b[22m\x1b[39m \x1b[32mhmr update \x1b[39m\x1b[2m/${file}\x1b[22m\r\n`,
      );
      io.after(900, tick);
    };
    io.after(900, tick);
  });
}

/** A build (`make build`): a progress bar drawn again in place, then its result. */
function build(io: JobIo) {
  io.write('\x1b[1mBuilding\x1b[22m termwire (release)\r\n');
  let done = 0;
  const step = () => {
    done += 10;
    const bar = `${'█'.repeat(done / 5)}${'░'.repeat(20 - done / 5)}`;
    io.write(`\r\x1b[36m${bar}\x1b[39m ${String(done).padStart(3)}%`);
    if (done < 100) io.after(150, step);
    else {
      io.write('\r\n\x1b[32m✓\x1b[39m built in \x1b[1m1.6s\x1b[22m\r\n');
      io.end(0);
    }
  };
  io.after(150, step);
}

/** Tests that fail (`npm test`). */
function failingTests(io: JobIo) {
  io.write('\x1b[1m RUN \x1b[22m v3.2.4 /home/you/web\r\n\r\n');
  io.after(500, () => {
    io.write(' \x1b[32m✓\x1b[39m src/format.test.ts \x1b[2m(12 tests)\x1b[22m\r\n');
    io.write(
      ' \x1b[31m❯\x1b[39m src/parse.test.ts \x1b[2m(4 tests | \x1b[22m\x1b[31m1 failed\x1b[39m\x1b[2m)\x1b[22m\r\n',
    );
    io.write(
      '\r\n\x1b[31m\x1b[1m Test Files \x1b[22m 1 failed\x1b[39m | \x1b[32m1 passed\x1b[39m\r\n',
    );
    io.end(1);
  });
}

/**
 * Anything else: `;`-separated `sleep`, `echo`, `true`, `false`, `exit N` and `trap '' INT`,
 * one after the other.
 */
function script(io: JobIo, command: string) {
  const steps = command
    .replace(/^\((.*)\)$/s, '$1')
    .split(';')
    .map((p) => p.trim())
    .filter(Boolean);
  let code = 0;
  const next = () => {
    const step = steps.shift();
    if (step === undefined) {
      io.end(code);
      return;
    }
    const [name = '', ...args] = step.split(/\s+/);
    const rest = step.slice(name.length).trim();
    if (name === 'sleep') {
      io.after(Number(args[0] ?? '1') * 1000, next);
      return;
    }
    if (name === 'echo') {
      io.write(`${rest.replace(/^(['"])(.*)\1$/, '$2')}\r\n`);
      code = 0;
    } else if (name === 'true') code = 0;
    else if (name === 'false') code = 1;
    else if (name === 'trap' && /^''\s+INT$/.test(rest)) io.ignoreInterrupt();
    else if (name === 'exit') {
      io.end(Number(args[0] ?? '0'));
      return;
    } else {
      io.write(`bash: ${name}: command not found\r\n`);
      code = 127;
    }
    next();
  };
  next();
}

/**
 * Starts `command` as the core starts a background block: in a hidden shell of its own, its
 * output, end and stop sent to the tab as events (`jobStarted`, raw output, `jobEnded`).
 */
function startJob(s: FakeSession, command: string) {
  jobCount += 1;
  const id = `job-${String(jobCount)}`;
  const live = () => s.jobs.get(id) === job;
  const after = (ms: number, f: () => void) => {
    const timer = setTimeout(() => {
      job.timers.delete(timer);
      if (live()) f();
    }, ms);
    job.timers.add(timer);
  };
  const end = (code: number | null, stopped = false) => {
    if (!live()) return;
    for (const t of job.timers) clearTimeout(t);
    s.jobs.delete(id);
    s.channel.onmessage({ type: 'jobEnded', id, code, stopped });
  };
  const write = (text: string) => {
    if (!live()) return;
    job.written = (job.written + text).slice(-TRANSCRIPT_MAX);
    s.channel.onmessage(encodeFrame(enc.encode(text), id));
  };
  const job: MockJob = {
    id,
    command,
    cwd: absolute(s, '.'),
    startedAt: Date.now(),
    written: '',
    timers: new Set(),
    interrupted: false,
    deaf: false,
    // Ctrl+C to its terminal: it echoes, and the program ends a moment later (unless it ignores
    // it).
    interrupt: () => {
      write('^C');
      if (job.interrupted || job.deaf) return;
      job.interrupted = true;
      after(400, () => {
        write('\r\n');
        end(130, true);
      });
    },
    kill: () => end(null, true),
  };
  s.jobs.set(id, job);
  s.channel.onmessage({
    type: 'jobStarted',
    job: { id, command, cwd: job.cwd, startedAt: job.startedAt, reattached: false },
  });
  const io: JobIo = {
    write,
    after,
    end: (code) => end(code),
    ignoreInterrupt: () => {
      job.deaf = true;
    },
  };
  const c = command.trim();
  if (/^(dev-server|vite)$/.test(c)) devServer(io, false);
  else if (/^(pnpm|npm run|yarn) dev$/.test(c)) devServer(io, true);
  else if (/^make( build)?$/.test(c)) build(io);
  else if (/^(pnpm|npm|yarn) (run )?test$/.test(c)) failingTests(io);
  else script(io, c);
}

/** The session ended: its background blocks with it (the core kills them). */
function endJobs(s: FakeSession) {
  for (const job of s.jobs.values()) for (const t of job.timers) clearTimeout(t);
  s.jobs.clear();
}

/** `job_stop`: interrupts or kills a background block of a session, at any time. */
export function mockJobStop(args: Record<string, unknown>): null {
  const job = sessions.get(args.id as string)?.jobs.get(args.job as string);
  if (!job) throw { code: 'notFound', message: 'the background block has ended' };
  if (args.how === 'kill') job.kill();
  else job.interrupt();
  return null;
}

/** Runs a command line; returns whether the session is still open and the exit status. */
function run(s: FakeSession, cmd: string, user = s.user): { alive: boolean; exit: number } {
  // Commands sent to the background each run in a hidden shell of their own (see `startJob`);
  // the rest of the line runs here.
  const listed = splitBackground(cmd);
  if (listed.background.length > 0) {
    for (const c of listed.background) startJob(s, c);
    return listed.rest.trim() ? run(s, listed.rest, user) : { alive: true, exit: 0 };
  }
  // `a && b`: b only if a succeeded.
  const chain = cmd.split(/\s+&&\s+/);
  if (chain.length > 1) {
    let result = { alive: true, exit: 0 };
    for (const part of chain) {
      result = run(s, part, user);
      if (!result.alive || result.exit !== 0 || s.follow) break;
    }
    return result;
  }
  const c = cmd.trim();
  const [name, ...args] = c.split(/\s+/);
  // As the shell integration's `tw`: links (`scheme://…`, `mailto:…`) of `tw [open]` go to
  // Termwire as `tw open`, files to the editor.
  const isLink = (a: string) => /^[A-Za-z][-A-Za-z0-9+.]*:\/\//.test(a) || /^mailto:/i.test(a);
  if (name === 'tw' && controlHook) {
    // The real `tw` takes the line as words: quotes are enough for the mock.
    const argv = (c.slice(2).match(/'[^']*'|"[^"]*"|\S+/g) ?? []).map((a) =>
      a.replace(/^(['"])(.*)\1$/, '$2'),
    );
    const words = argv[0] === 'open' ? argv.slice(1) : argv;
    const opens = argv[0] === 'open' || !['files', 'folder', 'diff', 'log'].includes(argv[0] ?? '');
    const links = opens && !CONTROL_COMMANDS.includes(argv[0] ?? '') ? words.filter(isLink) : [];
    if (links.length > 0 || CONTROL_COMMANDS.includes(argv[0] ?? '')) {
      const session = [...sessions].find(([, v]) => v === s)?.[0] ?? '';
      const files = words.filter((w) => !isLink(w));
      if (links.length > 0 && files.length > 0) run(s, `tw open ${files.join(' ')}`, user);
      const write = (text: string) => out(s, text.replace(/\n/g, '\r\n'));
      s.waiting = controlHook({
        session,
        host: s.host,
        hostId: s.hostId,
        argv: links.length > 0 ? ['open', ...links] : argv,
        write,
      });
      return { alive: true, exit: 0 };
    }
  }
  let exit = 0;
  switch (name) {
    case 'env':
      // `env -- program …`: the program itself (no functions or aliases in the mock).
      if (args[0] === '--') args.shift();
      if (args.length > 0) return run(s, args.join(' '), user);
      out(s, `HOME=/home/${s.user}\r\nUSER=${s.user}\r\n`);
      break;
    case 'vim':
    case 'nvim': {
      // Full screen until `:q`. Like a program that supports resuming, it registers the
      // command that restores it (which the core reports to the terminal).
      const file = args.join(' ');
      out(
        s,
        `\x1b[?1049h\x1b[H\x1b[2J${'~\r\n'.repeat(4)}"${file || '[No Name]'}" [mock ${name}]  type :q and Enter to quit\r\n`,
      );
      s.editor = true;
      s.follow = setInterval(() => undefined, 60_000);
      if (s.resumes) {
        s.channel.onmessage({
          type: 'programResume',
          program: { argv: [name, ...args], cwd: absolute(s, '.'), first: false },
        });
      }
      break;
    }
    case '':
      break;
    case 'help':
      out(s, `${BASH_HELP.join('\r\n')}\r\n`);
      break;
    case 'ls': {
      // `-a` (or `-la`, …) lists dotfiles too.
      const all = args.some((a) => /^-[^-]*a/.test(a));
      const given = args.filter((a) => !a.startsWith('-'));
      const names = (n: { name: string; dir: boolean }[]) =>
        n.map((e) => (e.dir ? `\x1b[1;34m${e.name}\x1b[0m` : e.name)).join('  ');
      // As GNU ls: several folders each under a header, an empty line between them.
      const sections: string[] = [];
      for (const arg of given.length > 0 ? given : ['.']) {
        const listed = mockList(s.files, absolute(s, arg), all);
        if (!listed) {
          out(s, `ls: cannot access '${arg}': No such file or directory\r\n`);
          exit = 2;
          continue;
        }
        sections.push(given.length > 1 ? `${arg}:\r\n${names(listed)}` : names(listed));
      }
      if (sections.length > 0) out(s, `${sections.join('\r\n\r\n')}\r\n`);
      break;
    }
    case 'tw':
    case 'termwire-open': {
      // As the shell integration's `tw`: a nonce-tagged report the app acts on.
      const [sub = 'open', ...rest] = args;
      let cmd = ['open', 'files', 'diff', 'folder', 'log'].includes(sub) ? sub : 'open';
      let paths = cmd === sub ? rest : args;
      // `tw --wait FILE`: a marker the real shell would wait on (the mock does not block).
      if (cmd === 'open' && (paths[0] === '--wait' || paths[0] === '-w')) {
        const marker = `/tmp/termwire-wait-${Math.random().toString(36).slice(2, 12).padEnd(10, '0')}`;
        mockCreateFile(s.files, marker);
        cmd = 'wait';
        paths = [marker, ...paths.slice(1)];
      }
      const esc = (v: string) => v.replace(/\\/g, '\\\\').replace(/;/g, '\\x3b');
      const fields = [cmd, absolute(s, '.'), ...paths].map(esc).join(';');
      out(s, OSC(`633;P;TermwireOpen=${s.nonce};${fields}`));
      break;
    }
    case 'tee': {
      // As "Save with sudo" runs it: `tee -- FILE < TMP > /dev/null; rm -rf -- DIR`.
      const unq = (v: string | undefined) => (v ?? '').replace(/^'(.*)'$/, '$1');
      const m = /^tee -- (\S+) < (\S+) > \/dev\/null(?:; rm -rf -- (\S+))?$/.exec(c);
      if (!m || user !== 'root') {
        out(s, 'tee: Permission denied\r\n');
        exit = 1;
        break;
      }
      if (!mockCopyContent(s.files, unq(m[2]), unq(m[1]))) {
        out(s, `tee: ${unq(m[1])}: No such file or directory\r\n`);
        exit = 1;
      }
      if (m[3]) mockRemoveTree(s.files, unq(m[3]));
      break;
    }
    case 'whoami':
      out(s, `${user}\r\n`);
      break;
    case 'sudo':
      if (args.length === 0) {
        out(s, 'usage: sudo command\r\n');
        exit = 1;
        break;
      }
      out(s, `[sudo] password for ${s.user}: `);
      s.sudo = args.join(' ');
      break;
    case 'agent': {
      // A coding agent that reports what it does (`OSC 7501`): it works, then asks for
      // permission and waits until Ctrl+C; `agent --done` finishes instead.
      const report = (body: string) =>
        out(s, OSC(`7501;app=mock-agent:title=${b64('Agent')}:${body}`));
      out(s, 'agent: reading the project…\r\n');
      report(`state=working:progress=30:msg=${b64('Reading the project')}`);
      if (args.includes('--done')) {
        // Done a moment later (time to look at another tab), then back at the prompt.
        s.follow = setTimeout(() => {
          s.follow = null;
          report(`state=done:msg=${b64('Refactored 3 files')}`);
          out(s, `agent: done\r\n${mark(s, 'D;0')}`);
          prompt(s);
        }, 1500);
        break;
      }
      out(s, 'agent: allow edits to src/main.rs? [y/N] ');
      report(`state=blocked:kind=permission:msg=${b64('Allow edits to src/main.rs?')}`);
      s.follow = setInterval(() => undefined, 60_000);
      break;
    }
    case 'dev-server':
      // As a dev server in a terminal (vite): it clears the screen (what was there goes into the
      // scrollback, the command's prompt with it), writes where it serves and runs until Ctrl+C.
      if (s.files.type === 'local') serveHere(s, [5173]);
      out(
        s,
        `${'\r\n'.repeat(60)}\x1b[H\x1b[J\r\n  \x1b[1;32mdev server\x1b[0m  \x1b[2mready in\x1b[0m \x1b[1m215\x1b[22m ms\r\n\r\n  \x1b[32m➜\x1b[39m  \x1b[1mLocal\x1b[22m:   \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[39m\r\n\x1b[2m  ➜  press \x1b[22m\x1b[1mh + enter\x1b[22m\x1b[2m to show help\x1b[22m\r\n`,
      );
      s.follow = setInterval(() => undefined, 60_000);
      break;
    case 'serve': {
      // A server: says what it says (`serve Listening on port 8080`) and runs until Ctrl+C; in a
      // local shell, this device listens on the ports it names meanwhile.
      const said = args.join(' ');
      out(s, `${said}\r\n`);
      if (s.files.type === 'local')
        serveHere(
          s,
          findPorts(said).map((p) => p.port),
        );
      s.follow = setInterval(() => undefined, 60_000);
      break;
    }
    case 'tail': {
      // `tail -f`: a line every 100 ms until Ctrl+C (the command keeps running).
      if (!args.includes('-f')) break;
      let n = 0;
      s.follow = setInterval(() => {
        n += 1;
        out(s, `log line ${String(n)}\r\n`);
      }, 100);
      break;
    }
    case 'uname':
      out(
        s,
        args.includes('-a')
          ? `Linux ${s.host} 6.8.0-49-generic #49-Ubuntu SMP x86_64 GNU/Linux\r\n`
          : 'Linux\r\n',
      );
      break;
    case 'uptime':
      out(s, ' 14:02:11 up 41 days,  3:12,  1 user,  load average: 0.08, 0.11, 0.09\r\n');
      break;
    case 'date':
      out(s, `${new Date().toString()}\r\n`);
      break;
    case 'df':
      out(
        s,
        'Filesystem      Size  Used Avail Use% Mounted on\r\n/dev/vda1        79G   30G   46G  40% /\r\ntmpfs           3.9G     0  3.9G   0% /dev/shm\r\n',
      );
      break;
    case 'systemctl':
      out(
        s,
        '\x1b[32m●\x1b[0m nginx.service - A high performance web server\r\n     Loaded: loaded (/lib/systemd/system/nginx.service; enabled)\r\n     Active: \x1b[1;32mactive (running)\x1b[0m since Mon 2026-10-16 10:49:58 UTC; 1 month ago\r\n   Main PID: 812 (nginx)\r\n',
      );
      break;
    case 'clear':
      // As ncurses' clear does for xterm: the screen and the scrollback. PowerShell's
      // Clear-Host through ConPTY only clears the screen, after the next prompt's marks.
      if (s.screen) s.cleared = true;
      else out(s, '\x1b[H\x1b[2J\x1b[3J');
      break;
    case 'pwd':
      out(s, `${absolute(s, '.')}\r\n`);
      break;
    case 'cd': {
      if (args[0] === '--') args.shift();
      const dir = absolute(s, args[0] ?? '~');
      if (!mockIsDir(s.files, dir)) {
        out(s, `cd: ${args[0] ?? ''}: No such file or directory\r\n`);
        exit = 1;
        break;
      }
      const home = `/home/${s.user}`;
      s.cwd = dir === home ? '~' : dir.startsWith(`${home}/`) ? `~${dir.slice(home.length)}` : dir;
      break;
    }
    case 'false':
      exit = 1;
      break;
    case 'sleep':
    case 'Start-Sleep': {
      // Ends that much later (`sleep 1`, `Start-Sleep -Milliseconds 300`).
      const ms = args.some((a) => /^-m/i.test(a)) ? 1 : 1000;
      const n = Number.parseFloat(args.find((a) => !a.startsWith('-')) ?? '0');
      if (n > 0) s.late = Math.round(n * ms);
      break;
    }
    case 'echo':
      out(s, `${args.join(' ')}\r\n`);
      break;
    case 'touch':
      // New empty files (the project explorer shows them at once).
      for (const a of args) {
        const p = absolute(s, a);
        if (!mockExists(s.files, p)) mockCreateFile(s.files, p);
      }
      break;
    case 'mkdir': {
      // New folders (`-p`: with the folders above them).
      const parents = args.some((a) => /^-\w*p/.test(a));
      for (const a of args.filter((x) => !x.startsWith('-'))) {
        const error = mockMakeDir(s.files, absolute(s, a), parents);
        if (error) {
          out(s, `mkdir: cannot create directory '${a}': ${error}\r\n`);
          exit = 1;
        }
      }
      break;
    }
    case 'printf': {
      // Enough of printf for escape sequences: `printf '\e]9;Build done\a'`.
      const fmt = c
        .slice('printf'.length)
        .trim()
        .replace(/^(['"])(.*)\1$/, '$2');
      out(s, fmt.replace(/\\e/g, '\x1b').replace(/\\a/g, '\x07').replace(/\\n/g, '\r\n'));
      break;
    }
    case 'exit':
    case 'logout':
      out(s, 'logout\r\n');
      return { alive: false, exit: 0 };
    default:
      // `docker` is not installed: it fails right away, the next prompt a frame later.
      if (name === 'docker') s.late = 40;
      if (s.screen) {
        // As Windows PowerShell reports it (its first line wraps on a narrow screen).
        const n = name ?? '';
        const lines = [
          `${n} : The term '${n}' is not recognized as the name of a cmdlet, function, script file, or operable program. Check the spelling of the name, or if a path was included, verify that the path is correct and try again.`,
          'At line:1 char:1',
          `+ ${c}`,
          `+ ${'~'.repeat(n.length)}`,
          `    + CategoryInfo          : ObjectNotFound: (${n}:String) [], CommandNotFoundException`,
          '    + FullyQualifiedErrorId : CommandNotFoundException',
          ' ',
        ];
        out(s, `\x1b[91m${lines.join('\r\n')}\r\n\x1b[0m`);
        exit = 1;
        break;
      }
      out(s, `${name ?? ''}: command not found\r\n`);
      exit = 127;
  }
  return { alive: true, exit };
}

export function mockSessionOpen(
  args: Record<string, unknown>,
  hostLabel: (id: string) => string | undefined = () => undefined,
  /** The saved host's shell integration setting (unset: Ask). */
  integration: (id: string) => 'ask' | 'on' | 'off' | null | undefined = () => undefined,
  termwirePrompt: () => boolean = () => false,
  /** The mock runs on Windows: a local shell there runs through ConPTY. */
  windows: () => boolean = () => false,
  /**
   * Whether the session's programs may register for resuming (`hostId`: the saved host of an
   * SSH session, `null` for a local terminal).
   */
  resumes: (hostId: string | null) => boolean = () => false,
  /** The saved host's "Resume programs" setting (unset: the app's). */
  resumeMode: (hostId: string) => 'on' | 'ask' | 'off' | null | undefined = () => undefined,
  hosting: MockHosting | null = null,
): string {
  const id = crypto.randomUUID();
  const channel = args.events as MockChannel;
  const req = args.request as {
    cols?: number;
    rows?: number;
    target: {
      type: string;
      attach?: string | null;
      hostId?: string;
      host?: string;
      username?: string | null;
      cwd?: string | null;
      place?: ContainerPlace;
      container?: ContainerRef;
      action?: { type: 'shell' | 'logs' };
    };
  };
  const box = req.target.type === 'container' ? req.target : null;
  const host =
    req.target.type === 'local'
      ? 'localhost'
      : box
        ? (box.container?.label ?? 'container')
        : (req.target.host ?? hostLabel(req.target.hostId ?? '') ?? 'server');
  const local = req.target.type === 'local';
  if (local && req.target.attach) return attachHosted(id, req.target.attach, channel, hosting);
  const s: FakeSession = {
    channel,
    line: '',
    host,
    hostId: req.target.type === 'host' ? (req.target.hostId ?? null) : null,
    // This device's mock home is /home/you; hosts' is /home/deploy (see mockFs).
    // Containers' (see mockFs): root at `/`.
    user: box ? 'root' : (req.target.username ?? (local ? 'you' : 'deploy')),
    // A local shell starts in its requested directory (as the real one does, if it exists).
    cwd:
      local && req.target.cwd && mockIsDir({ type: 'local' }, req.target.cwd)
        ? req.target.cwd.replace(/^\/home\/you(?=\/|$)/, '~')
        : box
          ? '/'
          : '~',
    files: local
      ? { type: 'local' }
      : box?.place && box.container
        ? { type: 'container', place: box.place, container: box.container }
        : { type: 'session', sessionId: id },
    sigil: box ? '#' : '$',
    logs: box?.action?.type === 'logs',
    escape: false,
    seq: '',
    nonce: crypto.randomUUID().replace(/-/g, ''),
    sudo: null,
    tmux: null,
    follow: null,
    serving: [],
    resumes: resumes(req.target.type === 'local' ? null : (req.target.hostId ?? '')),
    editor: false,
    jobs: new Map(),
    pending: null,
    scripted: null,
    // A container's shell has no integration (its scripts are not loaded there).
    marks: !box && !PLAIN_SHELLS.includes(host),
    loading: null,
    chips: termwirePrompt(),
    screen: local && windows() ? new ConPtyScreen(req.cols ?? 80, req.rows ?? 24) : null,
    prompted: false,
    late: 0,
    cleared: false,
    query: null,
    frame: null,
    cursor: 0,
    row: 0,
    cols: req.cols ?? 80,
    transcript: '',
    waiting: null,
    hostedId: null,
  };
  sessions.set(id, s);
  channel.onmessage({ type: 'shellNonce', nonce: s.nonce });
  if (local && hosting?.keep() && !s.screen) {
    const hostedId = crypto.randomUUID().replace(/-/g, '');
    s.hostedId = hostedId;
    hosted.set(hostedId, {
      session: s,
      owner: hosting.owner(),
      label: 'bash',
      startedAt: Date.now(),
      attached: id,
      transcript: '',
    });
    channel.onmessage({ type: 'hosted', hostedId, reattached: false, screen: 0 });
  }
  setTimeout(() => {
    channel.onmessage({ type: 'status', status: 'connected' });
    // SSH sessions follow the host's setting (Ask by default): the mock shells have integration
    // already, except behind `gateway`.
    if (s.logs) {
      followLogs(s, id);
      return;
    }
    if (box) {
      prompt(s);
      return;
    }
    if (req.target.type !== 'local') {
      const mode = integration(req.target.hostId ?? '') ?? 'ask';
      channel.onmessage({ type: 'shellIntegration', mode });
      channel.onmessage({ type: 'resumeMode', mode: resumeMode(req.target.hostId ?? '') ?? null });
    }
    // `?slowOpen=1`: as some login files do, the shell asks the terminal where its cursor is
    // first, and reads the answer (any keys meanwhile with it) before it prints anything else.
    if (local && slowOpen()) {
      s.query = '';
      out(s, '\x1b[6n');
      return;
    }
    greet(s);
  }, 350);
  return id;
}

/** A container's logs: its last lines, then a new one now and then while the tab is open. */
function followLogs(s: FakeSession, id: string) {
  const at = (ago: number) => new Date(Date.now() - ago).toISOString();
  const lines = [
    `${at(9000)} INFO  Starting ${s.host}`,
    `${at(8200)} INFO  Loaded configuration from /app/config.yml`,
    `${at(7400)} INFO  Listening on 0.0.0.0:8000`,
    `${at(3100)} INFO  GET /health 200 1.2ms`,
    `${at(1200)} \x1b[33mWARN\x1b[0m  Slow query took 812ms`,
  ];
  out(s, `${lines.join('\r\n')}\r\n`);
  let n = 0;
  s.follow = setInterval(() => {
    if (sessions.get(id) !== s) return;
    n += 1;
    out(s, `${at(0)} INFO  GET /items/${String(n)} 200 3.4ms\r\n`);
  }, 2000);
}

/** What a shell prints when it starts: the server's greeting, then its prompt. */
function greet(s: FakeSession) {
  out(s, MOTD(s.host));
  out(s, `Last login: ${new Date(Date.now() - 86_400_000).toUTCString()} from 192.168.1.20\r\n`);
  prompt(s);
}

/**
 * `?slowOpen=1` in the page's address: opening a session answers only after a while, its
 * shell already running (as when the app is busy starting).
 */
export function slowOpen(): boolean {
  return new URLSearchParams(window.location.search).get('slowOpen') === '1';
}

export function mockSessionWrite(args: Record<string, unknown>): null {
  const s = sessions.get(args.id as string);
  if (!s || s.logs) return null;
  if (s.scripted) {
    s.scripted.push(args.data as string);
    return null;
  }
  if (s.query !== null) {
    // Read up to the answer, as `read` would: what was typed meanwhile goes with it.
    s.query += args.data as string;
    if (!/\[\d+;\d+R/.test(s.query)) return null;
    s.query = null;
    greet(s);
    return null;
  }
  if (s.tmux) {
    if (s.tmux.input(args.data as string)) {
      s.tmux = null;
      out(s, '[detached (from session 0)]\r\n');
      prompt(s);
    }
    return null;
  }
  const keys = keySet(s);
  const data = (args.data as string).replaceAll(keys.accept, ACCEPT_CHAR);
  for (const typed of data) {
    // The app's key that runs the line, or Enter, which in editor mode only reports it.
    const accept = typed === ACCEPT_CHAR;
    if (accept && keys.put) {
      // F12: the line emptied, the command put in, and run unless a brace is left open.
      const put = takePut(s);
      if (s.line) {
        s.line = '';
        s.cursor = 0;
        redrawLine(s);
      }
      // Not all of it came: PowerShell's script reports that it ran nothing.
      if (put === null) {
        takeLine(s, false, ';lost');
        continue;
      }
      insert(s, put);
      if ((put.match(/\{/g) ?? []).length > (put.match(/\}/g) ?? []).length) {
        takeLine(s, false, ';open');
        continue;
      }
    }
    const ch = accept ? '\r' : typed;
    if (
      !accept &&
      (ch === '\r' || ch === '\n') &&
      !s.escape &&
      s.marks &&
      editorMode(s) &&
      s.prompted &&
      s.sudo === null &&
      !s.follow &&
      s.loading === null
    ) {
      takeLine(s, true);
      continue;
    }
    // The line was emptied elsewhere (a command ran, Ctrl+C): the cursor is at its start.
    if (s.line === '') {
      s.cursor = 0;
      s.row = 0;
    }
    if (s.loading === 'script') {
      // The loader's script lines, up to a lone `.`: then the shell has integration.
      if (ch !== '\n') s.line += ch;
      else if (s.line === '.') {
        s.line = '';
        s.loading = null;
        s.marks = true;
        prompt(s);
      } else s.line = '';
      continue;
    }
    if (s.escape && s.seq === '' && ch === '\r') {
      // Alt+Enter: PowerShell's integration binds it to AddLine (a new line in the command).
      s.escape = false;
      if (s.screen && s.marks && s.sudo === null) insert(s, '\n');
      continue;
    }
    if (ch === '\r' && !s.marks && s.line.trim() === 'true') {
      // The loader's start line: the shell answers which one it is.
      s.line = '';
      out(s, `\r\n${OSC('633;P;TermwireReady=bash')}`);
      s.loading = 'script';
      continue;
    }
    if (ch === '\r' && s.sudo !== null) {
      // The password line of `sudo`: checked, then the command runs (or not).
      out(s, '\r\n');
      const command = s.sudo;
      const ok = s.line === MOCK_SUDO_PASSWORD;
      s.sudo = null;
      s.line = '';
      const exit = ok ? run(s, command, 'root').exit : 1;
      if (!ok) out(s, 'Sorry, try again.\r\nsudo: 1 incorrect password attempt\r\n');
      out(s, mark(s, `D;${String(exit)}`));
      prompt(s);
    } else if (ch === '\r' && s.follow && s.editor) {
      // `:q` quits the editor, which clears its resume record as it exits on purpose.
      const quit = s.line.trim() === ':q';
      s.line = '';
      if (quit) {
        clearInterval(s.follow);
        s.follow = null;
        s.editor = false;
        if (s.resumes) s.channel.onmessage({ type: 'programResume', program: null });
        out(s, `\x1b[?1049l${mark(s, 'D;0')}`);
        prompt(s);
      }
    } else if (ch === '\r' && s.follow) {
      // Typed while `tail -f` runs: it reads nothing.
      out(s, '\r\n');
      s.line = '';
    } else if (ch === '\r') {
      s.prompted = false;
      // As PSReadLine accepts a line: the cursor to its end, then a line break.
      framed(s, () => {
        if (s.cursor < s.line.length) moveTo(s, s.line.length);
        out(s, '\r\n');
      });
      const line = s.line;
      s.cursor = 0;
      s.row = 0;
      // PowerShell's integration marks every Enter as a command, an empty line too (bash's
      // only marks lines with a command).
      const marked = s.marks && (line.trim() !== '' || Boolean(s.screen));
      const report = (cmd: string) =>
        out(
          s,
          `${OSC(`633;E;${cmd.replace(/;/g, '\\x3b').replace(/\n/g, '\\x0a')};${s.nonce}`)}${mark(s, 'C')}`,
        );
      // A command with several lines: bash runs (and reports) them one after the other,
      // PowerShell as one. A line ending in the line continuation (`\` in bash, a backtick in
      // PowerShell) goes on in the next one.
      const parts = (s.screen ? line.replace(/`\n/g, ' ') : line.replace(/\\\n/g, '')).split('\n');
      const reported = (i: number) => (s.screen ? i === 0 : (parts[i] ?? '').trim() !== '');
      if (marked && reported(0)) report(s.screen ? line : (parts[0] ?? ''));
      if (/^tmux\s+-CC\b/.test(line.trim())) {
        // Control mode: the rest of the input goes to the mock tmux.
        s.line = '';
        out(s, mark(s, 'D;0'));
        // Set before it speaks: the client answers right away.
        s.tmux = new MockTmux((text) => out(s, text), s.user);
        s.tmux.start();
        return null;
      }
      let result = { alive: true, exit: 0 };
      framed(s, () => {
        for (const [i, part] of parts.entries()) {
          if (i > 0 && marked && !s.screen && reported(i)) report(part);
          result = run(s, part);
          if (!result.alive || s.sudo !== null || s.follow) break;
        }
      });
      const { alive, exit } = result;
      s.line = '';
      if (s.waiting) {
        // A `tw` command: the prompt comes back once the app answered.
        const waiting = s.waiting;
        s.waiting = null;
        void waiting.then((status) => {
          if (![...sessions.values()].includes(s)) return;
          framed(s, () => {
            if (marked) out(s, mark(s, `D;${String(status)}`));
            prompt(s);
          });
        });
        continue;
      }
      // `sudo` waits for its password, `tail -f` runs: the command is still running.
      if (s.sudo !== null || s.follow) continue;
      if (s.late) {
        const ms = s.late;
        s.late = 0;
        setTimeout(() => {
          if (![...sessions.values()].includes(s)) return;
          framed(s, () => {
            if (marked) out(s, mark(s, `D;${String(exit)}`));
            prompt(s);
          });
        }, ms);
        continue;
      }
      if (!alive) {
        if (marked) out(s, mark(s, `D;${String(exit)}`));
        sessions.delete(args.id as string);
        if (s.hostedId) hosted.delete(s.hostedId);
        endJobs(s);
        s.channel.onmessage({ type: 'closed', reason: null, error: false });
        return null;
      }
      framed(s, () => {
        if (marked) out(s, mark(s, `D;${String(exit)}`));
        prompt(s);
      });
    } else if (s.escape) {
      // The rest of an escape sequence (arrow keys, Delete, …).
      s.seq += ch;
      if (/[A-Za-z~]/.test(ch) && ch !== '[') {
        s.escape = false;
        const editing = s.sudo === null && !s.follow;
        const key = `\x1b${s.seq}`;
        const bound = s.marks && s.prompted;
        const data = bound ? keys.data.indexOf(key) : -1;
        // A data key, for the command put into the line.
        if (data >= 0) dataKey(s, data);
        // The keys of editor mode: the line reported and emptied, or emptied (and, with put,
        // the command follows as data keys).
        else if (key === keys.take && s.marks && editorMode(s) && editing) takeLine(s);
        else if (key === keys.clear && s.marks && editorMode(s) && editing) {
          if (keys.put) s.pending = { what: 'put', got: [] };
          if (s.line) {
            s.line = '';
            s.cursor = 0;
            redrawLine(s);
          }
        }
        // The key bash's integration binds to a new line in the command (quoted-insert).
        else if (s.seq === '[2426~' && s.marks && !s.screen && editing) insert(s, '\n');
        else if (s.seq === '[D' && editing && s.cursor > 0) moveTo(s, s.cursor - 1);
        else if (s.seq === '[C' && editing && s.cursor < s.line.length) moveTo(s, s.cursor + 1);
        else if (s.seq === '[3~' && editing) remove(s, s.cursor);
      }
    } else if (ch === '\x1b') {
      // A write of ESC alone is the Escape key (readline ignores it here); a sequence (arrow
      // keys, Alt+Enter) comes in one write.
      s.escape = args.data !== '\x1b';
      s.seq = '';
    } else if (ch === '\x15') {
      if (s.line.includes('\n') || s.cursor < s.line.length) {
        s.line = '';
        s.cursor = 0;
        redrawLine(s);
      } else {
        out(s, '\b \b'.repeat(s.line.length));
        s.line = '';
        s.cursor = 0;
      }
    } else if (ch === '\x17' && s.sudo === null) {
      // Ctrl+W: readline's unix-word-rubout, the word before the cursor.
      let start = s.cursor;
      while (start > 0 && s.line[start - 1] === ' ') start -= 1;
      while (start > 0 && s.line[start - 1] !== ' ') start -= 1;
      while (s.cursor > start) remove(s, s.cursor - 1);
    } else if (ch === '\x7f') {
      if (s.sudo !== null) {
        s.line = s.line.slice(0, -1);
        s.cursor = s.line.length;
      } else if (s.cursor > 0) remove(s, s.cursor - 1);
      else out(s, '\x07'); // Nothing to delete: readline rings the bell.
    } else if (ch === '\x03' && s.editor) {
      // The editor takes Ctrl+C itself.
    } else if (ch === '\x03' && s.follow) {
      clearInterval(s.follow);
      s.follow = null;
      serveHere(s, []);
      out(s, `^C\r\n${mark(s, 'D;130')}`);
      prompt(s);
    } else if (ch === '\x03') {
      out(s, '^C\r\n');
      s.line = '';
      prompt(s);
    } else if (ch >= ' ') {
      // Passwords are not echoed (see `insert`).
      insert(s, ch);
    }
  }
  return null;
}

let conptyPaints = 0;

/** How often ConPTY painted a screen again (`window.__mockConptyPaints()` in tests). */
export function mockConptyPaints(): number {
  return conptyPaints;
}

/**
 * Hands the newest session to a test, which plays a shell's exact output (e.g. zsh's, which the
 * fake shell does not imitate) with `write`; what is typed from then on collects in `keys`.
 */
export function mockScriptedShell(): {
  keys: string[];
  write: (text: string) => void;
  nonce: string;
} | null {
  const s = [...sessions.values()].at(-1);
  if (!s) return null;
  const keys: string[] = [];
  s.scripted = keys;
  return {
    keys,
    nonce: s.nonce,
    write: (text) => {
      send(s, text);
    },
  };
}

/**
 * The terminal was resized. Through ConPTY (Windows), the screen is painted again from its
 * buffer; bash (readline) draws the line typed on again, as on SIGWINCH.
 */
export function mockSessionResize(args: Record<string, unknown>): null {
  const id = args.id as string;
  const s = sessions.get(id);
  if (!s) return null;
  const alive = () => sessions.get(id) === s;
  s.cols = args.cols as number;
  if (s.screen) {
    s.screen.resize(args.cols as number, args.rows as number);
    // A moment later, as ConPTY's renderer paints on a timer.
    setTimeout(() => {
      if (!alive() || !s.screen) return;
      send(s, s.screen.paint());
      conptyPaints++;
    }, 30);
    return null;
  }
  setTimeout(() => {
    if (!alive() || !s.prompted || !s.marks || s.tmux || s.follow || s.sudo !== null) return;
    drawPromptAgain(s);
  }, 30);
  return null;
}

/** Types the saved password at a `sudo` prompt, as `session_fill_password` does. */
export function mockFillPassword(args: Record<string, unknown>): null {
  const s = sessions.get(args.id as string);
  if (s?.sudo === null || s?.sudo === undefined)
    throw { code: 'invalid', message: 'the terminal is not asking for a password' };
  return mockSessionWrite({ id: args.id, data: `${MOCK_SUDO_PASSWORD}\r` });
}

/** `session_status_seen`: the session's `done` and `error` status records go. */
export function mockSessionStatusSeen(args: Record<string, unknown>) {
  const s = sessions.get(args.id as string);
  if (!s) throw new Error('session not found');
  return mockStatusSeen(s.channel);
}

export function mockSessionClose(args: Record<string, unknown>): null {
  const s = sessions.get(args.id as string);
  if (s?.follow) clearInterval(s.follow);
  if (s) serveHere(s, []);
  sessions.delete(args.id as string);
  // Its tab closed: a terminal in the session host ends, the background blocks with it.
  if (s?.hostedId) hosted.delete(s.hostedId);
  if (s) endJobs(s);
  return null;
}

/** Prompt properties the host draws again with the prompt (see `session-host`'s screen). */
const PROMPT_PROPERTIES = [
  'Keys',
  'Editor',
  'Newline',
  'Continuation',
  'Jobs',
  'Shell',
  'Cwd',
  'User',
  'Host',
  'Venv',
  'Conda',
  'Kube',
  'Git',
  'GitChanges',
];

/**
 * What the host's screen shows again of `text`, as its snapshot does: OSC sequences go
 * (titles, reports, marks), except the last working directory report and, while the shell
 * waits at its prompt, the marks and properties of that prompt.
 */
function screenText(text: string): string {
  // eslint-disable-next-line no-control-regex -- terminal escape sequences
  const re = /\x1b\]([^\x07\x1b]*)(?:\x07|\x1b\\)/g;
  let prompt = -1;
  let cwd = -1;
  for (const m of text.matchAll(re)) {
    const body = m[1] ?? '';
    if (/^(133|633);A/.test(body)) prompt = m.index;
    else if (/^(133|633);[CD]/.test(body)) prompt = -1;
    else if (body.startsWith('7;')) cwd = m.index;
  }
  return text.replace(re, (whole, body: string, at: number) => {
    if (at === cwd) return whole;
    if (prompt < 0 || at < prompt) return '';
    const property = /^633;P;([A-Za-z]+)=/.exec(body)?.[1];
    const kept =
      /^(133|633);[AB]/.test(body) ||
      body.startsWith('133;P') ||
      (property !== undefined && PROMPT_PROPERTIES.includes(property));
    return kept ? whole : '';
  });
}

/** Attaches app session `id` to hosted terminal `hostedId`, as `session_open` with `attach`. */
function attachHosted(
  id: string,
  hostedId: string,
  channel: MockChannel,
  hosting: MockHosting | null,
): string {
  const h = hosted.get(hostedId);
  if (!hosting || h?.owner !== hosting.owner()) {
    throw { code: 'notFound', message: 'the terminal has ended' };
  }
  // Taken from a tab that shows it: that one is told.
  if (h.attached && sessions.get(h.attached) === h.session) {
    sessions.delete(h.attached);
    h.session.channel.onmessage({
      type: 'closed',
      reason: 'the terminal was opened elsewhere',
      error: false,
    });
  }
  h.attached = id;
  h.session.channel = channel;
  sessions.set(id, h.session);
  channel.onmessage({ type: 'shellNonce', nonce: h.session.nonce });
  // Its screen and scrollback again, as the host keeps them (without the shell's marks): the
  // event says how many bytes of the output draw it.
  const screen = screenText(h.transcript);
  channel.onmessage({
    type: 'hosted',
    hostedId,
    reattached: true,
    screen: enc.encode(screen).length,
  });
  setTimeout(() => {
    if (sessions.get(id) !== h.session) return;
    channel.onmessage({ type: 'status', status: 'connected' });
    // In two pieces, as a long screen comes from the host.
    const half = screen.indexOf('\n', screen.length >> 1) + 1;
    channel.onmessage(encodeFrame(enc.encode(half > 0 ? screen.slice(0, half) : screen)));
    if (half > 0 && half < screen.length) {
      setTimeout(() => {
        if (sessions.get(id) === h.session) {
          channel.onmessage(encodeFrame(enc.encode(screen.slice(half))));
        }
      }, 60);
    }
    // Its background blocks kept running there too: they come back, each with its screen.
    for (const job of h.session.jobs.values()) {
      const { id: jobId, command, cwd, startedAt } = job;
      channel.onmessage({
        type: 'jobStarted',
        job: { id: jobId, command, cwd, startedAt, reattached: true },
      });
      if (job.written) channel.onmessage(encodeFrame(enc.encode(job.written), jobId));
    }
  }, 150);
  return id;
}

/** Locking or quitting: the app's sessions of hosted terminals detach, which keep running. */
export function mockHostedDetachAll(): void {
  for (const h of hosted.values()) {
    if (!h.attached) continue;
    if (sessions.get(h.attached) === h.session) sessions.delete(h.attached);
    h.attached = null;
    h.session.channel = { onmessage: () => undefined };
  }
}

/** `session_host_list`: the open vault's hosted terminals. */
export function mockHostedList(owner: string) {
  return [...hosted.entries()]
    .filter(([, h]) => h.owner === owner)
    .map(([id, h]) => ({
      id,
      label: h.label,
      profileId: null,
      shell: 'bash',
      title: null,
      cwd: h.session.cwd.replace(/^~(?=\/|$)/, '/home/you'),
      running: null,
      startedAt: h.startedAt,
      attached: h.attached !== null,
      older: false,
    }));
}

/** Every hosted terminal ends, as when the computer restarts (`window.__mockHostedEndAll()`). */
export function mockHostedEndAll(): void {
  for (const [id, h] of [...hosted.entries()]) mockHostedEnd(h.owner, id);
}

/** `session_host_end`: ends a hosted terminal of the open vault (its tab sees it end). */
export function mockHostedEnd(owner: string, id: string): null {
  const h = hosted.get(id);
  if (h?.owner !== owner) throw { code: 'notFound', message: 'the terminal has ended' };
  hosted.delete(id);
  endJobs(h.session);
  if (h.attached && sessions.get(h.attached) === h.session) {
    sessions.delete(h.attached);
    h.session.channel.onmessage({ type: 'closed', reason: null, error: false });
  }
  return null;
}

const MOCK_COMMANDS = [
  'df',
  'docker',
  'docker-compose',
  'docker-proxy',
  'dockerd',
  'git',
  'kubectl',
  'ls',
  'systemctl',
  'uname',
  'uptime',
];
/** Commands "installed" on the mock machine (for syntax highlighting). */
export const MOCK_COMMAND_NAMES = [
  ...MOCK_COMMANDS,
  'cd',
  'clear',
  'date',
  'dev-server',
  'echo',
  'serve',
  'exit',
  'false',
  'help',
  'sleep',
  'sudo',
  'tail',
  // Termwire's own commands, which its shell integration defines (INTEGRATION_COMMANDS).
  'termwire-open',
  'tw',
  'whoami',
];
const MOCK_GIT = ['checkout', 'cherry-pick', 'clone', 'commit', 'pull', 'push', 'status'];

/** Commands in the mock history (also offered as inline suggestions). */
export const MOCK_HISTORY = [
  'systemctl status nginx',
  'docker compose up -d',
  'git push origin main',
  'tail -f /var/log/nginx/error.log',
];

/** A small stand-in for the term-intel completer: history, commands, `git` subcommands. */
export function mockTermComplete(args: Record<string, unknown>) {
  const req = args.req as { line: string; cursor: number };
  const before = req.line.slice(0, req.cursor);
  const words = before.split(/\s+/);
  const current = words[words.length - 1] ?? '';
  const pool =
    words.length === 1 ? MOCK_COMMANDS : words.length === 2 && words[0] === 'git' ? MOCK_GIT : [];
  const kind = words.length === 1 ? 'command' : 'subcommand';
  const history = MOCK_HISTORY.filter((h) => h.startsWith(before) && h !== before).map((h) => ({
    text: h,
    label: h,
    description: null,
    kind: 'history',
    deleteBefore: before.length,
    deleteAfter: 0,
  }));
  return {
    items: [
      ...pool
        .filter((w) => w.startsWith(current) && w !== current)
        .map((w) => ({
          text: w,
          label: w,
          description: null,
          kind,
          deleteBefore: current.length,
          deleteAfter: 0,
        })),
      ...history,
    ],
  };
}
