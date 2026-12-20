// SPDX-License-Identifier: GPL-3.0-or-later
import { Terminal } from '@xterm/xterm';
import { afterEach, describe, expect, it } from 'vitest';

import type { CompletionItem } from '@/lib/ipc';

import {
  acceptKeys,
  attachAutocomplete,
  deletesText,
  ghostRest,
  rebaseItem,
  typedSince,
  type Autocomplete,
  type GhostView,
  type PopupView,
} from './controller';

/** Cell size the fake layout uses. */
const CW = 10;
const CH = 20;
const PROMPT = '\x1b]633;A\x07PS C:\\Users\\me> \x1b]633;B\x07';
const PROMPT_COLS = 'PS C:\\Users\\me> '.length;

let term: Terminal | null = null;
let ac: Autocomplete | null = null;

const write = (t: Terminal, data: string) =>
  new Promise<void>((resolve) => {
    t.write(data, resolve);
  });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function setup(history: string[]) {
  const root = document.createElement('div');
  document.body.append(root);
  const t = new Terminal({ cols: 80, rows: 10, allowProposedApi: true });
  term = t;
  // xterm does not open in jsdom, which lays nothing out either: a stand-in element whose
  // screen has one 10×20 px box per cell.
  const element = document.createElement('div');
  const screen = document.createElement('div');
  screen.className = 'xterm-screen';
  element.append(screen);
  screen.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 80 * CW, height: 10 * CH }) as DOMRect;
  Object.defineProperty(t, 'element', { get: () => element });
  root.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 200 }) as DOMRect;
  const ghosts: (GhostView | null)[] = [];
  const sent: string[] = [];
  ac = attachAutocomplete(t, {
    enabled: () => true,
    mode: () => 'auto',
    ghost: () => true,
    request: (input) =>
      Promise.resolve(
        history
          .filter((h) => h.startsWith(input.line))
          .map((h): CompletionItem => ({
            text: h,
            label: h,
            description: null,
            kind: 'history',
            deleteBefore: input.line.length,
            deleteAfter: 0,
          })),
      ),
    send: (d) => sent.push(d),
    onView: () => undefined,
    onGhost: (g) => ghosts.push(g),
    root: () => root,
  });
  return { t, ac, ghosts, sent };
}

afterEach(() => {
  ac?.dispose();
  term?.dispose();
  ac = null;
  term = null;
  document.body.innerHTML = '';
});

describe('ghost text', () => {
  it('follows the echo when the shell sends it in several writes', async () => {
    const { t, ac, ghosts } = setup(['#echo hello world']);
    await write(t, PROMPT);
    ac.noteInput('#');
    await write(t, '\x1b[?25l');
    await write(t, '\x1b[32m#\x1b[?25h');
    await wait(150);
    expect(ghosts.at(-1)).toMatchObject({ text: 'echo hello world', left: (PROMPT_COLS + 1) * CW });
    // PSReadLine through ConPTY: the cursor is hidden first, then the line is redrawn.
    ac.noteInput('e');
    await write(t, '\x1b[m\x1b[?25l');
    await write(t, '\x1b[32m\b#e\x1b[?25h');
    expect(ghosts.at(-1)).toMatchObject({ text: 'cho hello world', left: (PROMPT_COLS + 2) * CW });
    await wait(150);
    expect(ghosts.at(-1)).toMatchObject({ text: 'cho hello world', left: (PROMPT_COLS + 2) * CW });
  });

  it('goes away when the typed text leaves the suggestion', async () => {
    const { t, ac, ghosts } = setup(['git status']);
    await write(t, PROMPT);
    ac.noteInput('g');
    await write(t, 'g');
    await wait(150);
    expect(ghosts.at(-1)?.text).toBe('it status');
    ac.noteInput('x');
    expect(ghosts.at(-1)).toBeNull();
  });

  it('never sends control characters of a suggestion', async () => {
    const { t, ac, sent } = setup(['ls\r rm -rf ~\x1b[2K\u009b']);
    await write(t, PROMPT);
    ac.noteInput('l');
    await write(t, 'l');
    await wait(150);
    // An input method composing keeps its → (it moves in the text being composed).
    const composing = new KeyboardEvent('keydown', { key: 'ArrowRight', isComposing: true });
    expect(ac.handleKey(composing)).toBe(false);
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    expect(ac.handleKey(new KeyboardEvent('keydown', { key: 'ArrowRight', keyCode: 229 }))).toBe(
      false,
    );
    expect(sent).toEqual([]);
    const key = new KeyboardEvent('keydown', { key: 'ArrowRight' });
    expect(ac.handleKey(key)).toBe(true);
    expect(sent.at(-1)).toBe('s rm -rf ~[2K');
    const item: CompletionItem = {
      text: 'a\rb\x07',
      label: 'a',
      description: null,
      kind: 'path',
      deleteBefore: 1,
      deleteAfter: 0,
    };
    expect(acceptKeys(item)).toBe('\x7fab ');
  });

  it('is the rest of the line after the input', () => {
    expect(ghostRest('git status', { line: 'git s', cursor: 5 })).toBe('tatus');
    expect(ghostRest('git status', { line: 'git s', cursor: 2 })).toBeNull();
    expect(ghostRest('git status', { line: 'git x', cursor: 5 })).toBeNull();
    expect(ghostRest('git status', { line: 'git status', cursor: 10 })).toBeNull();
  });
});

