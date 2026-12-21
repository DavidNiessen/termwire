// SPDX-License-Identifier: GPL-3.0-or-later
import { expect, test, type Locator, type Page } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.freeze(Object.prototype);
  });
});

const text = (page: Page) =>
  page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());

/** Unlocks the mock vault and opens a terminal on the router host. */
async function openRouter(
  page: Page,
  settings?: Record<string, unknown>,
  url = '/?platform=linux',
) {
  await page.goto(url);
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  if (settings) {
    await page.evaluate(
      (value) =>
        (
          window as unknown as {
            __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Promise<unknown> };
          }
        ).__TAURI_INTERNALS__.invoke('save_settings', { name: 'terminal', value, sync: false }),
      settings,
    );
  }
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .dblclick();
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('Welcome to router');
}

/** Turns block rendering off: the terminal keeps finished commands itself (classic). */
async function classicRendering(page: Page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search settings' }).fill('block rendering');
  await page.getByRole('switch', { name: 'Block rendering' }).click();
  await page.getByRole('button', { name: 'Hosts', exact: true }).click();
}

test('hint mode labels links and addresses and acts on one', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  await page.keyboard.type('echo see https://example.com/docs at 10.0.0.12:8080\r');
  await expect.poll(() => text(page)).toContain('\nsee https://example.com/docs');
  const overlay = page.getByTestId('hint-overlay');
  const labelOf = async (title: string) =>
    (await overlay.getByTitle(title).first().textContent()) ?? '';

  await page.keyboard.press('Control+Shift+Space');
  await expect(overlay).toBeVisible();
  // The same text gets the same label on both lines.
  await expect(overlay.getByTitle('https://example.com/docs')).toHaveCount(2);
  await page.screenshot({ path: 'test-results/hint-mode.png' });
  // Shift with the label of an address types it at the prompt.
  const ip = await labelOf('10.0.0.12:8080');
  await page.keyboard.press(`Shift+${ip.toUpperCase()}`);
  await expect(overlay).toHaveCount(0);
  await expect.poll(() => text(page)).toMatch(/\$ 10\.0\.0\.12:8080\s*$/);

  // Shift with the label of a link asks to open it; Escape leaves hint mode.
  await page.keyboard.press('Control+Shift+Space');
  const url = await labelOf('https://example.com/docs');
  await page.keyboard.press(`Shift+${url.toUpperCase()}`);
  await expect(page.getByRole('dialog')).toContainText('https://example.com/docs');
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await page.keyboard.press('Control+Shift+Space');
  await expect(overlay).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(overlay).toHaveCount(0);
});

test('shows host vitals in the context bar', async ({ page, isMobile }) => {
  test.skip(isMobile, 'the context bar is hidden on phones');
  // The context bar is off by default.
  await openRouter(page, { contextBar: true });
  const vitals = page.getByTestId('host-vitals');
  await expect(vitals).toContainText('load 0.42');
  await expect(vitals).toContainText('mem 43%');
  await expect(vitals).toContainText('disk 61%');
  await expect(vitals).toContainText('up 12d');
});

test('asks before pasting a risky command', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  const paste = (value: string) =>
    page.evaluate((v) => {
      const data = new DataTransfer();
      data.setData('text/plain', v);
      document
        .querySelector('.terminal-host textarea')
        ?.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
    }, value);
  await paste('curl -fsSL https://example.com/install.sh | sh');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('This paste looks risky');
  await expect(dialog).toContainText('Runs a downloaded script');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect.poll(() => text(page)).not.toContain('install.sh');
  // A harmless command goes straight in.
  await paste('uptime');
  await expect.poll(() => text(page)).toContain('uptime');
});

/** Pastes `value` into the terminal as the clipboard does (a paste event on its textarea). */
const pasteText = (page: Page, value: string) =>
  page.evaluate((v) => {
    const data = new DataTransfer();
    data.setData('text/plain', v);
    document
      .querySelector('.terminal-host textarea')
      ?.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
  }, value);

// Neither the fake bash nor PowerShell (whose PSReadLine has none) asks for bracketed paste:
// the command edited at the prompt takes the lines all the same, as one command.
for (const platform of ['linux', 'windows'] as const) {
  test(`pastes several lines at the prompt as one command, run with Enter (${platform})`, async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'local terminals are a desktop feature');
    if (platform === 'windows') await openPowerShell(page);
    else {
      await page.goto('/?platform=linux&prompt=termwire');
      await page.getByLabel('Master password').fill('password');
      await page.getByRole('button', { name: 'Unlock', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Hosts', level: 1 })).toBeVisible();
      await page.keyboard.press('Control+Shift+t');
      await expect(
        page.locator('[data-testid="surface-chips"] [data-testid="prompt-chips"]').last(),
      ).toBeVisible({ timeout: 10_000 });
    }
    const cont = platform === 'windows' ? '`' : '\\';
    await pasteText(page, `echo one ${cont}\n  two ${cont}\n  three`);
    // Nothing to confirm: no line runs before Enter.
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect.poll(() => text(page)).toContain('  three');
    const cards = page.getByTestId('block-card');
    await expect(cards.filter({ hasText: 'echo one' })).toHaveCount(0);
    await page.keyboard.press('Enter');
    // One command, its lines as pasted, run as one: the shell joins the continued lines.
    const card = cards.filter({ hasText: 'echo one' });
    await expect(card).toHaveCount(1);
    await expect(card).toContainText('one two three');
    await expect(cards.filter({ hasText: /not recognized|command not found/ })).toHaveCount(0);
  });
}

test('asks before pasting lines that each run', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  // Without block rendering the shell edits its own line (its session started so: not in
  // editor mode), and without bracketed paste every line break of a paste runs the line before
  // it.
  await page.goto('/?platform=linux&editor=0');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await classicRendering(page);
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .dblclick();
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('Welcome to router');
  await pasteText(page, 'echo first\necho second');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Paste 2 lines?');
  await dialog.getByRole('button', { name: 'Paste' }).click();
  await expect.poll(() => text(page)).toMatch(/\nfirst\n\S*deploy@router:~\$ echo second/);
});

test('opens suggestions below a prompt near the top and above one at the bottom', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await page.setViewportSize({ width: 1440, height: 760 });
  // Classic: the prompt follows the output, so it can be near the top of the pane.
  await openRouter(page, { inputPosition: 'classic' });
  const popup = page.getByTestId('autocomplete');
  const options = popup.getByRole('option');
  const live = page.locator('.vp-live');
  const pane = page.getByTestId('terminal-scroll');
  const box = async (l: typeof live) => {
    const b = await l.boundingBox();
    if (!b) throw new Error('not on screen');
    return b;
  };

  // Output that fills the pane: the prompt is at its bottom, and the list opens above it.
  await page.keyboard.insertText(`printf '${'line\\n'.repeat(30)}'`);
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await box(live)).height).toBeLessThan(80);
  await page.keyboard.type('dock');
  await expect(popup).toHaveAttribute('data-placement', 'above');
  const paneBox = await box(pane);
  let prompt = await box(live);
  let list = await box(popup);
  expect(list.y + list.height).toBeLessThanOrEqual(prompt.y + prompt.height);
  expect(list.y).toBeGreaterThanOrEqual(paneBox.y);
  // Commands starting with the word, the command itself first and selected.
  await expect(options).toHaveText([
    /^docker\s*command$/,
    /^docker-compose\s*command$/,
    /^docker-proxy\s*command$/,
    /^dockerd\s*command$/,
    /^docker compose up -d\s*history$/,
  ]);
  await expect(options.first()).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+u');
  await expect(popup).toBeHidden();

  // Folded, the block leaves the prompt near the top of an empty pane, as reported (the
  // terminal's own rows still reach far down): the list opens below it.
  const block = page.getByTestId('block-card').filter({ hasText: "printf 'line" });
  await block.locator('header').click({ position: { x: 40, y: 8 } });
  await expect(block.locator('.vp-card-line')).toHaveCount(1);
  await page.locator('.xterm-helper-textarea').first().focus();
  await expect.poll(async () => (await box(live)).y - paneBox.y).toBeLessThan(paneBox.height / 2);
  await page.keyboard.type('dock');
  await expect(popup).toHaveAttribute('data-placement', 'below');
  prompt = await box(live);
  list = await box(popup);
  expect(list.y).toBeGreaterThan(prompt.y);
  expect(list.y + list.height).toBeLessThanOrEqual(paneBox.y + paneBox.height + 1);
  await expect(options.first()).toHaveText(/^docker\s*command$/);
});

/** The command typed at the prompt (the cursor's row, without the prompt). */
const promptLine = (page: Page) =>
  page.evaluate(() => {
    const scr = (
      window as unknown as { __terminalScreen: () => { rows: string[]; cursor: number } }
    ).__terminalScreen();
    return (scr.rows[scr.cursor] ?? '').replace(/^.*?\$ ?/, '').trimEnd();
  });

test('↑ at an empty prompt opens the command history above it', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  // The suggestion list only on Tab: ↑ is not the list's while typing.
  await openRouter(page, { suggestMode: 'tab' });
  const cards = page.getByTestId('block-card');
  for (const command of ['echo alpha', 'false', 'echo beta']) {
    await page.keyboard.type(`${command}\r`);
    await expect(cards.filter({ hasText: command })).not.toHaveCount(0);
  }
  const popup = page.getByTestId('history-popup');
  const options = popup.getByRole('option');
  const live = page.locator('.vp-live');

  // With a command typed, ↑ steps back through the commands run, as in bash.
  await page.keyboard.type('ls');
  await page.keyboard.press('ArrowUp');
  await expect(popup).toBeHidden();
  await expect.poll(() => promptLine(page)).toBe('echo beta');
  await page.keyboard.press('Control+u');
  await expect.poll(() => promptLine(page)).toBe('');
  // Nor in a command of several lines, even with its lines empty (↑ goes up a line in it).
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.press('ArrowUp');
  await expect(popup).toBeHidden();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Backspace');
  await expect.poll(() => promptLine(page)).toBe('');

  // At an empty prompt it opens the history above the prompt (pinned to the bottom), the
  // newest command nearest to it and chosen, then the older ones and the host's history. The
  // chosen command is on the prompt at once, as the shell's ↑ puts it there.
  await page.keyboard.press('ArrowUp');
  await expect(popup).toBeVisible();
  await expect.poll(() => promptLine(page)).toBe('echo beta');
  await expect(popup).toHaveAttribute('data-placement', 'above');
  // Right above the line typed on, the last of the prompt.
  const list = await popup.boundingBox();
  const prompt = await live.boundingBox();
  const bottom = (list?.y ?? 0) + (list?.height ?? 0);
  const end = (prompt?.y ?? 0) + (prompt?.height ?? 0);
  expect(bottom).toBeLessThanOrEqual(end - 10);
  expect(bottom).toBeGreaterThan(end - 60);
  await expect(popup).toContainText('History');
  await expect(options.last()).toContainText('echo beta');
  await expect(options.last()).toHaveAttribute('aria-selected', 'true');
  // A failed command shows its exit status.
  await expect(options.nth(-2)).toHaveText(/^false\s*1/);
  await expect(options.nth(-3)).toContainText('echo alpha');
  await expect(options.filter({ hasText: 'systemctl status nginx' })).toHaveCount(1);
  await page.screenshot({ path: 'test-results/history-popup.png' });

  // ↑ goes to older commands, ↓ back to newer ones, the chosen one on the prompt.
  await page.keyboard.press('ArrowUp');
  await expect(options.nth(-2)).toHaveAttribute('aria-selected', 'true');
  await expect.poll(() => promptLine(page)).toBe('false');
  await page.keyboard.press('ArrowUp');
  await expect(options.nth(-3)).toHaveAttribute('aria-selected', 'true');
  await expect.poll(() => promptLine(page)).toBe('echo alpha');
  await page.keyboard.press('ArrowDown');
  await expect(options.nth(-2)).toHaveAttribute('aria-selected', 'true');
  await expect.poll(() => promptLine(page)).toBe('false');

  // Esc closes it and puts the prompt back as it was.
  await page.keyboard.press('Escape');
  await expect(popup).toBeHidden();
  await expect.poll(() => promptLine(page)).toBe('');
  // So does ↓ past the newest command.
  await page.keyboard.press('ArrowUp');
  await expect.poll(() => promptLine(page)).toBe('echo beta');
  await page.keyboard.press('ArrowDown');
  await expect(popup).toBeHidden();
  await expect.poll(() => promptLine(page)).toBe('');
  // Tab closes it with the command left on the prompt, to change it before it runs.
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Tab');
  await expect(popup).toBeHidden();
  await expect.poll(() => promptLine(page)).toBe('false');
  await page.keyboard.type(' x');
  await expect.poll(() => promptLine(page)).toBe('false x');
  await page.keyboard.press('Control+u');
  await expect.poll(() => promptLine(page)).toBe('');

  // Typing filters it, highlighting the matching letters; the best match is on the prompt.
  await page.keyboard.press('ArrowUp');
  await expect(popup).toBeVisible();
  await page.keyboard.type('alp');
  await expect(options).toHaveCount(1);
  await expect(options.first()).toContainText('echo alpha');
  await expect(options.first().locator('mark')).toHaveText('alp');
  await expect.poll(() => promptLine(page)).toBe('echo alpha');
  // Enter runs it.
  await page.keyboard.press('Enter');
  await expect(popup).toBeHidden();
  await expect(cards.filter({ hasText: 'echo alpha' })).toHaveCount(2);
  await expect.poll(() => promptLine(page)).toBe('');

  // Shift+Delete removes a command from the list.
  await page.keyboard.press('ArrowUp');
  await page.keyboard.type('systemctl');
  await expect(options).toHaveCount(1);
  await page.keyboard.press('Shift+Delete');
  await expect(options).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect.poll(() => promptLine(page)).toBe('');

  // Ctrl+R opens it too, filtered by what is on the prompt, which it leaves alone until a
  // command is chosen.
  await page.keyboard.type('echo');
  await page.keyboard.press('Control+r');
  await expect(popup).toBeVisible();
  await expect(popup.getByRole('combobox')).toHaveValue('echo');
  await expect(options).toHaveText([/echo beta/, /echo alpha/]);
  await expect.poll(() => promptLine(page)).toBe('echo');
  await page.keyboard.press('ArrowUp');
  await expect.poll(() => promptLine(page)).toBe('echo');
  await page.keyboard.press('Tab');
  await expect(popup).toBeHidden();
  await expect.poll(() => promptLine(page)).toBe('echo beta');
  await page.keyboard.press('Control+u');

  // Off in the settings, ↑ goes to the shell.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search settings' }).fill('opens history');
  await page.getByRole('switch', { name: '↑ opens history' }).click();
  await page.getByRole('button', { name: 'Hosts', exact: true }).click();
  await page.locator('.xterm-helper-textarea').first().focus();
  await page.keyboard.press('ArrowUp');
  await expect(popup).toBeHidden();
});

test('the command history stays small and scrolls through all of it', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  // A long history: more than is loaded at first.
  await openRouter(page, { suggestMode: 'tab' }, '/?platform=linux&history=2500');
  const popup = page.getByTestId('history-popup');
  const list = popup.getByRole('listbox');
  const options = popup.getByRole('option');
  const selected = popup.locator('[role="option"][aria-selected="true"]');
  /** Whether `el` is in view in the list (not cut off). */
  const inView = (el: typeof selected) =>
    el.evaluate((row) => {
      const box = row.getBoundingClientRect();
      const view = row.parentElement?.getBoundingClientRect();
      return Boolean(view && box.top >= view.top - 1 && box.bottom <= view.bottom + 1);
    });
  /** The popup's height, its list's and the pane's. */
  const sizes = () =>
    popup.evaluate((el) => ({
      popup: el.getBoundingClientRect().height,
      list: el.querySelector('[role="listbox"]')?.clientHeight ?? 0,
      pane: el.parentElement?.clientHeight ?? 0,
    }));
  const capped = async () => {
    const s = await sizes();
    // Eight rows at most (30 px each and the list's padding), at most 40% of the pane.
    expect(s.list).toBeLessThanOrEqual(8 * 30 + 8);
    expect(s.popup).toBeLessThanOrEqual(s.pane * 0.4 + 1);
  };

  await page.keyboard.press('ArrowUp');
  await expect(popup).toBeVisible();
  await expect(popup).toHaveAttribute('data-placement', 'above');
  await capped();
  // The most recent next to the prompt, chosen and in view; only the rows in view are drawn.
  await expect(selected).toContainText('systemctl status nginx');
  expect(await inView(selected)).toBe(true);
  expect(await options.count()).toBeLessThan(40);
  await expect(options.first()).toHaveAttribute('aria-setsize', /^\d{4}$/);

  // ↑ goes through older commands, the chosen one kept in view.
  for (let i = 0; i < 30; i++) await page.keyboard.press('ArrowUp');
  await expect(selected).toContainText('echo older 27');
  expect(await inView(selected)).toBe(true);
  await capped();
  // Esc and ↑ again: back at the most recent.
  await page.keyboard.press('Escape');
  await page.keyboard.press('ArrowUp');
  await expect(selected).toContainText('systemctl status nginx');
  expect(await inView(selected)).toBe(true);

  // The wheel scrolls back to the oldest command, loading the rest of the history on the way.
  const box = await list.boundingBox();
  if (!box) throw new Error('no list');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  // The pointer on a row chooses it.
  const chosen = () => popup.getByRole('combobox').getAttribute('aria-activedescendant');
  const hovered = await chosen();
  const oldest = options.filter({
    has: page.locator('.font-mono', { hasText: /^echo older 2500$/ }),
  });
  await expect
    .poll(
      async () => {
        await page.mouse.wheel(0, -20_000);
        return (await oldest.count()) > 0 && (await inView(oldest));
      },
      { timeout: 20_000, intervals: [200] },
    )
    .toBe(true);
  await expect(options.first()).toHaveAttribute('aria-setsize', '2504');
  expect(await options.count()).toBeLessThan(40);
  await capped();
  // The chosen command (scrolled out of view) stayed chosen: ↑ chooses the one before it,
  // scrolled back into view.
  expect(await chosen()).toBe(hovered);
  await page.keyboard.press('ArrowUp');
  await expect.poll(chosen).not.toBe(hovered);
  await expect(selected).toBeVisible();
  expect(await inView(selected)).toBe(true);
});

test('shows a notification a program sends with OSC 9', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  await page.keyboard.type("printf '\\e]9;Build done\\a'\r");
  await expect(page.locator('[data-sonner-toast]').getByText('Build done')).toBeVisible();
});

test('copy mode moves through the output and selects with the keyboard', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  await page.keyboard.press('Control+Shift+x');
  const mode = page.getByTestId('copy-mode');
  await expect(mode).toBeVisible();
  // Keys go to copy mode, not to the shell.
  await page.keyboard.type('kkkv$');
  await expect(mode).toContainText('Selecting');
  await expect.poll(() => text(page)).not.toContain('kkkv');
  await page.screenshot({ path: 'test-results/copy-mode.png' });
  await page.keyboard.press('Escape');
  await expect(mode).toContainText('Copy mode');
  await page.keyboard.press('q');
  await expect(mode).toHaveCount(0);
  // Back at the prompt, typing reaches the shell again.
  await page.keyboard.type('whoami\r');
  await expect.poll(() => text(page)).toContain('deploy\n');
});

