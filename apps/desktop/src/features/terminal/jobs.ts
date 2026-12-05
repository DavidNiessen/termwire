// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Background jobs of a shell, as its integration script reports them (`OSC 633;P;Jobs=…`: the
 * process group ids of the jobs still running in bash, zsh and fish, PowerShell's job ids).
 *
 * A job that shows up in a report was started by the command that finished just before it
 * (`pnpm dev &`). The view pins the jobs running, each with a button that stops it: a key the
 * scripts bind (`STOP_KEY`), followed by its id and the signal. What a job writes while a
 * command is edited at the prompt is a background block (see `promptEditor.ts`); a background
 * block that starts while jobs run is taken to be the job started last, whose pinned row
 * shows it when opened.
 */
import type { StyledLine } from './blockView/snapshot';
import { unescapeCommand } from './blocks';

/**
 * The key the scripts bind to stopping a job. PowerShell's is Ctrl+Alt+Shift+F11: ConPTY passes
 * on only the function keys it knows (F1 to F12), and drops others.
 */
export const STOP_KEY = '\x1b[2428~';
export const POWERSHELL_STOP_KEY = '\x1b[23;8~';
/**
 * The key PowerShell's script binds to reporting what a job wrote (Ctrl+Alt+Shift+F8),
 * followed by its id: PowerShell keeps a job's output until `Receive-Job` fetches it, so
 * nothing of it reaches the terminal. The script answers with
 * `OSC 633;P;JobOutput=<nonce>;<id>;<text>` (fetched with `-Keep`: the job keeps it), and
 * announces the key with `JobOutput=<nonce>` alone.
 */
export const POWERSHELL_OUTPUT_KEY = '\x1b[19;8~';
/** What is kept of a job's output (the end of it): the script sends no more. */
export const MAX_JOB_OUTPUT = 16 * 1024;

/** Signals a job is stopped with: interrupted first (as Ctrl+C), then killed. */
export type StopSignal = 'INT' | 'KILL';

export interface Job {
  /** As reported (a process group id, or PowerShell's job id). */
  id: string;
  /** Unique within the terminal (ids are reused). */
  key: number;
  /** The command line that started it (empty: not known). */
  command: string;
  /** Its command's block, and its working directory. */
  blockId: number | null;
  cwd: string | null;
  startedAt: number;
  /** The background blocks (card keys) that came while it ran last of the jobs, oldest first. */
  cards: readonly number[];
  /** What PowerShell kept of its output, as last fetched (`undefined`: not fetched). */
  text?: string;
  /** The last signal sent to it from the app. */
  stopping: StopSignal | null;
}

/** The command that finished last, before the report a new job shows up in. */
export interface JobStarter {
  command: string;
  blockId: number;
  cwd: string | null;
}

/** The ids of a `Jobs=` report (process or job ids: digits only). */
export function parseJobs(value: string): string[] {
  const ids = value
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^\d{1,10}$/.test(s));
  return [...new Set(ids)];
}

/** The key to send to stop job `id` with `signal` (see the scripts' stop functions). */
export function stopSequence(id: string, signal: StopSignal, powershell: boolean): string {
  return `${powershell ? POWERSHELL_STOP_KEY : STOP_KEY}${id.padStart(10, '0')}${signal === 'INT' ? 'I' : 'K'}`;
}

/** The key to send for what PowerShell job `id` wrote (see [`POWERSHELL_OUTPUT_KEY`]). */
export function outputSequence(id: string): string {
  return `${POWERSHELL_OUTPUT_KEY}${id.padStart(10, '0')}O`;
}

/* eslint-disable no-control-regex */
const ANSI = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?|[@-Z\\-_])/g;
const CONTROLS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;
/* eslint-enable no-control-regex */

/**
 * A `JobOutput=` report (see [`POWERSHELL_OUTPUT_KEY`]): `announce` for the key's announcement,
 * else the job's id and what it wrote as plain text (colours and other escape sequences and
 * control characters taken out, its end kept to [`MAX_JOB_OUTPUT`]). `null`: not from the
 * script (the nonce does not match) or not such a report.
 */
