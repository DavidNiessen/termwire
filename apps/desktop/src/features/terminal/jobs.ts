// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Background blocks: each command a shell sends to the background (`pnpm dev &`) runs in a
 * hidden shell of its own, which the core starts next to the terminal's (see
 * `src-tauri/src/sessions/jobs.rs`), and comes to the tab as events of the session:
 * `jobStarted`, then what its hidden terminal writes (raw output of its own, see
 * `outputFlow.ts`), then `jobEnded`.
 *
 * None of what it writes reaches the terminal. It goes into a terminal of its own here (a
 * [`JobScreen`]: an xterm.js terminal that is never opened, the size of the session's), so that
 * colours, progress bars and lines drawn again with `\r` show as they would in a terminal. The
 * view pins each running block over the top of the terminal, with what it wrote, and stops it
 * at any time: Ctrl+C to its terminal first, then by killing every process it started. Once it
 * ended, what it wrote is a background block above the prompt if the setting says so
 * (`endedJobOutput`, see [`withEndedJob`]).
 *
 * Output of a process sent to the background some other way (`nohup`, a program that forks)
 * still comes at the prompt: that is a background block of the terminal's own (see
 * `promptEditor.ts`).
 */
import { Terminal } from '@xterm/xterm';

import type { JobInfo_Deserialize as JobInfo, Stop } from '@/lib/ipc/bindings';

import type { Card } from './blockView/controller';
import {
  plainText,
  snapshotLines,
  trimEnd,
  type SnapshotOptions,
  type StyledLine,
} from './blockView/snapshot';

export type { JobInfo, Stop };

/**
 * The smallest size of a hidden terminal, as the core keeps it (a terminal that is not shown
 * yet may be tiny): the screen here is the same size, so that it wraps where that one does.
 */
export const MIN_COLS = 40;
export const MIN_ROWS = 10;

/** What a background block wrote, in a terminal of its own (see the module docs). */
export interface JobScreen {
  /**
   * Writes what its hidden terminal wrote. `parsed` is called once it was taken in, or once
   * the screen is disposed before that (for the core's flow control, see `outputFlow.ts`).
   */
  write: (data: Uint8Array, parsed?: () => void) => void;
  /** The session's terminal was resized: so was the hidden one. */
  resize: (cols: number, rows: number) => void;
  setScrollback: (lines: number) => void;
  /**
   * What it shows, its scrollback first, without the empty rows under the last line; with
   * `tail`, only about its last `tail` rows (from the start of the line the first is part of).
   */
  lines: (tail?: number) => StyledLine[];
  /** Rows its scrollback and screen hold (whether `lines(tail)` leaves some out). */
  rows: () => number;
  /** Called (at most once per write) after what was written was taken in, or it was resized. */
  subscribe: (listener: () => void) => () => void;
  /** Grows each time listeners are called. */
  version: () => number;
  /** Resolves once everything written so far was taken in. */
  settled: () => Promise<void>;
  dispose: () => void;
}

export function createJobScreen(o: {
  cols: number;
  rows: number;
  scrollback: number;
  options: () => SnapshotOptions;
}): JobScreen {
  const term = new Terminal({
    cols: Math.max(MIN_COLS, o.cols),
    rows: Math.max(MIN_ROWS, o.rows),
    scrollback: o.scrollback,
    allowProposedApi: true,
  });
  const listeners = new Set<() => void>();
  /** The `parsed` callbacks of writes not taken in yet. */
  const pending = new Set<() => void>();
  let disposed = false;
  let version = 0;
  const changed = () => {
    if (disposed) return;
    version += 1;
    for (const l of listeners) l();
  };
  return {
    write: (data, parsed) => {
      if (disposed) {
        parsed?.();
        return;
      }
      if (!parsed) {
        term.write(data, changed);
        return;
      }
      pending.add(parsed);
      term.write(data, () => {
        pending.delete(parsed);
        parsed();
        changed();
      });
    },
    resize: (cols, rows) => {
      if (disposed) return;
      term.resize(Math.max(MIN_COLS, cols), Math.max(MIN_ROWS, rows));
      changed();
    },
    setScrollback: (lines) => {
      if (!disposed && term.options.scrollback !== lines) term.options.scrollback = lines;
    },
    lines: (tail) => {
      if (disposed) return [];
      const buf = term.buffer.active;
      let from = tail === undefined ? 0 : Math.max(0, buf.length - tail);
      while (from > 0 && buf.getLine(from)?.isWrapped) from--;
      return trimEnd(snapshotLines(buf, from, buf.length, o.options()));
    },
    rows: () => (disposed ? 0 : term.buffer.active.length),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    version: () => version,
    settled: () =>
      new Promise((resolve) => {
        if (disposed) resolve();
        else term.write('', resolve);
      }),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      listeners.clear();
      // Its writes are never taken in now.
      for (const parsed of pending) parsed();
      pending.clear();
      term.dispose();
    },
  };
}

