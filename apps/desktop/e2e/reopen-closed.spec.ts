// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Reopening what was closed: Undo on the toast after closing a pane (back into its split, at its
 * size, with its output) and a whole split (its layout), the tab menu's "Reopen closed" list,
 * the command palette, the shortcut, and closing and reopening a pane on a phone. Against the
 * mock core (`src/lib/ipc/mockShell.ts`).
 */
import { expect, test, type Page } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.freeze(Object.prototype);
  });
});

const text = (page: Page) =>
  page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());

/** The terminals on screen. */
const terminals = (page: Page) => page.locator('[data-terminal-slot]').filter({ visible: true });
const closeButtons = (page: Page) => page.getByRole('button', { name: /^Close pane/ });
const divider = (page: Page) => page.getByRole('separator', { name: 'Resize panes' });
const tabStrip = (page: Page) => page.locator('[data-tab-strip]');
const row = (page: Page, name: string) =>
  page
    .getByRole('region', { name: /This device|api-prod-eu-1/ })
    .getByRole('listbox', { name: 'Files' })
    .getByRole('option', { name: new RegExp(`^${name}`) });

async function unlock(page: Page) {
  await page.goto('/?platform=linux');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('main')).toBeVisible();
}

test('undoes closing a pane and a whole split, where they were', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await unlock(page);
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .dblclick();
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('Welcome to router');
  await page.keyboard.insertText('echo kept-output');
  await page.keyboard.press('Enter');
  const cards = page.getByTestId('block-card');
  await expect(cards.filter({ hasText: 'kept-output' })).toHaveCount(1);

  // A second connection on the right, the divider moved off the middle.
  await page.keyboard.press('Control+Shift+d');
  await expect(terminals(page)).toHaveCount(2);
  await divider(page).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(divider(page)).toHaveAttribute('aria-valuenow', '60');

  // Closing the left pane: Undo brings it back on the left, at its size, with its output.
  await closeButtons(page).first().click();
  await expect(terminals(page)).toHaveCount(1);
  const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Closed pane “router”' });
  await expect(toast).toBeVisible();
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(terminals(page)).toHaveCount(2);
  await expect(divider(page)).toHaveAttribute('aria-valuenow', '60');
  await expect(toast).toBeHidden();
  // (The terminals are drawn over their panes, see TerminalLayer.)
  const marker = page.getByText(/^Restored from the session of/).filter({ visible: true });
  await expect(marker).toHaveCount(1);
  await expect(cards.filter({ hasText: 'kept-output' }).filter({ visible: true })).toHaveCount(1);
  const at = await marker.boundingBox();
  const line = await divider(page).boundingBox();
  expect(at && line && at.x + at.width / 2 < line.x).toBe(true);
  await expect(page.locator('[data-drop-pane]').first()).toHaveAttribute('data-focused', 'true');

  // The whole split from the tab menu; the shortcut brings it back with its layout.
  const split = tabStrip(page).getByRole('tab').first();
  await split.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Close Ctrl+W' }).click();
  await expect(terminals(page)).toHaveCount(0);
  await expect(page.locator('[data-sonner-toast]')).toContainText('Closed split “router”');
  await page.keyboard.press('Control+Alt+Shift+t');
  await expect(terminals(page)).toHaveCount(2);
  await expect(divider(page)).toHaveAttribute('aria-valuenow', '60');
  await expect(tabStrip(page).getByRole('tab')).toHaveCount(1);
});

test('lists what was closed in the tab menu and the command palette', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await unlock(page);
  await page.keyboard.press('Control+Shift+t');
  await expect(terminals(page)).toHaveCount(1);
  await page.keyboard.press('Control+Shift+d');
  await page.keyboard.press('Control+Shift+t');
  await expect(tabStrip(page).getByRole('tab')).toHaveCount(2);

  // Nothing closed yet: the entry is there, disabled.
  const first = tabStrip(page).getByRole('tab').first();
  await first.click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Reopen closed' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await page.keyboard.press('Escape');

  // A pane of the split, then the other tab.
  await first.click();
  await expect(closeButtons(page)).toHaveCount(2);
  await closeButtons(page).last().click();
  await expect(closeButtons(page)).toHaveCount(0);
  await tabStrip(page).getByRole('tab').last().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Close Ctrl+W' }).click();
  await expect(tabStrip(page).getByRole('tab')).toHaveCount(1);

  // Newest first, each with where it goes back to.
  await tabStrip(page).getByRole('tab').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Reopen closed' }).click();
  const items = page.locator('[role="menu"] [data-closed-item]');
  await expect(items).toHaveCount(2);
  await expect(items.nth(1)).toContainText(/ · in /);
  await items.nth(1).click();
  await expect(closeButtons(page)).toHaveCount(2);

  // The command palette lists the rest.
  await page.getByRole('button', { name: 'Command palette' }).first().click();
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  const closed = palette.getByRole('group', { name: 'Recently closed' });
  await expect(closed.getByRole('option')).toHaveCount(1);
  await closed.getByRole('option').click();
  await expect(palette).toBeHidden();
  await expect(tabStrip(page).getByRole('tab')).toHaveCount(2);
});

test('closes the pane shown on a phone and undoes it', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'checks the phone layout');
  await unlock(page);
  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('button', { name: /Connections/ })
    .click();
  await page.getByRole('button', { name: 'New tab', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'New tab' })
    .getByRole('button', { name: 'File explorer on this device' })
    .click();
  const files = page.getByRole('region', { name: /This device|api-prod-eu-1/ });
  await files.getByRole('button', { name: /: choose a location$/ }).click();
  await page.getByRole('menuitem', { name: 'api-prod-eu-1' }).click();
  await expect(row(page, 'logs')).toBeVisible();
  await files.getByRole('button', { name: 'Split', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Split right with terminal' }).click();
  const switcher = page.getByRole('tablist', { name: 'Panes' });
  await expect(switcher.getByRole('tab')).toHaveCount(2);
  await expect(terminals(page)).toHaveCount(1);

  // The chip of the terminal shown closes it; the toast's Undo puts it back, shown.
  await switcher.getByRole('button', { name: /^Close pane api-prod-eu-1/ }).click();
  await expect(switcher).toHaveCount(0);
  const toast = page.locator('[data-sonner-toast]').filter({ hasText: /^Closed pane/ });
  await expect(toast).toBeVisible();
  const box = await toast.boundingBox();
  const viewport = page.viewportSize();
  expect(box && viewport && box.x >= 0 && box.x + box.width <= viewport.width).toBe(true);
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(switcher.getByRole('tab')).toHaveCount(2);
  await expect(switcher.getByRole('tab', { selected: true })).toHaveText(/api-prod-eu-1/);
  await expect(terminals(page)).toHaveCount(1);
  await expect(row(page, 'logs')).toBeHidden();

  // The tab menu lists what can be reopened itself, under its name (no room for a submenu
  // beside it).
  await switcher.getByRole('button', { name: /^Close pane api-prod-eu-1/ }).click();
  await page.getByRole('button', { name: 'Tab actions' }).click();
  await page
    .getByRole('group', { name: 'Reopen closed' })
    .getByRole('menuitem', { name: /^api-prod-eu-1 · in / })
    .click();
  await expect(switcher.getByRole('tab')).toHaveCount(2);
});