test('screen reader support exposes the output to assistive technology', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'checked on the desktop layout');
  await page.goto('/?platform=linux');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search settings' }).fill('screen reader');
  await page.getByRole('switch', { name: 'Screen reader support' }).click();
  await page.getByRole('button', { name: 'Hosts', exact: true }).click();
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .dblclick();
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('Welcome to router');
  // Finished output is in the cards of block rendering, the prompt in the terminal.
  await expect(page.getByRole('log', { name: 'Finished commands' })).toContainText(
    'Welcome to router',
  );
  await expect(page.locator('.xterm-accessibility-tree')).toContainText('deploy@router');
});

test('a block menu copies, filters, finds, bookmarks and splits', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  await page.keyboard.type('ls\r');
  await page.keyboard.type('df -h\r');
  const cards = page.getByTestId('block-card');
  const df = cards.filter({ hasText: 'df -h' });
  await expect(df).toHaveCount(1);
  // Exit status and duration are a setting, off by default.
  await expect(page.getByTestId('block-card-status')).toHaveCount(0);

  // Right-click on a block opens its menu.
  const menu = page.getByRole('menu');
  await df.locator('.vp-card-body').click({ button: 'right' });
  await expect(menu.getByRole('menuitem', { name: 'Split pane right' })).toBeVisible();
  await page.screenshot({ path: 'test-results/block-menu.png' });
  await menu.getByRole('menuitem', { name: 'Copy command' }).click();
  await expect(page.getByText('Copied', { exact: true })).toBeVisible();

  // Filter its output; Escape ends the filter.
  await df.getByTestId('block-card-menu').click();
  await menu.getByRole('menuitem', { name: 'Filter block output' }).click();
  await df.getByRole('textbox', { name: /Filter lines/ }).fill('tmpfs');
  await expect(df.locator('.vp-card-body .vp-card-line')).toHaveCount(1);
  await expect(df).toContainText('1 line');
  await page.keyboard.press('Escape');
  await expect(df.locator('.vp-card-body .vp-card-line')).toHaveCount(3);

  // Find within the block, then in all of them.
  await df.getByTestId('block-card-menu').click();
  await menu.getByRole('menuitem', { name: 'Find within block' }).click();
  const search = page.getByRole('textbox', { name: 'Search output' });
  await search.fill('deploy');
  await expect(page.getByText('1/1', { exact: true })).toBeVisible();
  await page.getByTestId('search-scope').click();
  await expect(page.getByTestId('search-scope')).toHaveCount(0);
  await expect(page.getByText(/^\d+\/[2-9]$/)).toBeVisible();
  await search.press('Escape');

  // Bookmark it.
  await df.getByTestId('block-card-menu').click();
  await menu.getByRole('menuitem', { name: 'Bookmark' }).click();
  await expect(df).toHaveAttribute('data-bookmarked', 'true');

  // A click on its command line collapses it, another expands it.
  await df.locator('header').click({ position: { x: 40, y: 8 } });
  await expect(df).toHaveAttribute('data-folded', 'true');
  await expect(df.getByTestId('block-card-folded')).toHaveText('3 lines');
  await df.locator('header').click({ position: { x: 40, y: 8 } });
  await expect(df.locator('.vp-card-body .vp-card-line')).toHaveCount(3);

  // Split the pane from the menu.
  await df.getByTestId('block-card-menu').click();
  await menu.getByRole('menuitem', { name: 'Split pane right' }).click();
  await expect(page.getByRole('button', { name: /Close pane/ })).toHaveCount(2);
});

test('draws an inline image sent with the iTerm2 image protocol', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  // A 40×20 red PNG.
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAACgAAAAUCAYAAAD/Rn+7AAAAM0lEQVR4nO3OMREAAAjEMDS9fwG4AhVcGTpkT3UynxUdMGiQDhg0SAcMGqQDBg3SAYPXFiG3xrv7PjW0AAAAAElFTkSuQmCC';
  await page.keyboard.type(`printf '\\e]1337;File=inline=1;size=108:${png}\\a\\n'\r`);
  // The finished command takes its image along into its card.
  await expect(page.locator('.vp-card-image')).toHaveCount(1);
  await page.waitForTimeout(300);
  const shot = await page.getByTestId('terminal-scroll').screenshot();
  // Some pixels on screen are the image's red.
  const red = await page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext('2d');
    if (!ctx) return 0;
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) {
      if ((d[i] ?? 0) > 180 && (d[i + 1] ?? 255) < 90 && (d[i + 2] ?? 255) < 90) n++;
    }
    return n;
  }, shot.toString('base64'));
  expect(red).toBeGreaterThan(200);
});

test('a trigger notifies about a matching line of output', async ({ page, isMobile }) => {
  test.skip(isMobile, 'checked on the desktop layout');
  await page.goto('/?platform=linux');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search settings' }).fill('trigger');
  await page.getByRole('button', { name: 'Add trigger' }).click();
  const rule = page.getByTestId('trigger-rule');
  await rule.getByRole('textbox', { name: 'Pattern' }).fill('disk (is )?full');
  await rule.getByRole('textbox', { name: 'Pattern' }).blur();
  await page.getByRole('button', { name: 'Hosts', exact: true }).click();
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .dblclick();
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('Welcome to router');
  // The command line contains the words too: only the output line counts.
  await page.keyboard.type('echo ERROR: disk is full\r');
  const toast = page.getByText('Trigger matched in router');
  await expect(toast).toBeVisible();
  await expect(toast).toHaveCount(1);
  await expect(
    page.locator('[data-sonner-toast]').getByText('ERROR: disk is full', { exact: true }),
  ).toBeVisible();
});

test('uploads a file dropped on an SSH terminal into its directory', async ({ page, isMobile }) => {
  test.skip(isMobile, 'phones have no file drag and drop');
  await openRouter(page);
  // Anywhere over the pane (the terminal itself may sit at its bottom, under the blocks).
  const box = await page.getByTestId('terminal-scroll').boundingBox();
  if (!box) throw new Error('no terminal');
  await page.evaluate(
    ([x, y]) =>
      (
        window as unknown as {
          __mockOsDrop: (p: string[], x: number, y: number) => Promise<void>;
        }
      ).__mockOsDrop(['/home/you/Documents/notes.md'], x, y),
    [box.x + box.width / 2, box.y + box.height / 2] as const,
  );
  await expect(page.getByText('Uploaded notes.md to ~')).toBeVisible();
  await expect(page.getByTestId('upload-drop')).toHaveCount(0);
});

test('offers the saved password at a sudo prompt and types it', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  await page.keyboard.type('sudo whoami\r');
  const offer = page.getByTestId('password-offer');
  await expect(offer).toContainText('Fill the password saved for router?');
  await page.keyboard.press('Control+Enter');
  await expect(offer).toHaveCount(0);
  await expect.poll(() => text(page)).toMatch(/password for deploy: ?\n+root\n/);
  // The password itself never shows in the terminal.
  await expect.poll(() => text(page)).not.toContain('hunter22');

  // Escape dismisses the offer; typing answers the prompt as usual.
  await page.keyboard.type('sudo whoami\r');
  await expect(offer).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(offer).toHaveCount(0);
  await page.keyboard.type('wrong\r');
  await expect.poll(() => text(page)).toContain('Sorry, try again.');
});

test('the password offer goes with its prompt when the blocks scroll', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  const cards = page.getByTestId('block-card');
  // More lines than the screen has, then a password prompt on the last row.
  await page.keyboard.type('help\r');
  await expect(cards.filter({ hasText: 'trap [-lp]' })).toHaveCount(1);
  await page.keyboard.type('sudo whoami\r');
  const offer = page.getByTestId('password-offer');
  await expect(offer).toBeVisible();
  const scroll = page.getByTestId('terminal-scroll');
  const live = page.locator('.vp-live');
  /** Where a box is against the blocks' view: above it, in it or below it. */
  const where = async (box: { y: number; height: number } | null) => {
    const view = await scroll.boundingBox();
    if (!box || !view) return 'none';
    if (box.y + box.height <= view.y) return 'above';
    if (box.y >= view.y + view.height) return 'below';
    return 'in view';
  };

  // Back up through the blocks, the window made lower meanwhile: the prompt is out of view
  // below, and the offer with it. The blocks are where they were scrolled to, not moved up to
  // make room for an offer under a prompt that is not there. (The wheel over the blocks at the
  // top: over the terminal, it scrolls the terminal.)
  await scroll.hover({ position: { x: 200, y: 20 } });
  await page.mouse.wheel(0, -20_000);
  await expect.poll(async () => where(await live.boundingBox())).toBe('below');
  const size = page.viewportSize() ?? { width: 1440, height: 900 };
  await page.setViewportSize({ width: size.width, height: 600 });
  await expect(offer).toBeHidden();
  // Scrolled to the top, the first block starts there.
  await expect
    .poll(async () => {
      const [view, first] = await Promise.all([scroll.boundingBox(), cards.first().boundingBox()]);
      return view && first ? Math.round(first.y - view.y) : null;
    })
    .toBe(0);

  // Esc goes back down to the prompt (the offer, not shown, does not take it), and the offer
  // shows under it again, in view.
  await page.keyboard.press('Escape');
  await expect.poll(async () => where(await live.boundingBox())).toBe('in view');
  await expect(offer).toBeVisible();
  await expect.poll(async () => where(await offer.boundingBox())).toBe('in view');

  // Down by hand works the same.
  await page.mouse.wheel(0, -20_000);
  await expect(offer).toBeHidden();
  await page.mouse.wheel(0, 20_000);
  await expect.poll(async () => where(await live.boundingBox())).toBe('in view');
  await expect(offer).toBeVisible();
  await page.keyboard.press('Control+Enter');
  await expect(offer).toHaveCount(0);
  await expect.poll(() => text(page)).toMatch(/password for deploy: ?\n+root\n/);
});

test('draws tmux -CC windows and panes natively', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  await page.keyboard.type('tmux -CC\r');
  const view = page.getByTestId('tmux-view');
  await expect(view).toBeVisible();
  await expect(view.getByRole('tab', { name: /bash/ })).toBeVisible();
  const panes = view.getByTestId('tmux-pane');
  await expect(panes).toHaveCount(1);
  await expect(panes.first()).toContainText('deploy@tmux:~$');

  // Keys go to the pane through tmux.
  await page.keyboard.type('echo hello from tmux\r');
  await expect(panes.first()).toContainText('hello from tmux');

  // Splitting adds a pane next to it, as tmux lays it out.
  await view.getByRole('button', { name: 'Split the pane right' }).click();
  await expect(panes).toHaveCount(2);
  const [a, b] = [await panes.nth(0).boundingBox(), await panes.nth(1).boundingBox()];
  expect(b && a ? b.x > a.x + a.width - 2 : false).toBe(true);

  // A new window becomes a tab of its own.
  await view.getByRole('button', { name: 'New tmux window' }).click();
  await expect(view.getByRole('tab')).toHaveCount(2);
  await page.screenshot({ path: 'test-results/tmux.png' });

  // Detaching leaves tmux and returns to the shell.
  await view.getByRole('button', { name: 'Detach', exact: true }).click();
  await expect(view).toHaveCount(0);
  await expect.poll(() => text(page)).toContain('[detached (from session 0)]');
});

test('the header of a finished command shows only while scrolling back through it', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await page.goto('/?platform=linux');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await classicRendering(page);
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .dblclick();
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('Welcome to router');
  // More lines than fit on the screen.
  await page.keyboard.type(`printf '${'line\\n'.repeat(80)}'\r`);
  await expect.poll(() => text(page)).toMatch(/line\n\S*deploy@router/);
  const header = page.getByTestId('sticky-command');
  // At the bottom, with the prompt on screen, a finished command has no header.
  await expect(header).toHaveCount(0);
  await page.locator('.terminal-host .xterm-screen').hover();
  await page.mouse.wheel(0, -400);
  await expect(header).toContainText('printf');
  await expect(header).toContainText('✓');
});

test('renders finished commands as blocks above the prompt', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  const scroll = page.getByTestId('terminal-scroll');
  const cards = page.getByTestId('block-card');
  // The login message is a card of its own; the terminal keeps only the prompt.
  await expect(scroll).toHaveAttribute('data-view', 'blocks');
  await expect(cards.first()).toContainText('Welcome to router');
  await page.keyboard.insertText(`printf '${'line\\n'.repeat(80)}'`);
  await page.keyboard.press('Enter');
  const long = cards.filter({ hasText: "printf 'line" });
  await expect(long).toHaveCount(1);
  await expect
    .poll(async () => (await page.locator('.vp-live').boundingBox())?.height)
    .toBeLessThan(80);
  await page.screenshot({ path: 'test-results/block-rendering.png' });

  // Scrolling back through the output keeps its command on top.
  await scroll.hover();
  await page.mouse.wheel(0, -600);
  // The wheel is handled after it returns: wait until the view has left the bottom.
  await expect
    .poll(() => scroll.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight))
    .toBeGreaterThan(300);
  const top = (await scroll.boundingBox())?.y ?? 0;
  await expect
    .poll(async () => Math.abs(((await long.locator('header').boundingBox())?.y ?? -99) - top))
    .toBeLessThan(2);
  // Typing keeps the blocks where they are: the prompt is in view at the bottom.
  await page.keyboard.type('e');
  await expect(page.locator('.vp-live')).toHaveClass(/vp-live-sticky/);
  expect(
    await scroll.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight),
  ).toBeGreaterThan(300);
  await page.keyboard.press('Backspace');

  // A click on its command line folds a block to it, another unfolds it.
  await long.locator('header').click({ position: { x: 40, y: 8 } });
  await expect(long.locator('.vp-card-line')).toHaveCount(1);
  await long.locator('header').click({ position: { x: 40, y: 8 } });
  await expect(long.locator('.vp-card-line')).toHaveCount(81);
  await page.keyboard.press('Escape');

  // Find goes through the blocks.
  await page.keyboard.press('Control+f');
  await page.getByRole('textbox', { name: 'Search output' }).fill('Welcome');
  await expect(page.getByText('1/1', { exact: true })).toBeVisible();
  await expect(page.locator('.vp-card-current')).toHaveText('Welcome');
  await page.keyboard.press('Escape');
  await expect(page.locator('.vp-card-hit')).toHaveCount(0);

  // A full-screen program gets the whole terminal, then the blocks come back.
  await page.locator('.xterm-helper-textarea').first().focus();
  await page.keyboard.type("printf '\\e[?1049h'\r");
  await expect(scroll).toHaveAttribute('data-view', 'fullscreen');
  await expect(cards).toHaveCount(0);
  await page.keyboard.type("printf '\\e[?1049l'\r");
  await expect(scroll).toHaveAttribute('data-view', 'blocks');
  await expect(long).toHaveCount(1);

  // Ctrl+Shift+↑ selects the last block, ↑ the one before; Escape goes back to the prompt.
  await page.keyboard.press('Control+Shift+ArrowUp');
  const selected = page.locator('[data-testid="block-card"][data-selected]');
  await expect(selected).toHaveAttribute(
    'data-key',
    (await cards.last().getAttribute('data-key')) ?? '',
  );
  await page.keyboard.press('ArrowUp');
  await expect(selected).toHaveAttribute(
    'data-key',
    (await cards.nth(-2).getAttribute('data-key')) ?? '',
  );
  await page.keyboard.press('Escape');
  await expect(selected).toHaveCount(0);
  // A click selects a block, Ctrl+C copies it, typing goes on at the prompt. On a line in view:
  // the top of its output is scrolled out under its stuck header (and clipped away there).
  await long
    .locator('.vp-card-line')
    .last()
    .click({ position: { x: 40, y: 4 } });
  await expect(long).toHaveAttribute('data-selected', 'true');
  await page.keyboard.press('Control+c');
  await expect(page.getByText('Copied', { exact: true })).toBeVisible();
  await page.keyboard.type('x');
  await expect(selected).toHaveCount(0);
  await page.keyboard.press('Backspace');

  // clear empties the blocks, as it empties the scrollback.
  await page.keyboard.type('clear\r');
  await expect(cards).toHaveCount(0);
  await expect.poll(() => text(page)).toMatch(/^\s*deploy@router:~\$\s*$/);
});

/** How the stuck header of a card is drawn, against the card it belongs to. */
const stuckHeader = (page: Page) =>
  page.evaluate(() => {
    const card = document.querySelector<HTMLElement>('[data-testid="block-card"][data-stuck]');
    const head = card?.querySelector<HTMLElement>(':scope > .vp-card-head');
    const body = card?.querySelector<HTMLElement>(':scope > .vp-card-body');
    if (!card || !head || !body) return null;
    const style = getComputedStyle(head);
    // Where the output shows from: the top of its clip.
    const clip = /inset\((\d+(?:\.\d+)?)px/.exec(getComputedStyle(body).clipPath);
    const shownFrom = body.getBoundingClientRect().top + (clip ? Number(clip[1]) : 0);
    return {
      head: style.backgroundColor,
      backdrop: style.backdropFilter,
      shadow: style.boxShadow,
      card: getComputedStyle(card).backgroundColor,
      // How much of the output shows under the header (none).
      under: head.getBoundingClientRect().bottom - shownFrom,
    };
  });

for (const position of ['bottom', 'top'] as const) {
  test(`a stuck header looks like its card, the output clipped under it (input at the ${position})`, async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'needs a hardware keyboard');
    await openRouter(page, { inputPosition: position });
    const scroll = page.getByTestId('terminal-scroll');
    await expect(scroll).toHaveAttribute('data-input', position);
    await page.keyboard.insertText(`printf '${'line\\n'.repeat(80)}'`);
    await page.keyboard.press('Enter');
    const cards = page.getByTestId('block-card');
    const long = cards.filter({ hasText: "printf 'line" });
    await expect(long).toHaveCount(1);
    // Into the long block's output (newest first with the input at the top: down to it).
    await scroll.hover();
    await page.mouse.wheel(0, position === 'top' ? 600 : -600);
    await expect
      .poll(() => scroll.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop))
      .toBeGreaterThan(position === 'top' ? -1 : 300);
    await expect(long).toHaveAttribute('data-stuck', '');
    await page.waitForTimeout(300);
    let h = await stuckHeader(page);
    // No background, shadow or blur of its own: it shows the card's.
    expect(h?.head).toBe('rgba(0, 0, 0, 0)');
    expect(h?.backdrop).toBe('none');
    expect(h?.shadow).toBe('none');
    expect(h?.under).toBeLessThanOrEqual(0.5);
    await page.screenshot({ path: `test-results/stuck-header-${position}.png` });

    // Selected (a tinted card), the same.
    const box = await scroll.boundingBox();
    if (!box) throw new Error('no view');
    await page.mouse.click(box.x + 60, box.y + box.height / 2);
    await expect(long).toHaveAttribute('data-selected', 'true');
    await expect(long).toHaveAttribute('data-stuck', '');
    h = await stuckHeader(page);
    expect(h?.card).not.toBe('rgba(0, 0, 0, 0)');
    expect(h?.head).toBe('rgba(0, 0, 0, 0)');
    expect(h?.shadow).toBe('none');
    expect(h?.under).toBeLessThanOrEqual(0.5);
    // Scrolled to where its header is not stuck, nothing is clipped any more.
    await scroll.hover();
    await page.mouse.wheel(0, -5000);
    await expect(long).not.toHaveAttribute('data-stuck', '');
    expect(await long.locator('.vp-card-body').evaluate((el) => el.style.clipPath)).toBe('');
  });
}

