// SPDX-License-Identifier: GPL-3.0-or-later
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const text = (page: Page) =>
  page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());
const opened = (page: Page) =>
  page.evaluate(() => (window as unknown as { __openedUrls?: string[] }).__openedUrls ?? []);

/** Unlocks the mock vault and opens a terminal on the router host (an SSH host). */
async function openRouter(page: Page, settings?: Record<string, unknown>) {
  await page.goto('/?platform=linux');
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

/**
 * Opens the Ports view of the side panel: from the command palette, or on phones from the side
 * panel's button in the top bar.
 */
async function showPorts(page: Page, isMobile: boolean) {
  if (isMobile) {
    await page.getByRole('button', { name: 'Side panel' }).click();
    await page.getByRole('button', { name: 'Ports', exact: true }).click();
    return;
  }
  await page.getByRole('button', { name: 'Command palette' }).first().click();
  await page.getByRole('combobox').fill('show ports');
  await page.getByRole('option', { name: 'Show ports' }).click();
}

/** Types a command into the terminal (the on-screen keyboard's input on phones). */
async function run(page: Page, command: string) {
  await page.locator('.xterm-helper-textarea').first().focus();
  await page.keyboard.type(`${command}\r`);
}

test('a dev server port is offered, forwarded and opened in one click', async ({
  page,
  isMobile,
}) => {
  await openRouter(page);
  await run(page, 'dev-server');
  const notice = page.getByTestId('port-notice');
  await expect(notice).toBeVisible({ timeout: 10_000 });
  await expect(notice).toContainText('Port 5173 is listening');
  // It does not take the keyboard from the terminal.
  await expect(page.locator('.xterm-helper-textarea').first()).toBeFocused();
  await page.screenshot({ path: `test-results/ports-notice-${test.info().project.name}.png` });

  await notice.getByTestId('port-notice-open').click();
  await expect(notice).toHaveCount(0);
  await expect.poll(() => opened(page)).toContain('http://localhost:5173/');

  // The Ports panel shows it forwarded, beside the host's other listening ports.
  await page.keyboard.press('Control+c');
  await showPorts(page, isMobile);
  const panel = page.getByTestId('ports-panel');
  await expect(panel).toBeVisible();
  const row = panel.locator('[data-testid="port-row"][data-port="5173"]');
  await expect(row).toContainText('Forwarded to localhost:5173');
  await expect(panel.getByRole('region', { name: 'Also listening on router' })).toContainText(
    '5432',
  );
  await page.waitForTimeout(400);
  await page.screenshot({ path: `test-results/ports-panel-${test.info().project.name}.png` });
  const axe = await new AxeBuilder({ page })
    .include('[data-testid="ports-panel"]')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  const serious = axe.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious');
  expect(serious, JSON.stringify(serious, null, 2)).toEqual([]);

  // Copy URL, then stop the forward.
  await row.getByRole('button', { name: 'Copy URL' }).click();
  await expect(page.getByText('Address copied')).toBeVisible();
  await row.getByRole('button', { name: 'Stop' }).click();
  await expect(row).toContainText('Not forwarded');
});

test('a port taken on this device is forwarded to another one, and can become a rule', async ({
  page,
}) => {
  await openRouter(page);
  await run(page, 'serve Example app listening on port 8080');
  const notice = page.getByTestId('port-notice');
  await expect(notice).toContainText('Port 8080 is listening', { timeout: 10_000 });
  // The label opens the Ports panel.
  await notice.getByRole('button', { name: 'Port 8080 is listening' }).click();
  const row = page.locator('[data-testid="port-row"][data-port="8080"]');
  await expect(row).toBeVisible();
  // Not in the host's list: it says so.
  await expect(row).toContainText('Not listening');
  await row.getByRole('button', { name: 'Forward & open' }).click();
  await expect(row).toContainText('Forwarded to localhost:49152');
  await expect(page.getByText(/is forwarded to localhost:49152/)).toBeVisible();
  await expect.poll(() => opened(page)).toContain('http://localhost:49152/');

  await row.getByRole('button', { name: 'Save as rule' }).click();
  await expect(page.getByText('Saved the forwarding rule “router port 8080”')).toBeVisible();
  await expect(row).toContainText('by the rule “router port 8080”');
  await expect(row.getByRole('button', { name: 'Save as rule' })).toHaveCount(0);
});

test('a dismissed port is not offered again, nor a port in a failure', async ({ page }) => {
  await openRouter(page);
  await run(page, 'serve Listening on http://127.0.0.1:4000/app');
  const notice = page.getByTestId('port-notice');
  await expect(notice).toContainText('Port 4000 is listening', { timeout: 10_000 });
  await notice.getByRole('button', { name: 'Dismiss port 4000' }).click();
  await expect(notice).toHaveCount(0);
  // The same port again is not offered again.
  await page.keyboard.press('Control+c');
  await run(page, 'serve Listening on http://127.0.0.1:4000/app');
  await expect
    .poll(async () => (await text(page)).split('127.0.0.1:4000/app').length - 1)
    .toBeGreaterThanOrEqual(3);
  await page.waitForTimeout(300);
  await expect(notice).toHaveCount(0);
  // Failures are not ports that listen.
  await page.keyboard.press('Control+c');
  await run(page, 'serve Error: listen EADDRINUSE: address already in use :::4100');
  await expect.poll(() => text(page)).toContain('EADDRINUSE');
  await page.waitForTimeout(300);
  await expect(notice).toHaveCount(0);
});

test('notices can be turned off, and the panel still lists the ports', async ({
  page,
  isMobile,
}) => {
  await openRouter(page, { notifyPorts: false });
  await run(page, 'serve Listening on http://localhost:4200/');
  await expect.poll(() => text(page)).toContain('localhost:4200');
  await page.waitForTimeout(300);
  await expect(page.getByTestId('port-notice')).toHaveCount(0);
  await showPorts(page, isMobile);
  await expect(page.locator('[data-testid="port-row"][data-port="4200"]')).toBeVisible();
});

test('a port goes with the server that said it, once it stops (#182)', async ({
  page,
  isMobile,
}) => {
  await openRouter(page);
  await run(page, 'serve Example app listening on port 8080');
  const notice = page.getByTestId('port-notice');
  await expect(notice).toContainText('Port 8080 is listening', { timeout: 10_000 });
  // Stopped: the notice goes, and the panel no longer lists it (the host does not listen on
  // it).
  await page.keyboard.press('Control+c');
  await expect(notice).toHaveCount(0);
  await showPorts(page, isMobile);
  await expect(page.getByTestId('ports-panel')).toBeVisible();
  await expect(page.locator('[data-testid="port-row"][data-port="8080"]')).toHaveCount(0);
  // On phones the panel covers the terminal.
  if (isMobile) return;
  // A command that only prints an address (that ended at once) offers nothing.
  await run(page, 'echo Listening on http://localhost:4300/');
  await expect.poll(() => text(page)).toContain('localhost:4300');
  await page.waitForTimeout(300);
  await expect(notice).toHaveCount(0);
});

test('a port its stopped server left running stays listed until it stops too', async ({
  page,
  isMobile,
}) => {
  // The router listens on 5173 (the mock host's own list) after the command ends.
  await openRouter(page);
  await run(page, 'serve Local: http://localhost:5173/');
  const notice = page.getByTestId('port-notice');
  await expect(notice).toContainText('Port 5173 is listening', { timeout: 10_000 });
  await page.keyboard.press('Control+c');
  await expect(notice).toHaveCount(0);
  await showPorts(page, isMobile);
  const panel = page.getByTestId('ports-panel');
  await expect(
    panel.getByRole('region', { name: 'This terminal' }).locator('[data-port="5173"]'),
  ).toBeVisible();
});

test('a local server’s port goes when it stops', async ({ page }) => {
  await page.goto('/?platform=linux');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('button', { name: /router/ }).first()).toBeVisible();
  await page.keyboard.press('Control+Shift+t');
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('Welcome to localhost');
  await run(page, 'serve Server running at http://localhost:3000/');
  const notice = page.getByTestId('port-notice');
  await expect(notice).toContainText('Port 3000 is listening', { timeout: 10_000 });
  await page.keyboard.press('Control+c');
  await expect(notice).toHaveCount(0);
});

test.describe('in the dark', () => {
  test.use({ colorScheme: 'dark' });

  test('the notice and the panel read in a dark theme', async ({ page }, info) => {
    await openRouter(page);
    await run(page, 'serve Server running at http://localhost:3000/');
    const notice = page.getByTestId('port-notice');
    await expect(notice).toContainText('Port 3000 is listening', { timeout: 10_000 });
    await page.screenshot({ path: `test-results/ports-notice-dark-${info.project.name}.png` });
    await notice.getByRole('button', { name: 'Port 3000 is listening' }).click();
    await expect(page.locator('[data-testid="port-row"][data-port="3000"]')).toBeVisible();
    await page.waitForTimeout(400);
    await page.screenshot({ path: `test-results/ports-panel-dark-${info.project.name}.png` });
  });
});
