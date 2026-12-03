// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import type { AiStatus } from '@/lib/ipc';

import {
  aiCompiledOut,
  aiReadiness,
  fitReplacement,
  fixInstruction,
  headChars,
  lineDiff,
  splitLines,
  tailChars,
  wholeLines,
} from './codeAi';

function status(state: AiStatus['state'], error: string | null = null): AiStatus {
  return { state, modelName: 'Qwen', license: 'Apache-2.0', downloaded: 0, total: 1, error };
}

describe('editor AI availability', () => {
  it('hides everything in builds without the local AI', () => {
    const off = status('error', 'this build was compiled without local AI');
    expect(aiCompiledOut(off)).toBe(true);
    expect(aiReadiness(off, true)).toBe('unavailable');
    expect(aiReadiness(undefined, true)).toBe('unavailable');
    expect(aiCompiledOut(status('error', 'download failed'))).toBe(false);
  });

  it('offers the setup, points to the settings, or is ready', () => {
    expect(aiReadiness(status('notInstalled'), false)).toBe('setup');
    expect(aiReadiness(status('notInstalled'), true)).toBe('setup');
    expect(aiReadiness(status('installed'), false)).toBe('disabled');
    expect(aiReadiness(status('installed'), true)).toBe('ready');
    expect(aiReadiness(status('ready'), true)).toBe('ready');
    expect(aiReadiness(status('loading'), true)).toBe('ready');
    expect(aiReadiness(status('downloading'), true)).toBe('downloading');
    expect(aiReadiness(status('error', 'load failed'), true)).toBe('error');
    expect(aiReadiness(status('error', 'load failed'), false)).toBe('disabled');
  });
});

describe('editor AI requests', () => {
  it('keeps the context nearest the cursor', () => {
    expect(tailChars('abcdef', 3)).toBe('def');
    expect(headChars('abcdef', 3)).toBe('abc');
    expect(tailChars('ab', 3)).toBe('ab');
    expect(headChars('ab', 3)).toBe('ab');
  });

  it('fits the proposal to the selection it replaces', () => {
    // Whole lines keep their final line break (in the document's style).
    expect(fitReplacement('a\nb\n', 'A\nB')).toBe('A\nB\n');
    expect(fitReplacement('a\r\nb\r\n', 'A\nB')).toBe('A\nB\r\n');
    expect(fitReplacement('a\nb\n', 'A\nB\n')).toBe('A\nB\n');
    // A part of a line, or nothing (an insertion), takes the code as it is.
    expect(fitReplacement('foo(1)', 'bar(1)')).toBe('bar(1)');
    expect(fitReplacement('', '// new')).toBe('// new');
  });

  it('describes the diagnostic to fix', () => {
    expect(
      fixInstruction({
        message: "Cannot find name 'fo'.\n  Did you mean 'foo'?",
        severity: 'error',
        line: 12,
        source: 'ts',
        code: '2552',
      }),
    ).toBe(
      "Fix this error reported at line 12 by ts 2552: Cannot find name 'fo'. Did you mean 'foo'?",
    );
    expect(fixInstruction({ message: 'Trailing comma', severity: 'warning', line: 3 })).toBe(
      'Fix this warning reported at line 3: Trailing comma',
    );
  });

  it('selects the whole lines of a diagnostic within the document', () => {
    expect(wholeLines(3, 5, 10)).toEqual({ start: 3, end: 5 });
    expect(wholeLines(0, 0, 10)).toEqual({ start: 1, end: 1 });
    expect(wholeLines(9, 40, 10)).toEqual({ start: 9, end: 10 });
    expect(wholeLines(7, 2, 10)).toEqual({ start: 7, end: 7 });
  });
});

describe('editor AI proposal diff', () => {
  it('splits lines without an extra empty one', () => {
    expect(splitLines('')).toEqual([]);
    expect(splitLines('a')).toEqual(['a']);
    expect(splitLines('a\nb\n')).toEqual(['a', 'b']);
    expect(splitLines('a\r\nb')).toEqual(['a', 'b']);
    expect(splitLines('\n')).toEqual(['']);
  });

  it('marks only the lines that change', () => {
    const d = lineDiff(
      ['let x = 1;', 'log(x);', 'end();'],
      ['let count = 1;', 'log(count);', 'end();'],
    );
    expect([...d.removed]).toEqual([0, 1]);
    expect([...d.added]).toEqual([0, 1]);

    const insert = lineDiff(['a', 'c'], ['a', 'b', 'c']);
    expect([...insert.removed]).toEqual([]);
    expect([...insert.added]).toEqual([1]);

    const drop = lineDiff(['a', 'b', 'c'], ['a', 'c']);
    expect([...drop.removed]).toEqual([1]);
    expect([...drop.added]).toEqual([]);

    const fresh = lineDiff([], ['// new']);
    expect([...fresh.added]).toEqual([0]);
  });

  it('marks everything when the proposal is too large to align', () => {
    const a = Array.from({ length: 600 }, (_, i) => `a${String(i)}`);
    const b = Array.from({ length: 600 }, (_, i) => `a${String(i)}`);
    const d = lineDiff(a, b);
    expect(d.removed.size).toBe(600);
    expect(d.added.size).toBe(600);
  });
});
