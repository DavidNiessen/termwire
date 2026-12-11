// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Text of the session that lands where Termwire's prompt is (its chip row, the empty row under
 * it, the line typed on): played shells (see `mockScriptedShell`), in classic rendering, where
 * the shell edits its own line and the chips are a decoration on the terminal's rows.
 */
import { expect, test, type Page } from '@playwright/test';

const text = (page: Page) =>
  page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());

test.beforeEach(({ isMobile }) => {
  test.skip(isMobile, 'local terminals are a desktop feature');
});

/** Opens a local terminal with Termwire's prompt and puts a played shell in place of the fake. */
async function openPlayed(
  page: Page,
  platform: 'windows' | 'linux',
  settings: Record<string, unknown>,
): Promise<void> {
  await page.goto(`/?platform=${platform}&prompt=termwire`);
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Hosts', level: 1 })).toBeVisible();
  await page.evaluate(
    (value) =>
      (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Promise<unknown> };
        }
      ).__TAURI_INTERNALS__.invoke('save_settings', { name: 'terminal', value, sync: false }),
    settings,
  );
  await page.keyboard.press('Control+Shift+t');
  await expect.poll(() => text(page), { timeout: 10_000 }).toMatch(/Welcome to|Last login/);
  await page.evaluate(() => {
    const w = window as unknown as {
      __mockScriptedShell: () => { keys: string[]; write: (t: string) => void; nonce: string };
      __played: { keys: string[]; write: (t: string) => void; nonce: string };
    };
    w.__played = w.__mockScriptedShell();
  });
}

/** Writes `data` as the session's output, and waits until the terminal handled it. */
async function play(page: Page, data: string): Promise<void> {
  await page.evaluate(async (d) => {
    const w = window as unknown as {
      __played: { write: (t: string) => void };
      __terminalHandled: () => Promise<void>;
    };
    w.__played.write(d);
    await new Promise((r) => setTimeout(r, 50));
    await w.__terminalHandled();
  }, data);
  // A frame or two for the decorations.
  await page.waitForTimeout(150);
}

/**
 * The terminal's rows on screen, and the rows (of the screen) the chip rows are drawn on:
 * `live` for the prompt being typed at (its chips show as chips).
 */
async function chipRows(page: Page) {
  return page.evaluate(() => {
    const w = window as unknown as {
      __terminalScreen: () => { rows: string[]; cursor: number };
    };
    const screen = w.__terminalScreen();
    const el = document.querySelector('.terminal-host .xterm-screen');
    if (!el) return null;
    const box = el.getBoundingClientRect();
    const cell = box.height / screen.rows.length;
    const chips = [...document.querySelectorAll<HTMLElement>('.terminal-host .vp-chip-row')]
      .filter((c) => c.style.display !== 'none')
      .map((c) => ({
        row: Math.round((c.getBoundingClientRect().top - box.top) / cell),
        live: c.querySelector('[data-testid="prompt-chips"]') !== null,
      }));
    return { rows: screen.rows, cursor: screen.cursor, chips };
  });
}

const ESC = '\x1b';
const OSC = (body: string) => `${ESC}]${body}\x07`;

/**
 * PowerShell's prompt with Termwire's scripts and no editor (classic rendering): the marks, the
 * two lines of the prompt, the input mark. What the chips show comes later (`psContext`), once
 * PSReadLine is about to read the line (`PSConsoleHostReadLine` in powershell.ps1), after git.
 */
const psPrompt = (exit: number | null) =>
  `${exit === null ? '' : OSC(`633;D;${String(exit)}`)}${OSC('633;A')}${OSC('633;P;Shell=powershell')}${OSC('633;P;Newline=alt')}${OSC('633;P;Continuation=')}${OSC('633;P;Cwd=C:\\Users\\you\\app')}\r\n\r\n${OSC('633;B')}`;
const psContext = `${OSC('633;P;User=you')}${OSC('633;P;Host=PC')}${OSC('633;P;Venv=')}${OSC('633;P;Conda=')}${OSC('633;P;Kube=')}${OSC('633;P;Git=main')}${OSC('633;P;GitChanges=3')}`;

