// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { DEFAULT_TERMINAL_SETTINGS, migrateTerminalSettings } from './settings';

describe('terminal settings migration', () => {
  it('brings frozen old defaults along once', () => {
    const old = { fontSize: 15, cursorStyle: 'block', contextBar: true };
    expect(migrateTerminalSettings(old)).toEqual({
      fontSize: 15,
      cursorStyle: 'bar',
      contextBar: false,
      version: 5,
    });
    // Version 2: only the context bar (a block cursor chosen since stays).
    expect(migrateTerminalSettings({ version: 2, cursorStyle: 'block', contextBar: true })).toEqual(
      { version: 5, cursorStyle: 'block', contextBar: false },
    );
  });

  it('keeps other choices and leaves current documents alone', () => {
    expect(migrateTerminalSettings({ cursorStyle: 'underline' })).toEqual({
      cursorStyle: 'underline',
      version: 5,
    });
    expect(migrateTerminalSettings({ version: 5, contextBar: true })).toBeNull();
    expect(migrateTerminalSettings({ ...DEFAULT_TERMINAL_SETTINGS })).toBeNull();
  });

  it('turns Option as Meta into the Option key choice', () => {
    // On (the old default): automatic, which types `|` on Option+7 and is Meta for the rest.
    expect(migrateTerminalSettings({ version: 4, optionAsMeta: true })).toEqual({
      version: 5,
      optionKey: 'auto',
    });
    // Turned off: Option types characters, as chosen.
    expect(migrateTerminalSettings({ version: 4, optionAsMeta: false })).toEqual({
      version: 5,
      optionKey: 'characters',
    });
    expect(migrateTerminalSettings({ version: 4 })).toEqual({ version: 5 });
  });

  it('lets the old default colour scheme and font follow the theme', () => {
    expect(
      migrateTerminalSettings({ version: 3, theme: 'pulse', fontFamily: 'JetBrains Mono' }),
    ).toEqual({ version: 5, theme: null, fontFamily: null });
    expect(
      migrateTerminalSettings({ version: 3, theme: 'dracula', fontFamily: 'Fira Code' }),
    ).toEqual({ version: 5, theme: 'dracula', fontFamily: 'Fira Code' });
  });

  it('pins the input to the bottom by default, also for documents from before the setting', () => {
    expect(DEFAULT_TERMINAL_SETTINGS.inputPosition).toBe('bottom');
    for (const stored of [{ fontSize: 15 }, { version: 3, blockRendering: true }]) {
      const loaded = {
        ...DEFAULT_TERMINAL_SETTINGS,
        ...(migrateTerminalSettings(stored) ?? stored),
      };
      expect(loaded.inputPosition).toBe('bottom');
    }
  });
});
