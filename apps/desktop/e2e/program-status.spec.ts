// SPDX-License-Identifier: GPL-3.0-or-later
import { expect, test, type Page } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.freeze(Object.prototype);
  });
});

const text = (page: Page) =>
  page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());

async function unlock(page: Page) {
  await page.goto('/?platform=linux');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
}

/** Opens a terminal on the router host (the mock's `agent` reports its status there). */
async function openRouter(page: Page) {
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .dblclick();
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('Welcome to router');
}

test('shows what an agent reports and lists its terminal while it needs you', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'the phone layout has a test of its own');
  await unlock(page);
  await openRouter(page);
  const tab = page.getByRole('tab', { name: /router/ });
  const needsYou = page.getByRole('button', { name: '1 terminal needs you' });

  await page.keyboard.type('agent\r');
  await expect.poll(() => text(page)).toContain('allow edits to src/main.rs?');
  // Blocked: shown on the tab even while it is the active one, and listed.
  const mark = tab.locator('[data-program-status="blocked"]');
  await expect(mark).toBeVisible();
  await expect(mark).toHaveAttribute(
    'title',
    /Agent · Needs permission: Allow edits to src\/main\.rs\?/,
  );
  await expect(needsYou).toBeVisible();

  // Elsewhere (Home), the list shows it and takes you back to it.
  await page.getByRole('tab', { name: 'Home' }).click();
  await expect(mark).toBeVisible();
  await page.screenshot({ path: 'test-results/program-status-blocked.png' });
  await needsYou.click();
  const item = page.getByRole('menuitem', { name: /router.*Needs permission/ });
  await expect(item).toContainText('Allow edits to src/main.rs?');
  await item.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');

  // The palette lists it too.
  await page.getByRole('button', { name: 'Command palette' }).click();
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(palette.getByRole('option', { name: /router.*Needs permission/ })).toBeVisible();
  await page.keyboard.press('Escape');

  // The agent ends (Ctrl+C) and the shell's prompt returns: its status goes with it.
  await page.locator('.xterm-helper-textarea').first().focus();
  await page.keyboard.press('Control+C');
  await expect(mark).toHaveCount(0);
  await expect(needsYou).toHaveCount(0);
});

test('keeps a result for when you come back, and notifies you of it', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'the phone layout has a test of its own');
  await unlock(page);
  await openRouter(page);
  const tab = page.getByRole('tab', { name: /router/ });

  await page.keyboard.type('agent --done\r');
  await expect(tab.locator('[data-program-status="working"]')).toBeVisible();
  // You look elsewhere while it finishes.
  await page.getByRole('tab', { name: 'Home' }).click();
  await expect(page.getByText('router is done')).toBeVisible({ timeout: 5000 });
  const done = tab.locator('[data-program-status="done"]');
  await expect(done).toBeVisible();
  await expect(done).toHaveAttribute('title', /Agent · Done: Refactored 3 files/);
  await expect(page.getByRole('button', { name: '1 terminal needs you' })).toBeVisible();

  // Seen once you are back in the terminal.
  await tab.click();
  await expect(done).toHaveCount(0);
  await expect(page.getByRole('button', { name: /needs you/ })).toHaveCount(0);
});

test('a setting hides program status', async ({ page, isMobile }) => {
  test.skip(isMobile, 'the setting is the same on a phone');
  await unlock(page);
  await openRouter(page);
  await page.keyboard.type('agent\r');
  const tab = page.getByRole('tab', { name: /router/ });
  await expect(tab.locator('[data-program-status="blocked"]')).toBeVisible();

  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search settings' }).fill('program status');
  await page.getByRole('switch', { name: 'Program status on tabs' }).click();
  await expect(tab.locator('[data-program-status]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /needs you/ })).toHaveCount(0);
});

test('lists the terminals that need you on a phone', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'checks the phone layout');
  await unlock(page);
  await openRouter(page);
  await page.keyboard.type('agent\r');
  await expect.poll(() => text(page)).toContain('allow edits to src/main.rs?');

  // Back to the Vault: Connections has a dot, and its page lists the terminal first.
  await page.getByRole('button', { name: 'Back' }).first().click();
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await expect(nav.locator('[data-needs-you-dot]')).toBeVisible();
  await nav.getByRole('button', { name: /Connections/ }).click();
  const section = page.getByRole('region', { name: 'Needs you' });
  const item = section.getByRole('button', { name: /router/ });
  await expect(item).toContainText('Needs permission');
  await page.screenshot({ path: 'test-results/program-status-phone.png' });
  await item.click();
  await expect(page.getByRole('tab', { name: /router/, selected: true })).toBeVisible();
});
