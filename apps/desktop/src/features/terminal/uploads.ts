// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Files dropped on a terminal: uploaded over the session's own SFTP channel into the shell's
 * working directory, through the same transfer queue as the SFTP view.
 */
import { commands, errorMessage } from '@/lib/ipc';
import { queryClient } from '@/lib/queries';

/** How often the transfer queue is checked while an upload runs. */
const POLL_MS = 500;
/** An upload still running after this long is left to the SFTP view's transfer list. */
const GIVE_UP_MS = 30 * 60 * 1000;

export type UploadResult = { ok: true } | { ok: false; name: string; error: string };

/** The last part of a local path (`/a/b.txt`, `C:\\a\\b.txt` → `b.txt`). */
export function baseName(path: string): string {
  return (
    path
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .pop() ?? path
  );
}

/** Queues the upload of local `paths` into `dir` of session `sessionId`; resolves when done. */
export async function uploadToSession(
  sessionId: string,
  paths: string[],
  dir: string,
): Promise<UploadResult> {
  let ids: string[];
  try {
    ids = await commands.transferStart(
      { type: 'local' },
      paths,
      { type: 'session', sessionId },
      dir,
      'ask',
    );
  } catch (e) {
    return { ok: false, name: baseName(paths[0] ?? ''), error: errorMessage(e) };
  }
  // The transfer queue is read only while something moves: it does now.
  void queryClient.invalidateQueries({ queryKey: ['transfers'] });
  const started = Date.now();
  for (;;) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    const list = await commands.transferList().catch(() => []);
    const mine = list.filter((t) => ids.includes(t.id));
    const failed = mine.find((t) => t.state === 'failed' || t.state === 'cancelled');
    if (failed) return { ok: false, name: failed.name, error: failed.error ?? failed.state };
    if (mine.length === ids.length && mine.every((t) => t.state === 'done')) return { ok: true };
    if (Date.now() - started > GIVE_UP_MS) return { ok: true };
  }
}