test('chips stay on their row when a process in the background writes before PowerShell reports them (classic, Windows)', async ({
  page,
}) => {
  await openPlayed(page, 'windows', { blockRendering: false });
  // A first prompt (the chips known from here on), and `cargo tauri dev` stopped with Ctrl+C,
  // whose children go on writing.
  await play(page, `${ESC}[H${ESC}[2J${psPrompt(null)}${psContext}`);
  await play(
    page,
    `cargo tauri dev\r\n${OSC('633;E;cargo tauri dev')}${OSC('633;C')}     Running DevCommand\r\n`,
  );
  await play(page, `^C\r\n${psPrompt(1)}`);
  const before = await chipRows(page);
  // The chips of the prompt, on the row the prompt starts on (two above the cursor).
  const row = before?.chips.at(-1)?.row ?? -1;
  expect(row).toBe((before?.cursor ?? 0) - 2);
  // The prompt waits for git (its chips); meanwhile the children write at the cursor.
  await play(
    page,
    '     Info Watching C:\\Users\\you\\app\\src-tauri for changes...\r\n' +
      '     Info Watching C:\\Users\\you\\app\\crates for changes...\r\n' +
      '        Info File src-tauri/build.rs changed. Rebuilding application...\r\n',
  );
  await play(page, psContext);
  const after = await chipRows(page);
  const live = after?.chips.at(-1);
  // The chips are not drawn over the children's output.
  expect(after?.rows[live?.row ?? 0]?.trim()).toBe('');
  expect(live?.row).toBe(row);
});

/** How often ConPTY painted the screen again (the mock's, after a resize). */
const paints = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __mockConptyPaints: () => number }).__mockConptyPaints(),
  );

test('chips stay on the prompt when ConPTY paints the screen again after a resize (classic, Windows)', async ({
  page,
}) => {
  const size = page.viewportSize() ?? { width: 1440, height: 900 };
  await page.setViewportSize({ width: size.width, height: 560 });
  await page.goto('/?platform=windows&prompt=termwire&editor=0');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Hosts', level: 1 })).toBeVisible();
  await page.evaluate(
    (value) =>
      (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Promise<unknown> };
        }
      ).__TAURI_INTERNALS__.invoke('save_settings', { name: 'terminal', value, sync: false }),
    { blockRendering: false },
  );
  await page.keyboard.press('Control+Shift+t');
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('Last login');
  // A command the shell does not know (PowerShell's error runs over several lines).
  for (let i = 0; i < 3; i++) {
    await page.keyboard.type('claude/peaceful-hypatia-8v18ic\r');
    await page.waitForTimeout(300);
  }
  /** The last chip row, as rows from the cursor, and what the terminal shows on it. */
  const placed = async () => {
    const s = await chipRows(page);
    const last = s?.chips.at(-1);
    return s && last ? { above: s.cursor - last.row, on: s.rows[last.row]?.trim() ?? null } : null;
  };
  await expect.poll(placed).toEqual({ above: 2, on: '' });
  // A taller window: rows are added under the prompt.
  let before = await paints(page);
  await page.setViewportSize(size);
  await expect.poll(() => paints(page)).toBeGreaterThan(before);
  await page.waitForTimeout(300);
  await expect.poll(placed, { timeout: 3000 }).toEqual({ above: 2, on: '' });
  // Opening a file splits the pane: narrower. ConPTY rewraps its buffer and paints it again
  // where its own buffer has the rows, which is lower than the terminal had them.
  before = await paints(page);
  await page.keyboard.type('tw open Documents/notes.md\r');
  await expect(page.locator('[data-editor-pane]:visible')).toHaveCount(1);
  await expect.poll(() => paints(page)).toBeGreaterThan(before);
  await page.waitForTimeout(500);
  await expect.poll(placed, { timeout: 5000 }).toEqual({ above: 2, on: '' });
});

/** bash's prompt with Termwire's scripts and no editor, as bash 5 writes it (recorded). */
const bashPrompt = (exit: number | null) =>
  `${exit === null ? '' : OSC(`133;D;${String(exit)}`)}${OSC('7;file://vm/home/you')}${OSC('133;A')}${OSC('633;P;Keys=n;csi')}${OSC('633;P;Jobs=')}${OSC('633;P;Newline=key')}${OSC('633;P;User=you')}${OSC('633;P;Host=vm')}${OSC('633;P;Shell=bash')}${OSC('633;P;Git=main')}${OSC('633;P;GitChanges=2')}${ESC}[?2004h\r\r\n\r\r\n${OSC('133;B')}`;

