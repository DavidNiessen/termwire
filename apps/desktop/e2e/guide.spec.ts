// SPDX-License-Identifier: GPL-3.0-or-later
import { expect, test } from '@playwright/test';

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
  await expect(guide.getByText('Chapter 1 of 9')).toBeVisible();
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
