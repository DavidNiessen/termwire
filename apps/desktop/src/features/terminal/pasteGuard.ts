// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The paste guard: decides whether pasted text needs a look before it reaches the shell.
 *
 * Two things ask for it: several lines pasted where they are taken line by line (a program
 * without bracketed paste, its command not edited by the app: every line break runs what is
 * before it), and a command the core rates as high or critical risk
 * (`curl … | sh`, `rm -rf /`, `mkfs`, a force push), pasted at a shell prompt.
 */
import { isMultiLine } from './sanitize';

export type RiskLevel = 'low' | 'medium' | 'high' | 'critical';

export interface PasteRisk {
  level: string;
  reasons: string[];
}

export interface PasteReview {
  /** Lines in the text (without a final line break). */
  lines: number;
  /** Each line break runs a line (multi-line text not taken whole). */
  runsLines: boolean;
  /** The risk rating, when the text is going to a shell prompt and is risky. */
  risk: PasteRisk | null;
}

/** Lines in `text`, not counting a final line break. */
export function lineCount(text: string): number {
  return text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n').length;
}

/** Whether a rating asks for a confirmation (high and critical do). */
export function isRisky(risk: PasteRisk | null | undefined): risk is PasteRisk {
  return risk?.level === 'high' || risk?.level === 'critical';
}

/**
 * What to show before pasting `text`, or `null` to paste right away. `whole`: the text reaches
 * every terminal it goes to as one paste (bracketed paste, or the command edited by the app),
 * not line by line. `risk` is the core's rating (only asked for at a shell prompt with the
 * guard on).
 */
export function reviewPaste(
  text: string,
  whole: boolean,
  risk: PasteRisk | null,
): PasteReview | null {
  const runsLines = isMultiLine(text) && !whole;
  const risky = isRisky(risk) ? risk : null;
  if (!runsLines && !risky) return null;
  return { lines: lineCount(text), runsLines, risk: risky };
}
