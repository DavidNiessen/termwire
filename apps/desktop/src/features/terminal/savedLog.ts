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

/**
 * What to save of `cards`: the newest, up to `MAX_LINES` lines, images left out (they are
 * large; the rows they covered stay).
 */
export function logOf(cards: readonly Card[], now: number, maxLines = MAX_LINES): SavedLog {
  const kept: Card[] = [];
  let lines = 0;
  for (let i = cards.length - 1; i >= 0; i--) {
    const c = cards[i];
    if (!c) continue;
    const n = c.prompt.length + c.output.length;
    if (lines + n > maxLines && kept.length > 0) break;
    lines += n;
    kept.unshift({ ...c, prompt: withoutImages(c.prompt), output: withoutImages(c.output) });
  }
  return { version: 1, savedAt: now, cards: kept };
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
