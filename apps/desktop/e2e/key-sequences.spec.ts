// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Key sequences and the leader key: recording a sequence in Settings → Shortcuts (and the
 * conflict it makes with a shortcut it starts like), running it, and the leader key's hint,
 * its default pane keys, Esc, a key bound to nothing, and the leader twice reaching the shell.
 * Against the mock core.
 */
import { expect, test, type Page } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.freeze(Object.prototype);
  });
});

async function unlock(page: Page) {
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  // The app, not only the lock screen gone (the app may still be loading).
  await expect(page.getByRole('main')).toBeVisible();
}

async function openShortcuts(page: Page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Shortcuts', exact: true }).click();
}

const hint = (page: Page) => page.locator('[data-sequence-hint]');
/** The terminals on screen. */
const terminals = (page: Page) => page.locator('[data-terminal-slot]').filter({ visible: true });
const terminalText = (page: Page) =>
  page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());

test('records a key sequence, marks the shortcut it starts like, and runs it', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await page.goto('/?platform=linux');
  await unlock(page);
  await openShortcuts(page);
  // Ctrl+K, then Ctrl+L locks the vault.
  await page.getByRole('button', { name: 'Add a shortcut for Lock vault' }).click();
  const recorder = page.getByRole('textbox', {
    name: 'Press a key, or up to three one after the other',
  });
  await page.keyboard.press('Control+k');
  await expect(recorder).toHaveValue('Ctrl+K');
  await page.keyboard.press('Control+l');
  // Kept once no key follows for a moment.
  const lock = page.locator('[data-shortcut="lock"]');
  await expect(lock.locator('[data-binding="Mod+K Mod+L"]')).toBeVisible();
  await expect(recorder).toHaveCount(0);
  // Ctrl+K opens the command palette: it would now wait for the next key, so both say so.
  await expect(lock.locator('[data-binding="Mod+K Mod+L"]')).toHaveAttribute(
    'data-conflict',
    'true',
  );
  await expect(lock.locator('[data-conflict-text]')).toContainText('Command palette');
  const palette = page.locator('[data-shortcut="palette"]');
  await expect(palette.locator('[data-binding="Mod+K"]')).toHaveAttribute('data-conflict', 'true');
  await expect(palette.locator('[data-conflict-text]')).toContainText('Lock vault');

  // Back on the Home tab, the sequence runs: the hint shows after Ctrl+K, and no palette opens.
  await page.getByRole('button', { name: 'Hosts', exact: true }).click();
  await page.keyboard.press('Control+k');
  await expect(hint(page)).toBeVisible();
  await expect(hint(page)).toContainText('Lock vault');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.keyboard.press('Control+l');
  await expect(page.getByLabel('Master password')).toBeVisible();
  await expect(hint(page)).toHaveCount(0);
});

test('splits, zooms and closes panes after the leader key, and sends it on twice', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await page.goto('/?platform=linux');
  await unlock(page);
  await openShortcuts(page);
  // Off by default: the leader bindings are listed, dimmed.
  const card = page.locator('[data-leader-key]');
  await expect(card).toContainText('Off');
  const splitRight = page.locator('[data-shortcut="splitRight"] [data-binding="Leader %"]');
  await expect(splitRight).toHaveAttribute('data-inactive', 'true');
  // A key that types text cannot be the leader.
  await card.getByRole('button', { name: 'Set…' }).click();
  await page.keyboard.press('a');
  await expect(page.getByRole('alert')).toContainText('Use Ctrl, Alt or ⌘');
  await page.keyboard.press('Control+a');
  await expect(card.locator('kbd')).toHaveText(['Ctrl', 'A']);
  await expect(splitRight).not.toHaveAttribute('data-inactive');

  await page.keyboard.press('Control+Shift+t');
  await expect(terminals(page)).toHaveCount(1);
  await expect.poll(() => terminalText(page), { timeout: 10_000 }).toContain('Welcome');

  // The leader shows what can follow; % splits the pane.
  await page.keyboard.press('Control+a');
  await expect(hint(page)).toBeVisible();
  await expect(hint(page)).toContainText('Split right');
  await expect(hint(page)).toContainText('Send this key itself');
  // (A browser reports Shift+5 as `%` on a US layout; Playwright's Shift+5 says `5`.)
  await page.keyboard.press('%');
  await expect(hint(page)).toHaveCount(0);
  await expect(terminals(page)).toHaveCount(2);

  // z maximizes the focused pane (the other one hides) and restores it.
  await page.keyboard.press('Control+a');
  await page.keyboard.press('z');
  await expect(terminals(page)).toHaveCount(1);
  await page.keyboard.press('Control+a');
  await page.keyboard.press('z');
  await expect(terminals(page)).toHaveCount(2);

  // Esc cancels; a key bound to nothing ends the sequence too, and neither reaches the shell.
  await page.keyboard.press('Control+a');
  await expect(hint(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(hint(page)).toHaveCount(0);
  const before = await terminalText(page);
  await page.keyboard.press('Control+a');
  await page.keyboard.press('q');
  await expect(hint(page)).toHaveCount(0);
  await page.keyboard.type('echo');
  await expect.poll(() => terminalText(page)).toContain('echo');
  expect(await terminalText(page)).not.toContain('qecho');
  expect(before).not.toContain('echo');

  // The timeout ends it as well.
  await page.keyboard.press('Control+a');
  await expect(hint(page)).toBeVisible();
  await expect(hint(page)).toHaveCount(0, { timeout: 4000 });

  // x closes the focused pane (the new one, with `echo` typed in it).
  await page.keyboard.press('Control+a');
  await page.keyboard.press('x');
  await expect(terminals(page)).toHaveCount(1);

  // The leader twice: the key itself goes to the shell, as if no leader were set (Ctrl+A,
  // readline's start of the line, rather than the text-editor shortcut that selects the line).
  await page.keyboard.type('ls');
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+a');
  await expect(hint(page)).toHaveCount(0);
  await page.keyboard.type('X');
  await expect.poll(() => terminalText(page)).toContain('$ Xls');
});