/**
 * `next` with the lines that are the same as one of `prev` replaced by that one (each used
 * once): a view of lines taken again and again redraws only those that changed.
 */
export function reuseLines(prev: readonly StyledLine[], next: StyledLine[]): StyledLine[] {
  if (prev.length === 0) return next;
  const old = new Map<string, StyledLine[]>();
  for (const line of prev) {
    const key = JSON.stringify(line);
    const same = old.get(key);
    if (same) same.push(line);
    else old.set(key, [line]);
  }
  return next.map((line) => old.get(JSON.stringify(line))?.shift() ?? line);
}

export interface Job {
  /** The core's id of it. */
  id: string;
  /** Unique within the terminal (for React). */
  key: number;
  /** The command as typed, without its `&`. */
  command: string;
  cwd: string | null;
  startedAt: number;
  /** The command block whose line started it (`null`: not known, or not yet). */
  blockId: number | null;
  screen: JobScreen;
  /** How it was last asked to stop (it runs until the core says it ended). */
  stopping: Stop | null;
}

/** A command block, as far as a background block is told from it. */
export interface CommandOf {
  id: number;
  command: string;
}

/** A command line with its spaces as one, to compare. */
const squashed = (s: string) => s.trim().replace(/\s+/g, ' ');

/** Reserved words that start and end a command of its own (a loop, an `if`, a `case`). */
const OPENS = ['for', 'while', 'until', 'select', 'if', 'case'];
const CLOSES = ['done', 'fi', 'esac'];
/** Reserved words a command follows, as it follows `;`. */
const LEADS = ['do', 'then', 'else', 'elif', 'if', 'while', 'until', '!', 'time'];

/**
 * The commands `line` sends to the background, each without its `&`: those of the line itself
 * that end in `&` (`a & b &` sends both, `cd web && npm start &` the whole list), not one in
 * quotes, in a subshell or a group, nor `&&`, a redirection (`2>&1`, `&>`, `|&`) or PowerShell's
 * call operator (`& ./build.ps1`).
 */
export function backgroundCommands(line: string): string[] {
  const out: string[] = [];
  let part = '';
  let quote: string | null = null;
  let depth = 0;
  // Where a command starts (a reserved word counts only there).
  let atCommand = true;
  for (let i = 0; i < line.length; i++) {
    const c = line.charAt(i);
    const next = line.charAt(i + 1);
    if (quote) {
      part += c;
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"') {
        part += next;
        i++;
      }
      continue;
    }
    if (c === '\\') {
      part += c + next;
      i++;
      atCommand = false;
      continue;
    }
    // A word: a reserved word where a command starts opens or closes a loop, an `if` or a
    // `case`.
    if (/[\w./$~-]/.test(c)) {
      const word = /^[\w./$~-]+/.exec(line.slice(i))?.[0] ?? c;
      if (atCommand && /^[\s;&|)]?$/.test(line.charAt(i + word.length))) {
        if (OPENS.includes(word)) depth++;
        else if (CLOSES.includes(word)) depth = Math.max(0, depth - 1);
      }
      // A command follows `do`, `then`, `if`…, not another word.
      atCommand = atCommand && LEADS.includes(word);
      part += word;
      i += word.length - 1;
      continue;
    }
    if (/[;&|(){}\n]/.test(c)) atCommand = true;
    else if (!/\s/.test(c)) atCommand = false;
    if (c === "'" || c === '"') quote = c;
    else if (c === '(' || c === '{') depth++;
    else if (c === ')' || c === '}') depth = Math.max(0, depth - 1);
    else if (depth === 0 && (c === ';' || c === '\n')) {
      part = '';
      continue;
    } else if (depth === 0 && c === '&') {
      const prev = line.charAt(i - 1);
      if (next === '&') {
        part += '&&';
        i++;
        continue;
      }
      if (!['>', '<', '|'].includes(prev) && next !== '>' && part.trim()) {
        out.push(part.trim());
        part = '';
        continue;
      }
    }
    part += c;
  }
  return out;
}

