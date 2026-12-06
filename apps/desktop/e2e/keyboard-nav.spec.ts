// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The window without the mouse: F6 between its regions, the pane keys between the terminal,
 * editor and file explorer panes of a split (with the keyboard really there), the tab bar's
 * roving focus, and the keyboard staying in (or coming back to) the terminal when the palette,
 * the project explorer, the side panel or Settings open and close. Against the mock core
 * (`src/lib/ipc/mockFs.ts`: home `/home/you`), Windows/Linux keys.
 */
import { expect, test, type Page } from '@playwright/test';

test.beforeEach(async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await page.addInitScript(() => {
    Object.freeze(Object.prototype);
  });
  await page.goto('/?platform=linux');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  // The app, not only the lock screen gone (the app may still be loading).
  await expect(page.getByRole('main')).toBeVisible();
});

const tabBar = (page: Page) => page.getByRole('tablist', { name: 'Tabs' });
const terminalText = (page: Page) =>
  page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());
const explorer = (page: Page) => page.getByRole('complementary', { name: 'Project explorer' });
const sidePanel = (page: Page) => page.getByRole('complementary', { name: 'Side panel' });

/** Where the keyboard is: a terminal, an editor, a file list, the project explorer… */
function focusIn(page: Page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return 'nothing';
    if (el.closest('.xterm')) return 'terminal';
    if (el.closest('.monaco-editor')) return 'editor';
    if (el.closest('[data-explorer-pane]')) return 'files';
    if (el.closest('[data-explorer]')) return 'explorer';
    if (el.closest('[aria-label="Side panel"]')) return 'sidePanel';
    if (el.closest('[role="tablist"][aria-label="Tabs"]')) return 'tabs';
    return el.closest('[data-region]')?.getAttribute('data-region') ?? el.tagName.toLowerCase();
  });
}

/** Opens a local terminal tab and waits for its prompt. */
async function terminal(page: Page) {
  await page.keyboard.press('Control+Shift+t');
  await expect(
    tabBar(page)
      .getByRole('tab', { name: /Local|Bash/ })
      .first(),
  ).toBeVisible();
  await expect.poll(() => terminalText(page), { timeout: 10_000 }).toContain('$');
  await expect.poll(() => focusIn(page)).toBe('terminal');
}

/** Types `word` as a command and checks that the shell ran it (the keyboard was there). */
async function typeInShell(page: Page, word: string) {
  await page.keyboard.type(`echo ${word}\r`);
  await expect.poll(() => terminalText(page)).toContain(`\n${word}\n`);
}

