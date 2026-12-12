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
  HotkeyChoice,
  QuickTerminalSettings_Serialize as QuickTerminalSettings,
  QuickTerminalStatus_Serialize as QuickTerminalStatus,
  HotkeyProblem,
  HotkeyRejection,
} from './bindings';

type Handler = (args: Record<string, unknown>) => unknown;

/** A hotkey the mock pretends another app has registered. */
export const MOCK_TAKEN_HOTKEY = 'Ctrl+Alt+KeyT';

/** The default hotkeys (`src-tauri/src/quick/mod.rs`). */
export const MOCK_DEFAULT_HOTKEY = { windows: 'Ctrl+Space', other: 'Ctrl+Shift+Space' };

interface MockPlatform {
  mobile: boolean;
  apple: boolean;
  windows: boolean;
}

function defaultHotkey(p: MockPlatform): string {
  return p.windows ? MOCK_DEFAULT_HOTKEY.windows : MOCK_DEFAULT_HOTKEY.other;
}

/** The keys `choice` stands for on `p`. */
function keysOf(choice: HotkeyChoice, p: MockPlatform): string | null {
  return choice.kind === 'default'
    ? defaultHotkey(p)
    : choice.kind === 'custom'
      ? choice.keys
      : null;
}

const DEFAULTS: QuickTerminalSettings = {
  enabled: true,
  hotkey: { kind: 'default' },
  screen: 'last',
  hideOnBlur: true,
  hideOnEscape: true,
  profileId: null,
};

const state = {
  settings: { ...DEFAULTS },
  problem: null as HotkeyProblem | null,
  /** Whether the user moved or resized the window. */
  placed: false,
  /** What the quick terminal's window asked the core to do, for tests. */
  calls: [] as string[],
};

function wayland(): boolean {
  return new URLSearchParams(window.location.search).get('wayland') === '1';
}

function status(p: MockPlatform, rejected: HotkeyRejection | null): QuickTerminalStatus {
  const { settings } = state;
  const hotkey = keysOf(settings.hotkey, p);
  // Wayland: no hotkey can be registered (also the default one, before any save).
  const problem =
    state.problem ?? (wayland() && settings.enabled && hotkey !== null ? 'unavailable' : null);
  const registered = settings.enabled && hotkey !== null && problem === null;
  return {
    supported: !p.mobile,
    hotkeys: p.mobile ? 'unsupported' : wayland() ? 'wayland' : 'available',
    settings: { ...settings },
    hotkey,
    defaultHotkey: defaultHotkey(p),
    registered,
    problem,
    rejected,
    toggleCommand: '/usr/bin/termwire --toggle-quick',
    placed: state.placed,
    compositorPlaces: wayland(),
  };
}

/** Handlers for the quick terminal's commands, for the platform `platform` gives. */
export function quickHandlers(platform: () => MockPlatform): Record<string, Handler> {
  return {
    quick_terminal_status: () => status(platform(), null),
    quick_terminal_save: (a) => {
      const p = platform();
      if (p.mobile)
        throw { code: 'unsupported', message: 'the quick terminal is a desktop feature' };
      const next = { ...DEFAULTS, ...(a.settings as Partial<QuickTerminalSettings>) };
      let rejected: HotkeyRejection | null = null;
      if (next.hotkey.kind === 'custom') {
        const keys = next.hotkey.keys;
        const problem = checkHotkey(keys, p.apple);
        if (problem) {
          rejected = { hotkey: keys, problem };
          next.hotkey = state.settings.hotkey;
        } else if (keys === defaultHotkey(p)) {
          // Recording the default keys is going back to the default.
          next.hotkey = { kind: 'default' };
        }
      }
      state.settings = next;
      const hotkey = keysOf(next.hotkey, p);
      state.problem =
        next.enabled && hotkey
          ? wayland()
            ? 'unavailable'
            : hotkey === MOCK_TAKEN_HOTKEY
              ? 'taken'
              : null
          : null;
      void emit('quick://changed', null);
      return status(p, rejected);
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
    quick_terminal_drag_start: (a) => {
      state.calls.push(`drag:${String(a.grip)}`);
      return wayland() ? 'native' : 'tracked';
    },
    quick_terminal_drag_move: () => null,
    quick_terminal_drag_end: () => {
      state.calls.push('dragEnd');
      state.placed = true;
      void emit('quick://changed', null);
      return null;
    },
    quick_terminal_reset_placement: () => {
      state.calls.push('resetPlacement');
      state.placed = false;
      void emit('quick://changed', null);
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
  shown: () => emit('quick://shown', null),
  /** The core hid it. */
  hidden: () => emit('quick://hidden', null),
  /** The core locked the vault (after `vault_lock`). */
  vaultLocked: () => emit('vault://locked', null),
  /** What the window asked the core to do so far. */
  calls: () => [...state.calls],
  /** Sets the saved settings (as another window would have), and tells the windows, as the core does. */
  configure: (patch: Partial<QuickTerminalSettings>, placed?: boolean) => {
    state.settings = { ...state.settings, ...patch };
    if (placed !== undefined) state.placed = placed;
    void emit('quick://changed', null);
  },
};
