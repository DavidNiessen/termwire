// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Background jobs of a shell, as its integration script reports them (`OSC 633;P;Jobs=…`: the
 * process group ids of the jobs still running in bash, zsh and fish, PowerShell's job ids).
 *
 * A job that shows up in a report was started by the command that finished just before it
 * (`pnpm dev &`). The view pins the jobs running, each with a button that stops it (with the
 * keys the scripts bind, see `integrationKeys.ts`). What a job writes while a
 * command is edited at the prompt is a background block (see `promptEditor.ts`); a background
 * block that starts while jobs run is taken to be the job started last's. The job keeps it
 * (it is not one of the terminal's blocks): its pinned row shows it when opened, and once the
 * job ended it is one block above the prompt if the setting says so (`endedJobOutput`), as
 * what a PowerShell job wrote is.
 */
import { ansiToSegments } from '@/lib/ansi';

import type { Card } from './blockView/controller';
import {
  DEFAULT_BG,
  DEFAULT_FG,
  type RunStyle,
  type StyledLine,
  type StyledRun,
} from './blockView/snapshot';
import { unescape633 } from './shellDialect';

/**
 * What is kept of what a PowerShell job wrote (the end of it): the script sends no more.
 * PowerShell keeps a job's output until `Receive-Job` fetches it, so none of it reaches the
 * terminal: the script reports it on a key (`IntegrationKeys.output`), with
 * `OSC 633;P;JobOutput=<nonce>;<id>;<text>` (fetched with `-Keep`: the job keeps it).
 */
export const MAX_JOB_OUTPUT = 16 * 1024;

/** Signals a job is stopped with: interrupted first (as Ctrl+C), then killed. */
export type StopSignal = 'INT' | 'KILL';

/** A background block a job wrote, as the block view captured it (see [`JobTracker.attach`]). */
export interface JobBlock {
  /** The block view's key of it: the same block, grown, comes again with the same key. */
  key: number;
  lines: readonly StyledLine[];
  /** Its plain text. */
  text: string;
}

/**
 * How many of the jobs that ended last keep their background blocks: more of such a block is
 * still theirs (zsh writes its notice that a job ended after it reported the job gone, and the
 * block is captured once the prompt is drawn again under it).
 */
export const ENDED_KEPT = 8;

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
  /**
   * The background blocks that came while it ran last of the jobs, oldest first (what it wrote
   * to the terminal; PowerShell keeps what a job writes instead, see `text`).
   */
  blocks: readonly JobBlock[];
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
  let text = unescape633(escaped).replace(/\r\n/g, '\n');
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

/** What a job wrote to the terminal: its background blocks, one after the other. */
export function writtenLines(job: Pick<Job, 'blocks'>): StyledLine[] {
  return job.blocks.flatMap((b) => b.lines);
}

/** The plain text of [`writtenLines`]. */
export function writtenText(job: Pick<Job, 'blocks'>): string {
  return job.blocks.map((b) => b.text).join('\n');
}

/**
 * `cards` with what an ended job wrote as a background block headed with its command (with
 * `endedJobOutput` on): in place of the block `key` if it is one of them already (more came
 * after the job ended), else after them, above the prompt. Unchanged if it wrote nothing.
 */
export function withEndedJob(
  cards: Card[],
  key: number,
  job: Job,
  output: { lines: readonly StyledLine[]; text: string },
  finishedAt: number,
): Card[] {
  if (output.lines.length === 0) return cards;
  const at = cards.findIndex((c) => c.key === key);
  const card: Card = {
    key,
    blockId: null,
    kind: 'background',
    command: job.command,
    cwd: job.cwd,
    exit: null,
    startedAt: job.startedAt,
    finishedAt: cards[at]?.finishedAt ?? finishedAt,
    prompt: [],
    output: [...output.lines],
    outputText: output.text,
    branch: null,
  };
  return at >= 0 ? cards.map((c, i) => (i === at ? card : c)) : [...cards, card];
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

/**
 * A command as told from a shell's notice of it: without its `&`, spaces, brackets and `;`,
 * which shells print in their own way (bash prints `(a; b) &` as `( a; b )`).
 */
function squashed(command: string): string {
  return command.replace(/\s*&\s*$/, '').replace(/[\s();]/g, '');
}

/**
 * Whether `line` is a shell's notice that the job started with `command` ended (or stopped):
 * bash's `[1]+  Done   cmd` and `[2]-  Exit 1   cmd`, zsh's `[1]  + done   cmd` and
 * `[1]  + exit 1   cmd`, fish's `fish: Job 1, 'cmd' has ended` (a long `cmd` cut short with
 * `…`). bash prints its notice only after it reported the job gone (at its next prompt), so it is
 * told by what it says, not by when it comes.
 */
export function noticeAbout(line: string, command: string): boolean {
  const want = squashed(command);
  if (!want) return false;
  const text = line.trim();
  const fish = /^fish: Job \d+, '(.*)' (?:has ended|has stopped|terminated by signal\b.*)$/.exec(
    text,
  );
  if (fish) {
    const said = fish[1] ?? '';
    const cut = /(?:…|\.\.\.)$/.exec(said);
    const got = squashed(cut ? said.slice(0, cut.index) : said);
    return cut ? got.length > 0 && want.startsWith(got) : got === want;
  }
  // The job's number, the current (+) or previous (-) job's mark, its state, then its command.
  const posix = /^\[\d+\]\s*[+-]?\s+(\S.*)$/.exec(text);
  if (!posix) return false;
  const rest = squashed(posix[1] ?? '');
  return rest.length > want.length && rest.endsWith(want);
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
   * A background block came: the job started last takes it, unless a job took it already (a
   * block that grew), also one of the jobs that ended last (see [`ENDED_KEPT`]), or it starts
   * with the shell's notice that a job ended (see [`noticeAbout`]): that job takes it. A job
   * keeps `limit` lines of its blocks (the newest block whole). Returns the job that has it now,
   * and whether it ended (`null`: none has it).
   */
  attach: (block: JobBlock, limit: number) => { job: Job; ended: boolean } | null;
  /** What a running job wrote was fetched (PowerShell): the job, or `null` if not running. */
  fetched: (id: string, text: string) => Job | null;
  /** A signal was sent to a job. */
  stopping: (key: number, signal: StopSignal) => void;
  /** The session ended: every job with it. */
  endAll: () => Job[];
}

/** `job` with `block` (in place of the one it grew from), its oldest blocks over `limit` lines gone. */
function withBlock(job: Job, block: JobBlock, limit: number): Job {
  const at = job.blocks.findIndex((b) => b.key === block.key);
  let blocks = at >= 0 ? job.blocks.map((b, i) => (i === at ? block : b)) : [...job.blocks, block];
  let lines = blocks.reduce((n, b) => n + b.lines.length, 0);
  while (blocks.length > 1 && lines > limit) {
    lines -= blocks[0]?.lines.length ?? 0;
    blocks = blocks.slice(1);
  }
  return { ...job, blocks };
}

export function createJobTracker(now: () => number = Date.now): JobTracker {
  let jobs: Job[] = [];
  /** The jobs that ended last, oldest first (see [`ENDED_KEPT`]). */
  let gone: Job[] = [];
  /** The jobs (keys) whose notice that they ended came: a shell gives each one notice. */
  const noticed = new Set<number>();
  const keep = (ended: Job[]) => {
    if (ended.length === 0) return;
    gone = [...gone, ...ended].slice(-ENDED_KEPT);
    for (const key of noticed) {
      if (!gone.some((j) => j.key === key) && !jobs.some((j) => j.key === key)) {
        noticed.delete(key);
      }
    }
  };
  let nextKey = 1;
  return {
    running: () => jobs,
    report: (ids, starter) => {
      const ended = jobs.filter((j) => !ids.includes(j.id));
      keep(ended);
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
          blocks: [],
          stopping: null,
        }));
      if (ended.length > 0 || started.length > 0) {
        jobs = [...jobs.filter((j) => ids.includes(j.id)), ...started];
      }
      return { started, ended };
    },
    attach: (block, limit) => {
      const has = (j: Job) => j.blocks.some((b) => b.key === block.key);
      let running = jobs.findIndex(has);
      let ended = running < 0 ? gone.findIndex(has) : -1;
      if (running < 0 && ended < 0) {
        // A notice of the shell's that a job ended: that job's. bash's comes once the job was
        // reported gone, zsh's and fish's before: of jobs with the same command, one that ended
        // and had no notice yet, else one still running.
        const first = block.text.split('\n').find((l) => l.trim()) ?? '';
        const about = (j: Job) => !noticed.has(j.key) && noticeAbout(first, j.command);
        ended = gone.findLastIndex(about);
        if (ended < 0) running = jobs.findLastIndex(about);
        const to = ended >= 0 ? gone[ended] : jobs[running];
        if (to) noticed.add(to.key);
      }
      if (ended >= 0) {
        const old = gone[ended];
        if (!old) return null;
        const job = withBlock(old, block, limit);
        gone = gone.map((j, i) => (i === ended ? job : j));
        return { job, ended: true };
      }
      const at = running >= 0 ? running : jobs.length - 1;
      const old = jobs[at];
      if (!old) return null;
      const job = withBlock(old, block, limit);
      jobs = jobs.map((j, i) => (i === at ? job : j));
      return { job, ended: false };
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
      keep(ended);
      return ended;
    },
  };
}