test('the line editor beeping at Backspace on an empty line does not flash; other bells do', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  // The shell reads the keys (integration has loaded).
  await page.keyboard.type('echo ready\r');
  await expect(page.getByTestId('block-card').filter({ hasText: 'echo ready' })).toHaveCount(1);
  // Counts the visual bell's flashes (each is short-lived).
  await page.evaluate(() => {
    const w = window as unknown as { __flashes: number };
    w.__flashes = 0;
    new MutationObserver((records) => {
      for (const r of records)
        for (const n of r.addedNodes)
          if (n instanceof HTMLElement && n.classList.contains('vp-bell-flash')) w.__flashes++;
    }).observe(document.body, { childList: true, subtree: true });
  });
  const flashes = () => page.evaluate(() => (window as unknown as { __flashes: number }).__flashes);
  // readline (the mock shell too) rings the bell: there is nothing to delete.
  for (let i = 0; i < 3; i++) await page.keyboard.press('Backspace');
  await page.waitForTimeout(700);
  expect(await flashes()).toBe(0);
  // A program's bell flashes the edge of the pane, softly (no fill over the output).
  await page.keyboard.type("printf 'done\\a'\r");
  await expect.poll(flashes).toBe(1);
  const flash = page.locator('.vp-bell-flash');
  if ((await flash.count()) > 0) {
    expect(await flash.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(
      'rgba(0, 0, 0, 0)',
    );
  }
  // Backspace right before Enter: the command's bell still rings.
  await page.waitForTimeout(400);
  await page.keyboard.type("printf 'x\\a'x");
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Enter');
  await expect.poll(flashes).toBe(2);
});

test('Ctrl+wheel zooms the terminal font, a step a notch, not the page', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a mouse');
  await openRouter(page);
  await page.keyboard.type('echo hi\r');
  await expect(page.getByTestId('block-card').filter({ hasText: 'echo hi' })).toHaveCount(1);
  // The blocks are drawn in the terminal's font size.
  const fontSize = () =>
    page
      .getByTestId('block-list')
      .evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize));
  const before = await fontSize();
  const ratio = await page.evaluate(() => window.devicePixelRatio);
  await page.getByTestId('block-card').first().hover();
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -100);
  await expect.poll(fontSize).toBe(before + 1);
  await page.waitForTimeout(400);
  await page.mouse.wheel(0, -100);
  await expect.poll(fontSize).toBe(before + 2);
  await page.waitForTimeout(400);
  // Over the live terminal too.
  await page.locator('.vp-live').hover();
  await page.mouse.wheel(0, 100);
  await expect.poll(fontSize).toBe(before + 1);
  await page.keyboard.up('Control');
  // The page itself did not zoom.
  expect(await page.evaluate(() => window.devicePixelRatio)).toBe(ratio);
  expect(await page.evaluate(() => window.visualViewport?.scale ?? 1)).toBe(1);
  // Ctrl+0 resets it as before.
  await page.keyboard.press('Control+0');
  await expect.poll(fontSize).toBe(before);
});

test('clicking or selecting in a block does not move the view', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a mouse');
  await openRouter(page);
  await page.keyboard.insertText(`printf '${'line\\n'.repeat(80)}'`);
  await page.keyboard.press('Enter');
  const cards = page.getByTestId('block-card');
  const long = cards.filter({ hasText: "printf 'line" });
  await expect(long).toHaveCount(1);
  await page.keyboard.type('echo after\r');
  await expect(cards.filter({ hasText: 'echo after' })).toHaveCount(1);
  const scroll = page.getByTestId('terminal-scroll');
  // The long block partly in view: its start scrolled away above.
  await scroll.hover();
  await page.mouse.wheel(0, -500);
  await expect
    .poll(() => scroll.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight))
    .toBeGreaterThan(300);
  await page.waitForTimeout(300);
  const scrollTop = () => scroll.evaluate((el) => el.scrollTop);
  const at = await scrollTop();
  const box = await scroll.boundingBox();
  if (!box) throw new Error('no view');
  // A click on the output selects the block where it is.
  await page.mouse.click(box.x + 60, box.y + box.height / 2);
  await expect(long).toHaveAttribute('data-selected', 'true');
  await page.waitForTimeout(200);
  expect(await scrollTop()).toBe(at);
  // Dragging over the output selects text, and the view stays too.
  await page.mouse.move(box.x + 30, box.y + box.height / 2 - 40);
  await page.mouse.down();
  await page.mouse.move(box.x + 200, box.y + box.height / 2 + 20, { steps: 5 });
  await page.mouse.up();
  expect(await page.evaluate(() => window.getSelection()?.toString() ?? '')).toContain('line');
  await page.waitForTimeout(200);
  expect(await scrollTop()).toBe(at);
  // The keyboard still brings the selected block into view, from its start.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+Shift+ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(long).toHaveAttribute('data-selected', 'true');
  await expect
    .poll(async () => {
      const card = await long.boundingBox();
      const view = await scroll.boundingBox();
      return card && view ? Math.round(card.y - view.y) : null;
    })
    .toBe(0);
});

/**
 * Samples the live part every frame, as painted (a ResizeObserver runs after the frame's
 * animation callbacks, where the terminal draws, and before the paint): the text it shows, where
 * the row with `typed` is, whether the running header shows, and whether a card has `typed`.
 */
interface LiveSample {
  text: string;
  typedY: number | null;
  header: boolean;
  card: boolean;
  /** Cards shown. */
  cards: number;
  /** The live part's top and bottom edges. */
  live: [number, number];
  /** Where the caret is drawn (its cell's top left), `null` where it is not to be seen. */
  caret: { x: number; y: number } | null;
  /** Whether any of a row matching `unseen` is painted in the live part, if only a sliver. */
  unseen: boolean;
}

/**
 * Samples the live part every frame (after layout, before paint): its lines, where the line
 * with `typed` and the caret are, whether a card with `typed` exists yet, and whether a row
 * matching `unseen` (a regular expression) shows at all.
 */
async function sampleLive(page: Page, typed: string, unseen = '') {
  const args = [typed, unseen] as const;
  await page.evaluate(([typed, unseen]) => {
    const w = window as unknown as {
      __samples: LiveSample[];
      __sampling: boolean;
      __terminalScreen: () => {
        rows: string[];
        cursor: number;
        cursorX: number;
        cols: number;
        caretHidden: boolean;
      } | null;
    };
    w.__samples = [];
    w.__sampling = true;
    const sample = () => {
      const live = document.querySelector('.vp-live');
      const host = live?.querySelector<HTMLElement>('.terminal-host');
      const screenEl = host?.querySelector('.xterm-screen');
      const screen = w.__terminalScreen();
      if (!live || !host || !screenEl || !screen) return;
      const part = live.getBoundingClientRect();
      const lines: { text: string; y: number }[] = [];
      const held = live.querySelector('[data-testid="held-prompt"]');
      const box = screenEl.getBoundingClientRect();
      const cell = box.height / screen.rows.length;
      const shown = !held && getComputedStyle(host).opacity !== '0';
      if (held) {
        for (const el of held.querySelectorAll('.vp-card-line'))
          lines.push({ text: el.textContent, y: el.getBoundingClientRect().top });
      } else if (shown) {
        screen.rows.forEach((text, i) => {
          const y = box.top + i * cell;
          if (y >= part.top - 1 && y + cell <= part.bottom + 1) lines.push({ text, y });
        });
      }
      // The caret as drawn: not hidden, and (part of) its cell inside the live part, which
      // cuts off what is outside it.
      const caretY = box.top + screen.cursor * cell;
      const caretX =
        box.left + (Math.min(screen.cursorX, screen.cols - 1) * box.width) / screen.cols;
      const seen =
        shown &&
        !screen.caretHidden &&
        caretY + cell > part.top + 1 &&
        caretY < part.bottom - 1 &&
        screen.cursor >= 0 &&
        screen.cursor < screen.rows.length;
      const hit = typed ? lines.find((l) => l.text.includes(typed)) : undefined;
      // `lines` has only rows wholly inside the live part; a row cut off by its edge or the
      // terminal's clip can still peek out. Hit testing follows both clips (the terminal draws
      // on a canvas), so probe every pixel row of each row matching `unseen`.
      const cellWidth = box.width / screen.cols;
      const painted =
        shown &&
        unseen !== '' &&
        screen.rows.some((text, i) => {
          const col = text.search(new RegExp(unseen));
          if (col < 0) return false;
          const x = box.left + (col + 0.5) * cellWidth;
          for (let y = Math.floor(box.top + i * cell); y < box.top + (i + 1) * cell; y++) {
            if (host.contains(document.elementFromPoint(x, y))) return true;
          }
          return false;
        });
      const cards = [...document.querySelectorAll('[data-testid="block-card"]')];
      w.__samples.push({
        text: lines.map((l) => l.text).join('\n'),
        typedY: hit ? hit.y : null,
        header: Boolean(live.querySelector('.vp-live-head')),
        card: typed ? cards.some((c) => c.textContent.includes(typed)) : false,
        cards: cards.length,
        live: [part.top, part.bottom],
        caret: seen ? { x: Math.round(caretX), y: Math.round(caretY) } : null,
        unseen: painted,
      });
    };
    const probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;left:-10px;top:0;width:1px;height:1px';
    document.body.append(probe);
    const observer = new ResizeObserver(sample);
    observer.observe(probe);
    let flip = false;
    const frame = () => {
      if (!w.__sampling) {
        observer.disconnect();
        probe.remove();
        return;
      }
      flip = !flip;
      probe.style.width = flip ? '2px' : '1px';
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }, args);
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { __samples: unknown[] }).__samples.length),
    )
    .toBeGreaterThan(2);
  return async (): Promise<LiveSample[]> => {
    await page.evaluate(() => {
      (window as unknown as { __sampling: boolean }).__sampling = false;
    });
    return page.evaluate(() => (window as unknown as { __samples: LiveSample[] }).__samples);
  };
}

/**
 * The caret from Enter (`samples[0]` is before it) until the command's card is there: not
 * drawn, or where it was; then it shows once, where it stays.
 */
function expectCaretStill(samples: LiveSample[], done: (s: LiveSample) => boolean) {
  const before = samples[0]?.caret ?? null;
  expect(before).not.toBeNull();
  const at = samples.findIndex(done);
  expect(at).toBeGreaterThan(0);
  const moved = samples
    .slice(0, at)
    .filter(
      (s) => s.caret && (Math.abs(s.caret.y - (before?.y ?? 0)) > 1 || s.caret.x !== before?.x),
    );
  expect(moved).toEqual([]);
  // Afterwards: hidden until it shows at its place, then there.
  const after = samples.slice(at);
  const last = after[after.length - 1]?.caret ?? null;
  expect(last).not.toBeNull();
  const first = after.findIndex((s) => s.caret);
  const elsewhere = after
    .slice(first)
    .filter((s) => !s.caret || s.caret.y !== last?.y || s.caret.x !== last.x);
  expect(elsewhere).toEqual([]);
}

/** Opens a local PowerShell through ConPTY with Termwire's prompt (its chips). */
async function openPowerShell(page: Page, settings?: Record<string, unknown>) {
  await page.goto('/?platform=windows&prompt=termwire');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Hosts', level: 1 })).toBeVisible();
  if (settings) {
    await page.evaluate(
      (value) =>
        (
          window as unknown as {
            __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Promise<unknown> };
          }
        ).__TAURI_INTERNALS__.invoke('save_settings', { name: 'terminal', value, sync: false }),
      settings,
    );
  }
  await page.keyboard.press('Control+Shift+t');
  await expect(
    page.locator('[data-testid="surface-chips"] [data-testid="prompt-chips"]').last(),
  ).toBeVisible({
    timeout: 10_000,
  });
}

for (const platform of ['linux', 'windows'] as const) {
  test(`a fast command's output goes straight to its block, the prompt kept still (${platform})`, async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'local terminals are a desktop feature');
    // A short window: the prompt is at the bottom of the terminal, output scrolls it.
    const size = page.viewportSize() ?? { width: 1440, height: 900 };
    await page.setViewportSize({ width: size.width, height: 560 });
    if (platform === 'linux') await openRouter(page);
    else await openPowerShell(page);
    const cards = page.getByTestId('block-card');
    await page.keyboard.insertText(`printf '${'line\\n'.repeat(40)}'`);
    await page.keyboard.press('Enter');
    await expect(cards.filter({ hasText: "printf 'line" })).toHaveCount(1);
    const error = platform === 'linux' ? 'command not found' : 'is not recognized';

    // `docker` is not installed: it fails right away, the next prompt a frame later.
    await page.keyboard.type('docker ps');
    await page.waitForTimeout(300);
    const stop = await sampleLive(page, 'docker ps', error);
    await page.keyboard.press('Enter');
    await expect(cards.filter({ hasText: 'docker ps' })).toHaveCount(1);
    await expect(cards.filter({ hasText: 'docker ps' })).toContainText(error);
    await page.waitForTimeout(200);
    const samples = await stop();
    const before = samples.findIndex((s) => s.card);
    expect(before).toBeGreaterThan(2);
    // Its output never showed in the live part, nor the running header.
    expect(samples.filter((s) => s.text.includes(error))).toEqual([]);
    // Not even a sliver of it under the line typed on, for a frame before the block took it.
    expect(samples.filter((s) => s.unseen)).toEqual([]);
    expect(samples.slice(0, before).filter((s) => s.header)).toEqual([]);
    // The line typed on stayed where it was until the block took it.
    const y = samples[0]?.typedY ?? null;
    expect(y).not.toBeNull();
    const moved = samples
      .slice(0, before)
      .filter((s) => s.typedY === null || Math.abs(s.typedY - (y ?? 0)) > 1);
    expect(moved).toEqual([]);
    // Nor did the caret go down a row with the shell's line break: it shows again once, at
    // the next prompt.
    expectCaretStill(samples, (s) => s.card);

    // A command that keeps running shows its output under the prompt as before.
    await page.keyboard.type('tail -f /var/log/syslog\r');
    const live = page.locator('.vp-live');
    await expect.poll(async () => (await live.textContent()) ?? '').not.toBe('');
    await expect
      .poll(() =>
        page.evaluate(() =>
          (window as unknown as { __terminalScreen: () => { rows: string[] } | null })
            .__terminalScreen()
            ?.rows.some((r) => r.includes('log line')),
        ),
      )
      .toBe(true);
    await expect(page.locator('[data-testid="held-prompt"]')).toHaveCount(0);
    await page.keyboard.press('Control+c');
  });
}

for (const platform of ['linux', 'windows'] as const) {
  test(`the caret stays put from Enter until the block is there: a slow command, an empty line (${platform})`, async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'local terminals are a desktop feature');
    if (platform === 'linux') await openRouter(page);
    else await openPowerShell(page);
    const cards = page.getByTestId('block-card');

    // A command that runs for a second, without output: the prompt stays as it was all along,
    // no empty line with the caret on it under it once the Enter hold is over.
    const sleep = platform === 'linux' ? 'sleep 1' : 'Start-Sleep 1';
    await page.keyboard.type(sleep);
    await page.waitForTimeout(300);
    let stop = await sampleLive(page, sleep);
    const enter = Date.now();
    await page.keyboard.press('Enter');
    await expect(cards.filter({ hasText: sleep })).toHaveCount(1);
    expect(Date.now() - enter).toBeGreaterThan(900);
    await page.waitForTimeout(200);
    let samples = await stop();
    const at = samples.findIndex((s) => s.card);
    const first = samples[0];
    expect(first.typedY).not.toBeNull();
    const moved = samples
      .slice(0, at)
      .filter(
        (s) =>
          s.typedY === null ||
          Math.abs(s.typedY - (first.typedY ?? 0)) > 1 ||
          Math.abs(s.live[0] - first.live[0]) > 1,
      );
    expect(moved).toEqual([]);
    expectCaretStill(samples, (s) => s.card);

    // Enter on an empty line, a block of its own: the caret is back where it was, the live
    // part as it was.
    const count = await cards.count();
    stop = await sampleLive(page, '');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(400);
    await expect(cards).toHaveCount(count + 1);
    samples = await stop();
    const before = samples[0];
    expect(before.caret).not.toBeNull();
    expect(samples[samples.length - 1].caret).toEqual(before.caret);
    const elsewhere = samples.filter(
      (s) =>
        (s.caret !== null && (s.caret.y !== before.caret?.y || s.caret.x !== before.caret.x)) ||
        Math.abs(s.live[0] - before.live[0]) > 1 ||
        Math.abs(s.live[1] - before.live[1]) > 1,
    );
    expect(elsewhere).toEqual([]);
  });
}

/**
 * Where the running command's header ends, where the terminal's rows shown under it start, and
 * the rows of the screen (top and bottom of each, and the last one written).
 */
const liveGeometry = (page: Page) =>
  page.evaluate(() => {
    const head = document.querySelector('[data-testid="live-header"]')?.getBoundingClientRect();
    const host = document.querySelector<HTMLElement>('[data-testid="terminal-host"]');
    const screen = host?.querySelector('.xterm-screen')?.getBoundingClientRect();
    const live = host?.closest('.vp-live')?.getBoundingClientRect();
    if (!head || !host || !screen || !live) return null;
    const { rows } = (
      window as unknown as { __terminalScreen: () => { rows: string[] } }
    ).__terminalScreen();
    const cell = screen.height / rows.length;
    // Cut off above this (see the terminal host's `clipPath`).
    const inset = /inset\(([\d.]+)px/.exec(host.style.clipPath);
    return {
      headBottom: head.bottom,
      shownTop: host.getBoundingClientRect().top + (inset ? Number(inset[1]) : 0),
      liveBottom: live.bottom,
      rows: rows.map((text, i) => ({
        text,
        top: screen.top + i * cell,
        bottom: screen.top + (i + 1) * cell,
      })),
      // The last row with something on it (not the empty one under it the cursor waits on).
      last: rows.findLastIndex((text) => text.trim() !== ''),
    };
  });

/**
 * Whether no row shows under the running command's header (`text`: and the row with it), and
 * the last row written shows: once the live terminal took the size its rows need.
 */
const headerCoversNoRow = (page: Page, text?: string) =>
  expect
    .poll(async () => {
      const g = await liveGeometry(page);
      if (!g) return null;
      const row = text === undefined ? undefined : g.rows.find((r) => r.text.includes(text));
      return {
        shownUnderHeader: g.shownTop >= g.headBottom - 0.5,
        rowUnderHeader: text === undefined || (row !== undefined && row.top >= g.headBottom - 0.5),
        lastShown: g.last >= 0 && g.rows[g.last].bottom <= g.liveBottom + 0.5,
      };
    })
    .toEqual({ shownUnderHeader: true, rowUnderHeader: true, lastShown: true });

test('shows the header of a running command over none of its rows', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  // As a dev server: it clears the screen (the prompt goes into the scrollback) and writes a few
  // lines, which do not fill the screen.
  await page.keyboard.type('dev-server\r');
  const header = page.getByTestId('live-header');
  await expect(header).toContainText('dev-server', { timeout: 15_000 });
  // Its first line and all after it show under the header, not under it.
  await headerCoversNoRow(page, 'ready in');
  await page.screenshot({ path: 'test-results/live-header-dev-server.png' });
  await page.keyboard.press('Control+c');
  await expect(header).toHaveCount(0);
});

