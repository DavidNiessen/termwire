// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Background jobs of a shell, as its integration script reports them (`OSC 633;P;Jobs=…`: the
 * process group ids of the jobs still running in bash, zsh and fish, PowerShell's job ids).
 *
 * A job that shows up in a report was started by the command that finished just before it
 * (`pnpm dev &`). The view pins the jobs running, each with a button that stops it (with the
 * keys the scripts bind, see `integrationKeys.ts`). What a job writes while a
 * command is edited at the prompt is a background block (see `promptEditor.ts`); a background
 * block that starts while jobs run is taken to be the job started last, whose pinned row
 * shows it when opened.
 */
import { ansiToSegments } from '@/lib/ansi';

import {
  DEFAULT_BG,
  DEFAULT_FG,
  type RunStyle,
  type StyledLine,
  type StyledRun,
} from './blockView/snapshot';
import { unescapeCommand } from './blocks';

/**
 * What is kept of what a PowerShell job wrote (the end of it): the script sends no more.
 * PowerShell keeps a job's output until `Receive-Job` fetches it, so none of it reaches the
 * terminal: the script reports it on a key (`IntegrationKeys.output`), with
 * `OSC 633;P;JobOutput=<nonce>;<id>;<text>` (fetched with `-Keep`: the job keeps it).
 */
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

// eslint-disable-next-line no-control-regex
const CONTROLS = /[\x00-\x08\x0b-\x1a\x1c-\x1f\x7f-\x9f]/g;

/**
 * A `JobOutput=` report: the job's id and what it wrote, with its colours (SGR; every other
 * escape sequence and control character is taken out when drawn, see [`textLines`]), its end
 * kept to [`MAX_JOB_OUTPUT`]. `null`: not the script's (the nonce does not match) or not such a
 * report.
 */
export function parseJobOutput(
  value: string,
  nonce: string | null,
): { id: string; text: string } | null {
  if (!nonce) return null;
  const [from, id, escaped, ...rest] = value.split(';');
  if (from !== nonce || id === undefined || escaped === undefined || rest.length > 0) return null;
  if (!/^\d{1,10}$/.test(id)) return null;
  let text = unescapeCommand(escaped).replace(/\r\n/g, '\n');
  if (text.length > MAX_JOB_OUTPUT) text = text.slice(text.length - MAX_JOB_OUTPUT);
  return { id, text };
}

/** A segment's style as the blocks draw it. */
function styleOf(s: ReturnType<typeof ansiToSegments>[number]): RunStyle {
  const style: RunStyle = {};
  let fg = s.fg;
  let bg = s.bg;
  if (s.inverse) [fg, bg] = [bg ?? DEFAULT_BG, fg ?? DEFAULT_FG];
  if (fg !== undefined) style.fg = fg;
  if (bg !== undefined) style.bg = bg;
  if (s.bold) style.bold = true;
  if (s.dim) style.dim = true;
  if (s.italic) style.italic = true;
  if (s.underline) style.underline = true;
  return style;
}

/**
 * What a job wrote (from [`parseJobOutput`]) as lines to draw, in its colours: a line written
 * over (`\r`) as it ended up, blank lines at its start and end left out and a run of them shown
 * as one.
 */
export function textLines(text: string): StyledLine[] {
  const lines: StyledRun[][] = [[]];
  // A carriage return: what comes next on the line writes over it.
  let over = false;
  for (const seg of ansiToSegments(text)) {
    const style = styleOf(seg);
    const parts = seg.text.split('\n');
    parts.forEach((part, i) => {
      if (i > 0) {
        lines.push([]);
        over = false;
      }
      const pieces = part.split('\r');
      pieces.forEach((piece, j) => {
        if (j > 0) over = true;
        const t = piece.replace(CONTROLS, '');
        if (!t) return;
        if (over) {
          lines[lines.length - 1] = [];
          over = false;
        }
        lines.at(-1)?.push({ text: t, style });
      });
    });
  }
  const out: StyledLine[] = [];
  for (const runs of lines) {
    const blank = !runs.some((r) => r.text.trim());
    if (blank && (out.length === 0 || out.at(-1)?.runs.length === 0)) continue;
    out.push({ runs: blank ? [] : runs });
  }
  while (out.at(-1)?.runs.length === 0) out.pop();
  return out;
}

/** What a job wrote as plain text (to find and copy). */
export function plainText(text: string): string {
  return textLines(text)
    .map((l) => l.runs.map((r) => r.text).join(''))
    .join('\n');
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