test('chips stay with the prompt bash draws again after Ctrl+L (classic, Linux)', async ({
  page,
}) => {
  await openPlayed(page, 'linux', { blockRendering: false });
  await play(page, `${ESC}[H${ESC}[2J${bashPrompt(null)}`);
  await play(
    page,
    `echo hi\r\n${ESC}[?2004l\r${OSC('633;E;echo hi;n')}${OSC('133;C')}hi\r\n${bashPrompt(0)}`,
  );
  const placed = async () => {
    const s = await chipRows(page);
    const last = s?.chips.at(-1);
    return s ? { cursor: s.cursor, chips: last?.row ?? null } : null;
  };
  const first = await placed();
  expect(first?.chips).toBe((first?.cursor ?? 0) - 2);
  // Ctrl+L: readline clears the screen and draws the whole prompt again from its top (recorded).
  await play(page, `${ESC}[H${ESC}[2J\r\r\n\r\r\n${OSC('133;B')}`);
  expect(await placed()).toEqual({ cursor: 2, chips: 0 });
});

test('chips stay with the prompt after Clear-Host (classic, Windows)', async ({ page }) => {
  await page.goto('/?platform=windows&prompt=termwire&editor=0');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Hosts', level: 1 })).toBeVisible();
  await page.evaluate(
    (value) =>
      (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Promise<unknown> };
        }
      ).__TAURI_INTERNALS__.invoke('save_settings', { name: 'terminal', value, sync: false }),
    { blockRendering: false },
  );
  await page.keyboard.press('Control+Shift+t');
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('Last login');
  await page.keyboard.type('ls\r');
  await page.waitForTimeout(300);
  const placed = async () => {
    const s = await chipRows(page);
    const last = s?.chips.at(-1);
    return s ? { above: last ? s.cursor - last.row : null } : null;
  };
  await expect.poll(placed).toEqual({ above: 2 });
  // ConPTY passes the next prompt's marks on before it paints the cleared screen.
  await page.keyboard.type('clear\r');
  await page.waitForTimeout(500);
  await expect.poll(placed).toEqual({ above: 2 });
});

test('chips are not drawn over a progress line a command left with the cursor at its start (classic, Linux)', async ({
  page,
}) => {
  await openPlayed(page, 'linux', { blockRendering: false });
  await play(page, `${ESC}[H${ESC}[2J${bashPrompt(null)}`);
  // A progress bar redrawn in place, the last frame ending with a carriage return.
  await play(
    page,
    `pip download x\r\n${ESC}[?2004l\r${OSC('633;E;pip download x;n')}${OSC('133;C')}Downloading x.whl 10%\rDownloading x.whl 100% 4.2 MB\r${bashPrompt(0)}`,
  );
  const s = await chipRows(page);
  const last = s?.chips.at(-1);
  expect(last).toBeDefined();
  expect(s?.rows.some((r) => r.includes('Downloading x.whl 100%'))).toBe(true);
  expect(s?.rows[last?.row ?? 0]?.trim()).toBe('');
});

test('chips are not drawn over output that did not end its line (classic, Linux)', async ({
  page,
}) => {
  await openPlayed(page, 'linux', { blockRendering: false });
  await play(page, `${ESC}[H${ESC}[2J${bashPrompt(null)}`);
  // As cmd's "Terminate batch job (Y/N)?" after Ctrl+C: the prompt mark comes after the text.
  await play(
    page,
    `printf 'Terminate batch job (Y/N)? '\r\n${ESC}[?2004l\r${OSC("633;E;printf 'Terminate batch job (Y/N)? ';n")}${OSC('133;C')}Terminate batch job (Y/N)? ${bashPrompt(130)}`,
  );
  const s = await chipRows(page);
  const last = s?.chips.at(-1);
  expect(last?.live).toBe(true);
  expect(last?.row).toBe((s?.cursor ?? 0) - 2);
  expect(s?.rows[last?.row ?? 0]?.trim()).toBe('');
  expect(s?.rows[(last?.row ?? 0) - 1]?.trim()).toBe('Terminate batch job (Y/N)?');
});