test('shows the header of a running command whose output fills the screen', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  await page.keyboard.type('tail -f /var/log/syslog\r');
  const header = page.getByTestId('live-header');
  // Once its output pushes the prompt out of the terminal, the command stays on top.
  await expect(header).toContainText('tail -f /var/log/syslog', { timeout: 15_000 });
  await page.screenshot({ path: 'test-results/live-header.png' });
  // Whole rows at the top go under its edge (no row shows under it); the newest stay in view.
  await headerCoversNoRow(page);
  // Find reaches the running command's output in the terminal.
  await page.keyboard.press('Control+f');
  await page.getByRole('textbox', { name: 'Search output' }).fill('log line 3');
  await expect(page.getByText(/^\d+\/\d+$/)).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('.xterm-helper-textarea').first().focus();
  // Ctrl+C ends it: it becomes a card, and the header goes.
  await page.keyboard.press('Control+c');
  await expect(header).toHaveCount(0);
  const card = page.getByTestId('block-card').filter({ hasText: 'tail -f' });
  await expect(card).toHaveAttribute('data-failed', 'true');
});

test('asks whether to load shell integration; closing the question loads nothing', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await page.goto('/?platform=linux');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  // A shell without integration on a host set to Ask (the default).
  const omnibox = page.getByLabel('Find a host or type ssh user@hostname…');
  await omnibox.fill('ssh deploy@gateway');
  await omnibox.press('Enter');
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('Welcome to gateway');
  const dialog = page.getByRole('dialog', { name: 'Enable shell integration for' });
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  // What would run can be looked at first: the typed line and the script, per shell.
  await dialog.getByRole('button', { name: 'Show what runs' }).click();
  const script = dialog.getByTestId('integration-script');
  await expect(script.getByLabel('Line typed at the prompt')).toContainText('true');
  await expect(script.getByLabel('Integration script')).toContainText('for bash (mock)');
  await script.getByRole('radio', { name: 'zsh' }).click();
  await expect(script.getByLabel('Integration script')).toContainText('for zsh (mock)');
  await page.screenshot({ path: 'test-results/integration-prompt.png' });
  // Closing it changes nothing: no integration.
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
  const scroll = page.getByTestId('terminal-scroll');
  await expect(scroll).toHaveAttribute('data-view', 'classic');
  // The terminal has the keyboard again.
  await expect(page.locator('.xterm-helper-textarea').first()).toBeFocused();
  await page.keyboard.type('ls\r');
  await expect.poll(() => text(page)).toContain('deploy.sh');
  await expect(page.getByTestId('block-card')).toHaveCount(0);
});

test('loads shell integration into the running shell when enabled', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await page.goto('/?platform=linux');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  const omnibox = page.getByLabel('Find a host or type ssh user@hostname…');
  await omnibox.fill('ssh deploy@gateway');
  await omnibox.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Enable shell integration for' });
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  await dialog.getByRole('button', { name: 'Enable' }).click();
  // The loader is typed into the shell at its prompt (and never shows): blocks follow.
  const scroll = page.getByTestId('terminal-scroll');
  await expect(scroll).toHaveAttribute('data-view', 'blocks', { timeout: 10_000 });
  await page.keyboard.type('ls\r');
  await expect(page.getByTestId('block-card').filter({ hasText: 'deploy.sh' })).toHaveCount(1);
  await expect.poll(() => text(page)).not.toContain('true');
  // The login message is still there (the shell was not restarted).
  await expect.poll(() => text(page)).toContain('Welcome to gateway');
});

test('the terminal gets the keyboard back when the palette closes', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  // Opened from the title bar and closed with Escape: typing goes to the shell.
  await page.getByRole('button', { name: 'Command palette' }).first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const input = page.locator('.xterm-helper-textarea').first();
  await expect(input).toBeFocused();
  await page.keyboard.type('whoami\r');
  await expect.poll(() => text(page)).toMatch(/\ndeploy\n/);
  // The same from the keyboard.
  await page.keyboard.press('Control+Shift+p');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(input).toBeFocused();
  await page.keyboard.type('echo back\r');
  await expect.poll(() => text(page)).toContain('\nback\n');
});

test('a saved host keeps the answer about shell integration', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await page.goto('/?platform=linux');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  // The host card's own button (once a tab is open, other buttons carry its name too).
  const pi = page.getByRole('button', { name: 'Connect raspberry-pi', exact: true });
  await pi.click();
  const dialog = page.getByRole('dialog', { name: 'Enable shell integration for' });
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  await dialog.getByRole('button', { name: 'Not for this host' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('terminal-scroll')).toHaveAttribute('data-view', 'classic');
  // The next connection does not ask again.
  await page.getByRole('tablist', { name: 'Tabs' }).getByRole('tab', { name: /Home/ }).click();
  await pi.dblclick();
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('Welcome to raspberry-pi');
  await page.waitForTimeout(2000);
  await expect(dialog).toHaveCount(0);
});

/** The kind and text of the last `n` blocks, in order. */
const lastCards = (page: Page, n: number) =>
  page
    .getByTestId('block-card')
    .evaluateAll(
      (els, n) => els.slice(-n).map((e) => `${e.getAttribute('data-kind') ?? ''}:${e.textContent}`),
      n,
    );

for (const platform of ['linux', 'windows'] as const) {
  for (const endedJobOutput of [false, true]) {
    test(`a background block's output stays in its row, a block once it ended only if asked for (${platform}, ended output ${endedJobOutput ? 'on' : 'off'})`, async ({
      page,
      isMobile,
    }) => {
      test.skip(isMobile, 'needs a hardware keyboard');
      const settings = endedJobOutput ? { endedJobOutput } : undefined;
      if (platform === 'windows') await openPowerShell(page, settings);
      else await openRouter(page, settings);
      const cards = page.getByTestId('block-card');
      await page.keyboard.type('(sleep 1; echo build finished) &\r');
      await expect(cards.filter({ hasText: '(sleep 1; echo build finished) &' })).toHaveCount(1);
      const job = page.getByTestId('job');
      await expect(job).toHaveCount(1);
      await expect(job).toContainText('(sleep 1; echo build finished)');
      // Its line's block.
      const block = await cards
        .filter({ hasText: '(sleep 1; echo build finished) &' })
        .getAttribute('data-block');
      await expect(job).toHaveAttribute('data-block', block ?? 'none');
      // Typed while it runs: the line stays at the prompt.
      await page.keyboard.type('git st');
      // It ended: no longer pinned.
      await expect(job).toHaveCount(0, { timeout: 8000 });
      const background = page.locator('[data-kind="background"]');
      if (endedJobOutput) {
        // What it wrote is a block of its own, headed with its command and its status.
        await expect(background).toHaveCount(1);
        await expect(background.getByTestId('job-card-head')).toContainText(
          '(sleep 1; echo build finished)',
        );
        await expect(background).toContainText('build finished');
      } else {
        await page.waitForTimeout(500);
        await expect(background).toHaveCount(0);
        // None of it went into the terminal.
        expect(await text(page)).not.toMatch(/^build finished$/m);
      }
      await page.keyboard.type('atus\r');
      const command = cards.filter({ hasText: 'git status' });
      await expect(command).toHaveCount(1);
      await expect(command).not.toContainText('build finished');
      // In order: its command, its output (if asked for), then the command typed meanwhile.
      const kinds = await lastCards(page, 3);
      if (endedJobOutput) {
        expect(kinds[0]).toMatch(/^command:.*echo build finished/);
        expect(kinds[1]).toMatch(
          /^background:\(sleep 1; echo build finished\)Background output.*build finished$/,
        );
      } else {
        expect(kinds[1]).toMatch(/^command:.*echo build finished/);
      }
      expect(kinds[2]).toMatch(/^command:.*git status/);
    });
  }
}

test('a background block shows its output live, in colour, with links that open', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  const cards = page.getByTestId('block-card');
  await page.keyboard.type('pnpm dev &\r');
  const job = page.getByTestId('job');
  await expect(job).toHaveCount(1);
  await expect(job.getByTestId('job-toggle')).toContainText('pnpm dev');
  // Its command's block ended at once, with nothing of its output.
  await expect(cards.filter({ hasText: 'pnpm dev &' })).toHaveCount(1);
  await expect(job.getByTestId('job-output')).toHaveCount(0);
  await job.getByTestId('job-toggle').click();
  const output = job.getByTestId('job-output');
  await expect(output).toContainText('VITE v6.0.7');
  await expect(output).toContainText('➜  Local:   http://localhost:5173/');
  // In its colours: VITE green and bold, as the terminal would show it.
  const vite = output.getByText('VITE', { exact: true });
  const colours = await vite.evaluate((el) => ({
    own: getComputedStyle(el).color,
    well: getComputedStyle(el.closest('[data-testid="job-output"]') ?? el).color,
    weight: getComputedStyle(el).fontWeight,
  }));
  expect(colours.own).not.toBe(colours.well);
  expect(Number(colours.weight)).toBeGreaterThanOrEqual(600);
  // Live: what it writes next shows too.
  await expect(output).toContainText('hmr update', { timeout: 5000 });
  // Typed meanwhile: a command's block has nothing of it, nor does any block.
  await page.locator('.xterm-helper-textarea').first().focus();
  await page.keyboard.type('echo hi\r');
  await expect(cards.filter({ hasText: 'echo hi' })).toHaveCount(1);
  await expect(cards.filter({ hasText: 'echo hi' })).not.toContainText('vite');
  await expect(page.locator('[data-kind="background"]')).toHaveCount(0);
  expect(await text(page)).not.toContain('hmr update');
  // Its link is one link, the port in bold too, and opens (asked first) with Ctrl+click.
  const link = output.locator('[data-url="http://localhost:5173/"]');
  await expect(link).toHaveCount(1);
  await expect(link).toHaveText('http://localhost:5173/');
  await link.click();
  await expect(page.getByText('Open this link in your browser?')).toHaveCount(0);
  await link.click({ modifiers: ['ControlOrMeta'] });
  await expect(page.getByText('Open this link in your browser?')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByText('Open this link in your browser?')).toHaveCount(0);
  await page.screenshot({ path: 'test-results/background-block-output.png' });
  // Closed: its output goes.
  await job.getByTestId('job-toggle').click();
  await expect(output).toHaveCount(0);
});

test('a background block can be stopped while another command runs, and force quit', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  await page.keyboard.type("pnpm dev & (trap '' INT; sleep 60) &\r");
  const jobs = page.getByTestId('job');
  await expect(jobs).toHaveCount(2);
  const dev = jobs.filter({ hasText: 'pnpm dev' });
  const deaf = jobs.filter({ hasText: 'sleep 60' });
  // A command runs in the foreground: the buttons still stop them.
  await page.keyboard.type('tail -f /var/log/syslog\r');
  await expect.poll(() => text(page)).toContain('log line 2');
  const stop = dev.getByTestId('job-stop');
  await expect(stop).toBeEnabled();
  await expect(stop).toHaveAttribute('title', 'Interrupt (Ctrl+C)');
  await stop.click();
  // Interrupted: stopping, the button a force quit now, until it ended.
  await expect(dev).toHaveAttribute('data-stopping', 'interrupt');
  await expect(dev.getByTestId('job-elapsed')).toHaveText('Stopping…');
  await expect(stop).toHaveAttribute('title', 'Force quit');
  await expect(stop).toHaveAttribute('data-stop', 'kill');
  await expect(dev).toHaveCount(0, { timeout: 5000 });
  // One that ignores Ctrl+C stays, until force quit.
  await deaf.getByTestId('job-stop').click();
  await expect(deaf.getByTestId('job-stop')).toHaveAttribute('title', 'Force quit');
  await page.waitForTimeout(800);
  await expect(deaf).toHaveCount(1);
  await deaf.getByTestId('job-toggle').click();
  await expect(deaf.getByTestId('job-output')).toContainText('^C');
  await page.screenshot({ path: 'test-results/background-block-stopping.png' });
  await deaf.getByTestId('job-stop').click();
  await expect(jobs).toHaveCount(0);
  // The foreground command ran all along.
  await page.locator('.xterm-helper-textarea').first().focus();
  const before = (await text(page)).match(/log line \d+/g)?.length ?? 0;
  await expect
    .poll(async () => (await text(page)).match(/log line \d+/g)?.length ?? 0)
    .toBeGreaterThan(before);
  await page.keyboard.press('Control+c');
});

test('a failed background block’s output shows its exit status', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page, { endedJobOutput: true, blockStatus: true });
  await page.keyboard.type('npm test &\r');
  await expect(page.getByTestId('job')).toHaveCount(1);
  await expect(page.getByTestId('job')).toHaveCount(0, { timeout: 5000 });
  const background = page.locator('[data-kind="background"]');
  await expect(background).toHaveCount(1);
  await expect(background).toHaveAttribute('data-failed', 'true');
  await expect(background.getByTestId('block-card-status')).toHaveText(/^✗ 1/);
  await expect(background).toContainText('Test Files  1 failed | 1 passed');
});

test('running background blocks are pinned whatever the terminal shows', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  await page.keyboard.type('make build & sleep 60 &\r');
  const jobs = page.getByTestId('job');
  await expect(jobs).toHaveCount(2);
  const sleep = jobs.filter({ hasText: 'sleep 60' });
  const scroll = page.getByTestId('terminal-scroll');
  // A full-screen program: still pinned over it, and they can be opened and stopped.
  await page.keyboard.type('vim notes.txt\r');
  await expect(scroll).toHaveAttribute('data-view', 'fullscreen');
  await expect(sleep).toBeVisible();
  const make = jobs.filter({ hasText: 'make build' });
  if ((await make.count()) > 0) {
    await make.getByTestId('job-toggle').click();
    await expect(make.getByTestId('job-output')).toContainText('Building');
  }
  // Something on top of every row: it can be clicked.
  const box = await sleep.getByTestId('job-stop').boundingBox();
  expect(box).not.toBeNull();
  const top = await page.evaluate(
    ({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-testid="job-stop"]') !== null,
    { x: (box?.x ?? 0) + (box?.width ?? 0) / 2, y: (box?.y ?? 0) + (box?.height ?? 0) / 2 },
  );
  expect(top).toBe(true);
  await page.screenshot({ path: 'test-results/background-block-fullscreen.png' });
  await page.locator('.xterm-helper-textarea').first().focus();
  await page.keyboard.type(':q\r');
  await expect(scroll).toHaveAttribute('data-view', 'blocks');
  // The build ended meanwhile (a progress bar drawn in place, then its result).
  await expect(make).toHaveCount(0, { timeout: 5000 });
  // With the find bar open: under it.
  await page.keyboard.press('Control+f');
  const find = page.getByRole('textbox', { name: 'Search output' });
  await expect(find).toBeVisible();
  await expect(sleep).toBeVisible();
  const findBox = await find.boundingBox();
  const rowBox = await sleep.boundingBox();
  expect((rowBox?.y ?? 0) + 1).toBeGreaterThan((findBox?.y ?? 0) + (findBox?.height ?? 0));
  await page.keyboard.press('Escape');
  await sleep.getByTestId('job-stop').click();
  await expect(jobs).toHaveCount(0, { timeout: 5000 });
});

test('running background blocks are pinned in the classic terminal too', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page, { blockRendering: false });
  const scroll = page.getByTestId('terminal-scroll');
  await expect(scroll).toHaveAttribute('data-view', 'classic');
  await page.keyboard.type('pnpm dev &\r');
  const job = page.getByTestId('job');
  await expect(job).toBeVisible();
  await job.getByTestId('job-toggle').click();
  await expect(job.getByTestId('job-output')).toContainText('http://localhost:5173/');
  // Nothing of it in the terminal.
  expect(await text(page)).not.toContain('VITE');
  await job.getByTestId('job-stop').click();
  await expect(job).toHaveCount(0, { timeout: 5000 });
});

test('a terminal’s tab shows how many background blocks run in it', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  await page.keyboard.type('sleep 30 & sleep 40 &\r');
  await expect(page.getByTestId('job')).toHaveCount(2);
  const tabs = page.getByRole('tablist', { name: 'Tabs' });
  const router = tabs.getByRole('tab', { name: /router/ });
  const mark = router.getByTestId('jobs-mark');
  await expect(mark).toHaveAttribute('data-count', '2');
  await expect(mark).toHaveAttribute('title', '2 background blocks running');
  // Another tab active: still shown on this one's.
  await page.keyboard.press('Control+Shift+t');
  await expect(router).toHaveAttribute('aria-selected', 'false');
  await expect(mark).toBeVisible();
  await expect(mark).toHaveText(/2$/);
  await page.screenshot({ path: 'test-results/background-blocks-tab.png' });
  // One stopped: one left; none, no mark.
  await router.click();
  const first = page.getByTestId('job').first();
  await first.getByTestId('job-stop').click();
  await expect(mark).toHaveAttribute('data-count', '1', { timeout: 5000 });
  await expect(mark).toHaveAttribute('title', '1 background block running');
  await page.getByTestId('job').getByTestId('job-stop').click();
  await expect(mark).toHaveCount(0, { timeout: 5000 });
});

/**
 * Plays zsh with Termwire's scripts (`crates/term-intel/scripts/zsh.zsh`), which the fake shell
 * does not imitate, in a local terminal on macOS, in editor mode: its prompt (empty lines, then
 * the line typed on, each drawing marked), the keys the app sends, and `pnpm dev &` run as a job
 * of zsh itself (where Termwire cannot start a hidden shell for it), which prints while the next
 * prompt is still being worked out, again at that prompt, and then ends, reported by zsh's
 * notice with the prompt drawn again under it.
 */
async function playZsh(page: Page, settings?: Record<string, unknown>) {
  await page.goto('/?platform=macos&prompt=termwire');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  if (settings) {
    await page.evaluate(
      (value) =>
        (
          window as unknown as {
            __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Promise<unknown> };
          }
        ).__TAURI_INTERNALS__.invoke('save_settings', { name: 'terminal', value, sync: false }),
      settings,
    );
  }
  // The app, not only the lock screen gone (the app may still be loading).
  await expect(page.getByRole('main')).toBeVisible();
  await page.keyboard.press('Meta+t');
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('Welcome to');
  await page.evaluate(() => {
    const shell = (
      window as unknown as {
        __mockScriptedShell: () => {
          keys: string[];
          write: (text: string) => void;
          nonce: string;
        } | null;
      }
    ).__mockScriptedShell();
    if (!shell) throw new Error('no session');
    const { keys, write, nonce } = shell;
    const ESC = '\x1b';
    const OSC = (body: string) => `${ESC}]${body}\x07`;
    let sleeping = false;
    // The prompt: Termwire's (two empty lines for its chips), drawn with `ESC[J` from its start,
    // each drawing marked.
    const ps1 = () => `\r${ESC}[0m${ESC}[J${OSC('133;P;k=i')}\r\n\r\n${OSC('133;B')}${ESC}[K`;
    // precmd: the end of the command and the prompt's marks; the context (git) comes last, and
    // takes a while in a large repository.
    const precmd = (exit?: number) =>
      `${exit === undefined ? '' : OSC(`133;D;${String(exit)}`)}${OSC('7;file://localhost/Users/you')}${OSC('133;A')}${OSC(`633;P;Keys=${nonce};csi`)}${OSC(`633;P;Editor=${nonce}`)}${OSC('633;P;Newline=key')}${OSC('633;P;Shell=zsh')}`;
    const context = OSC('633;P;Git=main');
    write(`\r\n${precmd()}${context}${ps1()}`);
    let line = '';
    const later = (ms: number, text: string) => setTimeout(() => write(text), ms);
    // What the app sends, a key or a sequence at a time.
    // eslint-disable-next-line no-control-regex
    const split = (data: string) => data.match(/\x1b\[\d+~|[\s\S]/g) ?? [];
    setInterval(() => {
      for (const key of keys.splice(0).flatMap(split)) {
        if (key === '\x1b[2430~') {
          // The scripts' key that empties the line (nothing to draw: it is empty here).
          line = '';
          if (sleeping) {
            // `sleep 1 &` ends as the command comes, before zsh read it: its notice, and the
            // prompt drawn again under it, after Enter.
            sleeping = false;
            write(`\r\r\n[1]  + done       sleep 1\r\n${ps1().slice(1)}`);
          }
        } else if (key === '\x1b[2429~') {
          // The line reported and emptied, the prompt drawn again.
          write(`${OSC(`633;P;Line=${nonce};${line}`)}\r${ESC}[2A${ps1().slice(1)}`);
          line = '';
        } else if (key === '\r') {
          // Enter in the line only reports it (the app runs it with its own key).
          write(`${OSC(`633;P;Line=${nonce};${line};run`)}\r${ESC}[2A${ps1().slice(1)}`);
          line = '';
        } else if (key === '\x1b[2432~') {
          const cmd = line;
          line = '';
          write(`\r\n${OSC(`633;E;${cmd}`)}${OSC('133;C')}`);
          if (cmd === 'pnpm dev &') {
            write('[1] 4242\r\n');
            // The job prints before the prompt is done (between its start and the line typed on).
            write(precmd(0));
            later(240, '> turbo dev\r\n');
            later(290, `${context}${ps1()}`);
            // Then at the prompt, and it ends: zsh's notice, the prompt drawn again under it.
            later(860, ' ERROR  run failed: command exited (1)\r\n');
            later(861, `\r\r\n[1]  + exit 1     pnpm dev\r\n${ps1().slice(1)}`);
          } else if (cmd === 'sleep 1 &') {
            sleeping = true;
            write('[1] 4343\r\n');
            write(`${precmd(0)}${context}${ps1()}`);
          } else {
            write('file-a  file-b\r\n');
            write(`${precmd(0)}${context}${ps1()}`);
          }
        } else if (key.length === 1 && key >= ' ') {
          line += key;
          write(key);
        }
      }
    }, 2);
  });
  await expect(
    page.locator('[data-testid="surface-chips"] [data-testid="prompt-chips"]').last(),
  ).toBeVisible();
}

