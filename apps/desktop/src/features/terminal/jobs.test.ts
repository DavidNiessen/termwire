// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import {
  createJobTracker,
  jobLabel,
  MAX_JOB_OUTPUT,
  nextSignal,
  outputSequence,
  parseJobOutput,
  parseJobs,
  POWERSHELL_OUTPUT_KEY,
  POWERSHELL_STOP_KEY,
  STOP_KEY,
  stopSequence,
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

  it('sends the job id and signal after the key the shell binds', () => {
    expect(stopSequence('4242', 'INT', false)).toBe(`${STOP_KEY}0000004242I`);
    expect(stopSequence('3', 'KILL', true)).toBe(`${POWERSHELL_STOP_KEY}0000000003K`);
  });

  it('sends PowerShell keys that ConPTY turns into keys (it drops function keys after F12)', () => {
    // `CSI n ; m ~` codes conhost knows: Home, Insert, Delete, End, PgUp, PgDn, F5 to F12.
    const known = [1, 2, 3, 4, 5, 6, 15, 17, 18, 19, 20, 21, 23, 24];
    for (const key of [POWERSHELL_STOP_KEY, POWERSHELL_OUTPUT_KEY]) {
      const code = /^\[(\d+);\d+~$/.exec(key.slice(1))?.[1];
      expect(key[0]).toBe('\x1b');
      expect(known).toContain(Number(code));
    }
  });

  it('reads what a PowerShell job wrote, only from the script, as plain text', () => {
    expect(outputSequence('3')).toBe(`${POWERSHELL_OUTPUT_KEY}0000000003O`);
    expect(parseJobOutput('n0nce', 'n0nce')).toEqual({ announce: true });
    expect(parseJobOutput('n0nce;3;ready\\x0aGET /\\x3b\\\\x\\x0a', 'n0nce')).toEqual({
      announce: false,
      id: '3',
      text: 'ready\nGET /;\\x',
    });
    // Escape sequences and control characters are taken out: only text shows.
    expect(
      parseJobOutput('n;3;\\x1b[32mok\\x1b[0m\\x1b]8\\x3b\\x3bhttp://x\\x07a\\x08\\x0d\\x0ab', 'n'),
    ).toEqual({ announce: false, id: '3', text: 'oka\nb' });
    // Not the session's nonce, or not a job id: not the script's.
    expect(parseJobOutput('other;3;x', 'n')).toBeNull();
    expect(parseJobOutput('n;3;x', null)).toBeNull();
    expect(parseJobOutput('n;3x;x', 'n')).toBeNull();
    expect(parseJobOutput('n;3;x;y', 'n')).toBeNull();
    // Its end is kept.
    const long = parseJobOutput(`n;3;${'a'.repeat(MAX_JOB_OUTPUT)}end`, 'n');
    expect(long && !long.announce && long.text.length).toBe(MAX_JOB_OUTPUT);
    expect(long && !long.announce && long.text.endsWith('end')).toBe(true);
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
