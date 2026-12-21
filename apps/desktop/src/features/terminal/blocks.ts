// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Command blocks in the terminal: with shell integration (OSC 133 / 633) every
 * command and its output form a block. Blocks get a thin separator above their prompt and a
 * badge with the exit status and duration at the right edge; failed commands are marked in
 * the overview ruler. The tracker lets the UI jump between blocks, copy a block's command or
 * output, show the command of the block being scrolled through and react when a long command
 * finishes. Nothing is drawn without shell integration.
 */
import type { IDecoration, IDisposable, IMarker, Terminal } from '@xterm/xterm';

import { pathOfCwdProperty, pathOfFileUrl, pathOfOsc9, unescape633 } from './shellDialect';

/** Blocks kept (older ones are dropped with their decorations). */
const MAX_BLOCKS = 500;

export interface Block {
  id: number;
  /** Where the prompt starts (OSC 133;A). */
  prompt: IMarker;
  /** First line of output (OSC 133;C). */
  output: IMarker | null;
  /** Where the command finished (OSC 133;D). */
  end: IMarker | null;
  command: string;
  exit: number | null;
  startedAt: number | null;
  finishedAt: number | null;
  cwd: string | null;
  /** The divider above the prompt (also listed in `decorations`). */
  divider: IDecoration | null;
  decorations: IDecoration[];
}

export interface BlockEvents {
  /** The shell drew a prompt (OSC 133;A): `block` is the new current block. */
  onPrompt?: (block: Block) => void;
  /** A command started running. */
  onStarted?: (block: Block) => void;
  /** A command finished. */
  onFinished?: (block: Block) => void;
  /**
   * The prompt being typed at was put again where the shell drew it after the screen was erased
   * under it (Ctrl+L, `clear` through ConPTY): `input` is the row (absolute) of its line typed on.
   */
  onPromptMoved?: (block: Block, input: number) => void;
  /** The badge of a block was clicked. */
  onBadge?: (block: Block, anchor: DOMRect) => void;
  /** Colours for the decorations (`#rrggbb`). */
  colors: () => { ok: string; fail: string; separator: string };
  enabled: () => boolean;
  /** The session's shell integration nonce; without it reported command lines are ignored. */
  nonce?: () => string | null;
}

export interface BlockTracker {
  blocks: () => readonly Block[];
  /** Whether the shell reported integration marks. */
  active: () => boolean;
  /** The block before / after the one at the top of the viewport (or the selected one). */
  step: (dir: -1 | 1) => Block | null;
  /** Scrolls to a block and highlights it briefly. */
  reveal: (block: Block) => void;
  /** The finished block with output closest to the end, if any. */
  last: () => Block | null;
  /** Plain text output of a block. */
  outputOf: (block: Block) => string;
  /** The block whose output fills the top of the viewport while its command is scrolled out. */
  stickyAt: () => Block | null;
  /** The block containing absolute buffer row `row`. */
  at: (row: number) => Block | null;
  /** Whether `row` holds a prompt or a command line, not output (needs shell integration). */
  isPromptRow: (row: number) => boolean;
  /**
   * The prompt being typed at was drawn again from absolute row `line` (below output of a
   * background process, or where ConPTY painted it after a resize): its block starts there
   * now, and its input on row `input`, if given.
   */
  movePrompt: (line: number, input?: number) => void;
  dispose: () => void;
}

/** "1.2s", "3m 04s", "1h 02m". */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s < 10 ? s.toFixed(1) : Math.round(s)}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(Math.round(s % 60)).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

/** Text of a block's badge. */
export function badgeText(exit: number | null, ms: number | null): string {
  const mark = exit === null ? '•' : exit === 0 ? '✓' : `✗ ${exit}`;
  return ms === null ? mark : `${mark} · ${formatDuration(ms)}`;
}

/** A command block as plain text for the clipboard. */
export function blockText(command: string, output: string, prompt = '$'): string {
  return output ? `${prompt} ${command}\n${output}` : `${prompt} ${command}`;
}

/** Control characters other than tab and newline (C0, DEL, C1). */
// eslint-disable-next-line no-control-regex
const UNSAFE_CONTROLS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/;

/** Whether a command line has control characters that would do more than they show. */
export function hasUnsafeControls(s: string): boolean {
  return UNSAFE_CONTROLS.test(s);
}

