// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The subcommand specs the command-line highlighter uses (`git commit`, `docker compose up`),
 * loaded from the core once per shell and shared by every terminal.
 */
import { commands, type CommandShape, type ShellDialect } from '@/lib/ipc';

type ShapeMap = Partial<Record<string, CommandShape>>;

const loaded = new Map<ShellDialect, ShapeMap>();
const waiting = new Map<ShellDialect, Set<() => void>>();

/**
 * The specs for `dialect`, or `undefined` while they load; `onLoad` then runs once they are
 * there, so the caller can repaint.
 */
export function commandShapes(dialect: ShellDialect, onLoad: () => void): ShapeMap | undefined {
  const found = loaded.get(dialect);
  if (found) return found;
  const listeners = waiting.get(dialect);
  if (listeners) {
    listeners.add(onLoad);
    return undefined;
  }
  waiting.set(dialect, new Set([onLoad]));
  void commands
    .termCommandShapes(dialect)
    .catch(() => ({}))
    .then((shapes) => {
      loaded.set(dialect, shapes);
      const done = waiting.get(dialect);
      waiting.delete(dialect);
      for (const f of done ?? []) f();
    });
  return undefined;
}

/** For tests: forgets what was loaded. */
export function resetCommandShapes(): void {
  loaded.clear();
  waiting.clear();
}