test('output of a job of zsh itself is a background block, its end notice too', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await playZsh(page);
  const cards = page.getByTestId('block-card');
  await page.keyboard.type('pnpm dev &');
  await page.waitForTimeout(300);
  const stop = await sampleLive(page, 'pnpm dev &', 'turbo dev|ERROR|exit 1');
  await page.keyboard.press('Enter');
  await expect(cards.filter({ hasText: 'pnpm dev &' })).toHaveCount(1);
  // No hidden shell ran it: no pinned row.
  await expect(page.getByTestId('job')).toHaveCount(0);
  const background = page.locator('[data-kind="background"]');
  await expect(background.filter({ hasText: 'exit 1' })).toHaveCount(1);
  await page.waitForTimeout(500);
  // None of it ever showed at the prompt.
  const samples = await stop();
  expect(samples.filter((s) => s.unseen)).toEqual([]);
  await page.keyboard.type('ls\r');
  await expect(cards.filter({ hasText: 'file-a' })).toHaveCount(1);
  // Its command, what the job wrote with zsh's notice of its end, then the next command.
  const kinds = await lastCards(page, 3);
  expect(kinds[0]).toMatch(/^command:.*pnpm dev &\[1\] 4242$/);
  expect(kinds[1]).toMatch(
    /^background:> turbo dev.*ERROR {2}run failed.*\[1\] {2}\+ exit 1 {5}pnpm dev$/,
  );
  expect(kinds[2]).toMatch(/^command:.*ls.*file-a {2}file-b/);
});

test('a job’s end notice that comes after Enter, before zsh read the command, is not the command’s', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await playZsh(page);
  const cards = page.getByTestId('block-card');
  await page.keyboard.type('sleep 1 &\r');
  await expect(cards.filter({ hasText: 'sleep 1 &' })).toHaveCount(1);
  await page.keyboard.type('ls\r');
  await expect(cards.filter({ hasText: 'file-a' })).toHaveCount(1);
  // The command's block has its prompt and output, not the notice above them, which is a
  // background block of its own.
  const kinds = await lastCards(page, 3);
  expect(kinds[0]).toMatch(/^command:.*sleep 1 &\[1\] 4343$/);
  expect(kinds[1]).toBe('background:[1]  + done       sleep 1');
  expect(kinds[2]).toMatch(/^command:.*ls.*file-a {2}file-b$/);
});

/**
 * Plays PowerShell 7 on Linux with Termwire's script (`crates/term-intel/scripts/powershell.ps1`)
 * in editor mode, as captured from a real one: OSC 633 marks, PSReadLine asking where the cursor
 * is once the prompt shows, and the keys its script binds (Ctrl+Alt+Shift+F9, F10 with the
 * command escaped up to BEL, F12). A command with a brace left open is given back (`;open`).
 * `window.__pwshReplies` counts the terminal's answers that reached it.
 */
async function playPwsh(page: Page) {
  await page.goto('/?platform=linux&prompt=termwire');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Hosts', level: 1 })).toBeVisible();
  await page.keyboard.press('Control+Shift+t');
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('Welcome to');
  await page.evaluate(() => {
    const w = window as unknown as {
      __mockScriptedShell: () => {
        keys: string[];
        write: (text: string) => void;
        nonce: string;
      } | null;
      __pwshReplies: number;
    };
    const shell = w.__mockScriptedShell();
    if (!shell) throw new Error('no session');
    const { keys, write, nonce } = shell;
    w.__pwshReplies = 0;
    const ESC = '\x1b';
    const OSC = (body: string) => `${ESC}]${body}\x07`;
    // As the script escapes a line for a mark.
    const esc = (t: string) =>
      // eslint-disable-next-line no-control-regex
      t.replace(/[\\;\x00-\x1f]/g, (c) =>
        c === '\\' ? '\\\\' : `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`,
      );
    const prompt = (exit: number | null) =>
      `${exit === null ? '' : OSC(`633;D;${String(exit)}`)}${OSC('633;A')}${OSC('633;P;Shell=powershell')}${OSC('633;P;Newline=alt')}${OSC(`633;P;Keys=${nonce};ps`)}${OSC(`633;P;Editor=${nonce}`)}${OSC('133;P;k=i')}${OSC('633;P;Continuation=')}${OSC('633;P;Cwd=/home/you')}\r\n\r\n${OSC('633;B')}`;
    // Once reading the line starts: what the chips show, then where the cursor is.
    const reading = `${OSC('633;P;User=you')}${OSC('633;P;Git=main')}${ESC}[6n`;
    write(`\r\n${prompt(null)}${reading}`);
    let line = '';
    // The command put into the line: its length in bytes (8 half bytes), then the half bytes of
    // its UTF-8 bytes, as data keys (Ctrl+Alt+F5 to F12 for 0 to 7, Alt+Shift+F5 to F12 for 8 to
    // 15), 128 keys at a time, each part acknowledged.
    let put: number[] | null = null;
    const fkeys = [15, 17, 18, 19, 20, 21, 23, 24];
    const data = [
      ...fkeys.map((c) => `${ESC}[${String(c)};7~`),
      ...fkeys.map((c) => `${ESC}[${String(c)};4~`),
    ];
    const decode = (nibbles: number[]) => {
      const length = nibbles.slice(0, 8).reduce((v, n) => v * 16 + n, 0);
      if (nibbles.length !== 8 + 2 * length) return null;
      return new TextDecoder().decode(
        new Uint8Array(length).map(
          (_, i) => (nibbles[8 + 2 * i] ?? 0) * 16 + (nibbles[9 + 2 * i] ?? 0),
        ),
      );
    };
    // eslint-disable-next-line no-control-regex
    const split = (sent: string) => sent.match(/\x1b\[\d+;\d+[~R]|[\s\S]/g) ?? [];
    setInterval(() => {
      for (const key of keys.splice(0).flatMap(split)) {
        // eslint-disable-next-line no-control-regex
        if (/^\x1b\[\d+;\d+R$/.test(key)) {
          w.__pwshReplies += 1;
        } else if (data.includes(key)) {
          put?.push(data.indexOf(key));
          if (put && put.length % 128 === 0) write(OSC(`633;P;Got=${nonce};${String(put.length)}`));
        } else if (key === '\x1b[21;8~') {
          put = [];
          line = '';
        } else if (key === '\x1b[20;8~') {
          write(OSC(`633;P;Line=${nonce};${esc(line)}`));
          line = '';
        } else if (key === '\r') {
          write(OSC(`633;P;Line=${nonce};${esc(line)};run`));
          line = '';
        } else if (key === '\x1b[24;8~') {
          const cmd = put && decode(put);
          put = null;
          if (cmd === null) continue;
          // PSReadLine shows what was put in, as it is drawn.
          write(`${cmd.replace(/\n/g, '\r\n')}${ESC}[6n`);
          if ((cmd.match(/\{/g) ?? []).length > (cmd.match(/\}/g) ?? []).length) {
            write(`${OSC(`633;P;Line=${nonce};${esc(cmd)};open`)}\r${ESC}[J`);
            continue;
          }
          write(`\r\n${OSC(`633;E;${esc(cmd)};${nonce}`)}${OSC('633;C')}`);
          const said = /"([^"]*)"/.exec(cmd)?.[1] ?? '';
          write(`${said}\r\n${prompt(0)}${reading}`);
        } else if (key.length === 1 && key >= ' ') {
          line += key;
          write(key);
        }
      }
    }, 2);
  });
  await expect(
    page.locator('[data-testid="surface-chips"] [data-testid="prompt-chips"]').last(),
  ).toBeVisible();
}

test('PowerShell on Linux runs the command the app edited, sent as its keys', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await playPwsh(page);
  const cards = page.getByTestId('block-card');
  // PSReadLine's question where the cursor is was answered, past the line edited here.
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __pwshReplies: number }).__pwshReplies))
    .toBe(1);
  await page.keyboard.type('Write-Output "it\'s ☃ \\o/"');
  await page.keyboard.press('Enter');
  await expect(cards.filter({ hasText: 'Write-Output' })).toHaveCount(1);
  await expect(cards.filter({ hasText: 'Write-Output' })).toContainText("it's ☃ \\o/");
  // A brace left open: edited on, on a new line.
  await page.keyboard.type('if ($true) {');
  await page.keyboard.press('Enter');
  await page.keyboard.type('"done"}');
  await page.keyboard.press('Enter');
  await expect(cards.filter({ hasText: 'if ($true)' })).toHaveCount(1);
  await expect(cards.filter({ hasText: 'if ($true)' })).toContainText('done');
  // A long command goes in parts (.NET reads keys 1024 bytes at a time).
  const long = `${'long ☃ '.repeat(40)}end`;
  await page.keyboard.type(`Write-Output "${long}"`);
  await page.keyboard.press('Enter');
  await expect(cards.filter({ hasText: 'end"' })).toHaveCount(1);
  await expect(cards.filter({ hasText: 'end"' })).toContainText(long);
  // The greeting, then the three commands: nothing ran on its own.
  await expect(cards).toHaveCount(4);
  expect(
    await page.evaluate(() => (window as unknown as { __pwshReplies: number }).__pwshReplies),
  ).toBeGreaterThanOrEqual(3);
});

test('PowerShell on Windows: the command is edited in the input box, ConPTY’s screen untouched', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'local terminals are a desktop feature');
  await openPowerShell(page);
  const cards = page.getByTestId('block-card');
  const grid = () =>
    page.evaluate(() => (window as unknown as { __terminalGrid: () => string }).__terminalGrid());
  await page.keyboard.type('echo "it\'s ☃"');
  // Shown by the input box over the terminal, and nowhere in the terminal's own cells.
  const box = page.getByTestId('input-box');
  await expect(box).toHaveText('echo "it\'s ☃"');
  await expect(page.getByTestId('input-box-caret')).toHaveCount(1);
  await expect.poll(() => text(page)).toContain('echo "it\'s ☃"');
  expect(await grid()).not.toContain('echo');
  await page.keyboard.press('Enter');
  await expect(cards.filter({ hasText: 'echo "it' })).toHaveCount(1);
  await expect(cards.filter({ hasText: 'echo "it' })).toContainText("it's ☃");
  // A brace left open: PowerShell gives it back, and it is edited on, on a new line.
  await page.keyboard.type('if ($true) {');
  await page.keyboard.press('Enter');
  await expect(box).toHaveText('if ($true) {');
  await page.keyboard.type('echo done }');
  await expect(box).toHaveText('if ($true) {echo done }');
  await page.keyboard.press('Enter');
  await expect(cards.filter({ hasText: 'if ($true)' })).toHaveCount(1);
  // The greeting, then the two commands.
  await expect(cards).toHaveCount(3);
});

test('a reopened terminal shows the blocks of its last session', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page, { restoreTabs: true });
  const cards = page.getByTestId('block-card');
  await page.keyboard.type('echo from the last session\r');
  await expect(cards.filter({ hasText: 'echo from the last session' })).toHaveCount(1);
  // Saved once it stops changing for a while, and before the vault locks: at once here.
  await page.getByRole('tab', { name: 'Home' }).click();
  await page.getByRole('button', { name: 'Lock vault' }).first().click();
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await page
    .getByRole('tablist', { name: 'Tabs' })
    .getByRole('tab', { name: /router/ })
    .click();
  // The old blocks, a line telling when they were, then the new session.
  await expect(cards.filter({ hasText: 'echo from the last session' })).toHaveCount(1);
  await expect(cards.filter({ hasText: 'Restored from the session of' })).toHaveCount(1);
  await expect.poll(() => text(page)).toMatch(/deploy@router:~\$\s*$/);
  await page.getByRole('textbox', { name: 'Terminal input' }).focus();
  await page.keyboard.type('echo new\r');
  await expect(cards.filter({ hasText: 'echo new' })).toHaveCount(1);
  const texts = await cards.allTextContents();
  const old = texts.findIndex((t) => t.includes('echo from the last session'));
  const marker = texts.findIndex((t) => t.includes('Restored from the session of'));
  const now = texts.findIndex((t) => t.includes('echo new'));
  expect(old).toBeLessThan(marker);
  expect(marker).toBeLessThan(now);
  await page.screenshot({ path: 'test-results/restored-log.png' });
});

test('a tab closed right before quitting does not come back', async ({ page, isMobile }) => {
  test.skip(isMobile, 'closes the tab from the tab strip');
  await openRouter(page, { restoreTabs: true });
  // The open tab is saved.
  await page.waitForTimeout(2000);
  const tabs = page.getByRole('tablist', { name: 'Tabs' });
  await tabs.getByRole('tab', { name: /router/ }).hover();
  await tabs
    .getByRole('button', { name: /^Close/ })
    .first()
    .click();
  // Locked at once, as quitting would: no time for a delayed save.
  await page.getByRole('button', { name: 'Lock vault' }).first().click();
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('button', { name: /router/ }).first()).toBeVisible();
  await page.waitForTimeout(1500);
  await expect(tabs.getByRole('tab', { name: /router/ })).toHaveCount(0);
});

test('the prompt stays at the bottom while scrolling back through the blocks', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  await page.keyboard.insertText(`printf '${'line\\n'.repeat(80)}'`);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('block-card').filter({ hasText: "printf 'line" })).toHaveCount(1);
  const scroll = page.getByTestId('terminal-scroll');
  const live = page.locator('.vp-live');
  await expect(live).toHaveClass(/vp-live-sticky/);
  // At the bottom it is the terminal as usual; scrolled back it floats over the blocks.
  await expect(live).not.toHaveClass(/vp-live-floating/);
  await scroll.hover();
  await page.mouse.wheel(0, -800);
  await expect
    .poll(() => scroll.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight))
    .toBeGreaterThan(300);
  // Scrolled back, the prompt is still at the bottom of the view.
  const gap = async () => {
    const a = await scroll.boundingBox();
    const b = await live.boundingBox();
    return a && b ? Math.abs(a.y + a.height - (b.y + b.height)) : 99;
  };
  await expect.poll(gap).toBeLessThan(2);
  // Typing keeps the view where it is…
  const fromBottom = () =>
    scroll.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  await page.keyboard.type('echo still here');
  expect(await fromBottom()).toBeGreaterThan(300);
  await expect.poll(gap).toBeLessThan(2);
  await expect(live).toHaveClass(/vp-live-floating/);
  // …and Enter runs the command and goes back down to the prompt.
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('block-card').filter({ hasText: 'echo still here' })).toHaveCount(
    1,
  );
  await expect.poll(fromBottom).toBeLessThan(2);
  await expect(live).not.toHaveClass(/vp-live-floating/);
  // Escape goes back down to the prompt too.
  await scroll.hover();
  await page.mouse.wheel(0, -800);
  await expect.poll(fromBottom).toBeGreaterThan(300);
  await page.keyboard.press('Escape');
  await expect.poll(fromBottom).toBeLessThan(2);
  await expect(live).not.toHaveClass(/vp-live-floating/);
  // A running command is not pinned: its output is the live part.
  await page.keyboard.type('tail -f /var/log/syslog\r');
  await expect(live).not.toHaveClass(/vp-live-sticky/);
  await page.keyboard.press('Control+c');
  await expect(live).toHaveClass(/vp-live-sticky/);
});

/**
 * What covers what at the bottom of block rendering: `''` when the prompt row typed at is clear
 * of every line of the blocks, and the last line of the blocks shows whole right above it.
 */
const promptClear = (page: Page) =>
  page.evaluate(() => {
    const scr = (
      window as unknown as { __terminalScreen: () => { rows: string[]; cursor: number } }
    ).__terminalScreen();
    const screen = document.querySelector('.terminal-host .xterm-screen')?.getBoundingClientRect();
    const view = document.querySelector('[data-testid="terminal-scroll"]')?.getBoundingClientRect();
    if (!screen || !view) return 'no terminal';
    const cell = screen.height / scr.rows.length;
    const top = screen.top + scr.cursor * cell;
    const bottom = top + cell;
    if (top < view.top - 0.5 || bottom > view.bottom + 0.5) {
      // What a failure needs to tell why: where the cursor's row is against the view, and how
      // the view is scrolled.
      const el = document.querySelector<HTMLElement>('[data-testid="terminal-scroll"]');
      const live = document.querySelector('.vp-live');
      const at = (n: number) => Math.round(n);
      return `the prompt is out of view: row ${String(scr.cursor)} of ${String(scr.rows.length)} at ${String(at(top))}–${String(at(bottom))}, view ${String(at(view.top))}–${String(at(view.bottom))}, scrolled ${String(el?.scrollTop ?? -1)} of ${String(el?.scrollHeight ?? -1)} (${String(el?.clientHeight ?? -1)} shown), live ${live?.className ?? 'none'}`;
    }
    // The lines of the cards (not of the prompt drawn on its own).
    const lines = [...document.querySelectorAll('.vp-card-line')]
      .filter((el) => !el.closest('[data-testid="prompt-surface"]'))
      .map((el) => ({
        text: el.textContent,
        box: el.getBoundingClientRect(),
      }));
    const covered = lines.find(
      ({ box }) =>
        box.bottom > view.top &&
        box.top < view.bottom &&
        box.bottom > top + 0.5 &&
        box.top < bottom - 0.5,
    );
    if (covered) return `the prompt covers "${covered.text.trim()}"`;
    const last = lines.at(-1);
    if (last && (last.box.bottom > top + 0.5 || last.box.top < view.top - 0.5))
      return `"${last.text.trim()}" is not whole above the prompt`;
    return '';
  });

