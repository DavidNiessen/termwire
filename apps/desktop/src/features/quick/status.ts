// SPDX-License-Identifier: GPL-3.0-or-later
/** The quick terminal's settings and state from the core, shared by both windows. */
import { listen } from '@tauri-apps/api/event';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { commands } from '@/lib/ipc';
import { usePlatform } from '@/lib/platform';
import type {
  QuickTerminalSettings_Serialize as QuickTerminalSettings,
  QuickTerminalStatus_Serialize as QuickTerminalStatus,
} from '@/lib/ipc/bindings';

export type { QuickTerminalSettings, QuickTerminalStatus };

export const QUICK_STATUS_KEY = ['quickTerminal'] as const;

/** Emitted by the core to every window when the settings change. */
export const QUICK_CHANGED_EVENT = 'quick://changed';
/** Emitted by the core to the quick terminal's window each time it shows. */
export const QUICK_SHOWN_EVENT = 'quick://shown';
/** Emitted by the core to the quick terminal's window when it hides. */
export const QUICK_HIDDEN_EVENT = 'quick://hidden';
/** Sent by the quick terminal's window while it is used (see `useAutoLock` in App.tsx). */
export const QUICK_ACTIVITY_EVENT = 'quick://activity';

/** Whether this device can have a quick terminal at all (desktop, with local shells). */
export function useQuickAvailable(): boolean {
  const platform = usePlatform();
  return !platform.mobile && platform.localTerminal;
}

/** The quick terminal's status; `enabled: false` leaves it unloaded (phones, tablets). */
export function useQuickTerminal(enabled = true) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    let off: (() => void) | undefined;
    let gone = false;
    void listen(QUICK_CHANGED_EVENT, () => {
      void qc.invalidateQueries({ queryKey: QUICK_STATUS_KEY });
    }).then((u) => {
      if (gone) u();
      else off = u;
    });
    return () => {
      gone = true;
      off?.();
    };
  }, [qc, enabled]);
  return useQuery({
    queryKey: QUICK_STATUS_KEY,
    queryFn: () => commands.quickTerminalStatus(),
    enabled,
  });
}
