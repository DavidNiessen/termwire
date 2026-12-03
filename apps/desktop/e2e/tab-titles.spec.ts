// SPDX-License-Identifier: GPL-3.0-or-later
import { expect, test, type Page } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.freeze(Object.prototype);
  });
});

const text = (page: Page) =>
  page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());

/** Chooses what tabs show in Settings → Terminal. */
async function tabTitle(page: Page, option: string) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search settings' }).fill('tab title');
  await page.getByRole('combobox', { name: 'Tab title' }).selectOption({ label: option });
}

test('names tabs after the host or profile, or what the Tab title setting says', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await page.goto('/?platform=linux');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  const tabs = page.getByRole('tablist', { name: 'Tabs' });

  // An SSH host: its label, even after the shell sets a title (shown on pointing at the tab).
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .dblclick();
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('Welcome to router');
  await page.keyboard.type("printf '\\e]0;deploy@router: /var/log\\a'\r");
  const router = tabs.getByRole('tab', { name: /^router/ });
  await expect(router).toHaveAttribute('title', /deploy@router: \/var\/log/);
  await expect(router).toHaveCount(1);

  // A local shell: its profile's name ("Bash" in the Linux mock).
  await page.keyboard.press('Control+Shift+t');
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('Welcome to localhost');
  await page.keyboard.type("printf '\\e]0;you@localhost: ~/src\\a'\r");
  const local = tabs.getByRole('tab', { name: /^Bash/ });
  await expect(local).toHaveAttribute('title', /you@localhost: ~\/src/);

  // "Shell title": what the shells set.
  await tabTitle(page, 'Shell title');
  await expect(tabs.getByRole('tab', { name: /^deploy@router: \/var\/log/ })).toHaveCount(1);
  await expect(tabs.getByRole('tab', { name: /^you@localhost: ~\/src/ })).toHaveCount(1);

  // A renamed tab keeps its name, whatever the shell sets next and the setting says.
  const shellTab = tabs.getByRole('tab', { name: /^deploy@router/ });
  await shellTab.click();
  await expect(shellTab).toHaveAttribute('aria-selected', 'true');
  await shellTab.dblclick();
  const rename = tabs.getByRole('textbox', { name: 'Rename tab' });
  await rename.fill('Edge');
  await rename.press('Enter');
  const edge = tabs.getByRole('tab', { name: /^Edge/ });
  await edge.click();
  // (The router's terminal was opened first.)
  await page.locator('.xterm-helper-textarea').first().focus();
  await page.keyboard.type("printf '\\e]0;deploy@router: /etc\\a'\r");
  await expect(edge).toHaveAttribute('title', /deploy@router: \/etc/);
  await expect(edge).toHaveCount(1);

  // Back to the default: the profile's name again, and the renamed tab as it was.
  await tabTitle(page, 'Host or profile name');
  await expect(tabs.getByRole('tab', { name: /^Bash/ })).toHaveCount(1);
  await expect(edge).toHaveCount(1);
});

test('split panes and their tab follow the Tab title setting', async ({ page, isMobile }) => {
  test.skip(isMobile, 'phones show one pane at a time');
  await page.goto('/?platform=linux');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  const tabs = page.getByRole('tablist', { name: 'Tabs' });
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .dblclick();
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('Welcome to router');
  await page.keyboard.type("printf '\\e]0;deploy@router: /srv\\a'\r");
  await page.keyboard.press('Control+Shift+d');
  const headers = page.locator('[data-pane-header]');
  await expect(headers).toHaveCount(2);
  await expect(headers.nth(0)).toContainText('router');
  await expect(headers.nth(1)).toContainText('router');
  await expect(tabs.getByRole('tab', { name: /^router/ })).toHaveCount(1);

  // With the shell's titles, the split tab is called after its focused pane.
  await tabTitle(page, 'Shell title');
  await tabs.getByRole('tab', { name: /^router/ }).click();
  await expect(headers.nth(0)).toContainText('deploy@router: /srv');
  // The new pane (focused) has no title of its own from its shell: the host's label.
  await expect(headers.nth(1)).toContainText('router');
  await expect(tabs.getByRole('tab', { name: /^router/ })).toHaveCount(1);
  await headers.nth(0).click();
  await expect(tabs.getByRole('tab', { name: /^deploy@router: \/srv/ })).toHaveCount(1);
});
