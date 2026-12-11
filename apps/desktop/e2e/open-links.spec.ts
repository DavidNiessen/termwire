// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * `tw open URL` opens links in the browser of the device: a server asks first, with the whole
 * link on screen (Cancel, Open, Open and allow for this host, or always for a saved host);
 * other schemes are refused without asking; a local shell does not ask; the settings turn it
 * off and list the hosts that never ask. The dialog fits phones in light and dark. Against the
 * mock core (`src/lib/ipc/mockControl.ts`), which records the links it opened.
 */
import { expect, test, type Page } from '@playwright/test';

const text = (page: Page) =>
  page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());

const opened = (page: Page) =>
  page.evaluate(() => [
    ...(window as unknown as { __mockOpenedLinks: string[] }).__mockOpenedLinks,
  ]);

async function unlock(page: Page) {
  await page.goto('/?platform=linux');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('main')).toBeVisible();
}

/** Opens a terminal on the router host (shell integration on). */
async function openRouter(page: Page) {
  await unlock(page);
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .dblclick();
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('Welcome to router');
}

test('a server asks before it opens a link; allowed for the host, it no longer asks', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'typed with a keyboard');
  await openRouter(page);
  await page.keyboard.type('tw open https://GitHub.com/login/device?code=AB-12\r');

  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('router wants to open a link');
  await expect(dialog).toContainText('Asked by tw in the terminal');
  const body = dialog.getByTestId('link-approval');
  // Where it goes, and the whole link as the browser gets it.
  await expect(body).toContainText('github.com');
  await expect(body).toContainText('https://github.com/login/device?code=AB-12');
  // A keystroke meant for the terminal must not open it.
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await expect(dialog.getByRole('button', { name: 'Open', exact: true })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await expect
    .poll(() => text(page))
    .toContain('tw: The link was not opened: the user cancelled it in Termwire.');
  expect(await opened(page)).toEqual([]);

  // Asked again, and allowed for this host: opened, and the next link opens at once.
  await page.keyboard.type('tw open https://github.com/login/device\r');
  await dialog.getByRole('button', { name: 'Open and allow for this host' }).click();
  await expect.poll(() => opened(page)).toEqual(['https://github.com/login/device']);
  // `tw URL` is `tw open URL`.
  await page.keyboard.type('tw https://grafana.example/d/abc\r');
  await expect
    .poll(() => opened(page))
    .toEqual(['https://github.com/login/device', 'https://grafana.example/d/abc']);
  await expect(dialog).toHaveCount(0);
});

test('other schemes and bad links are refused without asking', async ({ page, isMobile }) => {
  test.skip(isMobile, 'typed with a keyboard');
  await openRouter(page);
  await page.keyboard.type('tw open file:///etc/passwd\r');
  await expect
    .poll(() => text(page))
    .toContain(
      'tw: tw open: only http, https and mailto links open in the browser, not file: links',
    );
  await page.keyboard.type('tw open https://github.com@evil.example/\r');
  await expect
    .poll(() => text(page))
    .toContain('links with a user name or password in them are not opened');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await opened(page)).toEqual([]);
});

test('a local shell opens links without asking', async ({ page, isMobile }) => {
  test.skip(isMobile, 'local shells are a desktop feature');
  await unlock(page);
  await page.keyboard.press('Control+Shift+t');
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('$');
  await page.locator('.xterm-helper-textarea').first().focus();
  await page.keyboard.type('tw open http://localhost:5173/\r');
  await expect.poll(() => opened(page)).toEqual(['http://localhost:5173/']);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('always allowing a host is kept in the settings, which can undo it or turn links off', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'typed with a keyboard');
  await openRouter(page);
  await page.keyboard.type('tw open https://example.com/a\r');
  const dialog = page.getByRole('dialog');
  await dialog
    .getByRole('checkbox', { name: 'Always allow links from router on this device' })
    .check();
  // One button opens and keeps it.
  await expect(dialog.getByRole('button', { name: 'Open and allow for this host' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Open and always allow' }).click();
  await expect.poll(() => opened(page)).toEqual(['https://example.com/a']);

  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'AI agents', exact: true }).click();
  const card = page.locator('section').filter({ hasText: 'Links from terminals' });
  await expect(card).toContainText('Hosts that open links without asking');
  await card.getByRole('button', { name: 'Stop allowing router' }).click();
  await expect(card).not.toContainText('Hosts that open links without asking');
  const toggle = card.getByRole('switch', { name: 'Open links from terminals' });
  await toggle.click();
  await expect(toggle).toHaveAttribute('data-state', 'unchecked');
  await expect(card.getByRole('switch', { name: 'Set $BROWSER on servers' })).toBeDisabled();

  await page
    .getByRole('tablist', { name: 'Tabs' })
    .getByRole('tab', { name: /router/ })
    .click();
  await page.locator('.xterm-helper-textarea').first().focus();
  await page.keyboard.type('tw open https://example.com/b\r');
  await expect.poll(() => text(page)).toContain('opening links from terminals was turned off');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await opened(page)).toEqual(['https://example.com/a']);
});

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`${colorScheme} theme`, () => {
    test.use({ colorScheme });

    test('the link dialog fits the screen and shows the notes', async ({ page }) => {
      await unlock(page);
      const long = `https://login.example.com/oauth/authorize?client_id=${'a1b2c3'.repeat(40)}&redirect_uri=http%3A%2F%2Flocalhost%3A8080%2Fcallback`;
      await page.evaluate(
        (urls) =>
          (window as unknown as { __mockLinkRequest: (u: string[]) => string }).__mockLinkRequest(
            urls,
          ),
        [
          long,
          'http://localhost:8080/callback',
          'https://bücher.example/',
          'http://grafana.example/',
        ],
      );
      const dialog = page.getByRole('dialog');
      await expect(dialog).toContainText('web-01 wants to open 4 links');
      const body = dialog.getByTestId('link-approval');
      await expect(body).toContainText('xn--bcher-kva.example');
      await expect(body).toContainText('international letters');
      await expect(body).toContainText('localhost is this device, not web-01');
      await expect(body).toContainText('Not encrypted (http)');
      // Nothing is wider than the dialog, and every button is on screen.
      const overflow = await dialog.evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      const viewport = page.viewportSize() ?? { width: 0, height: 0 };
      for (const name of ['Cancel', 'Open and allow for this host', 'Open all']) {
        const box = await dialog.getByRole('button', { name, exact: true }).boundingBox();
        expect(box, name).not.toBeNull();
        if (box) {
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
          expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
        }
      }
      await page.screenshot({ path: `test-results/link-dialog-${colorScheme}.png` });
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(dialog).toHaveCount(0);
    });
  });
}
