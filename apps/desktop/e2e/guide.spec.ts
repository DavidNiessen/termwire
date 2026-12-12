// SPDX-License-Identifier: GPL-3.0-or-later
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.freeze(Object.prototype);
  });
});

test('the first vault starts with the tour, which opens again from Settings', async ({ page }) => {
  await page.goto('/?platform=linux&guide=new&firstLaunch');
  // A second device should be paired rather than get a vault of its own.
  await expect(page.getByText(/Already use Termwire on another device/)).toBeVisible();
  await page.getByRole('button', { name: 'Pair this device instead' }).click();
  await expect(page.getByRole('heading', { name: 'Pair with another device' })).toBeVisible();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByLabel('Vault name').fill('work');
  await page.getByLabel('Master password', { exact: true }).fill('correct horse');
  await page.getByLabel('Confirm password').fill('correct horse');
  await page.getByRole('button', { name: 'Create vault' }).click();

  const guide = page.getByRole('dialog', { name: 'Termwire guide' });
  await expect(guide.getByRole('heading', { name: 'Welcome to Termwire' })).toBeVisible();
  await expect(guide.getByText('Chapter 1 of 10')).toBeVisible();
  await guide.getByRole('button', { name: 'Next' }).click();
  await expect(guide.getByRole('heading', { name: 'Your vault' })).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(guide.getByRole('heading', { name: 'Connect to a server' })).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(guide.getByRole('heading', { name: 'Your vault on another device' })).toBeVisible();
  await expect(guide.getByText('Don’t create a new vault on the second device.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(guide).toBeHidden();

  // Seen: it does not come back by itself, but Settings → Guide opens it at any chapter.
  await page.getByRole('button', { name: 'Lock vault' }).first().click();
  // The new vault was created with device unlock, which the lock screen offers first.
  await page.getByRole('button', { name: /^Unlock with / }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(guide).toBeHidden();
  await page.getByRole('button', { name: 'Guide', exact: true }).click();
  await page.getByRole('button', { name: /Run things in the background/ }).click();
  await expect(guide.getByRole('heading', { name: 'Run things in the background' })).toBeVisible();
  await expect(guide.getByText('Force quit')).toBeVisible();
});

test('a vault in use only mentions the guide', async ({ page }) => {
  await page.goto('/?platform=linux&guide');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByText(/New: a short guide/)).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Termwire guide' })).toBeHidden();
  await page.getByRole('button', { name: 'Open guide' }).click();
  await expect(page.getByRole('heading', { name: 'Welcome to Termwire' })).toBeVisible();
});

async function unlock(page: Page, query: string) {
  await page.goto(`/?${query}`);
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
}

test('the guide shows the quick terminal and changes its shortcut, and tells people who saw it before', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'phones have no quick terminal (see below)');
  await unlock(page, 'platform=linux&guide=news');
  // It is on by default, so the news names its keys.
  await expect(
    page.getByText('New: the quick terminal. Press Ctrl+Shift+Space in any app', { exact: false }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Show me' }).click();

  const guide = page.getByRole('dialog', { name: 'Termwire guide' });
  await expect(guide.getByRole('heading', { name: 'A terminal on a shortcut' })).toBeVisible();
  await expect(guide.getByText('Chapter 9 of 10')).toBeVisible();

  const enable = guide.getByRole('switch', { name: 'Quick terminal', exact: true });
  await expect(enable).toBeChecked();
  await expect(guide.getByLabel('Shortcut: Ctrl Shift Space')).toBeVisible();

  // Escape while recording cancels the recording, not the guide.
  await guide.getByRole('button', { name: 'Change' }).click();
  const field = guide.getByRole('textbox', { name: 'Press the shortcut, or Escape to cancel' });
  await expect(field).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(field).toHaveCount(0);
  await expect(guide).toBeVisible();
  await expect(guide.getByLabel('Shortcut: Ctrl Shift Space')).toBeVisible();

  // The arrow keys are keys to record there, not the guide's Back and Next.
  await guide.getByRole('button', { name: 'Change' }).click();
  await expect(field).toBeFocused();
  await page.keyboard.press('Control+Alt+ArrowRight');
  await expect(guide.getByRole('heading', { name: 'A terminal on a shortcut' })).toBeVisible();
  await guide.getByRole('button', { name: 'Change' }).click();
  await page.keyboard.press('F12');
  await expect(guide.getByLabel('Shortcut: F12')).toBeVisible();
  // It can go back to the default from here too.
  await expect(
    guide.getByRole('button', { name: 'Reset to default (Ctrl+Shift+Space)' }),
  ).toBeVisible();

  const a11y = await new AxeBuilder({ page }).include('[role="dialog"]').analyze();
  expect(a11y.violations).toEqual([]);

  // Saved like in Settings, which the chapter opens.
  await guide.getByRole('button', { name: 'Open quick terminal settings' }).click();
  await expect(guide).toBeHidden();
  const card = page.locator('section[data-settings-card]#quick-terminal');
  await expect(card.getByLabel('Shortcut: F12')).toBeVisible();

  // Told once: the next unlock says nothing.
  await page.getByRole('button', { name: 'Lock vault' }).first().click();
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeVisible();
  await page.waitForTimeout(1000);
  await expect(page.getByText(/New: the quick terminal/)).toHaveCount(0);
});

test('without a working shortcut, the news does not name one', async ({ page, isMobile }) => {
  test.skip(isMobile, 'phones have no quick terminal');
  await unlock(page, 'platform=linux&wayland=1&guide=news');
  await expect(page.getByText(/^New: the quick terminal, a terminal that appears/)).toBeVisible();
});

test('phones have no quick terminal chapter and no news of it', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phones only');
  await unlock(page, 'platform=android&guide=news');
  await expect(page.getByRole('button', { name: /api-prod-eu-1/ }).first()).toBeVisible();
  await page.waitForTimeout(1500);
  await expect(page.getByText(/New: the quick terminal/)).toHaveCount(0);
});