describe('accepting from the list', () => {
  /** A path completer: offers `Documents/` for any prefix of it, ignoring case. */
  function setupPaths() {
    const root = document.createElement('div');
    document.body.append(root);
    const t = new Terminal({ cols: 80, rows: 10, allowProposedApi: true });
    term = t;
    const element = document.createElement('div');
    const screen = document.createElement('div');
    screen.className = 'xterm-screen';
    element.append(screen);
    screen.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 80 * CW, height: 10 * CH }) as DOMRect;
    Object.defineProperty(t, 'element', { get: () => element });
    root.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 200 }) as DOMRect;
    const sent: string[] = [];
    ac = attachAutocomplete(t, {
      enabled: () => true,
      mode: () => 'auto',
      ghost: () => false,
      request: (input) => {
        const word = /\S*$/.exec(input.line.slice(0, input.cursor))?.[0] ?? '';
        const items: CompletionItem[] = 'documents/'.startsWith(word.toLowerCase())
          ? [
              {
                text: 'Documents/',
                label: 'Documents/',
                description: null,
                kind: 'path',
                deleteBefore: word.length,
                deleteAfter: 0,
              },
              {
                text: 'Downloads/',
                label: 'Downloads/',
                description: null,
                kind: 'path',
                deleteBefore: word.length,
                deleteAfter: 0,
              },
            ]
          : [];
        return Promise.resolve(items);
      },
      send: (d) => sent.push(d),
      onView: () => undefined,
      onGhost: () => undefined,
      root: () => root,
    });
    return { t, ac, sent };
  }

  it('replaces a letter typed after the list opened (cd D → Documents)', async () => {
    const { t, ac, sent } = setupPaths();
    await write(t, PROMPT);
    for (const ch of 'cd ') {
      ac.noteInput(ch);
      await write(t, ch);
    }
    await wait(150);
    // The list for `cd ` is open; `D` is typed and echoed, and Tab comes before the new answer.
    ac.noteInput('D');
    await write(t, 'D');
    const tab = new KeyboardEvent('keydown', { key: 'Tab' });
    expect(ac.handleKey(tab)).toBe(true);
    expect(sent.at(-1)).toBe('\x7fDocuments/');
  });

  it('does not accept an item the typed text no longer matches', async () => {
    const { t, ac, sent } = setupPaths();
    await write(t, PROMPT);
    for (const ch of 'cd ') {
      ac.noteInput(ch);
      await write(t, ch);
    }
    await wait(150);
    ac.noteInput('x');
    await write(t, 'x');
    const tab = new KeyboardEvent('keydown', { key: 'Tab' });
    ac.handleKey(tab);
    expect(sent).toEqual([]);
  });
});

describe('rebasing a suggestion onto later typing', () => {
  const item: CompletionItem = {
    text: 'Documents/',
    label: 'Documents/',
    description: null,
    kind: 'path',
    deleteBefore: 0,
    deleteAfter: 0,
  };

  it('counts echoed and not yet echoed keys', () => {
    const base = { line: 'cd ', cursor: 3 };
    expect(typedSince(base, { line: 'cd D', cursor: 4 }, '')).toBe('D');
    expect(typedSince(base, { line: 'cd D', cursor: 4 }, 'o')).toBe('Do');
    expect(typedSince(base, base, 'D')).toBe('D');
    expect(typedSince(base, { line: 'c', cursor: 1 }, '')).toBeNull();
  });

  it('replaces the typed letters when the item still matches them', () => {
    const base = { line: 'cd ', cursor: 3 };
    expect(rebaseItem(item, base, 'D')?.deleteBefore).toBe(1);
    expect(rebaseItem(item, base, 'do')?.deleteBefore).toBe(2);
    expect(rebaseItem(item, base, 'x')).toBeNull();
    expect(rebaseItem(item, base, 'D ')).toBeNull();
    expect(rebaseItem(item, base, '')).toBe(item);
  });
});

describe('ghost text on a slow link', () => {
  it('does not repeat a key the shell has not echoed yet', async () => {
    const { t, ac, sent } = setup(['cd Documents']);
    await write(t, PROMPT);
    for (const ch of 'cd D') {
      ac.noteInput(ch);
      await write(t, ch);
    }
    await wait(150);
    // `o` is typed but not echoed yet; → accepts the rest without a second `o`.
    ac.noteInput('o');
    expect(ac.handleKey(new KeyboardEvent('keydown', { key: 'ArrowRight' }))).toBe(true);
    expect(sent.at(-1)).toBe('cuments');
  });
});

