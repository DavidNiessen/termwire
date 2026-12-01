// SPDX-License-Identifier: GPL-3.0-or-later
/** Brings the stored terminal settings up to date once the vault is open. */
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { commands } from '@/lib/ipc';

import { migrateTerminalSettings } from './settings';

/**
 * Migrates the `terminal` settings document if it is older than this build, and saves it, so
 * the core (which reads it when it opens a session) sees the new values too.
 */
export function useTerminalSettingsMigration(): void {
  const qc = useQueryClient();
  useEffect(() => {
    const run = { cancelled: false };
    void (async () => {
      const stored = (await commands.getSettings('terminal')) as Record<string, unknown> | null;
      const next = migrateTerminalSettings(stored ?? {});
      if (!next || run.cancelled) return;
      await commands.saveSettings('terminal', next, false);
      await qc.invalidateQueries({ queryKey: ['settings', 'terminal'] });
    })().catch(() => undefined);
    return () => {
      run.cancelled = true;
    };
  }, [qc]);
}
