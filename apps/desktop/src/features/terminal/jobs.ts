// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Background jobs of a shell, as its integration script reports them (`OSC 633;P;Jobs=…`: the
 * process group ids of the jobs still running in bash, zsh and fish, PowerShell's job ids).
 *
 * A job that shows up in a report was started by the command that finished just before it
 * (`pnpm dev &`). Output of background processes that comes at the prompt while jobs run
 * goes to the job started last, so it stays in that job's block instead of between the
 * commands; the view pins running jobs, and puts a job's block among the others once it ended.
 * A job's last output can still be settling into a block when the shell reports it ended (zsh
 * and fish report it as soon as it exits): an ended job takes output until it is closed.
 * A job is stopped with a key the scripts bind (`STOP_KEY`), followed by its id and the signal.
 */
import type { StyledLine } from './blockView/snapshot';

/**
 * The key the scripts bind to stopping a job. PowerShell's is Ctrl+Alt+Shift+F11: ConPTY passes
 * on only the function keys it knows (F1 to F12), and drops others.
 */
export const STOP_KEY = '\x1b[2428~';
export const POWERSHELL_STOP_KEY = '\x1b[23;8~';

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
  /** What it wrote at the prompt meanwhile. */
  output: StyledLine[];
  outputText: string;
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
  /** The jobs to pin: those running, and those ended but not closed yet (oldest first). */
  pinned: () => readonly Job[];
  /**
   * A report of the jobs still running: jobs not known yet started (by `starter`, if given),
   * known ones missing from it ended.
   */
  report: (ids: string[], starter: JobStarter | null) => { started: Job[]; ended: Job[] };
  /**
   * Output that came at the prompt: the job started last takes it, else the one that ended last
   * and is not closed yet (`null`: none).
   */
  attach: (output: StyledLine[], outputText: string) => Job | null;
  /** Ended jobs take no more output: as they are now (with what they took since they ended). */
  close: (keys: number[]) => Job[];
  /** A signal was sent to a job. */
  stopping: (key: number, signal: StopSignal) => void;
  /** The session ended: every job with it (those not closed yet too). */
  endAll: () => Job[];
}

export function createJobTracker(now: () => number = Date.now): JobTracker {
  let jobs: Job[] = [];
  /** Ended, not closed yet. */
  let ending: Job[] = [];
  let nextKey = 1;
  return {
    running: () => jobs,
    pinned: () => (ending.length > 0 ? [...ending, ...jobs] : jobs),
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
          output: [],
          outputText: '',
          stopping: null,
        }));
      if (ended.length > 0 || started.length > 0) {
        jobs = [...jobs.filter((j) => ids.includes(j.id)), ...started];
        ending = [...ending, ...ended];
      }
      return { started, ended };
    },
    attach: (output, outputText) => {
      const list = jobs.length > 0 ? jobs : ending;
      const last = list[list.length - 1];
      if (!last || output.length === 0) return null;
      const job: Job = {
        ...last,
        output: [...last.output, ...output],
        outputText: last.outputText ? `${last.outputText}\n${outputText}` : outputText,
      };
      if (list === jobs) jobs = [...jobs.slice(0, -1), job];
      else ending = [...ending.slice(0, -1), job];
      return job;
    },
    close: (keys) => {
      const closed = ending.filter((j) => keys.includes(j.key));
      ending = ending.filter((j) => !keys.includes(j.key));
      return closed;
    },
    stopping: (key, signal) => {
      jobs = jobs.map((j) => (j.key === key ? { ...j, stopping: signal } : j));
    },
    endAll: () => {
      const ended = [...ending, ...jobs];
      jobs = [];
      ending = [];
      return ended;
    },
  };
}