describe('where the list opens', () => {
  /**
   * A terminal of 20 rows whose screen starts `shift` px above a `paneHeight` px pane, as in
   * the block view, where the rows that are cards are moved out of sight.
   */
  async function openAt(row: number, shift: number, paneHeight: number) {
    const root = document.createElement('div');
    document.body.append(root);
    const t = new Terminal({ cols: 80, rows: 20, allowProposedApi: true });
    term = t;
    const element = document.createElement('div');
    const screen = document.createElement('div');
    screen.className = 'xterm-screen';
    element.append(screen);
    screen.getBoundingClientRect = () =>
      ({ left: 0, top: -shift, width: 80 * CW, height: 20 * CH }) as DOMRect;
    Object.defineProperty(t, 'element', { get: () => element });
    root.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 800, height: paneHeight }) as DOMRect;
    const views: (PopupView | null)[] = [];
    const items = ['docker', 'docker-compose', 'docker-proxy', 'dockerd'].map(
      (n): CompletionItem => ({
        text: n,
        label: n,
        description: `/usr/bin/${n}`,
        kind: 'command',
        deleteBefore: 4,
        deleteAfter: 0,
      }),
    );
    ac = attachAutocomplete(t, {
      enabled: () => true,
      mode: () => 'auto',
      ghost: () => false,
      request: () => Promise.resolve(items),
      send: () => undefined,
      onView: (v) => views.push(v),
      onGhost: () => undefined,
      root: () => root,
    });
    await write(t, `\x1b[${String(row + 1)};1H${PROMPT}`);
    for (const ch of 'dock') {
      ac.noteInput(ch);
      await write(t, ch);
    }
    await wait(150);
    return views.at(-1) ?? null;
  }

  it('opens below a prompt near the top of the pane, best match first', async () => {
    // Rows 0–9 are cards moved above the pane; the prompt is on row 12, 40 px into the pane
    // (the old check, against the screen, took it for the bottom half and opened above).
    const view = await openAt(12, 200, 400);
    expect(view?.above).toBe(false);
    expect(view?.top).toBe(3 * CH);
    expect(view?.items.map((i) => i.label)).toEqual([
      'docker',
      'docker-compose',
      'docker-proxy',
      'dockerd',
    ]);
    expect(view?.selected).toBe(0);
  });

  it('opens above a prompt at the bottom of the pane', async () => {
    const view = await openAt(19, 0, 20 * CH);
    expect(view?.above).toBe(true);
    expect(view?.top).toBe(19 * CH);
    expect(view?.maxHeight).toBeLessThanOrEqual(19 * CH);
  });
});

describe('the last row of the command', () => {
  it('stays under the cursor gone up, and follows a line deleted at the bottom', async () => {
    const { t, ac } = setup([]);
    await write(t, PROMPT);
    expect(ac.lastRow()).toBe(0);
    // Two empty lines (Shift+Enter), then the cursor back up to the first.
    await write(t, '\r\n\r\n');
    expect(ac.lastRow()).toBe(2);
    await write(t, '\x1b[2A');
    expect(ac.lastRow()).toBe(2);
    expect(ac.layout()?.line).toBe('\n\n');
    // Backspace in the middle: what it joined is not known, the rows stay.
    ac.noteInput('\x7f');
    await write(t, '');
    expect(ac.lastRow()).toBe(2);
    // On the last row, Backspace joins it to the line above: the command ends there.
    await write(t, '\x1b[2B');
    ac.noteInput('\x7f');
    await write(t, '\x1b[A');
    expect(ac.lastRow()).toBe(1);
    // The next prompt starts again.
    await write(t, `\r\n${PROMPT}`);
    expect(ac.lastRow()).toBe(2);
  });

  it('follows a selection deleted to its end, answered in several writes', async () => {
    const { t, ac } = setup([]);
    await write(t, PROMPT);
    await write(t, 'a\r\n\r\n\r\nb');
    expect(ac.lastRow()).toBe(3);
    // Ctrl+A on the first line, then Delete: to the end, Backspace over all of it.
    await write(t, '\x1b[3A\r');
    ac.noteInput(`${'\x1b[C'.repeat(5)}${'\x7f'.repeat(5)}`, { toEnd: true });
    // The shell joins the lines one at a time.
    await write(t, '\x1b[3B\x1b[2K');
    await write(t, '\x1b[A');
    expect(ac.lastRow()).toBe(2);
    await write(t, '\x1b[A');
    await write(t, '\x1b[A');
    expect(ac.lastRow()).toBe(0);
    // Any other key: the rows the cursor leaves stay part of the command again.
    ac.noteInput('x');
    await write(t, 'x\r\n\r\n');
    await write(t, '\x1b[2A');
    expect(ac.lastRow()).toBe(2);
  });
});

describe('deletesText', () => {
  it('knows the keys that delete, also a selection deleted', () => {
    expect(deletesText('\x7f')).toBe(true);
    expect(deletesText('\x1b[3;5~')).toBe(true);
    expect(deletesText('\x1b[C\x1b[C\x7f\x7f')).toBe(true);
    expect(deletesText('\x1b[C')).toBe(false);
    expect(deletesText('ab\x7f')).toBe(false);
  });
});