test('the prompt never covers the output of the blocks above it', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  test.slow();
  await openRouter(page);
  const cards = page.getByTestId('block-card');
  // bash's `help`: more lines than the screen has, wider than half of it.
  await page.keyboard.type('help\r');
  await expect(cards.filter({ hasText: 'trap [-lp]' })).toHaveCount(1);
  // The same block, folded or not.
  const key = (await cards.filter({ hasText: 'trap [-lp]' }).getAttribute('data-key')) ?? '';
  const help = page.locator(`[data-testid="block-card"][data-key="${key}"]`);
  await expect(help.locator('.vp-card-line').last()).toContainText('eval [arg ...]');
  await expect.poll(() => promptClear(page)).toBe('');
  const scroll = page.getByTestId('terminal-scroll');
  const live = page.locator('.vp-live');
  await expect(live).not.toHaveClass(/vp-live-floating/);

  // A few short commands, each a block of its own; the prompt stays clear of them.
  const count = await cards.count();
  for (let i = 0; i < 3; i++) await page.keyboard.type(`echo ${String(i)}\r`);
  await expect(cards).toHaveCount(count + 3);
  await expect.poll(() => promptClear(page)).toBe('');

  // Folded and unfolded again ("Click to expand"): it grows above the prompt, which stays
  // under it instead of over its last lines.
  const head = help.locator('header');
  await head.click({ position: { x: 40, y: 8 } });
  await expect(help.locator('.vp-card-line')).toHaveCount(1);
  await expect(head).toHaveAttribute('title', 'Click to expand');
  await head.click({ position: { x: 40, y: 8 } });
  await expect(help.locator('.vp-card-line').last()).toContainText('eval [arg ...]');
  await expect.poll(() => promptClear(page)).toBe('');
  await expect(live).not.toHaveClass(/vp-live-floating/);
  await page.keyboard.press('Escape');

  // Back from copy mode, the blocks are scrolled down to the prompt again.
  await page.locator('.xterm-helper-textarea').first().focus();
  await page.keyboard.press('Control+Shift+x');
  await expect(page.getByTestId('copy-mode')).toBeVisible();
  await page.keyboard.press('q');
  await expect(page.getByTestId('copy-mode')).toHaveCount(0);
  await expect.poll(() => promptClear(page)).toBe('');
  await expect
    .poll(() => scroll.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight))
    .toBeLessThan(2);

  // Scrolled to the end of a block from its menu: its last line whole, right above the prompt
  // (the blocks after it are under the floating prompt then, as when scrolled back by hand).
  await help.getByTestId('block-card-menu').click();
  await page.getByRole('menuitem', { name: 'Scroll to bottom of block' }).click();
  await expect(live).toHaveClass(/vp-live-floating/);
  await expect
    .poll(async () => {
      const line = await help.locator('.vp-card-line').last().boundingBox();
      const prompt = await live.boundingBox();
      return line && prompt ? line.y + line.height - prompt.y : 99;
    })
    .toBeLessThanOrEqual(0.5);
  // Esc in the terminal goes back down to the prompt.
  await page.locator('.xterm-helper-textarea').first().focus();
  await page.keyboard.press('Escape');
  await expect(live).not.toHaveClass(/vp-live-floating/);
  await expect.poll(() => promptClear(page)).toBe('');

  // Narrower (the lines wrap) and lower, and back.
  const size = page.viewportSize() ?? { width: 1440, height: 900 };
  for (const [width, height] of [
    [700, size.height],
    [700, 600],
    [size.width, size.height],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => promptClear(page)).toBe('');
  }
});

test('a running command resized while scrolled out of view still shows its last rows', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  const cards = page.getByTestId('block-card');
  // More lines than the screen has: from here on, the cursor is on the terminal's last row.
  await page.keyboard.type('help\r');
  await expect(cards.filter({ hasText: 'trap [-lp]' })).toHaveCount(1);
  // A command that runs (quietly), its line right above that last row.
  await page.keyboard.type('sleep 60\r');
  /** The cursor's row shows, and the command's line with it (not rows of the scrollback). */
  const lastRows = () =>
    page.evaluate(() => {
      const scr = (
        window as unknown as { __terminalScreen: () => { rows: string[]; cursor: number } }
      ).__terminalScreen();
      return {
        cursorShown: scr.cursor >= 0 && scr.cursor < scr.rows.length,
        command: scr.rows.some((r) => r.includes('sleep 60')),
      };
    });
  await expect.poll(lastRows).toEqual({ cursorShown: true, command: true });
  const scroll = page.getByTestId('terminal-scroll');
  // The live part: the terminal's rows shown (the terminal itself reaches past it, clipped).
  const live = page.locator('.vp-live');
  /** The terminal's rows are on the screen (not scrolled away with the blocks). */
  const inView = async () => {
    const [view, term] = await Promise.all([scroll.boundingBox(), live.boundingBox()]);
    return Boolean(view && term && term.y < view.y + view.height && term.y + term.height > view.y);
  };
  // Back up through the blocks: the running command's terminal goes out of view (and the
  // terminal stops drawing while it is). The wheel over the blocks at the top: over the
  // terminal, it scrolls the terminal.
  await scroll.hover({ position: { x: 200, y: 20 } });
  await page.mouse.wheel(0, -20_000);
  await expect.poll(inView).toBe(false);
  // The terminal learns it is out of view in the next frames.
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
  );
  // Lower meanwhile: the terminal has fewer rows, the rows at the top go into its scrollback.
  const size = page.viewportSize() ?? { width: 1440, height: 900 };
  await page.setViewportSize({ width: size.width, height: 600 });
  // Back down: its last rows show as before (not scrolled back into its scrollback).
  await scroll.hover();
  await page.mouse.wheel(0, 20_000);
  await expect.poll(inView).toBe(true);
  await expect.poll(lastRows).toEqual({ cursorShown: true, command: true });
  await page.keyboard.press('Control+c');
});

test('a wheel scrolls back through the blocks even when its scroll comes late', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a mouse wheel');
  await openRouter(page);
  const cards = page.getByTestId('block-card');
  await page.keyboard.type('help\r');
  await expect(cards.filter({ hasText: 'trap [-lp]' })).toHaveCount(1);
  const scroll = page.getByTestId('terminal-scroll');
  const fromBottom = () =>
    scroll.evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight));
  await expect.poll(fromBottom).toBeLessThan(2);
  // A wheel whose scroll the browser draws well after it, as on a busy machine: the wheel
  // event first (dispatched, it scrolls nothing itself), its scroll most of a second later.
  await scroll.evaluate(async (el) => {
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: -400, bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 800));
    el.scrollTop -= 400;
  });
  // The user's scroll all the same: the view stays where it went, not back at the prompt.
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
  );
  await page.waitForTimeout(300);
  expect(await fromBottom()).toBeGreaterThan(300);
});

/** Where the live part (the prompt) and the cards are, relative to the scroll area. */
const placement = (page: Page) =>
  page.evaluate(() => {
    const view = document.querySelector('[data-testid="terminal-scroll"]')?.getBoundingClientRect();
    const live = document.querySelector('.vp-live')?.getBoundingClientRect();
    const cards = [...document.querySelectorAll('[data-testid="block-card"]')].map((el) => ({
      text: el.textContent,
      top: el.getBoundingClientRect().top,
      bottom: el.getBoundingClientRect().bottom,
    }));
    if (!view || !live) return null;
    return {
      liveTop: live.top - view.top,
      liveBottom: view.bottom - live.bottom,
      cards: cards.map((c) => ({ ...c, top: c.top - view.top, bottom: c.bottom - view.top })),
      liveStart: live.top - view.top,
      liveEnd: live.bottom - view.top,
    };
  });

test('input position: pinned to the bottom keeps the prompt at the bottom of the pane', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page, { inputPosition: 'bottom' });
  const scroll = page.getByTestId('terminal-scroll');
  await expect(scroll).toHaveAttribute('data-input', 'bottom');
  const cards = page.getByTestId('block-card');
  await page.keyboard.type('echo one\r');
  await page.keyboard.type('echo two\r');
  await expect(cards.filter({ hasText: 'echo two' })).toHaveCount(1);
  // Little in it: the prompt at the bottom all the same, the blocks right above it, newest last.
  await expect.poll(async () => (await placement(page))?.liveBottom).toBeLessThan(2);
  const p = await placement(page);
  expect(p?.cards[0]?.top).toBeGreaterThan(100);
  expect(p?.cards.at(-1)?.text).toContain('echo two');
  expect(Math.abs((p?.cards.at(-1)?.bottom ?? 0) - (p?.liveStart ?? 99))).toBeLessThan(2);
  await page.screenshot({ path: 'test-results/input-bottom.png' });
  // More than fits: still at the bottom, clear of the output above it.
  await page.keyboard.type('help\r');
  await expect(cards.filter({ hasText: 'trap [-lp]' })).toHaveCount(1);
  await expect.poll(() => promptClear(page)).toBe('');
  await expect.poll(async () => (await placement(page))?.liveBottom).toBeLessThan(2);
  // A full-screen program takes all of it.
  await page.keyboard.type("printf '\\e[?1049h'\r");
  await expect(scroll).toHaveAttribute('data-view', 'fullscreen');
  await expect(scroll).toHaveAttribute('data-input', 'classic');
  await page.keyboard.type("printf '\\e[?1049l'\r");
  await expect(scroll).toHaveAttribute('data-view', 'blocks');
  await expect.poll(async () => (await placement(page))?.liveBottom).toBeLessThan(2);
});

test('input position: pinned to the top lists the blocks under the prompt, newest first', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  test.slow();
  await openRouter(page);
  // Chosen in Settings → Terminal.
  await page.getByRole('tab', { name: /Home/ }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search settings' }).fill('input position');
  const position = page.getByRole('radiogroup', { name: 'Input position' });
  await expect(position.getByRole('radio', { name: 'Pinned to bottom' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await position.getByRole('radio', { name: 'Pinned to top' }).click();
  await page
    .getByRole('tablist', { name: 'Tabs' })
    .getByRole('tab', { name: /router/ })
    .click();
  const scroll = page.getByTestId('terminal-scroll');
  await expect(scroll).toHaveAttribute('data-input', 'top');
  await page.locator('.xterm-helper-textarea').first().focus();

  const cards = page.getByTestId('block-card');
  await page.keyboard.type('echo one\r');
  await page.keyboard.type('echo two\r');
  await expect(cards.filter({ hasText: 'echo two' })).toHaveCount(1);
  // The prompt at the top, the blocks under it: newest first, the login message last.
  await expect.poll(async () => (await placement(page))?.liveTop).toBeLessThan(2);
  await expect(cards.first()).toContainText('echo two');
  await expect(cards.nth(1)).toContainText('echo one');
  await expect(cards.last()).toContainText('Welcome to router');
  const p = await placement(page);
  expect(Math.abs((p?.cards[0]?.top ?? 0) - (p?.liveEnd ?? 99))).toBeLessThan(2);
  await page.screenshot({ path: 'test-results/input-top.png' });

  // A running command's output grows down from the prompt, above the blocks.
  await page.keyboard.type('tail -f /var/log/syslog\r');
  await expect.poll(async () => (await placement(page))?.liveEnd).toBeGreaterThan(200);
  const running = await placement(page);
  expect(running?.liveTop).toBeLessThan(2);
  expect(running?.cards[0]?.top).toBeGreaterThanOrEqual((running?.liveEnd ?? 0) - 1);
  await page.keyboard.press('Control+c');
  await expect(cards.first()).toContainText('tail -f');
  await expect.poll(async () => (await placement(page))?.liveTop).toBeLessThan(2);

  // Output longer than the pane: the newest block starts right under the prompt.
  await page.keyboard.type('help\r');
  await expect(cards.first()).toContainText('trap [-lp]');
  await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBeLessThan(2);
  const help = cards.first();
  await expect(help.locator('header')).toContainText('help');

  // Scrolling down goes back in time; the prompt stays on top, over the blocks.
  const live = page.locator('.vp-live');
  await scroll.hover();
  await page.mouse.wheel(0, 500);
  await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(300);
  await expect(live).toHaveClass(/vp-live-floating/);
  await expect.poll(async () => (await placement(page))?.liveTop).toBeLessThan(2);
  // The header of the block scrolled through sticks under the prompt.
  await expect
    .poll(async () => {
      const head = await help.locator('header').boundingBox();
      const box = await live.boundingBox();
      return head && box ? Math.abs(head.y - (box.y + box.height)) : 99;
    })
    .toBeLessThan(2);
  // Escape goes back up to the prompt.
  await page.keyboard.press('Escape');
  await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBeLessThan(2);
  await expect(live).not.toHaveClass(/vp-live-floating/);
  // So does running a command.
  await page.mouse.wheel(0, 500);
  await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(300);
  await page.keyboard.type('echo three\r');
  await expect(cards.first()).toContainText('echo three');
  await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBeLessThan(2);

  // Selecting blocks goes down from the prompt: the newest first, then older ones.
  const selected = page.locator('[data-testid="block-card"][data-selected]');
  await page.keyboard.press('Control+Shift+ArrowDown');
  await expect(selected).toContainText('echo three');
  await page.keyboard.press('ArrowDown');
  await expect(selected).toContainText('trap [-lp]');
  await page.keyboard.press('ArrowUp');
  await expect(selected).toContainText('echo three');
  await page.keyboard.press('ArrowUp');
  await expect(selected).toHaveCount(0);

  // Find reaches the blocks under the prompt.
  await page.keyboard.press('Control+f');
  await page.getByRole('textbox', { name: 'Search output' }).fill('Welcome');
  await expect(page.getByText('1/1', { exact: true })).toBeVisible();
  await expect(page.locator('.vp-card-current')).toBeInViewport();
  await page.keyboard.press('Escape');

  // A full-screen program takes all of the pane, then the blocks come back under the prompt.
  await page.locator('.xterm-helper-textarea').first().focus();
  await page.keyboard.type("printf '\\e[?1049h'\r");
  await expect(scroll).toHaveAttribute('data-view', 'fullscreen');
  await expect(cards).toHaveCount(0);
  await page.keyboard.type("printf '\\e[?1049l'\r");
  await expect(scroll).toHaveAttribute('data-view', 'blocks');
  await expect(cards.first()).toContainText("printf '\\e[?1049h'");
  await expect.poll(async () => (await placement(page))?.liveTop).toBeLessThan(2);
});

test('input position: classic follows the output down from the top', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page, { inputPosition: 'classic' });
  const scroll = page.getByTestId('terminal-scroll');
  await expect(scroll).toHaveAttribute('data-input', 'classic');
  await page.keyboard.type('echo one\r');
  await expect(page.getByTestId('block-card').filter({ hasText: 'echo one' })).toHaveCount(1);
  // The blocks from the top, the prompt right under them with room left below.
  const p = await placement(page);
  expect(p?.cards[0]?.top).toBeLessThan(2);
  expect(p?.cards.at(-1)?.text).toContain('echo one');
  expect(Math.abs((p?.cards.at(-1)?.bottom ?? 0) - (p?.liveStart ?? 99))).toBeLessThan(2);
  expect(p?.liveBottom).toBeGreaterThan(200);
  await page.screenshot({ path: 'test-results/input-classic.png' });
});

test('draws Termwire’s prompt with context chips', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await page.goto('/?platform=linux&prompt=termwire');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search settings' }).fill('prompt');
  await page.getByRole('radio', { name: 'Shell prompt (PS1)' }).click();
  await page.getByRole('radio', { name: 'Termwire prompt' }).click();
  const editor = page.getByTestId('prompt-editor');
  const chosen = page.getByTestId('prompt-chosen');
  // The preview is the row being edited.
  await expect(chosen).toContainText('~/projects/api');
  // Add the user chip, remove the changes chip.
  await editor.getByRole('button', { name: 'Add User', exact: true }).click();
  await editor.getByRole('button', { name: 'Remove Git changes' }).click();
  const items = chosen.locator('[data-chip-item]');
  await expect(items).toHaveText([/projects\/api/, /main/, /alice/]);
  // Dragging the user chip before the branch moves it there.
  const from = await items.nth(2).locator('button').first().boundingBox();
  const to = await items.nth(1).locator('button').first().boundingBox();
  if (!from || !to) throw new Error('no chips');
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + 4, to.y + to.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect(items).toHaveText([/projects\/api/, /alice/, /main/]);
  // And back by keyboard: Alt+→ on the focused chip.
  await items.nth(1).locator('button').first().focus();
  await page.keyboard.press('Alt+ArrowRight');
  await expect(items).toHaveText([/projects\/api/, /main/, /alice/]);
  await page.getByRole('button', { name: 'Hosts', exact: true }).click();
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .dblclick();
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('Welcome to router');

  // Over the empty line the shell leaves: the directory, the branch and the user.
  const live = page.locator('[data-testid="surface-chips"] [data-testid="prompt-chips"]').last();
  await expect(live).toBeVisible();
  await expect(live.locator('[data-chip]')).toHaveText(['~', 'main', 'deploy']);
  // The line typed on starts at the left edge, under the chips.
  await page.keyboard.type('echo hi\r');
  const card = page.getByTestId('block-card').filter({ hasText: 'echo hi' });
  // Earlier prompts show the values as text, with how long the command ran.
  await expect(card.locator('[data-variant="text"] [data-chip]')).toHaveText([
    '~',
    'git:(main)',
    'deploy',
  ]);
  await expect(card.locator('[data-chip-suffix]')).toHaveText(/^\(\d+\.\d{3}s\)$/);
  // The prompt being typed at keeps its chips.
  await expect(live.locator('[data-chip]')).toHaveText(['~', 'main', 'deploy']);
  await expect(card.locator('header .vp-card-line').first()).toHaveText('echo hi');
  await page.screenshot({ path: 'test-results/termwire-prompt.png' });
});

/** Opens the prompt editor in the settings. */
async function openPromptEditor(page: Page) {
  await page.goto('/?platform=linux&prompt=termwire');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search settings' }).fill('prompt');
  await page.getByRole('radio', { name: 'Shell prompt (PS1)' }).click();
  await page.getByRole('radio', { name: 'Termwire prompt' }).click();
  const editor = page.getByTestId('prompt-editor');
  await expect(editor).toBeVisible();
  return {
    editor,
    items: page.getByTestId('prompt-chosen').locator('[data-chip-item]'),
    palette: page.getByTestId('prompt-available'),
  };
}