/** Whether block `b`'s line sends `command` to the background. */
export function sends(b: CommandOf, command: string): boolean {
  const want = squashed(command);
  return backgroundCommands(b.command).some((c) => squashed(c) === want);
}

/** What a background block's command line shows. */
export function jobLabel(job: Pick<Job, 'command'>): string {
  return job.command.replace(/\s*&\s*$/, '').trim();
}

/**
 * `cards` with what an ended background block wrote as a background block of the terminal's,
 * above the prompt, headed with its command and with its exit status. Unchanged if it wrote
 * nothing.
 */
export function withEndedJob(
  cards: Card[],
  key: number,
  job: Pick<Job, 'command' | 'cwd' | 'startedAt'>,
  output: readonly StyledLine[],
  exit: number | null,
  finishedAt: number,
): Card[] {
  if (output.length === 0) return cards;
  const card: Card = {
    key,
    blockId: null,
    kind: 'background',
    command: job.command,
    cwd: job.cwd,
    exit,
    startedAt: job.startedAt,
    finishedAt,
    prompt: [],
    output: [...output],
    outputText: plainText([...output]),
    branch: null,
  };
  return [...cards, card];
}

export interface JobTracker {
  /** The background blocks running, oldest first. */
  running: () => readonly Job[];
  /**
   * One started (`blocks`: the terminal's command blocks, the newest first): its command block
   * is the newest whose line sends its command; if none does (yet: the block may not be known
   * when the event comes), the next one to finish (see [`blockFinished`]). One that came back
   * with its terminal has none (its blocks are from before).
   */
  started: (info: JobInfo, screen: JobScreen, blocks: readonly CommandOf[]) => Job;
  /** A command block started or finished: whether a running one is its now. */
  blockStarted: (b: CommandOf) => boolean;
  blockFinished: (b: CommandOf) => boolean;
  /** One was asked to stop. */
  stopping: (id: string, how: Stop) => Job | null;
  /** One ended: no longer running (`null`: not known). */
  ended: (id: string) => Job | null;
  /** The session ended: every one with it. */
  endAll: () => Job[];
}

export function createJobTracker(now: () => number = Date.now): JobTracker {
  let jobs: Job[] = [];
  /** Jobs whose command block is not known yet, by key. */
  const waiting = new Set<number>();
  let nextKey = 1;
  const assign = (b: CommandOf, fallback: boolean) => {
    let changed = false;
    jobs = jobs.map((j) => {
      if (!waiting.has(j.key) || !(fallback || sends(b, j.command))) return j;
      waiting.delete(j.key);
      changed = true;
      return { ...j, blockId: b.id };
    });
    return changed;
  };
  const remove = (keep: (j: Job) => boolean) => {
    const gone = jobs.filter((j) => !keep(j));
    jobs = jobs.filter(keep);
    for (const j of gone) waiting.delete(j.key);
    return gone;
  };
  return {
    running: () => jobs,
    started: (info, screen, blocks) => {
      const from = info.reattached ? null : (blocks.find((b) => sends(b, info.command)) ?? null);
      const job: Job = {
        id: info.id,
        key: nextKey++,
        command: info.command,
        cwd: info.cwd ?? null,
        startedAt: info.startedAt ?? now(),
        blockId: from?.id ?? null,
        screen,
        stopping: null,
      };
      // The core sends an id once; one sent again takes the place of the first.
      remove((j) => j.id !== info.id).forEach((j) => j.screen.dispose());
      jobs = [...jobs, job];
      if (!from && !info.reattached) waiting.add(job.key);
      return job;
    },
    blockStarted: (b) => assign(b, false),
    blockFinished: (b) => assign(b, true),
    stopping: (id, how) => {
      const old = jobs.find((j) => j.id === id);
      if (!old) return null;
      const job = { ...old, stopping: how };
      jobs = jobs.map((j) => (j === old ? job : j));
      return job;
    },
    ended: (id) => remove((j) => j.id !== id)[0] ?? null,
    endAll: () => remove(() => false),
  };
}
