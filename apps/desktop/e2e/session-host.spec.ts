// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Local terminals that keep running in the session host while the vault is locked or the app
 * is closed (see `docs/guide/terminal.md`). The mock core plays the host: its terminals keep
 * their output and reattach with it; locking and unlocking stands for quitting and starting.
 */
import { expect, test, type Page } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.freeze(Object.prototype);
  });
});

const text = (page: Page) =>
  page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());

const invoke = (page: Page, cmd: string, args: Record<string, unknown>) =>
  page.evaluate(
    ([c, a]) =>
      (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Promise<unknown> };
        }
      ).__TAURI_INTERNALS__.invoke(c, a),
    [cmd, args] as const,
  );

async function unlock(page: Page) {
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByLabel('Master password')).toHaveCount(0);
}

/** Locks the vault and unlocks it again: as quitting Termwire and starting it again. */
async function restart(page: Page) {
  await page.getByRole('tab', { name: 'Home' }).click();
  await page.getByRole('button', { name: 'Lock vault' }).first().click();
  await unlock(page);
}

/** Unlocks with "Reopen tabs on start" on and opens a local terminal that prints `marker`. */
async function openLocal(page: Page, marker: string) {
  await page.goto('/?platform=linux');
  await unlock(page);
  await expect(page.getByRole('button', { name: /router/ }).first()).toBeVisible();
  await invoke(page, 'save_settings', {
    name: 'terminal',
    value: { restoreTabs: true },
    sync: false,
  });
  await page.keyboard.press('Control+Shift+t');
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('Welcome to localhost');
  await page.keyboard.type(`echo ${marker}\r`);
  await expect.poll(() => text(page)).toMatch(new RegExp(`^${marker}$`, 'm'));
}

async function openGeneralSettings(page: Page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page
    .getByRole('navigation', { name: 'Settings' })
    .getByRole('button', { name: 'General' })
    .click();
}

test('a reopened tab attaches to its terminal, which kept running', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openLocal(page, 'before-the-lock');
  const before = (await invoke(page, 'session_host_list', {})) as { id: string }[];
  expect(before).toHaveLength(1);
  await restart(page);
  await page.getByRole('tablist', { name: 'Tabs' }).getByRole('tab', { name: /^Bash/ }).click();

  // The same shell: what it showed before, and no second start (or saved copy) of it.
  await expect.poll(() => text(page)).toMatch(/^before-the-lock$/m);
  expect(await invoke(page, 'session_host_list', {})).toEqual([
    expect.objectContaining({ id: before[0]?.id, attached: true }),
  ]);
  await expect(page.getByText(/Restored from the session/)).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Terminal input' }).focus();
  await page.keyboard.type('echo after-attaching\r');
  await expect.poll(() => text(page)).toMatch(/^after-attaching$/m);

  // Settings → General lists it, shown in a tab.
  await openGeneralSettings(page);
  const list = page.getByRole('list', { name: 'Background terminals' });
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await expect(list.getByText('In a tab')).toBeVisible();
  await page.screenshot({ path: 'test-results/session-host-settings.png' });
  await list.getByRole('button', { name: /^Show / }).click();
  await expect(page.getByRole('textbox', { name: 'Terminal input' })).toBeVisible();
  await expect.poll(() => text(page)).toMatch(/^after-attaching$/m);
});

test('background terminals can be opened in a tab and ended', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openLocal(page, 'left-running');
  // As if its tab had not been saved: after the restart no tab shows it.
  await invoke(page, 'delete_settings', { name: 'openTabs' });
  await restart(page);
  await expect(page.getByRole('tablist', { name: 'Tabs' }).getByRole('tab')).toHaveCount(1);

  await openGeneralSettings(page);
  const list = page.getByRole('list', { name: 'Background terminals' });
  const row = list.getByRole('listitem');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('/home/you');
  await expect(row).toContainText(/started/);
  await expect(row.getByText('In a tab')).toHaveCount(0);
  await row.getByRole('button', { name: /^Open .* in a tab$/ }).click();
  await expect.poll(() => text(page)).toMatch(/^left-running$/m);

  // Ended from the list (asked first): its tab sees it end.
  await openGeneralSettings(page);
  await expect(row.getByText('In a tab')).toBeVisible();
  // Narrow windows: the row and its buttons stay within the window.
  await page.setViewportSize({ width: 700, height: 900 });
  await expect(row).toBeVisible();
  const overflow = await row.evaluate((li) => {
    const vw = document.documentElement.clientWidth;
    return [...li.querySelectorAll('button')].some((b) => b.getBoundingClientRect().right > vw + 1);
  });
  expect(overflow).toBe(false);
  await page.screenshot({ path: 'test-results/session-host-narrow.png' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await row.getByRole('button', { name: /^End / }).click();
  const confirm = page.getByRole('dialog', { name: 'End this terminal?' });
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: 'End terminal' }).click();
  await expect(page.getByText('No terminals are running in the background.')).toBeVisible();
  await page.getByRole('tablist', { name: 'Tabs' }).getByRole('tab', { name: /^Bash/ }).click();
  await expect.poll(() => text(page)).toContain('Session closed');
});

