// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Session logs: the Logs view and the log viewer, against the mock core's logs
 * (`src/lib/ipc/mockLogs.ts`: Windows PowerShell sessions recorded through ConPTY, one resized
 * while it ran and one still recording, SSH sessions on two hosts, a Mosh and a Telnet session,
 * an unfinished serial console and an old log without a kind, on two devices).
 */
import AxeBuilder from '@axe-core/playwright';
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
  // The app, not only the lock screen gone (the app may still be loading).
  await expect(page.getByRole('main')).toBeVisible();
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
  await page
    .getByRole('button', { name: /Windows PowerShell/ })
    .filter({ hasNotText: 'Recording' })
    .click();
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

test('deletes all logs but the bookmarked and recording ones', async ({ page }) => {
  await unlock(page);
  await openLogs(page);
  await page.getByRole('button', { name: 'Delete all logs' }).click();
  const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'));
  await expect(dialog.getByText(/7 logs will be deleted/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Delete all logs' }).click();
  await expect(page.getByText('7 logs deleted')).toBeVisible();
  await expect(page.getByText('2 logs', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /web-staging/ })).toHaveCount(1);
  await expect(page.getByRole('button', { name: /Windows PowerShell/ })).toHaveText(/Recording/);
  await expect(page.getByRole('button', { name: /ttyUSB0/ })).toHaveCount(0);
  // Nothing left to delete.
  await expect(page.getByRole('button', { name: 'Delete all logs' })).toBeDisabled();
});

test('searches names, comments and the recorded output', async ({ page }) => {
  await unlock(page);
  await openLogs(page);
  const search = page.getByRole('searchbox', { name: 'Search' });
  // Only in a comment.
  await search.fill('upgrade');
  await expect(page.getByText('1 log', { exact: true })).toBeVisible();
  // Only in the output of two logs, whose matching lines are shown.
  await search.fill('nginx: configuration');
  await expect(page.getByText('1 log', { exact: true })).toBeVisible();
  const matches = page.getByRole('list', { name: 'Matches in web-staging' });
  await expect(matches.getByRole('listitem')).toHaveCount(1);
  await expect(matches).toContainText('test is successful');
  await search.fill('kubectl');
  await expect(page.getByText('1 log', { exact: true })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Matches in api-prod-eu-1' })).toContainText(
    'kubectl',
  );
  await search.fill('no such text anywhere');
  await expect(page.getByText('No matching logs')).toBeVisible();
});

test('keeps a log with its own button beside the row, from the keyboard too', async ({ page }) => {
  await unlock(page);
  await openLogs(page);
  await expect(page.getByText('9 logs', { exact: true })).toBeVisible();
  // Two buttons side by side, not one inside the other.
  const a11y = await new AxeBuilder({ page }).withRules(['nested-interactive']).analyze();
  expect(a11y.violations).toEqual([]);
  const bookmarked = page.getByRole('button', { name: 'Bookmarked', exact: true });
  await bookmarked.click();
  await expect(page.getByText('1 log', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).click();
  // Space presses it, as any button.
  const keep = page.getByRole('button', { name: 'Keep this log' }).first();
  await keep.focus();
  await page.keyboard.press('Space');
  // It asks for a comment first.
  const dialog = page.getByRole('dialog', { name: 'Bookmark this log' });
  await dialog.getByRole('textbox').fill('the outage');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  await bookmarked.click();
  await expect(page.getByText('2 logs', { exact: true })).toBeVisible();
});

test('filters and sorts the logs', async ({ page, isMobile }) => {
  await unlock(page);
  await openLogs(page);
  await expect(page.getByText('9 logs', { exact: true })).toBeVisible();

  const type = page.getByRole('combobox', { name: 'Type' });
  await type.selectOption('mosh');
  await expect(page.getByText('1 log', { exact: true })).toBeVisible();
  await type.selectOption('ssh');
  await expect(page.getByText('3 logs', { exact: true })).toBeVisible();
  const source = page.getByRole('combobox', { name: 'Host or terminal' });
  await source.selectOption({ label: 'web-staging' });
  await expect(page.getByText('2 logs', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Bookmarked', exact: true }).click();
  await expect(page.getByText('1 log', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(page.getByText('9 logs', { exact: true })).toBeVisible();

  // A host's logs over SSH and Mosh.
  await source.selectOption({ label: 'api-prod-eu-1' });
  await expect(page.getByText('2 logs', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await page.getByRole('combobox', { name: 'Device' }).selectOption('laptop');
  await expect(page.getByText('2 logs', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).click();

  // The rows, top to bottom: name and type (from the "type · device" column).
  const order = () =>
    page
      .getByRole('list', { name: 'Logs' })
      .locator(':scope > li')
      .evaluateAll((rows) =>
        rows.map((r) => {
          const name = r.querySelector('.font-medium')?.textContent ?? '';
          const kind = r.querySelector('.sm\\:block')?.textContent.split(' · ')[0] ?? '';
          return `${name} (${kind})`;
        }),
      );
  const sortBy = page.getByRole('combobox', { name: 'Sort by' });
  await expect(sortBy).toHaveValue('newest');
  await expect
    .poll(order)
    .toEqual([
      'Windows PowerShell (Local terminal)',
      'Windows PowerShell (Local terminal)',
      'web-staging (SSH)',
      'web-staging (SSH)',
      'api-prod-eu-1 (Mosh)',
      'api-prod-eu-1 (SSH)',
      '/dev/ttyUSB0 (Serial)',
      'router (Telnet)',
      'zsh (Other)',
    ]);
  await sortBy.selectOption('oldest');
  await expect.poll(async () => (await order())[0]).toBe('zsh (Other)');
  await sortBy.selectOption('source');
  await expect
    .poll(order)
    .toEqual([
      '/dev/ttyUSB0 (Serial)',
      'api-prod-eu-1 (Mosh)',
      'api-prod-eu-1 (SSH)',
      'router (Telnet)',
      'web-staging (SSH)',
      'web-staging (SSH)',
      'Windows PowerShell (Local terminal)',
      'Windows PowerShell (Local terminal)',
      'zsh (Other)',
    ]);
  await sortBy.selectOption('kind');
  await expect
    .poll(order)
    .toEqual([
      'web-staging (SSH)',
      'web-staging (SSH)',
      'api-prod-eu-1 (SSH)',
      'api-prod-eu-1 (Mosh)',
      'router (Telnet)',
      '/dev/ttyUSB0 (Serial)',
      'Windows PowerShell (Local terminal)',
      'Windows PowerShell (Local terminal)',
      'zsh (Other)',
    ]);

  // The order is kept when the Logs view is opened again.
  if (!isMobile) {
    await page.getByRole('button', { name: /^Hosts/ }).click();
    await openLogs(page);
    await expect(sortBy).toHaveValue('kind');
  }
});
