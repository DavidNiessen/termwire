// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import {
  createJobTracker,
  jobLabel,
  MAX_JOB_OUTPUT,
  nextSignal,
  parseJobOutput,
  parseJobs,
} from './jobs';

const dev = { command: 'pnpm dev &', blockId: 4, cwd: '/src' };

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
    expect(t.attach(1)).toBeNull();
    t.report(['4242'], dev);
    t.report(['4242', '4250'], { command: 'tail -f log &', blockId: 6, cwd: null });
    expect(t.attach(2)?.id).toBe('4250');
    // The same block, grown: still that job's.
    t.report(['4242', '4250', '4300'], null);
    expect(t.attach(2)?.id).toBe('4250');
    expect(t.running().map((j) => j.cards)).toEqual([[], [2], []]);
    expect(t.attach(3)?.id).toBe('4300');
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

  it('reads what a PowerShell job wrote, only from the script, as plain text', () => {
    expect(parseJobOutput('n0nce', 'n0nce')).toBeNull();
    expect(parseJobOutput('n0nce;3;ready\\x0aGET /\\x3b\\\\x\\x0a', 'n0nce')).toEqual({
      id: '3',
      text: 'ready\nGET /;\\x',
    });
    // Escape sequences and control characters are taken out: only text shows.
    expect(
      parseJobOutput('n;3;\\x1b[32mok\\x1b[0m\\x1b]8\\x3b\\x3bhttp://x\\x07a\\x08\\x0d\\x0ab', 'n'),
    ).toEqual({ id: '3', text: 'oka\nb' });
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
