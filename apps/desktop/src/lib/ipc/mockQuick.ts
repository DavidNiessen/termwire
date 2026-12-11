// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The quick terminal in the browser mock (`src-tauri/src/quick`). The page address chooses the
 * desktop: `?wayland=1` has no global hotkeys. `Ctrl+Alt+KeyT` plays a hotkey another app has
 * (GNOME's own terminal uses it). Tests drive the quick terminal's window
 * (`?window=quick`) with `window.__mockQuick`.
 */
import { emit } from '@tauri-apps/api/event';

import { checkHotkey } from '@/features/quick/hotkey';

import type {
  QuickTerminalSettings_Serialize as QuickTerminalSettings,
  QuickTerminalStatus_Serialize as QuickTerminalStatus,
  HotkeyProblem,
  HotkeyRejection,
} from './bindings';

type Handler = (args: Record<string, unknown>) => unknown;

/** A hotkey the mock pretends another app has registered. */
export const MOCK_TAKEN_HOTKEY = 'Ctrl+Alt+KeyT';

const DEFAULTS: QuickTerminalSettings = {
  enabled: false,
  hotkey: null,
  edge: 'top',
  size: 40,
  screen: 'cursor',
  hideOnBlur: true,
  profileId: null,
};

const state = {
  settings: { ...DEFAULTS },
  problem: null as HotkeyProblem | null,
  /** What the quick terminal's window asked the core to do, for tests. */
  calls: [] as string[],
};

function wayland(): boolean {
  return new URLSearchParams(window.location.search).get('wayland') === '1';
}

function status(mobile: boolean, rejected: HotkeyRejection | null): QuickTerminalStatus {
  const { settings } = state;
  const registered = settings.enabled && settings.hotkey !== null && state.problem === null;
  return {
    supported: !mobile,
    hotkeys: mobile ? 'unsupported' : wayland() ? 'wayland' : 'available',
    settings: { ...settings },
    registered,
    problem: state.problem,
    rejected,
    toggleCommand: '/usr/bin/termwire --toggle-quick',
  };
}

/** Handlers for the quick terminal's commands, for a platform that is `mobile` or `apple`. */
export function quickHandlers(
  platform: () => { mobile: boolean; apple: boolean },
): Record<string, Handler> {
  return {
    quick_terminal_status: () => {
      const p = platform();
      return status(p.mobile, null);
    },
    quick_terminal_save: (a) => {
      const p = platform();
      if (p.mobile)
        throw { code: 'unsupported', message: 'the quick terminal is a desktop feature' };
      const next = { ...DEFAULTS, ...(a.settings as Partial<QuickTerminalSettings>) };
      next.size = Math.min(100, Math.max(20, Math.round(next.size)));
      let rejected: HotkeyRejection | null = null;
      if (next.hotkey) {
        const problem = checkHotkey(next.hotkey, p.apple);
        if (problem) {
          rejected = { hotkey: next.hotkey, problem };
          next.hotkey = state.settings.hotkey;
        }
      }
      state.settings = next;
      state.problem =
        next.enabled && next.hotkey
          ? wayland()
            ? 'unavailable'
            : next.hotkey === MOCK_TAKEN_HOTKEY
              ? 'taken'
              : null
          : null;
      void emit('quick://changed', null);
      return status(p.mobile, rejected);
    },
    quick_terminal_toggle: () => {
      state.calls.push('toggle');
      return null;
    },
    quick_terminal_hide: () => {
      state.calls.push('hide');
      void emit('quick://hidden', null);
      return null;
    },
    quick_terminal_open_main: () => {
      state.calls.push('openMain');
      void emit('quick://hidden', null);
      return null;
    },
  };
}

/** Test helpers on `window.__mockQuick`. */
export const mockQuick = {
  /** The core showed the quick terminal's window. */
  shown: (edge: QuickTerminalSettings['edge'] = 'top') => emit('quick://shown', { edge }),
  /** The core hid it. */
  hidden: () => emit('quick://hidden', null),
  /** The core locked the vault (after `vault_lock`). */
  vaultLocked: () => emit('vault://locked', null),
  /** What the window asked the core to do so far. */
  calls: () => [...state.calls],
  /** Sets the saved settings (as another window would have). */
  configure: (patch: Partial<QuickTerminalSettings>) => {
    state.settings = { ...state.settings, ...patch };
  },
};