/**
 * The block whose prompt is the last at or above `row`, of `blocks` in the order of their
 * prompts (whose disposed prompts are skipped). From the newest, as most rows asked about (the
 * output just parsed) are in the last few blocks of up to hundreds.
 */
export function blockAt<B extends { prompt: IMarker }>(
  blocks: readonly B[],
  row: number,
): B | null {
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i];
    if (b && !b.prompt.isDisposed && b.prompt.line <= row) return b;
  }
  return null;
}

export function attachBlocks(term: Terminal, ev: BlockEvents): BlockTracker {
  const blocks: Block[] = [];
  let current: Block | null = null;
  let pendingCommand: string | null = null;
  /** Where input started (OSC 133;B), to read the command when the shell does not send it. */
  let inputMark: { marker: IMarker; col: number } | null = null;
  let cwd: string | null = null;
  let seen = false;
  let nextId = 1;
  let selected: Block | null = null;
  /** A running block whose rows were cleared: it still has to finish (tab activity). */
  let orphan: Block | null = null;
  /** The prompt block kept while the screen is erased under its marker (see the `J` handler). */
  let rescued: Block | null = null;
  /** Rows from the current prompt's start to its line typed on, as last drawn. */
  let depth = 0;
  let flash: IDecoration | null = null;
  const disposables: IDisposable[] = [];

  /** Stops tracking `b` as the current block; a running one still finishes. */
  const forget = (b: Block) => {
    if (current !== b) return;
    if (b.output && b.finishedAt === null) orphan = b;
    current = null;
  };

  const drop = (b: Block) => {
    forget(b);
    if (selected === b) selected = null;
    for (const d of b.decorations) d.dispose();
    b.decorations.length = 0;
    b.prompt.dispose();
    b.output?.dispose();
    b.end?.dispose();
  };

  /** Removes a block whose rows were cleared or overwritten. */
  const remove = (b: Block) => {
    const i = blocks.indexOf(b);
    if (i >= 0) blocks.splice(i, 1);
    drop(b);
  };

  /** Puts a block's prompt at `marker`; the block goes away with it (scrollback trimmed). */
  const anchor = (b: Block, marker: IMarker) => {
    const old = b.prompt;
    b.prompt = marker;
    marker.onDispose(() => {
      if (b.prompt !== marker || b === rescued) return;
      const i = blocks.indexOf(b);
      if (i >= 0) blocks.splice(i, 1);
      forget(b);
      for (const d of b.decorations) d.dispose();
      b.decorations.length = 0;
    });
    if (old !== marker) old.dispose();
  };

  /**
   * A prompt is always below the blocks before it. Older blocks at or below `line` were
   * cleared (`clear`, `cls`, Ctrl+L) or written over, so their decorations would mark rows that
   * now show something else.
   */
  const dropFrom = (line: number, keep: Block | null) => {
    for (const b of [...blocks]) {
      if (b !== keep && (b.prompt.isDisposed || b.prompt.line >= line)) remove(b);
    }
  };

  /** Whether absolute buffer row `y` shows nothing. */
  const blankRow = (y: number) =>
    !(term.buffer.active.getLine(y)?.translateToString(true) ?? '').trim();

  const readTyped = (): string => {
    if (!inputMark || inputMark.marker.isDisposed) return '';
    const buf = term.buffer.active;
    const startRow = inputMark.marker.line;
    // At C the cursor is on the first output row; the command is on the rows before it.
    const cursorRow = buf.baseY + buf.cursorY;
    const last = cursorRow > startRow ? cursorRow - 1 : startRow;
    let text = '';
    for (let y = startRow; y <= last; y++) {
      const s = buf.getLine(y)?.translateToString(true) ?? '';
      text +=
        y === startRow ? s.slice(inputMark.col) : `${buf.getLine(y)?.isWrapped ? '' : '\n'}${s}`;
    }
    return text.trim();
  };

  const removeDivider = (b: Block) => {
    const d = b.divider;
    if (!d) return;
    d.dispose();
    b.divider = null;
    const i = b.decorations.indexOf(d);
    if (i >= 0) b.decorations.splice(i, 1);
  };

  /**
   * The divider between blocks: a neutral hairline along the top of a prompt row,
   * drawn as soon as the prompt appears, so it also separates the line being typed (and the
   * command while it runs) from the block before. A prompt on the top row of the screen (after
   * `clear`) has nothing above it to separate from.
   */
  const placeDivider = (b: Block) => {
    removeDivider(b);
    if (!ev.enabled() || b.prompt.isDisposed) return;
    if (b.prompt.line <= term.buffer.active.baseY) return;
    const color = ev.colors().separator;
    const sep = term.registerDecoration({ marker: b.prompt, x: 0, width: term.cols });
    if (!sep) return;
    sep.onRender((el) => {
      el.classList.add('vp-block-sep');
      el.style.setProperty('--vp-sep', color);
    });
    b.divider = sep;
    b.decorations.push(sep);
  };

  /** Exit status and duration on a finished block; a failed one is tinted red with a red bar. */
  const decorate = (b: Block) => {
    if (!ev.enabled()) return;
    const colors = ev.colors();
    const failed = b.exit !== null && b.exit !== 0;
    if (failed && b.end && !b.end.isDisposed) {
      // The whole block, command line and output: from its prompt to where it ended.
      // Output without a final newline ends on the end marker's row.
      const tail = term.buffer.active.cursorX > 0 ? 1 : 0;
      const rows = Math.max(1, b.end.line - b.prompt.line + tail);
      const tint = term.registerDecoration({
        marker: b.prompt,
        x: 0,
        width: term.cols,
        height: rows,
        layer: 'bottom',
      });
      tint?.onRender((el) => {
        el.classList.add('vp-block-fail');
        el.style.setProperty('--vp-fail', colors.fail);
      });
      if (tint) b.decorations.push(tint);
    }
    const ms = b.startedAt !== null && b.finishedAt !== null ? b.finishedAt - b.startedAt : null;
    const text = badgeText(b.exit, ms);
    const width = Math.min(term.cols - 1, Array.from(text).length + 2);
    const badge = term.registerDecoration({
      marker: b.prompt,
      anchor: 'right',
      // xterm only applies a right offset that is not 0.
      x: 1,
      width,
      ...(failed
        ? { overviewRulerOptions: { color: colors.fail, position: 'full' as const } }
        : {}),
    });
    badge?.onRender((el) => {
      if (el.dataset.vp) return;
      el.dataset.vp = '1';
      el.classList.add('vp-block-badge', failed ? 'vp-fail' : 'vp-ok');
      el.style.setProperty('--vp-color', failed ? colors.fail : colors.ok);
      el.textContent = text;
      el.title = b.command;
      el.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        ev.onBadge?.(b, el.getBoundingClientRect());
      });
    });
    if (badge) b.decorations.push(badge);
  };

  const onMark = (data: string, vscode: boolean) => {
    const [code, ...rest] = data.split(';');
    switch (code) {
      case 'A': {
        seen = true;
        if (orphan) {
          orphan.finishedAt = Date.now();
          if (orphan.command) ev.onFinished?.(orphan);
          orphan = null;
        }
        if (current?.output && current.end === null) {
          // Finished without D (e.g. Ctrl+C in some shells).
          current.end = term.registerMarker(0);
          current.finishedAt = Date.now();
          decorate(current);
          if (current.command) ev.onFinished?.(current);
        }
        const prompt = term.registerMarker(0);
        dropFrom(prompt.line, null);
        // Pressing Enter on an empty line (or Ctrl+C before running anything) makes no block:
        // such prompts share the divider of the first one, instead of one line each.
        const prev = blocks[blocks.length - 1];
        const after = !prev || (prev.output !== null && prev.command !== '');
        const b: Block = {
          id: nextId++,
          prompt,
          output: null,
          end: null,
          command: '',
          exit: null,
          startedAt: null,
          finishedAt: null,
          cwd,
          divider: null,
          decorations: [],
        };
        anchor(b, prompt);
        blocks.push(b);
        if (after) placeDivider(b);
        while (blocks.length > MAX_BLOCKS) {
          const old = blocks.shift();
          if (old) drop(old);
        }
        current = b;
        pendingCommand = null;
        ev.onPrompt?.(b);
        break;
      }
      case 'B': {
        inputMark?.marker.dispose();
        const marker = term.registerMarker(0);
        inputMark = { marker, col: term.buffer.active.cursorX };
        if (current && !current.output && !current.prompt.isDisposed) {
          depth = Math.max(0, marker.line - current.prompt.line);
        }
        // Input never starts above its prompt. ConPTY sends the prompt mark of a redrawn
        // prompt (PSReadLine's Ctrl+L) before it moves the cursor to the top, so the prompt is
        // where its input starts.
        if (current && !current.output && current.prompt.line > marker.line) {
          const hadDivider = current.divider !== null;
          anchor(current, term.registerMarker(0));
          dropFrom(marker.line, current);
          if (hadDivider) placeDivider(current);
        }
        break;
      }
      case 'C': {
        if (!current) break;
        // bash runs the lines of a command with several (Shift+Enter) one after the other, each
        // with its own command line and C: one block, with all of them.
        if (current.output && !current.output.isDisposed && current.end === null) {
          if (pendingCommand) {
            current.command = current.command
              ? `${current.command}\n${pendingCommand}`
              : pendingCommand;
          }
          pendingCommand = null;
          break;
        }
        current.output = term.registerMarker(0);
        current.startedAt = Date.now();
        current.command = pendingCommand ?? readTyped();
        pendingCommand = null;
        current.cwd = cwd;
        inputMark?.marker.dispose();
        inputMark = null;
        if (current.command) ev.onStarted?.(current);
        break;
      }
      case 'D': {
        const exit = Number.parseInt(rest[0] ?? '', 10);
        if (orphan) {
          // Its rows were cleared (`clear`), so there is nothing to mark, only to report.
          const b = orphan;
          orphan = null;
          b.exit = Number.isNaN(exit) ? null : exit;
          b.finishedAt = Date.now();
          if (b.command) ev.onFinished?.(b);
          break;
        }
        if (!current || current.end) break;
        current.exit = Number.isNaN(exit) ? null : exit;
        current.end = term.registerMarker(0);
        current.finishedAt = Date.now();
        // An empty prompt (Enter on an empty line) is not worth a badge.
        if (current.output && current.command) {
          decorate(current);
          ev.onFinished?.(current);
        }
        break;
      }
      case 'E': {
        // `E;<command>;<nonce>`: anything can print the sequence, so only a command line with
        // the session's nonce (which only the integration scripts know) is the shell's.
        const nonce = ev.nonce?.() ?? null;
        if (vscode && nonce && rest[1] === nonce) {
          const command = unescape633(rest[0] ?? '');
          if (!hasUnsafeControls(command)) pendingCommand = command;
        }
        break;
      }
      case 'P': {
        const prop = rest.join(';');
        if (vscode && prop.startsWith('Cwd=')) cwd = pathOfCwdProperty(prop.slice(4));
        break;
      }
    }
    return false;
  };
  // Erasing the screen (`clear`, Ctrl+L) or the scrollback (`cls` through ConPTY): once the
  // write is through, blocks whose prompt row is now blank have nothing left to mark.
  let erased = false;
  disposables.push(
    term.parser.registerCsiHandler({ final: 'J' }, (params) => {
      const mode = params[0];
      if (mode === 2 || mode === 3) erased = true;
      // The prompt being drawn is marked on a row the screen's erase empties (ConPTY passes the
      // marks on before it paints Clear-Host): it stays, put where the cursor is afterwards.
      if (mode === 2 && current && !current.output) rescued = current;
      return false;
    }),
  );
  disposables.push(
    term.onWriteParsed(() => {
      if (!erased) return;
      erased = false;
      const kept = rescued;
      rescued = null;
      if (kept?.prompt.isDisposed && blocks.includes(kept)) {
        // Where the shell drew it again: its line typed on is where input started since (bash
        // draws the whole prompt again after Ctrl+L), else the cursor's (ConPTY paints it after
        // passing the marks on), its rows above that.
        const buf = term.buffer.active;
        const cursor = buf.baseY + buf.cursorY;
        const input = inputMark && !inputMark.marker.isDisposed ? inputMark.marker.line : cursor;
        anchor(kept, term.registerMarker(Math.max(0, input - depth) - cursor));
        ev.onPromptMoved?.(kept, input);
      }
      for (const b of [...blocks]) {
        // A prompt being drawn has no output yet; its row may still be empty.
        if (b === current && !b.output) continue;
        if (b.prompt.isDisposed || blankRow(b.prompt.line)) remove(b);
      }
    }),
  );
  disposables.push(term.parser.registerOscHandler(133, (d) => onMark(d, false)));
  disposables.push(term.parser.registerOscHandler(633, (d) => onMark(d, true)));
  disposables.push(
    term.parser.registerOscHandler(7, (data) => {
      const p = pathOfFileUrl(data);
      if (p) cwd = p;
      return false;
    }),
  );
  disposables.push(
    term.parser.registerOscHandler(9, (data) => {
      const p = pathOfOsc9(data);
      if (p) cwd = p;
      return false;
    }),
  );

  const lineText = (y: number) => term.buffer.active.getLine(y)?.translateToString(true) ?? '';

  const outputOf = (b: Block): string => {
    if (!b.output || b.output.isDisposed) return '';
    const endRow = b.end && !b.end.isDisposed ? b.end.line : term.buffer.active.length;
    const lines: string[] = [];
    for (let y = b.output.line; y < endRow; y++) {
      const text = lineText(y);
      const prev = lines.length - 1;
      if (term.buffer.active.getLine(y)?.isWrapped && prev >= 0) {
        lines[prev] = `${lines[prev] ?? ''}${text}`;
      } else lines.push(text);
    }
    // The end marker sits on the line after the output, or at its end without a newline.
    if (b.end && !b.end.isDisposed) {
      const tail = lineText(b.end.line);
      const next = blocks[blocks.indexOf(b) + 1];
      if (tail.trim() && next?.prompt.line !== b.end.line) lines.push(tail);
    }
    while (lines.length > 0 && !lines[lines.length - 1]?.trim()) lines.pop();
    return lines.join('\n');
  };

  const finished = () => blocks.filter((b) => b.output && b.command);

  const at = (row: number): Block | null => blockAt(blocks, row);

  const isPromptRow = (row: number): boolean => {
    const b = at(row);
    if (!b) return false;
    // Output starts at OSC 133;C; until then the block is its prompt and command line.
    const output = b.output && !b.output.isDisposed ? b.output.line : null;
    return output === null || row < output;
  };

  return {
    blocks: () => blocks,
    active: () => seen,
    step: (dir) => {
      const list = finished();
      if (list.length === 0) return null;
      const top = term.buffer.active.viewportY;
      const from = selected && list.includes(selected) ? selected.prompt.line : null;
      let pick: Block | undefined;
      if (dir < 0) {
        const ref = from ?? top + 1;
        pick = [...list].reverse().find((b) => b.prompt.line < ref);
      } else {
        const ref = from ?? top - 1;
        pick = list.find((b) => b.prompt.line > ref);
      }
      return pick ?? null;
    },
    reveal: (b) => {
      selected = b;
      term.scrollToLine(Math.max(0, b.prompt.line - 1));
      flash?.dispose();
      const endRow = b.end && !b.end.isDisposed ? b.end.line : b.prompt.line + 1;
      const height = Math.max(1, Math.min(endRow - b.prompt.line, term.rows));
      const colors = ev.colors();
      flash =
        term.registerDecoration({
          marker: b.prompt,
          x: 0,
          width: term.cols,
          height,
        }) ?? null;
      flash?.onRender((el) => {
        el.classList.add('vp-block-flash');
        el.style.setProperty('--vp-color', b.exit ? colors.fail : colors.ok);
      });
      const f = flash;
      setTimeout(() => {
        f?.dispose();
        if (flash === f) flash = null;
      }, 900);
    },
    last: () => {
      const list = finished();
      return list[list.length - 1] ?? null;
    },
    outputOf,
    stickyAt: () => {
      const top = term.buffer.active.viewportY;
      const b = at(top);
      if (!b?.output || !b.command || b.output.isDisposed) return null;
      // Only while the command line itself is scrolled out and output is on screen.
      if (b.prompt.line >= top || b.output.line > top) return null;
      if (b.end && !b.end.isDisposed && b.end.line <= top) return null;
      return b;
    },
    at,
    isPromptRow,
    movePrompt: (line, input) => {
      const b = current;
      if (!b || b.output || b.prompt.isDisposed) return;
      const buf = term.buffer.active;
      const cursor = buf.baseY + buf.cursorY;
      if (input !== undefined && inputMark && inputMark.marker.line !== input) {
        inputMark.marker.dispose();
        inputMark = { marker: term.registerMarker(input - cursor), col: inputMark.col };
      }
      if (b.prompt.line === line) return;
      const hadDivider = b.divider !== null;
      anchor(b, term.registerMarker(line - cursor));
      if (hadDivider) placeDivider(b);
    },
    dispose: () => {
      flash?.dispose();
      inputMark?.marker.dispose();
      for (const b of [...blocks]) drop(b);
      blocks.length = 0;
      for (const d of disposables) d.dispose();
    },
  };
}
