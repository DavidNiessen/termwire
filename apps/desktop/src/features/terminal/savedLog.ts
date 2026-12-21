// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The output of a terminal kept for its next start: with "Reopen tabs on start" and "Keep
 * their output" on, each terminal tab saves its blocks (block rendering's cards) to a vault
 * settings document of its own (`terminalLog-<tab id>`, device-only and encrypted like the
 * rest of the vault), and a tab reopened from it shows them above its new session, under a
 * line telling when that session was. At most `MAX_LINES` lines are kept, without images.
 */
import type { Card } from './blockView/controller';
import type { StyledLine } from './blockView/snapshot';

/** Lines kept of a terminal's output (the newest). */
export const MAX_LINES = 5000;

export interface SavedLog {
  version: 1;
  savedAt: number;
  cards: Card[];
}

/** What the names of the documents of saved output start with. */
export const LOG_DOC_PREFIX = 'terminalLog-';

/** The vault document a tab's output is saved in. */
export function logDoc(tabId: string): string {
  return `${LOG_DOC_PREFIX}${tabId}`.slice(0, 64);
}

const withoutImages = (lines: StyledLine[]): StyledLine[] =>
  lines.map((l) => {
    if (!l.images && !l.covered) return l;
    const { images: _images, covered: _covered, ...rest } = l;
    return rest;
  });

/** Where the cards `logOf` keeps start: the newest, up to `maxLines` lines (at least one). */
function keptFrom(cards: readonly Card[], maxLines: number): number {
  let lines = 0;
  let from = cards.length;
  for (let i = cards.length - 1; i >= 0; i--) {
    const c = cards[i];
    if (!c) continue;
    const n = c.prompt.length + c.output.length;
    if (lines + n > maxLines && from < cards.length) break;
    lines += n;
    from = i;
  }
  return from;
}

/**
 * What to save of `cards`: the newest, up to `MAX_LINES` lines, images left out (they are
 * large; the rows they covered stay).
 */
export function logOf(cards: readonly Card[], now: number, maxLines = MAX_LINES): SavedLog {
  const kept = cards
    .slice(keptFrom(cards, maxLines))
    .filter(Boolean)
    .map((c) => ({ ...c, prompt: withoutImages(c.prompt), output: withoutImages(c.output) }));
  return { version: 1, savedAt: now, cards: kept };
}

/** How long the output has to stay unchanged before it is saved. */
export const SAVE_IDLE_MS = 5000;
/** How long a change waits at most while the output keeps changing. */
export const SAVE_MAX_WAIT_MS = 30_000;

/**
 * Saves a terminal's output (`logOf` its cards) once it has been unchanged for `SAVE_IDLE_MS`,
 * and at least every `SAVE_MAX_WAIT_MS` while it keeps changing; not at all when the cards it
 * would save are the ones it saved last (cards are replaced, never changed in place, so they
 * are compared by identity). `flush` saves a pending change at once (locking, quitting).
 */
export class LogSaver {
  private idle: ReturnType<typeof setTimeout> | null = null;
  private deadline: ReturnType<typeof setTimeout> | null = null;
  /** The cards saved last (`null`: none yet). */
  private saved: readonly Card[] | null = null;
  private writing: Promise<void> = Promise.resolve();
  /** Writes started or waiting for the one before (`writing` settles after the last). */
  private writes = 0;

  constructor(
    private readonly cards: () => readonly Card[],
    private readonly write: (log: SavedLog) => Promise<void>,
    private readonly maxLines = MAX_LINES,
  ) {}

  /** The cards changed. */
  changed(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => void this.save(), SAVE_IDLE_MS);
    this.deadline ??= setTimeout(() => void this.save(), SAVE_MAX_WAIT_MS);
  }

  /** Saves a pending change now; resolves once what was saved last is written. */
  flush(): Promise<void> {
    return this.idle || this.deadline ? this.save() : this.writing;
  }

  /** Resolves once what was saved last is written. */
  written(): Promise<void> {
    return this.writing;
  }

  /** Drops a pending change. */
  dispose(): void {
    this.cancel();
  }

  private cancel(): void {
    if (this.idle) clearTimeout(this.idle);
    if (this.deadline) clearTimeout(this.deadline);
    this.idle = null;
    this.deadline = null;
  }

  private save(): Promise<void> {
    this.cancel();
    const cards = this.cards();
    const kept = cards.slice(keptFrom(cards, this.maxLines));
    const last = this.saved;
    if (last?.length === kept.length && kept.every((c, i) => c === last[i])) return this.writing;
    this.saved = kept;
    const log = logOf(kept, Date.now(), this.maxLines);
    const write = () => this.write(log);
    // After a write still under way (a flush while one runs): never two at once, and the
    // newer output is the one stored last.
    const started = this.writes > 0 ? this.writing.then(write) : write();
    this.writes++;
    this.writing = started
      .catch(() => {
        // Not saved: the next change saves them again.
        if (this.saved === kept) this.saved = null;
      })
      .finally(() => {
        this.writes--;
      });
    return this.writing;
  }
}

const flushers = new Set<() => Promise<void>>();

/** Has `flushLogs` save `flush`'s terminal output too, until the returned function is called. */
export function onFlushLogs(flush: () => Promise<void>): () => void {
  flushers.add(flush);
  return () => flushers.delete(flush);
}

/**
 * Saves the output of every terminal that changed since it was saved, before the vault locks
 * or the window closes; waits `timeoutMs` at most.
 */
export function flushLogs(timeoutMs = 2000): Promise<void> {
  if (flushers.size === 0) return Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    Promise.allSettled([...flushers].map((f) => f())).then(() => undefined),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
}

const isLines = (v: unknown): v is StyledLine[] =>
  Array.isArray(v) &&
  v.every(
    (l) =>
      typeof l === 'object' &&
      l !== null &&
      Array.isArray((l as StyledLine).runs) &&
      (l as { runs: unknown[] }).runs.every(
        (r) => typeof (r as { text?: unknown } | null)?.text === 'string',
      ),
  );

/**
 * The cards of a saved log (`null` if it is not one), with keys of their own: they count down
 * from `firstKey`, below those of the block view (from 1) and of ended jobs.
 */
export function restoredCards(v: unknown, firstKey = -1_000_000): Card[] | null {
  if (typeof v !== 'object' || v === null) return null;
  const log = v as Partial<SavedLog>;
  if (log.version !== 1 || !Array.isArray(log.cards)) return null;
  const cards: Card[] = [];
  let key = firstKey;
  for (const c of log.cards as unknown[]) {
    if (typeof c !== 'object' || c === null) continue;
    const card = c as Card;
    if (!isLines(card.prompt) || !isLines(card.output)) continue;
    if (!['command', 'text', 'background'].includes(card.kind)) continue;
    cards.push({
      ...card,
      key: key--,
      // Its block is gone with the session: the menu acts on the card alone.
      blockId: null,
      command: typeof card.command === 'string' ? card.command : '',
      outputText: typeof card.outputText === 'string' ? card.outputText : '',
    });
  }
  return cards;
}

/** When the saved session was, from a saved log. */
export function savedAt(v: unknown): number | null {
  const at = (v as Partial<SavedLog> | null)?.savedAt;
  return typeof at === 'number' ? at : null;
}
