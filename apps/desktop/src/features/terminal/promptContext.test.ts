// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { moveChip } from './PromptSettings';
import {
  applyProperty,
  chipText,
  DEFAULT_CHIPS,
  EMPTY_CONTEXT,
  homeOf,
  normalizeChips,
  shortPath,
  type PromptContext,
} from './promptContext';

describe('prompt chips', () => {
  it('reads what the scripts report', () => {
    const ctx: PromptContext = { ...EMPTY_CONTEXT };
    expect(applyProperty(ctx, 'User', 'alice')).toBe(true);
    expect(applyProperty(ctx, 'Git', 'main')).toBe(true);
    expect(applyProperty(ctx, 'GitChanges', '3')).toBe(true);
    expect(applyProperty(ctx, 'Venv', '')).toBe(true);
    expect(applyProperty(ctx, 'Cwd', '/x')).toBe(false);
    expect(ctx).toMatchObject({ user: 'alice', git: 'main', gitChanges: 3, venv: null });
    applyProperty(ctx, 'GitChanges', 'many');
    expect(ctx.gitChanges).toBeNull();
  });

  it('shows the working directory from home, and leaves out empty chips', () => {
    expect(shortPath('/home/alice/src', '/home/alice')).toBe('~/src');
    expect(shortPath('/home/alice', '/home/alice/')).toBe('~');
    expect(shortPath('/home/alicex', '/home/alice')).toBe('/home/alicex');
    expect(shortPath('c:\\users\\Alice\\x', 'C:\\Users\\Alice')).toBe('~\\x');
    expect(homeOf('alice', '/home/alice/src')).toBe('/home/alice');
    expect(homeOf('root', '/root/x')).toBe('/root');
    expect(homeOf('david', 'C:\\Users\\david\\Documents')).toBe('C:\\Users\\david');
    expect(homeOf('alice', '/srv/app')).toBeNull();
    const ctx: PromptContext = {
      ...EMPTY_CONTEXT,
      cwd: '/home/alice/api',
      home: '/home/alice',
      user: 'alice',
      host: 'devbox',
      git: 'main',
      gitChanges: 0,
    };
    expect(chipText('cwd', ctx)).toBe('~/api');
    expect(chipText('gitChanges', ctx)).toBe('± 0');
    expect(chipText('userHost', ctx)).toBe('alice@devbox');
    expect(chipText('kube', ctx)).toBeNull();
    // No branch: no changes either.
    expect(chipText('gitChanges', { ...ctx, git: null })).toBeNull();
  });

  it('keeps known chips once each, and moves them', () => {
    expect(normalizeChips(['git', 'nope', 'git', 'cwd', 3])).toEqual(['git', 'cwd']);
    expect(normalizeChips(undefined)).toEqual(DEFAULT_CHIPS);
    expect(normalizeChips([])).toEqual([]);
    expect(moveChip(['cwd', 'git', 'time'], 0, 2)).toEqual(['git', 'time', 'cwd']);
    expect(moveChip(['cwd', 'git', 'time'], 2, 0)).toEqual(['time', 'cwd', 'git']);
  });
});
