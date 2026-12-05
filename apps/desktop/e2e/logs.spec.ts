// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Session logs: the Logs view and the log viewer, against the mock core's logs
 * (`src/lib/ipc/mockLogs.ts`: a Windows PowerShell session recorded through ConPTY and resized
 * while it ran, an SSH session and an unfinished serial console).
 */
import { expect, test, type Page } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.freeze(Object.prototype);
  });
});

async function unlock(page: Page) {
  await page.goto('/');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Unlock', exact: true })).toHaveCount(0);
}

async function openLogs(page: Page) {
  // The vault's sections are tabs on a phone.
  await page
    .getByRole('button', { name: 'Logs', exact: true })
    .or(page.getByRole('tab', { name: /^Logs/ }))
    .click();
  await expect(page.getByRole('heading', { name: 'Logs' })).toBeVisible();
}

/** The text on the viewer's terminal, row by row. */
async function screenText(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll('.xterm-rows > div')].map((d) => d.textContent.trimEnd()),
  );
}

test('shows a log at the sizes it was recorded at, across colour scheme changes', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'the log viewer is checked on the desktop');
  await page.emulateMedia({ colorScheme: 'light' });
  await unlock(page);
  await openLogs(page);
  await page.getByRole('button', { name: /Windows PowerShell/ }).click();
  const wide = 'Long output line that only fits after the terminal was made wider: '.padEnd(
    110,
    '=',
  );
  // Written after the session was made 120 columns wide: on one row, not wrapped at 80.
  await expect.poll(() => screenText(page)).toContain(wide);
  // A new colour scheme keeps what the log shows.
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForTimeout(300);
  expect(await screenText(page)).toContain(wide);
  expect(await screenText(page)).toContain('done');
});

test('says when a log did not end cleanly', async ({ page, isMobile }) => {
  test.skip(isMobile, 'the log viewer is checked on the desktop');
  await unlock(page);
  await openLogs(page);
  await page.getByRole('button', { name: /\/dev\/ttyUSB0/ }).click();
  await expect(page.getByText(/did not end cleanly/)).toBeVisible();
  await expect.poll(() => screenText(page)).toContain('U-Boot 2024.01');
});

test('deletes all logs but the bookmarked ones', async ({ page }) => {
  await unlock(page);
  await openLogs(page);
  await page.getByRole('button', { name: 'Delete all logs' }).click();
  const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'));
  await expect(dialog.getByText(/2 logs will be deleted/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Delete all logs' }).click();
  await expect(page.getByText('2 logs deleted')).toBeVisible();
  await expect(page.getByRole('button', { name: /deploy@web-1/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Windows PowerShell/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /ttyUSB0/ })).toHaveCount(0);
  // Nothing left to delete.
  await expect(page.getByRole('button', { name: 'Delete all logs' })).toBeDisabled();
});
