// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A prompt starts on a line of its own: the "fresh line" of the semantic prompt marks
 * (`OSC 133;A`, and VS Code's `OSC 633;A`). When the prompt mark comes with the cursor not at
 * the start of a line, because the last output did not end its line (`printf foo`, cmd's
 * "Terminate batch job (Y/N)?" after Ctrl+C), the terminal moves the cursor to the start of the
 * next line first, as other terminals that know the marks do. Otherwise the prompt is drawn
 * after that output, on its row.
 *
 * Termwire's prompt (see `promptContext.ts`) puts its chips on the row the prompt starts on:
 * there a row with text at the cursor (a progress bar that left the cursor at the start of its
 * line with `\r`) gets a line of its own too. Not for other prompts: a shell may draw its prompt
 * again over the one it drew (a theme's prompt with the mark in it, redrawn by zsh's
 * `reset-prompt`), from the start of the row, and must find the cursor where it put it.
 *
 * Not where another program paints the screen (Windows' ConPTY, Mosh): the terminal does not
 * own the cursor there, and the next frame would put it back. The integration scripts start the
 * prompt on a line of its own there (see `powershell.ps1`, `bash.sh`). Not on the alternate
 * screen either, where no shell draws its prompt.
 */
import type { IDisposable, Terminal } from '@xterm/xterm';

interface LineMoves {
  carriageReturn: () => boolean;
  lineFeed: () => boolean;
}

/**
 * xterm.js's parser state, where a handler of a mark can move the cursor in the middle of a
 * write (its public API can only write after it). Without it, nothing is moved.
 */
function lineMoves(term: Terminal): LineMoves | null {
  const core = (term as unknown as { _core?: { _inputHandler?: Partial<LineMoves> } })._core;
  const input = core?._inputHandler;
  if (typeof input?.carriageReturn !== 'function' || typeof input.lineFeed !== 'function') {
    return null;
  }
  return input as LineMoves;
}

/**
 * Whether a prompt drawn at the cursor would start after output on its row, or (`row`) on a row
 * with text from the cursor on.
 */
export function needsFreshLine(term: Terminal, row = false): boolean {
  const buf = term.buffer.active;
  if (buf.cursorX > 0) return true;
  if (!row) return false;
  const line = buf.getLine(buf.baseY + buf.cursorY);
  return Boolean(line?.translateToString(true).trim());
}

/** A prompt mark: `A`, with or without options (`A;k=i`, `A;cl=m`). */
function isPromptStart(data: string): boolean {
  return data === 'A' || data.startsWith('A;');
}

export interface FreshLineDeps {
  /** Whether the terminal owns its cursor (no other program paints the screen). */
  enabled: () => boolean;
  /** Termwire draws the prompt (its chips go on the row the prompt starts on). */
  ownPrompt: () => boolean;
}

/**
 * Starts each prompt on a line of its own (see the module docs). Install it after every other
 * handler of the marks: xterm.js runs the last one installed first, and the others then see the
 * prompt where it is drawn.
 */
export function attachFreshLine(term: Terminal, deps: FreshLineDeps): IDisposable {
  const moves = lineMoves(term);
  const onMark = (data: string) => {
    if (
      moves &&
      isPromptStart(data) &&
      term.buffer.active.type === 'normal' &&
      deps.enabled() &&
      needsFreshLine(term, deps.ownPrompt())
    ) {
      moves.carriageReturn();
      moves.lineFeed();
    }
    // The other handlers of the mark still run.
    return false;
  };
  const handlers = [
    term.parser.registerOscHandler(133, onMark),
    term.parser.registerOscHandler(633, onMark),
  ];
  return {
    dispose: () => {
      for (const h of handlers) h.dispose();
    },
  };
}