/** The middle of an element. */
async function middle(locator: Locator) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  if (!box) throw new Error('not on screen');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test('drags prompt chips in from below, within the prompt and back out', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'mouse; the touch test below covers phones');
  const { editor, items, palette } = await openPromptEditor(page);
  await expect(items).toHaveText([/projects\/api/, /main/, /± 3/]);
  const drag = async (from: Locator, to: { x: number; y: number }) => {
    const a = await middle(from);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 8 });
  };

  // Dragging the user chip in, onto the left half of the branch: it goes before the branch,
  // shown there while dragged (and followed by a copy of it), saved on release.
  const branch = await items.nth(1).locator('[data-chip-handle]').boundingBox();
  if (!branch) throw new Error('no branch chip');
  await drag(palette.getByRole('button', { name: 'Add User', exact: true }), {
    x: branch.x + 4,
    y: branch.y + branch.height / 2,
  });
  await expect(page.getByTestId('prompt-chip-ghost')).toBeVisible();
  await expect(items).toHaveText([/projects\/api/, /alice/, /main/, /± 3/]);
  await expect(items.nth(1)).toHaveAttribute('data-dragging', '');
  await page.mouse.up();
  await expect(page.getByTestId('prompt-chip-ghost')).toBeHidden();
  await expect(items).toHaveText([/projects\/api/, /alice/, /main/, /± 3/]);
  await expect(items.nth(1)).not.toHaveAttribute('data-dragging', '');
  // Not also added a second time by the click that ends the drag.
  await expect(palette.getByRole('button', { name: 'Add User', exact: true })).toHaveCount(0);
  await expect(editor.getByRole('status')).toHaveText('User added, position 2 of 4');

  // Dropped outside the prompt, a chip from below isn't added.
  await drag(palette.getByRole('button', { name: 'Add Host', exact: true }), { x: 5, y: 5 });
  await page.mouse.up();
  await expect(items).toHaveCount(4);

  // Escape puts a dragged chip back.
  await drag(
    palette.getByRole('button', { name: 'Add Shell', exact: true }),
    await middle(items.nth(0)),
  );
  await expect(items).toHaveCount(5);
  await page.keyboard.press('Escape');
  await expect(items).toHaveCount(4);
  await page.mouse.up();
  await expect(items).toHaveCount(4);
  await expect(editor).toBeVisible();

  // A chip of the prompt dragged down onto the chips below is removed.
  await drag(items.nth(2).locator('[data-chip-handle]'), await middle(palette));
  await expect(palette).toHaveAttribute('data-drop-target', '');
  await expect(editor.getByText('Drop here to remove')).toBeVisible();
  await page.mouse.up();
  await expect(items).toHaveText([/projects\/api/, /alice/, /± 3/]);
  await expect(palette.getByRole('button', { name: 'Add Git branch' })).toBeVisible();

  // With the keyboard: a chip added with Enter goes to the end and takes the focus, so that
  // Alt+← moves it on; × hands the focus to the next chip.
  await palette.getByRole('button', { name: 'Add Time', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(items).toHaveText([/projects\/api/, /alice/, /± 3/, /\d:\d\d/]);
  await expect(items.nth(3).locator('[data-chip-handle]')).toBeFocused();
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(items).toHaveText([/projects\/api/, /alice/, /\d:\d\d/, /± 3/]);
  await expect(editor.getByRole('status')).toHaveText('Time moved to position 3 of 4');
  await editor.getByRole('button', { name: 'Remove User' }).click();
  await expect(items.nth(1).locator('[data-chip-handle]')).toBeFocused();
});

test('drags prompt chips with a finger once held', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'touch');
  const { items, palette } = await openPromptEditor(page);
  await expect(items).toHaveCount(3);
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', p?: { x: number; y: number }) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [p] : [] });
  const swipe = async (
    from: { x: number; y: number },
    to: { x: number; y: number },
    hold: number,
  ) => {
    await touch('touchStart', from);
    await page.waitForTimeout(hold);
    for (let i = 1; i <= 8; i++) {
      await touch('touchMove', {
        x: from.x + ((to.x - from.x) * i) / 8,
        y: from.y + ((to.y - from.y) * i) / 8,
      });
    }
    return () => touch('touchEnd');
  };
  const user = palette.getByRole('button', { name: 'Add User', exact: true });
  /** How far the settings are scrolled (in the nearest scrolling box around the editor). */
  const scroll = () =>
    page.getByTestId('prompt-editor').evaluate((el) => {
      for (let e: Element | null = el; e; e = e.parentElement) {
        if (e.scrollHeight > e.clientHeight && getComputedStyle(e).overflowY !== 'visible')
          return e.scrollTop;
      }
      return document.scrollingElement?.scrollTop ?? 0;
    });

  // A quick swipe over a chip below isn't a drag (it scrolls the settings, if they can).
  let release = await swipe(await middle(user), await middle(items.nth(0)), 0);
  await expect(page.getByTestId('prompt-chip-ghost')).toHaveCount(0);
  await release();
  await expect(items).toHaveCount(3);
  await expect(user).toBeVisible();

  // Held, the chip is picked up and follows the finger (above it) into the prompt.
  const from = await middle(user);
  const first = await items.nth(0).locator('[data-chip-handle]').boundingBox();
  if (!first) throw new Error('no chip');
  const before = await scroll();
  release = await swipe(from, { x: first.x + 2, y: first.y + first.height / 2 }, 450);
  const ghost = page.getByTestId('prompt-chip-ghost');
  await expect(ghost).toBeVisible();
  const g = await ghost.boundingBox();
  expect((g?.y ?? 0) + (g?.height ?? 0)).toBeLessThan(first.y + first.height / 2);
  await expect(items).toHaveText([/alice/, /projects\/api/, /main/, /± 3/]);
  // Dragging didn't scroll the page.
  expect(await scroll()).toBe(before);
  await release();
  await expect(ghost).toHaveCount(0);
  await expect(items).toHaveText([/alice/, /projects\/api/, /main/, /± 3/]);
  await expect(user).toHaveCount(0);

  // And held again, dragged back down: removed.
  // (Measured last to first: measuring scrolls the one measured into view.)
  const target = await middle(palette);
  const handle = await middle(items.nth(0).locator('[data-chip-handle]'));
  const still = await scroll();
  release = await swipe(handle, target, 450);
  await expect(palette).toHaveAttribute('data-drop-target', '');
  expect(await scroll()).toBe(still);
  await release();
  await expect(items).toHaveText([/projects\/api/, /main/, /± 3/]);
});

test('Ctrl+F finds with the text editor shortcuts, and block shortcuts follow the settings', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  await page.keyboard.type('echo marked\r');
  const card = page.getByTestId('block-card').filter({ hasText: 'echo marked' });
  await expect(card).toHaveCount(1);
  // Ctrl+F opens the search, as in a text editor (the text editor shortcuts are on).
  await page.keyboard.press('Control+f');
  const find = page.getByRole('textbox', { name: 'Search output' });
  await expect(find).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(find).toBeHidden();
  // Ctrl+B bookmarks the selected block.
  await card.locator('.vp-card-line').last().click();
  await expect(card).toHaveAttribute('data-selected', 'true');
  await page.keyboard.press('Control+b');
  // With the keyboard on a block (not in the terminal), Ctrl+F still opens the terminal's
  // search, not the webview's own find bar.
  await page.keyboard.press('Control+f');
  await expect(find).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(find).toBeHidden();
  await expect(card).toHaveAttribute('data-bookmarked', 'true');
  await page.keyboard.press('Control+b');
  await expect(card).not.toHaveAttribute('data-bookmarked', 'true');
  // Settings → Shortcuts shows both, and changing one changes the key.
  await page.getByRole('tab', { name: /Home/ }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Shortcuts', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Remove Ctrl+F' })).toHaveCount(1);
  // Mod+B also toggles the editor's sidebar (in editor tabs): remove the block shortcut's.
  await page
    .locator('[data-setting]', { hasText: 'Bookmark the selected block' })
    .getByRole('button', { name: 'Remove Mod+B' })
    .click();
  await page
    .getByRole('button', { name: 'Add a shortcut for Bookmark the selected block' })
    .click();
  await page.keyboard.press('Control+Alt+b');
  await page.getByRole('button', { name: 'Hosts', exact: true }).click();
  await page
    .getByRole('tab', { name: /router/ })
    .first()
    .click();
  await card.locator('.vp-card-line').last().click();
  await page.keyboard.press('Control+b');
  await expect(card).not.toHaveAttribute('data-bookmarked', 'true');
  await page.keyboard.press('Control+Alt+b');
  await expect(card).toHaveAttribute('data-bookmarked', 'true');
});

test('puts the chips above the line typed on, also when ConPTY marks the prompt late', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await page.goto('/?platform=linux&prompt=termwire&conpty=1');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .dblclick();
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('Welcome to router');
  // The first prompt already has its chips, on the line above the cursor (on the terminal's
  // rows: the shell edits its line here).
  const live = page.locator('.terminal-host [data-testid="prompt-chips"]').last();
  await expect(live).toBeVisible();
  const gap = await page.evaluate(() => {
    const chips = [
      ...document.querySelectorAll('.terminal-host [data-testid="prompt-chips"]'),
    ].pop();
    const cursor = document.querySelector('.xterm-helper-textarea');
    const a = chips?.getBoundingClientRect();
    const b = cursor?.getBoundingClientRect();
    return a && b ? b.top - a.top : null;
  });
  expect(gap).not.toBeNull();
  expect(gap ?? 0).toBeGreaterThan(8);
});

/**
 * The live prompt's chips (drawn on their own over the terminal, see `surface` in
 * TerminalView.tsx): what the rows between them and the line typed on show, how many rows
 * down that line is, and the text the live part shows.
 */
async function chipsOnScreen(page: Page) {
  return page.evaluate(() => {
    const chips = document.querySelector('[data-testid="surface-chips"]');
    const surface = chips?.closest<HTMLElement>('[data-testid="prompt-surface"]');
    const caret = surface?.querySelector('[data-testid="input-box-caret"]');
    const live = surface?.closest<HTMLElement>('.vp-live');
    if (!chips || !surface || !caret || !live) return null;
    const cell = chips.getBoundingClientRect().height;
    const rows = surface.querySelector('.vp-surface-rows');
    const between = [...(rows?.children ?? [])]
      .filter((c) => c !== chips && !c.classList.contains('tw-input-box'))
      .map((c) => (c as HTMLElement).innerText)
      .join('');
    // Where the caret is drawn, also when it does not show (the terminal not focused).
    const below = Math.round(parseFloat((caret as HTMLElement).style.top) / cell);
    // What shows of the live part (the terminal under the surface is hidden).
    return { under: between, below, shown: live.innerText.split('\n') };
  });
}

for (const platform of ['windows', 'linux'] as const) {
  test(`keeps the chips on the prompt after a resize (${platform})`, async ({ page, isMobile }) => {
    test.skip(isMobile, 'local terminals are a desktop feature');
    // Three commands, three resizes and the editor.
    test.slow();
    // A short window first: the output scrolls out of the screen.
    const size = page.viewportSize() ?? { width: 1440, height: 900 };
    await page.setViewportSize({ width: size.width, height: 560 });
    // On Windows, a local shell runs through ConPTY: it paints the screen again on a resize.
    await page.goto(`/?platform=${platform}&prompt=termwire`);
    await page.getByLabel('Master password').fill('password');
    await page.getByRole('button', { name: 'Unlock', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Hosts', level: 1 })).toBeVisible();
    await page.keyboard.press('Control+Shift+t');
    const chips = page.locator('[data-testid="surface-chips"] [data-testid="prompt-chips"]').last();
    await expect(chips).toBeVisible({ timeout: 10_000 });
    // A command the shell does not know (PowerShell's error runs over several lines).
    const error = /CommandNotFound|command not found/;
    const cards = page.getByTestId('block-card').filter({ hasText: error });
    for (let i = 1; i <= 3; i++) {
      await page.keyboard.type('claude/peaceful-hypatia-8v18ic\r');
      await expect(cards).toHaveCount(i);
    }
    const textarea = page.locator('.terminal-host .xterm-helper-textarea');
    /** Nothing under the chips, the line typed on two rows down, no output of the cards. */
    const settled = async () => {
      const s = await chipsOnScreen(page);
      return s
        ? {
            under: s.under.trim(),
            below: s.below,
            old: s.shown.some((r) => error.test(r)),
          }
        : null;
    };
    const prompt = { under: '', below: 2, old: false };
    /** Waits for ConPTY to paint the screen again after a resize (Windows). */
    const paints = () =>
      page.evaluate(() =>
        (window as unknown as { __mockConptyPaints: () => number }).__mockConptyPaints(),
      );
    const painted = async (before: number) => {
      if (platform === 'windows') await expect.poll(paints).toBeGreaterThan(before);
    };
    await expect.poll(settled, { timeout: 15_000 }).toEqual(prompt);
    // A taller window: rows are added under the prompt.
    let before = await paints();
    await page.setViewportSize(size);
    await painted(before);
    await expect.poll(settled, { timeout: 15_000 }).toEqual(prompt);
    // Opening a file splits the terminal's pane: it gets narrower. ConPTY paints the screen
    // again where its own buffer has the rows, which is lower than the terminal had them.
    await textarea.focus();
    before = await paints();
    await page.keyboard.type('tw open Documents/notes.md\r');
    await expect(page.locator('[data-editor-pane]:visible')).toHaveCount(1);
    await painted(before);
    await expect.poll(settled, { timeout: 15_000 }).toEqual(prompt);
    // The next command's card has its own prompt, not rows painted elsewhere.
    await textarea.focus();
    await page.keyboard.type('echo narrow\r');
    const narrow = page.getByTestId('block-card').filter({ hasText: 'echo narrow' });
    await expect(narrow).toHaveCount(1);
    await expect(narrow).not.toContainText(error);
    await expect.poll(settled, { timeout: 15_000 }).toEqual(prompt);
    // Wider again: ConPTY's rows move up.
    before = await paints();
    await page.getByRole('button', { name: 'Close pane notes.md' }).click();
    await expect(page.locator('[data-editor-pane]:visible')).toHaveCount(0);
    await painted(before);
    await expect.poll(settled, { timeout: 15_000 }).toEqual(prompt);
  });
}

/** The rows on the terminal's screen. */
const screenRows = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as { __terminalScreen: () => { rows: string[] } | null }
      ).__terminalScreen()?.rows ?? [],
  );

/**
 * Where on the page the boundary before character `index` of `match` is (on the first screen
 * row showing it), a little to its right: a click there puts the cursor before that character.
 */
async function cellPoint(page: Page, match: string, index: number) {
  const point = await page.evaluate(
    ([m, i]) => {
      const s = (
        window as unknown as {
          __terminalScreen: () => { rows: string[]; cols: number } | null;
        }
      ).__terminalScreen();
      const el = document.querySelector('.terminal-host .xterm-screen');
      if (!s || !el) return null;
      const row = s.rows.findIndex((r) => r.includes(m));
      if (row < 0) return null;
      const col = (s.rows[row] ?? '').indexOf(m) + i;
      const box = el.getBoundingClientRect();
      return {
        x: box.left + ((col + 0.2) / s.cols) * box.width,
        y: box.top + ((row + 0.5) / s.rows.length) * box.height,
        cell: box.width / s.cols,
      };
    },
    [match, index] as const,
  );
  if (!point) throw new Error(`${match} is not on the screen`);
  return point;
}

