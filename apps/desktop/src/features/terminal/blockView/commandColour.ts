// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Colours the command line in a card's header the way the input line was coloured while it
 * was typed ([`TOKEN_STYLE`]): the terminal only drew that as decorations, so the captured
 * cells have the shell's plain echo. Text the shell coloured itself keeps its colours.
 */
import type { ShellDialect } from '../shellDialect';
import { TOKEN_STYLE, tokenizeLine, type AnsiColor, type LexOptions } from '../syntax';
import type { RunStyle, StyledLine, StyledRun } from './snapshot';

/** Palette indexes of the theme colours the tokens use. */
const ANSI_INDEX: Record<AnsiColor, number> = {
  red: 1,
  green: 2,
  blue: 4,
  magenta: 5,
  cyan: 6,
  brightBlack: 8,
};

/** `line` with `patch` applied to its characters `start`..`end` that have no colour. */
function restyle(line: StyledLine, start: number, end: number, patch: RunStyle): StyledLine {
  const runs: StyledRun[] = [];
  let x = 0;
  for (const run of line.runs) {
    const a = x;
    const b = x + run.text.length;
    x = b;
    if (b <= start || a >= end || run.style.fg !== undefined) {
      runs.push(run);
      continue;
    }
    const from = Math.max(start, a) - a;
    const to = Math.min(end, b) - a;
    if (from > 0) runs.push({ text: run.text.slice(0, from), style: run.style });
    runs.push({ text: run.text.slice(from, to), style: { ...run.style, ...patch } });
    if (to < run.text.length) runs.push({ text: run.text.slice(to), style: run.style });
  }
  return { ...line, runs };
}

/**
 * `prompt` with `command` coloured where its last line ends with it. Multi-line commands
 * (continuation lines) are left as they are.
 */
export function colourCommand(
  prompt: StyledLine[],
  command: string,
  dialect: ShellDialect,
  options: LexOptions = {},
): StyledLine[] {
  const cmd = command.trim();
  const last = prompt[prompt.length - 1];
  if (!cmd || !last || cmd.includes('\n')) return prompt;
  const text = last.runs
    .map((r) => r.text)
    .join('')
    .trimEnd();
  if (!text.endsWith(cmd)) return prompt;
  const at = text.length - cmd.length;
  let line = last;
  for (const token of tokenizeLine(cmd, () => null, -1, dialect, options)) {
    const style = TOKEN_STYLE[token.kind];
    if (!style.color) continue;
    line = restyle(line, at + token.start, at + token.end, { fg: ANSI_INDEX[style.color] });
  }
  return [...prompt.slice(0, -1), line];
}