test('opening and closing panels and overlays keeps the keyboard in the terminal', async ({
  page,
}) => {
  // Many round trips to the shell.
  test.slow();
  await terminal(page);

  // The project explorer's keys (Ctrl+B at a prompt, Ctrl+Shift+\) open and close it; the
  // keyboard stays in the terminal.
  await page.keyboard.press('Control+b');
  await expect(explorer(page)).toBeVisible();
  expect(await focusIn(page)).toBe('terminal');
  await typeInShell(page, 'explorer-open');
  await page.keyboard.press('Control+Shift+Backslash');
  await expect(explorer(page)).toHaveCount(0);
  await typeInShell(page, 'explorer-closed');

  // Its title bar button too.
  await page.getByRole('button', { name: 'Project explorer', exact: true }).click();
  await expect(explorer(page)).toBeVisible();
  await typeInShell(page, 'button-open');
  // With the keyboard moved into it (its focus key), closing it gives the keyboard back.
  await page.keyboard.press('Control+Shift+F6');
  await expect.poll(() => focusIn(page)).toBe('explorer');
  await page.getByRole('button', { name: 'Project explorer', exact: true }).click();
  await expect(explorer(page)).toHaveCount(0);
  await expect.poll(() => focusIn(page)).toBe('terminal');
  await typeInShell(page, 'button-closed');

  // The side panel (Ctrl+. and its button).
  await page.keyboard.press('Control+.');
  await expect(sidePanel(page)).toBeVisible();
  await typeInShell(page, 'panel-open');
  await sidePanel(page).getByRole('button', { name: 'Themes' }).click();
  await page.getByRole('button', { name: 'Side panel' }).click();
  await expect(sidePanel(page)).toHaveCount(0);
  await expect.poll(() => focusIn(page)).toBe('terminal');
  await typeInShell(page, 'panel-closed');

  // The command palette, from its key and from its button.
  await page.keyboard.press('Control+Shift+p');
  await expect(page.locator('[cmdk-input]')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('[cmdk-input]')).toHaveCount(0);
  await typeInShell(page, 'palette-key');
  await page.getByRole('button', { name: 'Command palette' }).click();
  await expect(page.locator('[cmdk-input]')).toBeFocused();
  await page.keyboard.press('Escape');
  await typeInShell(page, 'palette-button');

  // Settings: its key shows it and closes it again, back to the terminal.
  await page.keyboard.press('Control+,');
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
  await page.keyboard.press('Control+,');
  await expect(tabBar(page).getByRole('tab', { name: /Local|Bash/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect.poll(() => focusIn(page)).toBe('terminal');
  await typeInShell(page, 'settings-closed');

  // A click on the window's background loses the keyboard; typing still reaches the shell.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  expect(await focusIn(page)).toBe('nothing');
  await typeInShell(page, 'refocused');
});

test('F6 moves between the regions of the window', async ({ page }) => {
  await terminal(page);
  await page.keyboard.press('Control+b');
  await page.keyboard.press('Control+.');
  await expect(explorer(page)).toBeVisible();
  await expect(sidePanel(page)).toBeVisible();
  expect(await focusIn(page)).toBe('terminal');

  // Terminal → side panel → tab bar (the active tab) → project explorer → terminal.
  await page.keyboard.press('F6');
  await expect.poll(() => focusIn(page)).toBe('sidePanel');
  await expect(page.locator('[data-focus-flash]')).toHaveCount(1);
  await page.keyboard.press('F6');
  await expect(tabBar(page).getByRole('tab', { selected: true })).toBeFocused();
  await page.keyboard.press('F6');
  await expect.poll(() => focusIn(page)).toBe('explorer');
  await page.keyboard.press('F6');
  await expect.poll(() => focusIn(page)).toBe('terminal');
  await typeInShell(page, 'back-in-terminal');

  // Shift+F6 goes the other way; Esc in the explorer returns to the terminal.
  await page.keyboard.press('Shift+F6');
  await expect.poll(() => focusIn(page)).toBe('explorer');
  await page.keyboard.press('Escape');
  await expect.poll(() => focusIn(page)).toBe('terminal');
  // Esc in the side panel too.
  await page.keyboard.press('Shift+F6');
  await page.keyboard.press('Shift+F6');
  await page.keyboard.press('Shift+F6');
  await expect.poll(() => focusIn(page)).toBe('sidePanel');
  await page.keyboard.press('Escape');
  await expect.poll(() => focusIn(page)).toBe('terminal');
  await typeInShell(page, 'after-escape');

  // On the Home tab: the tab bar, the navigation (whose arrows move between sections) and the
  // section.
  await page.keyboard.press('Control+1');
  await expect(tabBar(page).getByRole('tab', { name: 'Home' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.keyboard.press('F6');
  await page.keyboard.press('F6');
  const nav = page.getByRole('navigation', { name: 'Vault sections' });
  await expect(nav.getByRole('button', { name: /^Hosts/ })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(nav.getByRole('button', { name: /^Keychain/ })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(nav.getByRole('button', { name: /^Keychain/ })).toHaveAttribute(
    'aria-current',
    'page',
  );
});

test('the tab bar works with the keyboard', async ({ page }) => {
  await terminal(page);
  await typeInShell(page, 'first');
  await terminal(page);
  await terminal(page);
  const tabs = tabBar(page).getByRole('tab');
  await expect(tabs).toHaveCount(4); // Home and three terminals
  await expect(tabs.nth(3)).toHaveAttribute('aria-selected', 'true');
  // Only the active tab is a tab stop.
  await expect(tabBar(page).locator('[role="tab"][tabindex="0"]')).toHaveCount(1);

  // F6 to the tab bar: the arrows move between tabs without showing them.
  await page.keyboard.press('F6');
  await expect(tabs.nth(3)).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(tabs.nth(2)).toBeFocused();
  await expect(tabs.nth(3)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Home');
  await expect(tabs.nth(0)).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(tabs.nth(3)).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(tabs.nth(0)).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(tabs.nth(1)).toBeFocused();

  // Shift+F10 opens the focused tab's menu; Esc closes it, back on the tab.
  await page.keyboard.press('Shift+F10');
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: /Rename/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(tabs.nth(1)).toBeFocused();

  // Delete closes the focused tab; the keyboard stays in the tab bar.
  await page.keyboard.press('ArrowRight');
  await expect(tabs.nth(2)).toBeFocused();
  await page.keyboard.press('Delete');
  await expect(tabs).toHaveCount(3);
  await expect.poll(() => focusIn(page)).toBe('tabs');

  // Enter shows the focused tab, with the keyboard in its terminal.
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');
  await expect(tabs.nth(1)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect.poll(() => focusIn(page)).toBe('terminal');
  await typeInShell(page, 'second');
  await expect.poll(() => terminalText(page)).toContain('\nfirst\n');

  // Esc in the tab bar returns to the terminal.
  await page.keyboard.press('F6');
  await expect.poll(() => focusIn(page)).toBe('tabs');
  await page.keyboard.press('Escape');
  await expect.poll(() => focusIn(page)).toBe('terminal');
});

test('the pane keys move between terminal, editor and file explorer panes', async ({ page }) => {
  test.slow();
  await terminal(page);
  await page.keyboard.type('cd Projects/site\r');
  // `tw open` opens the file in an editor beside the terminal, with the keyboard in it.
  await page.keyboard.type('tw open app.ts\r');
  await expect(page.locator('[data-doc-tab]:visible', { hasText: 'app.ts' })).toBeVisible();
  await expect.poll(() => focusIn(page)).toBe('editor');
  // F6 from the editor: its status line; Shift+F6 back into the text.
  await page.keyboard.press('F6');
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.closest('footer')?.ariaLabel))
    .toBe('Status bar');
  await page.keyboard.press('Shift+F6');
  await expect.poll(() => focusIn(page)).toBe('editor');

  // Back to the terminal (Ctrl+Alt+← is the previous pane), and a file explorer beside it.
  await page.keyboard.press('Control+Alt+ArrowLeft');
  await expect.poll(() => focusIn(page)).toBe('terminal');
  await expect(page.locator('[data-focus-flash]')).toHaveCount(1);
  await typeInShell(page, 'in-the-split');
  await page.getByRole('button', { name: 'Split', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Split down with file explorer' }).click();
  await expect.poll(() => focusIn(page)).toBe('files');

  // Terminal above the file explorer, the editor on the right.
  await page.keyboard.press('Alt+ArrowUp');
  await expect.poll(() => focusIn(page)).toBe('terminal');
  await page.keyboard.press('Alt+ArrowRight');
  await expect.poll(() => focusIn(page)).toBe('editor');
  // Alt+← leaves the editor too (Alt+↑/↓ move its lines there).
  await page.keyboard.press('Alt+ArrowLeft');
  await expect.poll(() => focusIn(page)).not.toBe('editor');
  if ((await focusIn(page)) === 'terminal') await page.keyboard.press('Alt+ArrowDown');
  await expect.poll(() => focusIn(page)).toBe('files');
  // The arrows move through the files there.
  await page.keyboard.press('ArrowDown');
  await expect(
    page.locator('section[data-explorer-pane]:visible [role="option"][aria-selected="true"]'),
  ).toHaveCount(1);

  // The next / previous pane keys go round all three.
  const seen: string[] = [];
  for (let i = 0; i < 3; i++) {
    const before = await focusIn(page);
    await page.keyboard.press('Control+Alt+ArrowRight');
    // (The pane takes the keyboard a frame later.)
    await expect.poll(() => focusIn(page)).not.toBe(before);
    seen.push(await focusIn(page));
  }
  expect(seen.sort()).toEqual(['editor', 'files', 'terminal']);

  // Maximize the focused pane and restore it, from the keyboard.
  await page.keyboard.press('Alt+ArrowUp');
  await expect.poll(() => focusIn(page)).toBe('terminal');
  await page.keyboard.press('Control+Shift+Enter');
  await expect(page.locator('[data-editor-pane]:visible')).toHaveCount(0);
  await expect.poll(() => focusIn(page)).toBe('terminal');
  await page.keyboard.press('Control+Shift+Enter');
  await expect(page.locator('[data-editor-pane]:visible')).toHaveCount(1);
  await typeInShell(page, 'after-zoom');

  // F6 from the tab bar lands in the split's focused pane.
  await page.keyboard.press('Shift+F6');
  await expect.poll(() => focusIn(page)).toBe('tabs');
  await page.keyboard.press('F6');
  await expect.poll(() => focusIn(page)).toBe('terminal');
});
