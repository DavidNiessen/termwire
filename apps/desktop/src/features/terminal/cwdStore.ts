// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The working directory each terminal reported last (shell integration, at every prompt), so
 * views can follow it as it changes (the file explorer).
 */
import { create } from 'zustand';

export const useTerminalCwd = create<{ byTab: Record<string, string> }>()(() => ({ byTab: {} }));

/** Records terminal `tabId`'s working directory. */
export function setTerminalCwd(tabId: string, cwd: string): void {
  if (useTerminalCwd.getState().byTab[tabId] === cwd) return;
  useTerminalCwd.setState((s) => ({ byTab: { ...s.byTab, [tabId]: cwd } }));
}

/** Forgets a closed terminal. */
export function forgetTerminalCwd(tabId: string): void {
  if (!(tabId in useTerminalCwd.getState().byTab)) return;
  useTerminalCwd.setState((s) => ({
    byTab: Object.fromEntries(Object.entries(s.byTab).filter(([id]) => id !== tabId)),
  }));
}

/**
 * Terminal `tab`'s working directory: reported by its shell, else what it started in. (`live`
 * is the shell's own report, read from the terminal.)
 */
export function terminalCwd(
  tab: { id: string; cwd?: string | undefined },
  reported = useTerminalCwd.getState().byTab[tab.id],
  live: () => string | null = () => null,
): string | null {
  return reported ?? live() ?? tab.cwd ?? null;
}
