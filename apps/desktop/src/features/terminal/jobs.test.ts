// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import {
  createJobTracker,
  jobLabel,
  MAX_JOB_OUTPUT,
  nextSignal,
  noticeAbout,
  parseJobOutput,
  parseJobs,
  plainText,
  textLines,
  writtenLines,
  writtenText,
} from './jobs';
import { DEFAULT_BG, DEFAULT_FG } from './blockView/snapshot';

const dev = { command: 'pnpm dev &', blockId: 4, cwd: '/src' };

/** A background block of the block view, by its key, with lines of plain text. */
const block = (key: number, ...lines: string[]) => ({
  key,
  lines: lines.map((text) => ({ runs: [{ text, style: {} }] })),
  text: lines.join('\n'),
});
const keysOf = (j: { blocks: readonly { key: number }[] }) => j.blocks.map((b) => b.key);

describe('jobs', () => {
  it('reads the ids of a report', () => {
    expect(parseJobs('')).toEqual([]);
    expect(parseJobs('4242,4250')).toEqual(['4242', '4250']);
    expect(parseJobs('4242,,x;1,4242')).toEqual(['4242']);
  });

  it('starts a job with the command that ran before it, and ends it once not reported', () => {
    const t = createJobTracker(() => 1000);
    const { started } = t.report(['4242'], dev);
    expect(started.map((j) => [j.id, j.command, j.blockId, j.startedAt])).toEqual([
      ['4242', 'pnpm dev &', 4, 1000],
    ]);
    // Reported again (the next prompt): still the same job.
    expect(t.report(['4242'], null)).toEqual({ started: [], ended: [] });
    const { ended } = t.report([], null);
    expect(ended.map((j) => j.id)).toEqual(['4242']);
    expect(t.running()).toEqual([]);
  });

  it('gives a background block to the job started last, once', () => {
    const t = createJobTracker();
    expect(t.attach(block(1, 'x'), 100)).toBeNull();
    t.report(['4242'], dev);
    t.report(['4242', '4250'], { command: 'tail -f log &', blockId: 6, cwd: null });
    expect(t.attach(block(2, 'a'), 100)).toMatchObject({ job: { id: '4250' }, ended: false });
    // The same block, grown: still that job's, in place of what it was.
    t.report(['4242', '4250', '4300'], null);
    const grown = t.attach(block(2, 'a', 'b'), 100);
    expect(grown).toMatchObject({ job: { id: '4250' }, ended: false });
    expect(t.running().map(keysOf)).toEqual([[], [2], []]);
    expect(t.running()[1]?.blocks[0]?.text).toBe('a\nb');
    expect(t.attach(block(3, 'c'), 100)?.job.id).toBe('4300');
  });

  it('keeps the blocks of a job that ended, also one that grew after its end', () => {
    const t = createJobTracker();
    t.report(['4242'], dev);
    t.attach(block(1, '> turbo dev'), 100);
    const [ended] = t.report([], null).ended;
    expect(ended && keysOf(ended)).toEqual([1]);
    // zsh's notice of its end, in the same block, after it reported the job gone.
    const grown = t.attach(block(1, '> turbo dev', '[1]  + exit 1     pnpm dev'), 100);
    expect(grown).toMatchObject({ job: { id: '4242', command: 'pnpm dev &' }, ended: true });
    expect(grown && writtenLines(grown.job).length).toBe(2);
    // A new block while no job runs is no job's.
    expect(t.attach(block(2, 'x'), 100)).toBeNull();
    // Jobs that ended with the session keep theirs too.
    t.report(['4300'], dev);
    t.attach(block(3, 'y'), 100);
    t.endAll();
    expect(t.attach(block(3, 'y', 'z'), 100)).toMatchObject({ job: { id: '4300' }, ended: true });
  });

  it("tells the shells' notices that a job ended, by its command", () => {
    const cmd = `sh -c 'sleep 1; echo JO""B1; sleep 1' &`;
    // As bash 5, zsh 5.9 and fish 3.7 print them.
    expect(
      noticeAbout(`[1]+  Done                    sh -c 'sleep 1; echo JO""B1; sleep 1'`, cmd),
    ).toBe(true);
    expect(
      noticeAbout(`[2]-  Exit 1                  sh -c 'sleep 1; echo JO""B1; sleep 1'`, cmd),
    ).toBe(true);
    expect(noticeAbout(`[1]  + done       sh -c 'sleep 1; echo JO""B1; sleep 1'`, cmd)).toBe(true);
    expect(noticeAbout(`[1]  + exit 1     pnpm dev`, 'pnpm dev &')).toBe(true);
    expect(noticeAbout(`fish: Job 1, 'sh -c 'sleep 1; echo JO""B1; …' has ended`, cmd)).toBe(true);
    expect(noticeAbout(`fish: Job 1, 'pnpm dev &' has ended`, 'pnpm dev &')).toBe(true);
    expect(
      noticeAbout(
        `fish: Job 2, 'pnpm dev' terminated by signal SIGTERM (Polite quit request)`,
        'pnpm dev &',
      ),
    ).toBe(true);
    // bash prints a subshell in its own way.
    expect(
      noticeAbout('[1]+  Done                    ( sleep 1; echo hi )', '(sleep 1; echo hi) &'),
    ).toBe(true);
    // Not the job's, or not a notice.
    expect(noticeAbout('[1]+  Done                    make', 'pnpm dev &')).toBe(false);
    expect(noticeAbout(`fish: Job 1, 'make …' has ended`, 'pnpm dev &')).toBe(false);
    expect(noticeAbout('[1] 4242', 'pnpm dev &')).toBe(false);
    expect(noticeAbout('pnpm dev', 'pnpm dev &')).toBe(false);
    expect(noticeAbout('[1]+  Done   x', '')).toBe(false);
  });

  it('gives a notice that a job ended to that job, also after it ended', () => {
    const t = createJobTracker();
    t.report(['4242'], dev);
    t.report(['4242', '4250'], { command: 'tail -f log &', blockId: 6, cwd: null });
    t.attach(block(1, 'ready'), 100);
    // bash: the job reported gone, then its notice at the next prompt, a block of its own.
    t.report(['4250'], null);
    const done = t.attach(block(2, '', '[1]+  Done                    pnpm dev'), 100);
    expect(done).toMatchObject({ job: { id: '4242' }, ended: true });
    // While it still runs (zsh, before its report): that job's, not the one started last.
    t.report(['4250', '4300'], dev);
    const running = t.attach(block(3, '[3]  + exit 1     pnpm dev'), 100);
    expect(running).toMatchObject({ job: { id: '4300' }, ended: false });
    const other = t.attach(block(4, '[2]  + done       tail -f log'), 100);
    expect(other).toMatchObject({ job: { id: '4250' }, ended: false });
  });

  it('forgets the blocks of jobs that ended long ago', () => {
    const t = createJobTracker();
    for (let n = 1; n <= 9; n++) {
      t.report([String(n)], dev);
      t.attach(block(n, 'x'), 100);
      t.report([], null);
    }
    expect(t.attach(block(1, 'x', 'y'), 100)).toBeNull();
    expect(t.attach(block(2, 'x', 'y'), 100)?.ended).toBe(true);
  });

  it('keeps as many lines of what a job wrote as asked, the newest block whole', () => {
    const t = createJobTracker();
    t.report(['4242'], dev);
    t.attach(block(1, 'a', 'b'), 4);
    t.attach(block(2, 'c', 'd'), 4);
    t.attach(block(3, 'e'), 4);
    const [job] = t.running();
    expect(job && keysOf(job)).toEqual([2, 3]);
    expect(job && writtenText(job)).toBe('c\nd\ne');
    t.attach(block(4, '1', '2', '3', '4', '5'), 4);
    expect(t.running().map(keysOf)).toEqual([[4]]);
  });

  it('interrupts first, then kills', () => {
    const t = createJobTracker();
    const [job] = t.report(['4242'], dev).started;
    expect(job && nextSignal(job)).toBe('INT');
    t.stopping(job?.key ?? 0, 'INT');
    const [now] = t.running();
    expect(now && nextSignal(now)).toBe('KILL');
    expect(t.endAll()).toHaveLength(1);
    expect(t.running()).toEqual([]);
  });

  it('reads what a PowerShell job wrote, only from the script', () => {
    expect(parseJobOutput('n0nce', 'n0nce')).toBeNull();
    expect(parseJobOutput('n0nce;3;ready\\x0d\\x0aGET /\\x3b\\\\x\\x0a', 'n0nce')).toEqual({
      id: '3',
      text: 'ready\nGET /;\\x\n',
    });
    // Not the session's nonce, or not a job id: not the script's.
    expect(parseJobOutput('other;3;x', 'n')).toBeNull();
    expect(parseJobOutput('n;3;x', null)).toBeNull();
    expect(parseJobOutput('n;3x;x', 'n')).toBeNull();
    expect(parseJobOutput('n;3;x;y', 'n')).toBeNull();
    // Its end is kept.
    const long = parseJobOutput(`n;3;${'a'.repeat(MAX_JOB_OUTPUT)}end`, 'n');
    expect(long?.text.length).toBe(MAX_JOB_OUTPUT);
    expect(long?.text.endsWith('end')).toBe(true);
  });

  it('draws what a job wrote in its colours, and nothing else of the escape sequences', () => {
    const lines = textLines(
      '\x1b[1;32mVITE\x1b[0m \x1b[2mready in\x1b[0m 192 ms\n\x1b[31mred\non\x1b[0m\x1b]8;;http://x\x07a\x08b\x1b[2J',
    );
    expect(lines).toEqual([
      {
        runs: [
          { text: 'VITE', style: { fg: 2, bold: true } },
          { text: ' ', style: {} },
          { text: 'ready in', style: { dim: true } },
          { text: ' 192 ms', style: {} },
        ],
      },
      // The colour holds on the next line, until it is reset.
      { runs: [{ text: 'red', style: { fg: 1 } }] },
      {
        runs: [
          { text: 'on', style: { fg: 1 } },
          { text: 'ab', style: {} },
        ],
      },
    ]);
    // Inverse video swaps the colours in.
    expect(textLines('\x1b[7mx')).toEqual([
      { runs: [{ text: 'x', style: { fg: DEFAULT_BG, bg: DEFAULT_FG } }] },
    ]);
    expect(plainText('\x1b[32mok\x1b[0m\nb')).toBe('ok\nb');
  });

  it('shows a line written over as it ended up, and blank lines tidied', () => {
    const lines = (t: string) => textLines(t).map((l) => l.runs.map((r) => r.text).join(''));
    expect(lines('10%\r50%\r100%\ndone\r\n')).toEqual(['100%', 'done']);
    expect(lines('\n\n  \nVITE\n\n\n\n  Local\n\n')).toEqual(['VITE', '', '  Local']);
    expect(lines('')).toEqual([]);
  });

  it('keeps what was fetched of a running job', () => {
    const t = createJobTracker();
    t.report(['3'], dev);
    expect(t.fetched('4', 'x')).toBeNull();
    const job = t.fetched('3', 'ready');
    expect(job?.text).toBe('ready');
    expect(t.fetched('3', 'ready')).toBe(job);
    expect(t.running()[0]?.text).toBe('ready');
  });

  it('shows the command without its &', () => {
    expect(jobLabel({ command: 'pnpm dev &' })).toBe('pnpm dev');
    expect(jobLabel({ command: 'a && b' })).toBe('a && b');
  });
});
