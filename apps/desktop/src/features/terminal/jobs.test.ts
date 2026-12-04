// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { PROMPT_REDRAW_KEY } from './blockView/controller';
import type { StyledLine } from './blockView/snapshot';
import {
  createJobTracker,
  jobLabel,
  nextSignal,
  parseJobs,
  POWERSHELL_STOP_KEY,
  STOP_KEY,
  stopSequence,
} from './jobs';

const line = (text: string): StyledLine => ({ runs: [{ text, style: {} }] });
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

  it('gives output at the prompt to the job started last', () => {
    const t = createJobTracker();
    expect(t.attach([line('nobody')], 'nobody')).toBeNull();
    t.report(['1'], dev);
    t.report(['1', '2'], { command: 'make watch &', blockId: 7, cwd: null });
    t.attach([line('built')], 'built');
    t.attach([line('again')], 'again');
    const [first, second] = t.running();
    expect(first?.outputText).toBe('');
    expect(second?.outputText).toBe('built\nagain');
    expect(second?.output).toHaveLength(2);
  });

  it('gives output an ended job wrote last to it until it is closed', () => {
    const t = createJobTracker();
    t.report(['1'], dev);
    t.attach([line('> turbo dev')], '> turbo dev');
    // zsh reports the job ended before its last output settled into a block.
    const { ended } = t.report([], null);
    expect(ended.map((j) => j.id)).toEqual(['1']);
    expect(t.running()).toEqual([]);
    // Still pinned meanwhile, and it takes that output.
    expect(t.pinned().map((j) => j.id)).toEqual(['1']);
    expect(t.attach([line('ERROR')], 'ERROR')?.id).toBe('1');
    // A job running takes output first.
    t.report(['2'], { command: 'make watch &', blockId: 7, cwd: null });
    expect(t.pinned().map((j) => j.id)).toEqual(['1', '2']);
    expect(t.attach([line('built')], 'built')?.id).toBe('2');
    const [closed] = t.close(ended.map((j) => j.key));
    expect(closed?.outputText).toBe('> turbo dev\nERROR');
    expect(t.pinned().map((j) => j.id)).toEqual(['2']);
    // Closed, it takes nothing more: the job that ended since does.
    t.report([], null);
    expect(t.attach([line('late')], 'late')?.id).toBe('2');
    expect(t.endAll().map((j) => j.id)).toEqual(['2']);
    expect(t.attach([line('after')], 'after')).toBeNull();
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
    for (const key of [POWERSHELL_STOP_KEY, PROMPT_REDRAW_KEY]) {
      const code = /^\[(\d+);\d+~$/.exec(key.slice(1))?.[1];
      expect(key[0]).toBe('\x1b');
      expect(known).toContain(Number(code));
    }
  });

  it('shows the command without its &', () => {
    expect(jobLabel({ command: 'pnpm dev &' })).toBe('pnpm dev');
    expect(jobLabel({ command: 'a && b' })).toBe('a && b');
  });
});