test('a terminal that ended meanwhile gives its reopened tab a new shell', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openLocal(page, 'gone-soon');
  await page.getByRole('tab', { name: 'Home' }).click();
  await page.getByRole('button', { name: 'Lock vault' }).first().click();
  // It ends while the app is closed (or the computer restarted).
  await page.evaluate(() =>
    (window as unknown as { __mockHostedEndAll: () => void }).__mockHostedEndAll(),
  );
  await unlock(page);
  await page.getByRole('tablist', { name: 'Tabs' }).getByRole('tab', { name: /^Bash/ }).click();
  await expect.poll(() => text(page)).toContain('has ended. Starting a new one.');
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('Welcome to localhost');
  await page.getByRole('textbox', { name: 'Terminal input' }).focus();
  await page.keyboard.type('echo new-shell\r');
  await expect.poll(() => text(page)).toMatch(/^new-shell$/m);
});

test('the screen drawn again on attaching reports no port, but new output does', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openLocal(page, 'started');
  // A server that keeps running in the session host while Termwire is closed.
  await page.keyboard.type('serve Local: http://localhost:5173/\r');
  const notice = page.getByTestId('port-notice');
  await expect(notice).toContainText('Port 5173 is listening', { timeout: 10_000 });
  await restart(page);
  await page.getByRole('tablist', { name: 'Tabs' }).getByRole('tab', { name: /^Bash/ }).click();
  await expect.poll(() => text(page)).toMatch(/^Local: http:\/\/localhost:5173\/$/m);
  await page.getByRole('textbox', { name: 'Terminal input' }).focus();
  await page.keyboard.press('Control+c');
  await page.keyboard.type('echo attached-again\r');
  await expect.poll(() => text(page)).toMatch(/^attached-again$/m);
  await expect(notice).toHaveCount(0);
  await page.keyboard.type('serve Example app listening on port 8080\r');
  await expect(notice).toContainText('Port 8080 is listening', { timeout: 10_000 });
});

test('the setting sits with reopening tabs, on desktops only', async ({ page, isMobile }) => {
  test.skip(isMobile, 'the settings list is a page of its own on phones');
  await page.goto('/?platform=linux');
  await unlock(page);
  await openGeneralSettings(page);
  const keep = page.getByRole('switch', {
    name: 'Keep local terminals running when Termwire closes',
  });
  // Tabs reopen by default, and local terminals keep running for them.
  const reopen = page.getByRole('switch', { name: 'Reopen tabs on start' });
  await expect(reopen).toBeChecked();
  await expect(keep).toBeChecked();
  await reopen.click();
  await expect(keep).toHaveCount(0);
  await reopen.click();
  await expect(keep).toBeChecked();
  await expect(page.getByText('No terminals are running in the background.')).toBeVisible();
});

test('phones and tablets running mobile systems show none of it', async ({ page }) => {
  await page.goto('/?platform=android');
  await unlock(page);
  // The sidebar's button on tablets, the navigation's tab on phones.
  await page
    .getByRole('button', { name: 'Settings', exact: true })
    .or(page.getByRole('tab', { name: /^Settings/ }))
    .first()
    .click();
  await page.getByRole('searchbox', { name: 'Search settings' }).fill('reopen');
  // On by default.
  await expect(page.getByRole('switch', { name: 'Reopen tabs on start' })).toBeChecked();
  await expect(page.getByRole('switch', { name: 'Resume programs' })).toBeVisible();
  await expect(
    page.getByRole('switch', { name: 'Keep local terminals running when Termwire closes' }),
  ).toHaveCount(0);
  await expect(page.getByText('Background terminals')).toHaveCount(0);
});