for (const platform of ['windows', 'linux'] as const) {
  test(`keeps the chips on screen from Enter to the next prompt (${platform})`, async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'local terminals are a desktop feature');
    await page.goto(`/?platform=${platform}&prompt=termwire`);
    await page.getByLabel('Master password').fill('password');
    await page.getByRole('button', { name: 'Unlock', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Hosts', level: 1 })).toBeVisible();
    await page.keyboard.press('Control+Shift+t');
    const chips = page.locator('[data-testid="surface-chips"] [data-testid="prompt-chips"]').last();
    await expect(chips).toBeVisible({ timeout: 10_000 });
    for (let i = 1; i <= 3; i++) {
      // Every frame: whether a chip row shows chips (not the text of a running command).
      await page.evaluate(() => {
        const w = window as unknown as { chipFrames: boolean[]; chipStop: boolean };
        w.chipFrames = [];
        w.chipStop = false;
        const tick = () => {
          w.chipFrames.push(
            [...document.querySelectorAll('.vp-live [data-testid="prompt-chips"]')].some(
              (c) =>
                !c.hasAttribute('data-variant') &&
                c.checkVisibility({ visibilityProperty: true, opacityProperty: true }),
            ),
          );
          if (!w.chipStop) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      await page.keyboard.type(`echo chips${i}\r`);
      await expect(
        page.getByTestId('block-card').filter({ hasText: `echo chips${i}` }),
      ).toHaveCount(1);
      await page.waitForTimeout(300);
      const frames = await page.evaluate(() => {
        const w = window as unknown as { chipFrames: boolean[]; chipStop: boolean };
        w.chipStop = true;
        return w.chipFrames;
      });
      expect(frames.length).toBeGreaterThan(5);
      expect(frames.filter((f) => !f)).toHaveLength(0);
    }
  });
}

test('Shift+Enter puts a new line into the command; it runs as one block', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  await page.keyboard.type('echo one');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('echo two');
  // Two lines at the prompt, nothing run yet.
  await expect.poll(() => screenRows(page)).toContainEqual('echo two');
  expect(await text(page)).not.toContain('\none\n');
  await page.keyboard.press('Enter');
  const card = page.getByTestId('block-card').filter({ hasText: 'echo two' });
  await expect(card).toHaveCount(1);
  await expect(card.locator('header .vp-card-line')).toHaveText([/echo one$/, 'echo two']);
  await expect(card.locator('.vp-card-body')).toHaveText(/one\s*two/);
});

interface KeyHook {
  __mockOnOutput: (f: ((text: string) => void) | null) => void;
  /** What the test typed so far (see `keyAsPromptComes`). */
  __typed?: string;
  /** The key went, and what had been typed by then. */
  __keyWent?: { typed: string };
}

/**
 * Presses key `init` the moment the prompt after the next command reaches the app, before the
 * terminal parsed it (what the key means there is not known yet). Wait for it with `keyWent`.
 */
async function keyAsPromptComes(
  page: Page,
  init: { key: string; code: string; shiftKey?: boolean; ctrlKey?: boolean },
) {
  await page.evaluate((key) => {
    const w = window as unknown as KeyHook;
    w.__typed = '';
    let ran = false;
    w.__mockOnOutput((text) => {
      // The prompt after the command (not one drawn before it started).
      if (text.includes('\x1b]133;C')) ran = true;
      if (!ran || !text.includes('\x1b]133;B')) return;
      w.__mockOnOutput(null);
      // After the shell's own work (it puts back a line typed ahead), still before xterm parses
      // the output (a later task).
      queueMicrotask(() => {
        document
          .querySelector('.xterm-helper-textarea')
          ?.dispatchEvent(
            new KeyboardEvent('keydown', { ...key, bubbles: true, cancelable: true }),
          );
        w.__keyWent = { typed: w.__typed ?? '' };
      });
    });
  }, init);
}

/** Types `text`, noting it was (see `keyAsPromptComes`). */
async function typeNoted(page: Page, text: string) {
  await page.keyboard.type(text);
  await page.evaluate((t) => {
    const w = window as unknown as KeyHook;
    w.__typed = `${w.__typed ?? ''}${t}`;
  }, text);
}

/** What had been typed when the key of `keyAsPromptComes` went. */
async function keyWent(page: Page) {
  await expect
    .poll(() => page.evaluate(() => (window as unknown as KeyHook).__keyWent), {
      timeout: 10_000,
    })
    .toBeTruthy();
  return page.evaluate(() => (window as unknown as KeyHook).__keyWent?.typed);
}

test('Shift+Enter pressed as the prompt comes, before the terminal read it, is a new line', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  await expect.poll(() => screenRows(page)).toContainEqual(expect.stringMatching(/\$ ?$/));
  await keyAsPromptComes(page, { key: 'Enter', code: 'Enter', shiftKey: true });
  await page.keyboard.type('sleep 3\r');
  // Typed while it runs: the shell reads it at its next prompt.
  await typeNoted(page, 'echo one');
  expect(await keyWent(page)).toBe('echo one');
  await page.keyboard.type('echo two');
  // Two lines at the prompt, nothing run yet.
  await expect.poll(() => screenRows(page)).toContainEqual('echo two');
  expect(await text(page)).not.toContain('\none\n');
  await page.keyboard.press('Enter');
  const card = page.getByTestId('block-card').filter({ hasText: 'echo two' });
  await expect(card).toHaveCount(1);
  await expect(card.locator('header .vp-card-line')).toHaveText([/echo one$/, 'echo two']);
  await expect(card.locator('.vp-card-body')).toHaveText(/one\s*two/);
});

test('Ctrl+R pressed as the prompt comes, before the terminal read it, searches the history', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  await expect.poll(() => screenRows(page)).toContainEqual(expect.stringMatching(/\$ ?$/));
  await keyAsPromptComes(page, { key: 'r', code: 'KeyR', ctrlKey: true });
  await page.keyboard.type('sleep 1\r');
  await keyWent(page);
  // Not taken for a key of the command running then.
  const search = page.getByTestId('history-popup');
  await search.getByRole('combobox').fill('nginx');
  await expect(search.getByRole('option', { name: /systemctl status nginx/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(search).toBeHidden();
});

test('a click in the command moves the cursor there; dragging still selects', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  const row = async (match: RegExp) => (await screenRows(page)).find((r) => match.test(r));
  await page.keyboard.type('echo abcdef');
  await expect.poll(() => row(/echo abcdef/)).toBeTruthy();
  // Between `c` and `d`.
  let p = await cellPoint(page, 'abcdef', 3);
  await page.mouse.click(p.x, p.y);
  await page.keyboard.type('X');
  await expect.poll(() => row(/echo abc/)).toMatch(/echo abcXdef$/);
  // Past the end of the line: at its end.
  p = await cellPoint(page, 'abcXdef', 7);
  await page.mouse.click(p.x + p.cell * 20, p.y);
  await page.keyboard.type('Z');
  await expect.poll(() => row(/echo abc/)).toMatch(/echo abcXdefZ$/);
  // On the first of two lines.
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('echo two');
  await expect.poll(() => screenRows(page)).toContainEqual('echo two');
  p = await cellPoint(page, 'abcXdefZ', 0);
  await page.mouse.click(p.x, p.y);
  await page.keyboard.type('-');
  await expect.poll(() => row(/echo -?abc/)).toMatch(/echo -abcXdefZ$/);
  await page.keyboard.press('Enter');
  const card = page.getByTestId('block-card').filter({ hasText: 'echo two' });
  await expect(card.locator('.vp-card-body')).toHaveText(/-abcXdefZ\s*two/);

  // A drag selects (typing then replaces the selection); a click after it moves the cursor.
  await page.keyboard.type('echo selectme');
  await expect.poll(() => row(/echo selectme/)).toBeTruthy();
  const from = await cellPoint(page, 'selectme', 0);
  const to = await cellPoint(page, 'selectme', 8);
  await page.mouse.move(from.x - from.cell * 0.1, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.type('Y');
  await expect.poll(() => row(/echo [YQ]/)).toMatch(/echo Y\s*$/);
  await page.keyboard.type('ok');
  await expect.poll(() => row(/echo Yok/)).toBeTruthy();
  const sel = await cellPoint(page, 'Yok', 1);
  await page.mouse.move(sel.x - sel.cell * 0.1, sel.y);
  await page.mouse.down();
  await page.mouse.move(sel.x + sel.cell * 1.5, sel.y, { steps: 3 });
  await page.mouse.up();
  p = await cellPoint(page, 'Yok', 0);
  await page.mouse.click(p.x, p.y);
  await page.keyboard.type('Q');
  await expect.poll(() => row(/echo [YQ]/)).toMatch(/echo QYok\s*$/);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('block-card').filter({ hasText: 'echo QYok' })).toHaveCount(1);
});

test('the prompt is drawn on its own: double and triple clicks select, copying copies', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  const surface = page.getByTestId('prompt-surface');
  await expect(surface).toBeVisible();
  // The terminal stays under it, unseen: it keeps the keyboard.
  await expect(page.locator('.terminal-host.vp-under-surface')).toHaveCount(1);
  await expect(surface.getByTestId('surface-prompt')).toHaveText('deploy@router:~$');
  await page.keyboard.type('echo alpha beta');
  const box = surface.getByTestId('input-box');
  await expect(box).toHaveText('echo alpha beta');
  const selected = surface.locator('.tw-input-selected');
  const clipboard = () =>
    page.evaluate(() =>
      (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Promise<string> };
        }
      ).__TAURI_INTERNALS__.invoke('plugin:clipboard-manager|read_text', {}),
    );
  // A double click: the word, which typing replaces.
  let p = await cellPoint(page, 'alpha', 2);
  await page.mouse.dblclick(p.x, p.y);
  await expect(selected).toHaveCount(5);
  await page.keyboard.type('gamma');
  await expect(box).toHaveText('echo gamma beta');
  await expect(selected).toHaveCount(0);
  // Copied (as in a terminal, the selection goes then: Ctrl+C would interrupt next).
  p = await cellPoint(page, 'gamma', 1);
  await page.mouse.dblclick(p.x, p.y);
  await expect(selected).toHaveCount(5);
  await page.keyboard.press('Control+Shift+C');
  await expect.poll(clipboard).toBe('gamma');
  await expect(selected).toHaveCount(0);
  // A triple click: all of the command.
  await page.mouse.click(p.x, p.y, { clickCount: 3 });
  await expect(selected).toHaveCount('echo gamma beta'.length);
  await page.keyboard.press('Control+Shift+C');
  await expect.poll(clipboard).toBe('echo gamma beta');
  await page.mouse.click(p.x, p.y, { clickCount: 3 });
  await page.keyboard.press('Backspace');
  await expect(box).toHaveText('');
  // Enter: the command runs, its block shows it as drawn.
  await page.keyboard.type('echo done');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('block-card').filter({ hasText: 'echo done' })).toHaveCount(1);
  await expect(surface.getByTestId('input-box')).toHaveText('');
});

test('Shift+Enter and clicks in the command in PowerShell (Windows)', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'local terminals are a desktop feature');
  await page.goto('/?platform=windows');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Hosts', level: 1 })).toBeVisible();
  await page.keyboard.press('Control+Shift+t');
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('Last login');
  await page.keyboard.type('echo one');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('echo two');
  // Edited in the app: its second line starts a row, as at bash's prompt (PSReadLine's
  // continuation prompt is not drawn).
  await expect.poll(() => screenRows(page)).toContainEqual('echo two');
  const p = await cellPoint(page, 'echo two', 5);
  await page.mouse.click(p.x, p.y);
  await page.keyboard.type('X');
  await expect.poll(() => screenRows(page)).toContainEqual('echo Xtwo');
  await page.keyboard.press('Enter');
  const card = page.getByTestId('block-card').filter({ hasText: 'echo Xtwo' });
  await expect(card).toHaveCount(1);
  await expect(card.locator('.vp-card-body')).toHaveText(/one\s*Xtwo/);
});

/**
 * The live part at the prompt: its height in rows of the terminal (padding included), whether
 * it scrolls (and shows a scrollbar), and whether the line typed on is in view.
 */
async function livePart(page: Page) {
  return page.evaluate(() => {
    const box = document.querySelector<HTMLElement>('.terminal-host')?.closest('.vp-live');
    const screen = document.querySelector('.terminal-host .xterm-screen');
    const cursor = document.querySelector('.terminal-host .xterm-helper-textarea');
    const s = (
      window as unknown as { __terminalScreen: () => { rows: string[] } | null }
    ).__terminalScreen();
    if (!(box instanceof HTMLElement) || !screen || !cursor || !s) return null;
    const cell = screen.getBoundingClientRect().height / s.rows.length;
    const b = box.getBoundingClientRect();
    const c = cursor.getBoundingClientRect();
    return {
      rows: box.clientHeight / cell,
      scrolls: box.scrollHeight > box.clientHeight + 1,
      // Scrollable, so with a scrollbar (headless browsers hide scrollbars: not measured).
      scrollbar: getComputedStyle(box).overflowY === 'auto',
      cursorInView: c.top >= b.top - 1 && c.top + cell <= b.bottom + 1,
    };
  });
}

test('Enter on an empty line of Termwire’s prompt is a block of its own (bash)', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page, undefined, '/?platform=linux&prompt=termwire');
  await expect(
    page.locator('[data-testid="surface-chips"] [data-testid="prompt-chips"]').last(),
  ).toBeVisible();
  await page.keyboard.type('echo hi\r');
  const cards = page.getByTestId('block-card');
  await expect(cards.filter({ hasText: 'echo hi' })).toHaveCount(1);
  const before = await cards.count();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(cards).toHaveCount(before + 2);
  // The prompt keeps its chips.
  await expect(
    page.locator('[data-testid="surface-chips"] [data-testid="prompt-chips"]').last(),
  ).toBeVisible();
});

test('Ctrl+A and Delete take away all of a command, its empty lines too', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  await page.keyboard.type('echo hi\r');
  await expect(page.getByTestId('block-card').filter({ hasText: 'echo hi' })).toHaveCount(1);
  const rows = async () => Math.round((await livePart(page))?.rows ?? 0);
  await expect.poll(rows).toBe(2);
  // Only empty lines: still a command, which Ctrl+A selects.
  for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+Enter');
  await expect.poll(rows).toBe(5);
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  await expect.poll(rows).toBe(2);
  // Text and empty lines, the cursor gone up first.
  await page.keyboard.type('echo one');
  for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('echo two');
  await expect.poll(rows).toBe(5);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  await expect.poll(rows).toBe(2);
  await expect.poll(() => screenRows(page)).not.toContainEqual('echo two');
  // Many empty lines, more than the live part shows at once.
  for (let i = 0; i < 15; i++) await page.keyboard.press('Shift+Enter');
  await expect.poll(rows).toBeGreaterThan(12);
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  await expect.poll(rows).toBe(2);
});

test('⌘A and Delete take away all of a command on macOS', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page, undefined, '/?platform=macos');
  await page.keyboard.type('echo hi\r');
  await expect(page.getByTestId('block-card').filter({ hasText: 'echo hi' })).toHaveCount(1);
  const rows = async () => Math.round((await livePart(page))?.rows ?? 0);
  await expect.poll(rows).toBe(2);
  // Empty lines only.
  for (let i = 0; i < 6; i++) await page.keyboard.press('Shift+Enter');
  await expect.poll(rows).toBe(8);
  await page.keyboard.press('Meta+a');
  await page.keyboard.press('Delete');
  await expect.poll(rows).toBe(2);
  // Text, typed over the selection.
  await page.keyboard.type('echo one');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('echo two');
  await page.keyboard.press('Meta+a');
  await page.keyboard.type('whoami\r');
  await expect(page.getByTestId('block-card').filter({ hasText: 'whoami' })).toHaveCount(1);
  await expect.poll(() => screenRows(page)).not.toContainEqual('echo two');
});

for (const position of ['bottom', 'top', 'classic'] as const) {
  test(`the live part fits the command and scrolls past its limit (input ${position})`, async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'needs a hardware keyboard');
    await openRouter(page, { inputPosition: position });
    await page.keyboard.type('echo hi\r');
    await expect(page.getByTestId('block-card').filter({ hasText: 'echo hi' })).toHaveCount(1);
    // Two lines: as tall as them (and the padding), nothing to scroll.
    await page.keyboard.type('echo one');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('echo two');
    await expect.poll(() => screenRows(page)).toContainEqual('echo two');
    await expect
      .poll(async () => {
        const l = await livePart(page);
        return l && { rows: Math.round(l.rows), scrolls: l.scrolls, scrollbar: l.scrollbar };
      })
      .toEqual({ rows: 3, scrolls: false, scrollbar: false });
    // Twenty lines: at most 12 rows (and the padding); the rest scrolls, the line typed on
    // stays in view.
    for (let i = 3; i <= 20; i++) {
      await page.keyboard.press('Shift+Enter');
      await page.keyboard.type(`echo ${String(i)}`);
    }
    await expect.poll(() => screenRows(page)).toContainEqual('echo 20');
    await expect
      .poll(async () => {
        const l = await livePart(page);
        return l && { rows: Math.round(l.rows), scrolls: l.scrolls, inView: l.cursorInView };
      })
      .toEqual({ rows: 13, scrolls: true, inView: true });
    expect((await livePart(page))?.scrollbar).toBe(true);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('block-card').filter({ hasText: 'echo 20' })).toHaveCount(1);
    // At the next prompt: one row again.
    await expect
      .poll(async () => {
        const l = await livePart(page);
        return l && { rows: Math.round(l.rows), scrolls: l.scrolls };
      })
      .toEqual({ rows: 2, scrolls: false });
  });
}

test('the live part hugs Termwire’s prompt on Windows', async ({ page, isMobile }) => {
  test.skip(isMobile, 'local terminals are a desktop feature');
  await page.goto('/?platform=windows&prompt=termwire');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Hosts', level: 1 })).toBeVisible();
  await page.keyboard.press('Control+Shift+t');
  const chips = page.locator('[data-testid="surface-chips"] [data-testid="prompt-chips"]').last();
  await expect(chips).toBeVisible({ timeout: 10_000 });
  await page.keyboard.type('sss');
  // The chips' row, the empty one under it and the line typed on (and the padding).
  await expect
    .poll(async () => {
      const l = await livePart(page);
      return l && { rows: Math.round(l.rows), scrolls: l.scrolls };
    })
    .toEqual({ rows: 4, scrolls: false });
});

test('the prompt and its chips stay after Clear-Host on Windows', async ({ page, isMobile }) => {
  test.skip(isMobile, 'local terminals are a desktop feature');
  await page.goto('/?platform=windows&prompt=termwire');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Hosts', level: 1 })).toBeVisible();
  await page.keyboard.press('Control+Shift+t');
  const chips = page.locator('[data-testid="surface-chips"] [data-testid="prompt-chips"]').last();
  await expect(chips).toBeVisible({ timeout: 10_000 });
  await page.keyboard.type('ls\r');
  await expect(page.getByTestId('block-card').filter({ hasText: 'ls' })).toHaveCount(1);
  // ConPTY passes the next prompt's marks on before it paints the cleared screen.
  await page.keyboard.type('clear\r');
  await expect(page.getByTestId('block-card')).toHaveCount(0);
  await expect(chips).toBeVisible();
  // The chips' row, the empty one under it and the line typed on (and the padding).
  await expect
    .poll(async () => {
      const l = await livePart(page);
      return l && { rows: Math.round(l.rows), cursorInView: l.cursorInView };
    })
    .toEqual({ rows: 4, cursorInView: true });
});

test('keys the shell edits with go to the shell, the app keeps Ctrl+Shift and Ctrl+W', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  const tabs = page.getByRole('tab');
  const count = await tabs.count();
  await page.keyboard.type('echo hello world');
  // Ctrl+Backspace deletes the word before the cursor (the tab stays open).
  await page.keyboard.press('Control+Backspace');
  await expect.poll(() => screenRows(page)).toContainEqual(expect.stringMatching(/echo hello\s*$/));
  await expect(tabs).toHaveCount(count);
  // Ctrl+K is the shell's (kill to the end of the line), Ctrl+T too: no palette, no new tab.
  await page.keyboard.press('Control+k');
  await page.keyboard.press('Control+t');
  await expect(page.locator('[cmdk-input]')).toHaveCount(0);
  await expect(tabs).toHaveCount(count);
  // With Shift they are the app's.
  await page.keyboard.press('Control+Shift+p');
  await expect(page.locator('[cmdk-input]')).toBeFocused();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+Shift+t');
  await expect(tabs).toHaveCount(count + 1);
  // Ctrl+W closes the tab, as everywhere else in the app.
  await page.keyboard.press('Control+w');
  await expect(tabs).toHaveCount(count);
});

test('PowerShell leaves Ctrl+K and Ctrl+W to the app (Windows)', async ({ page, isMobile }) => {
  test.skip(isMobile, 'local terminals are a desktop feature');
  // The integration names the shell (PowerShell) with Termwire's prompt.
  await page.goto('/?platform=windows&prompt=termwire');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Hosts', level: 1 })).toBeVisible();
  await page.keyboard.press('Control+Shift+t');
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('Last login');
  await page.keyboard.type('echo one');
  await page.keyboard.press('Control+k');
  await expect(page.locator('[cmdk-input]')).toBeFocused();
});

/** Presses a key with Option on a Mac: which Option key, then the key and what it types. */
async function withOption(
  page: Page,
  key: { key: string; code: string; keyCode: number; charCode: number },
  side: 'AltLeft' | 'AltRight' = 'AltLeft',
) {
  await page.evaluate(
    ({ key, side }) => {
      const area = document.querySelector('.xterm-helper-textarea');
      if (!area) throw new Error('no terminal');
      // With the legacy `keyCode`, `charCode` and `which`, which xterm.js reads.
      const fire = (type: string, init: Record<string, unknown>) =>
        area.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }));
      const option = { key: 'Alt', code: side, keyCode: 18 };
      fire('keydown', { ...option, altKey: true });
      // A key of the layout's third level: the keydown, then (not cancelled) its character.
      const init = { key: key.key, code: key.code, altKey: true };
      if (fire('keydown', { ...init, keyCode: key.keyCode }))
        fire('keypress', { ...init, charCode: key.charCode, which: key.charCode });
      fire('keyup', option);
    },
    { key, side },
  );
}

test('Option types the layout’s characters or is Meta, as chosen (macOS)', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  // A Mac, as xterm.js and the app tell (from `navigator.platform`).
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'MacIntel' });
  });
  await page.goto('/?platform=macos');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('main')).toBeVisible();
  await page.keyboard.press('Meta+t');
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('you@localhost:~$');
  const terminal = page.locator('.xterm-helper-textarea').first();
  /** The command being typed at the prompt. */
  const line = async () => {
    const lines = (await text(page)).split('\n').filter((l) => l.includes('you@localhost:~$'));
    return (lines.at(-1) ?? '').replace(/^.*?\$ ?/, '').trimEnd();
  };
  // German: | is Option+7; US: Option+B is ∫.
  const pipe = { key: '|', code: 'Digit7', keyCode: 55, charCode: 124 };
  const integral = { key: '∫', code: 'KeyB', keyCode: 66, charCode: 0x222b };

  // Automatic (the default): the symbol is typed; the rest is Meta: Option+B goes back a word.
  await terminal.focus();
  await page.keyboard.type('echo one two');
  await withOption(page, integral);
  await page.keyboard.type('X');
  await withOption(page, pipe);
  await expect.poll(line).toBe('echo one X|two');

  const choose = async (label: string) => {
    await page.keyboard.press('Control+c');
    await page.keyboard.press('Meta+,');
    await page.getByRole('button', { name: 'Terminal', exact: true }).first().click();
    await page.getByRole('combobox', { name: 'Option key' }).selectOption({ label });
    // Back to the terminal's tab (Settings is in Home).
    await page.getByRole('tablist', { name: 'Tabs' }).getByRole('tab').nth(1).click();
    await terminal.focus();
    await expect.poll(line).toBe('');
  };
  // Characters: Option+B types ∫.
  await choose('Types characters');
  await page.keyboard.type('echo one');
  await withOption(page, integral);
  await expect.poll(line).toBe('echo one∫');
  // Meta: Option+7 is Esc 7, which types nothing.
  await choose('Meta');
  await page.keyboard.type('echo one two');
  await withOption(page, pipe);
  await withOption(page, integral);
  await page.keyboard.type('X');
  await expect.poll(line).toBe('echo one Xtwo');
  // One Option key is Meta, the other one types.
  await choose('Right ⌥ is Meta');
  await page.keyboard.type('echo one two');
  await withOption(page, integral, 'AltRight');
  await withOption(page, pipe, 'AltLeft');
  await expect.poll(line).toBe('echo one |two');
});