export function parseJobOutput(
  value: string,
  nonce: string | null,
): { announce: true } | { announce: false; id: string; text: string } | null {
  if (!nonce) return null;
  const parts = value.split(';');
  if (parts[0] !== nonce) return null;
  if (parts.length === 1) return { announce: true };
  const [, id, escaped] = parts;
  if (parts.length !== 3 || id === undefined || escaped === undefined) return null;
  if (!/^\d{1,10}$/.test(id)) return null;
  let text = unescapeCommand(escaped)
    .replace(/\r\n?/g, '\n')
    .replace(ANSI, '')
    .replace(CONTROLS, '')
    .replace(/\n+$/, '');
  if (text.length > MAX_JOB_OUTPUT) text = text.slice(text.length - MAX_JOB_OUTPUT);
  return { announce: false, id, text };
}

/** Plain text (from [`parseJobOutput`]) as lines to draw. */
export function textLines(text: string): StyledLine[] {
  return text.split('\n').map((t) => ({ runs: t ? [{ text: t, style: {} }] : [] }));
}

/** The signal the next stop sends: an interrupt, then a kill if it is still running. */
export function nextSignal(job: Job): StopSignal {
  return job.stopping === null ? 'INT' : 'KILL';
}

/** What a job's command line shows, without the `&` that sent it to the background. */
export function jobLabel(job: Pick<Job, 'command'>): string {
  return job.command.replace(/\s*&\s*$/, '').trim();
}

export interface JobTracker {
  /** The jobs still running, oldest first. */
  running: () => readonly Job[];
  /**
   * A report of the jobs still running: jobs not known yet started (by `starter`, if given),
   * known ones missing from it ended.
   */
  report: (ids: string[], starter: JobStarter | null) => { started: Job[]; ended: Job[] };
  /**
   * A background block (by its card key) came: the job started last takes it, unless a job
   * took it already (a block that grew). Returns the job that has it (`null`: none).
   */
  attach: (card: number) => Job | null;
  /** What a running job wrote was fetched (PowerShell): the job, or `null` if not running. */
  fetched: (id: string, text: string) => Job | null;
  /** A signal was sent to a job. */
  stopping: (key: number, signal: StopSignal) => void;
  /** The session ended: every job with it. */
  endAll: () => Job[];
}

export function createJobTracker(now: () => number = Date.now): JobTracker {
  let jobs: Job[] = [];
  let nextKey = 1;
  return {
    running: () => jobs,
    report: (ids, starter) => {
      const ended = jobs.filter((j) => !ids.includes(j.id));
      const known = new Set(jobs.map((j) => j.id));
      const started: Job[] = ids
        .filter((id) => !known.has(id))
        .map((id) => ({
          id,
          key: nextKey++,
          command: starter?.command ?? '',
          blockId: starter?.blockId ?? null,
          cwd: starter?.cwd ?? null,
          startedAt: now(),
          cards: [],
          stopping: null,
        }));
      if (ended.length > 0 || started.length > 0) {
        jobs = [...jobs.filter((j) => ids.includes(j.id)), ...started];
      }
      return { started, ended };
    },
    attach: (card) => {
      const has = jobs.find((j) => j.cards.includes(card));
      if (has) return has;
      const last = jobs.at(-1);
      if (!last) return null;
      const job = { ...last, cards: [...last.cards, card] };
      jobs = [...jobs.slice(0, -1), job];
      return job;
    },
    fetched: (id, text) => {
      const at = jobs.findIndex((j) => j.id === id);
      const old = jobs[at];
      if (!old) return null;
      if (old.text === text) return old;
      const job = { ...old, text };
      jobs = jobs.map((j, i) => (i === at ? job : j));
      return job;
    },
    stopping: (key, signal) => {
      jobs = jobs.map((j) => (j.key === key ? { ...j, stopping: signal } : j));
    },
    endAll: () => {
      const ended = jobs;
      jobs = [];
      return ended;
    },
  };
}
