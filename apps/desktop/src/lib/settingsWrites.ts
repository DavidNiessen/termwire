// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Writes to a settings document, one after another. Saving a document again before the last
 * save of it came back must not let the older value be stored last: the core runs settings
 * commands in the order they arrive, but the UI's own code between two calls (and the IPC
 * isolation layer, which encrypts each call asynchronously) gives no such promise. So every
 * save and delete of a document waits for the ones before it.
 */
import { commands } from './ipc';

/** The last queued operation of each document (settled, never rejected). */
const tails = new Map<string, Promise<void>>();
/** How many operations were ever queued on each document. */
const queued = new Map<string, number>();

/** Runs `op` on settings document `name` once every operation queued on it before is done. */
export function queueSettings<T>(name: string, op: () => Promise<T>): Promise<T> {
  queued.set(name, (queued.get(name) ?? 0) + 1);
  const before = tails.get(name) ?? Promise.resolve();
  // Runs whether the one before succeeded or not.
  const run = before.then(op);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  tails.set(name, tail);
  void tail.then(() => {
    if (tails.get(name) === tail) tails.delete(name);
  });
  return run;
}

/** `commands.saveSettings`, after the earlier writes of the same document. */
export function saveSettings(name: string, value: unknown, deviceOnly: boolean): Promise<null> {
  return queueSettings(name, () => commands.saveSettings(name, value, deviceOnly));
}

/** `commands.deleteSettings`, after the earlier writes of the same document. */
export function deleteSettings(name: string): Promise<null> {
  return queueSettings(name, () => commands.deleteSettings(name));
}

/**
 * `commands.getSettings`, once the writes of `name` queued so far are done; read again if one
 * was queued meanwhile, so that what it returns is never older than what the UI saved.
 */
export async function readSettings(name: string): Promise<unknown> {
  for (;;) {
    const count = queued.get(name) ?? 0;
    await (tails.get(name) ?? Promise.resolve());
    const value = await commands.getSettings(name);
    if ((queued.get(name) ?? 0) === count) return value;
  }
}
