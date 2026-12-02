// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Settings → Editor → Open files with Termwire, against the mock core (`src/lib/ipc/mock.ts`
 * pretends that on Windows the user picked Termwire for Markdown only).
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

// The packaged app freezes Object.prototype (tauri.conf.json).
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.freeze(Object.prototype);
  });
});

async function unlock(page: Page, platform: 'windows' | 'macos' | 'linux') {
  await page.goto(`/?platform=${platform}`);
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('button', { name: /api-prod-eu-1/ }).first()).toBeVisible();
}

async function openCard(page: Page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Editor', exact: true }).click();
  const card = page.locator('section[data-settings-card]', {
    has: page.getByRole('heading', { name: 'Open files with Termwire' }),
  });
  await expect(card).toBeVisible();
  return card;
}

test('registers file types on Windows and points to Default apps', async ({ page, isMobile }) => {
  test.skip(isMobile, 'the settings layout differs on phones');
  await unlock(page, 'windows');
  const card = await openCard(page);

  for (const name of [
    'Text and code',
    'Markdown',
    'Data and config',
    'Images',
    'Video and audio',
    'PDF',
    '“Open with Termwire” for all files',
  ]) {
    await expect(card.getByRole('switch', { name, exact: true })).not.toBeChecked();
  }

  // Termwire is the user's choice for Markdown: the row says so.
  await card.getByRole('switch', { name: 'Markdown', exact: true }).click();
  await expect(card.getByRole('switch', { name: 'Markdown', exact: true })).toBeChecked();
  await expect(card.getByText('Default', { exact: true })).toBeVisible();

  // Windows still opens text files with another app: only the user can change that.
  await card.getByRole('switch', { name: 'Text and code', exact: true }).click();
  await expect(card.getByText(/Windows still opens these files with another app/)).toBeVisible();
  await expect(card.getByRole('button', { name: 'Open Default apps' })).toBeVisible();

  await card.getByRole('switch', { name: '“Open with Termwire” for all files' }).click();
  await expect(
    card.getByRole('switch', { name: '“Open with Termwire” for all files' }),
  ).toBeChecked();

  const a11y = await new AxeBuilder({ page })
    .include('section[data-settings-card]')
    // Every settings card is an h3 under the page's h1 (checked by the app-wide scan).
    .disableRules(['heading-order'])
    .analyze();
  expect(a11y.violations).toEqual([]);

  // Switching off removes the registration and the hint.
  await card.getByRole('switch', { name: 'Text and code', exact: true }).click();
  await expect(card.getByRole('switch', { name: 'Text and code', exact: true })).not.toBeChecked();
  await expect(card.getByText(/Windows still opens these files/)).toHaveCount(0);
});

for (const platform of ['linux', 'macos'] as const) {
  test(`makes Termwire the default on ${platform}`, async ({ page, isMobile }) => {
    test.skip(isMobile, 'the settings layout differs on phones');
    await unlock(page, platform);
    const card = await openCard(page);
    await expect(card.getByRole('switch')).toHaveCount(6);
    await expect(card.getByText('“Open with Termwire” for all files')).toHaveCount(0);
    await expect(card.getByRole('button', { name: 'Open Default apps' })).toHaveCount(0);
    await expect(card.getByText(/gives the files back to the app they had before/)).toBeVisible();
    await card.getByRole('switch', { name: 'Images', exact: true }).click();
    await expect(card.getByRole('switch', { name: 'Images', exact: true })).toBeChecked();
    await card.getByRole('switch', { name: 'Images', exact: true }).click();
    await expect(card.getByRole('switch', { name: 'Images', exact: true })).not.toBeChecked();
  });
}

test('the settings search finds the card', async ({ page, isMobile }) => {
  test.skip(isMobile, 'the settings layout differs on phones');
  await unlock(page, 'linux');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search settings' }).fill('video and audio');
  await expect(page.getByRole('switch', { name: 'Video and audio', exact: true })).toBeVisible();
});
