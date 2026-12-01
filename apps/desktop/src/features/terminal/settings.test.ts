// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { DEFAULT_TERMINAL_SETTINGS, migrateTerminalSettings } from './settings';

describe('terminal settings migration', () => {
  it('brings frozen old defaults along once', () => {
    const old = { fontSize: 15, cursorStyle: 'block' };
    expect(migrateTerminalSettings(old)).toEqual({
      fontSize: 15,
      cursorStyle: 'bar',
      version: 2,
    });
  });

  it('keeps other choices and leaves current documents alone', () => {
    expect(migrateTerminalSettings({ cursorStyle: 'underline' })).toEqual({
      cursorStyle: 'underline',
      version: 2,
    });
    expect(migrateTerminalSettings({ version: 2, cursorStyle: 'block' })).toBeNull();
    expect(migrateTerminalSettings({ ...DEFAULT_TERMINAL_SETTINGS })).toBeNull();
  });
});
