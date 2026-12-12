// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Resuming programs in terminals reopened on start or after closing (`OSC 7577`, see
 * `features/terminal/resume.ts`). The mock core plays the part of the program: its `vim`
 * registers itself (as the core reports a checked record) and clears its record on `:q`.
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
}

/** Locks the vault (from the vault menu on phones, the sidebar elsewhere). */
async function lock(page: Page, isMobile: boolean) {
  if (isMobile) {
    const back = page.getByRole('button', { name: 'Back' }).first();
    if (await back.isVisible()) await back.click();
    await page
      .getByRole('button', { name: /personal/ })
      .first()
      .click();
    await page.getByRole('menuitem', { name: 'Lock vault' }).click();
    return;
  }
  await page.getByRole('tab', { name: 'Home' }).click();
  await page.getByRole('button', { name: 'Lock vault' }).first().click();
}

/** Locks the vault and unlocks it again: the tabs reopen as they would on the next start. */
async function restart(page: Page, isMobile = false) {
  await lock(page, isMobile);
  await unlock(page);
}

/** Unlocks with the terminal settings `settings` and opens a terminal on the router host. */
async function openRouter(page: Page, settings: Record<string, unknown>) {
  await page.goto('/?platform=linux');
  await unlock(page);
  await invoke(page, 'save_settings', { name: 'terminal', value: settings, sync: false });
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .dblclick();
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('Welcome to router');
}

/** Shows the reopened router tab (on the desktop, its tab is not active after unlocking). */
async function showRouter(page: Page, isMobile: boolean) {
  if (isMobile) return;
  await page.getByRole('tab', { name: 'Home' }).click();
  await page
    .getByRole('tablist', { name: 'Tabs' })
    .getByRole('tab', { name: /router/ })
    .click();
}

test('a reopened terminal runs its program again, until the program quits', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page, { restoreTabs: true });
  await page.keyboard.type('vim notes.md\r');
  await expect.poll(() => text(page)).toContain('"notes.md" [mock vim]');
  // The tab is saved with its program shortly after it registered.
  await page.waitForTimeout(2000);
  await page.getByRole('tab', { name: 'Home' }).click();
  await restart(page);
  await showRouter(page, isMobile);

  const note = page.getByTestId('resume-note');
  await expect(note).toContainText('Resumed:');
  await expect(note).toContainText('vim notes.md');
  // Typed at the first prompt, in its directory, as the program itself.
  await expect.poll(() => text(page)).toContain('"notes.md" [mock vim]');
  await page.screenshot({ path: 'test-results/program-resume-note.png' });
  await note.getByRole('button', { name: 'Close' }).click();
  await expect(note).toHaveCount(0);

  // Quitting on purpose clears its record: the next start opens the shell only.
  await page.getByRole('textbox', { name: 'Terminal input' }).focus();
  await page.keyboard.type(':q\r');
  await expect.poll(() => text(page)).not.toContain('[mock vim]');
  await page.waitForTimeout(2000);
  await page.getByRole('tab', { name: 'Home' }).click();
  await restart(page);
  await showRouter(page, isMobile);
  await expect.poll(() => text(page)).toMatch(/deploy@router:~\$\s*$/);
  await page.waitForTimeout(800);
  await expect(page.getByTestId('resume-note')).toHaveCount(0);
  expect(await text(page)).not.toContain('[mock vim]');
});

test('reopening a closed terminal runs its program again', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page, { restoreTabs: true });
  await page.keyboard.type('vim notes.md\r');
  await expect.poll(() => text(page)).toContain('"notes.md" [mock vim]');
  // (The core tells the tab about the program as it registers.)
  await page.waitForTimeout(500);
  const strip = page.getByRole('tablist', { name: 'Tabs' });
  await strip.getByRole('tab', { name: /router/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Close Ctrl+W' }).click();
  // (The program still runs: closing asks first.)
  const ask = page.getByRole('dialog', { name: 'Close this tab?' });
  await ask.getByRole('button', { name: 'Close' }).last().click();
  await expect(ask).toHaveCount(0);
  await expect(strip.getByRole('tab', { name: /router/ })).toHaveCount(0);

  await page.keyboard.press('Control+Alt+Shift+t');
  await expect(strip.getByRole('tab', { name: /router/ })).toHaveCount(1);
  const note = page.getByTestId('resume-note');
  await expect(note).toContainText('Resumed:');
  await expect(note).toContainText('vim notes.md');
  await expect.poll(() => text(page)).toContain('"notes.md" [mock vim]');
});

test('asks first when the settings say so, and forgets a declined program', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page, { restoreTabs: true, resumeAsk: true });
  await page.keyboard.type('vim todo.txt\r');
  await expect.poll(() => text(page)).toContain('"todo.txt" [mock vim]');
  await page.waitForTimeout(2000);
  await page.getByRole('tab', { name: 'Home' }).click();
  await restart(page);
  await showRouter(page, isMobile);

  const note = page.getByRole('alertdialog', { name: /Resume program\? vim todo\.txt/ });
  await expect(note).toBeVisible();
  await page.screenshot({ path: 'test-results/program-resume-ask.png' });
  // Nothing runs before the answer.
  await expect.poll(() => text(page)).toMatch(/deploy@router:~\$\s*$/);
  await note.getByRole('button', { name: "Don't resume" }).click();
  await expect(note).toHaveCount(0);
  await page.waitForTimeout(800);
  expect(await text(page)).not.toContain('[mock vim]');

  // Declined is gone for good.
  await page.waitForTimeout(1500);
  await page.getByRole('tab', { name: 'Home' }).click();
  await restart(page);
  await showRouter(page, isMobile);
  await expect.poll(() => text(page)).toMatch(/deploy@router:~\$\s*$/);
  await expect(page.getByTestId('resume-note')).toHaveCount(0);
});

test('resumes over SSH on every layout, and the host can turn it off', async ({
  page,
  isMobile,
}) => {
  await page.goto('/?platform=linux');
  await unlock(page);
  await invoke(page, 'save_settings', {
    name: 'terminal',
    value: { restoreTabs: true, resumeAsk: true },
    sync: false,
  });
  const hosts = (await invoke(page, 'list_hosts', {})) as { id: string; label: string }[];
  const router = hosts.find((h) => h.label === 'router');
  expect(router).toBeTruthy();
  const saved = (argv: string[]) => ({
    tabs: [
      {
        kind: 'terminal',
        tab: {
          title: 'router',
          hostId: router?.id,
          protocol: 'ssh',
          resume: { argv, cwd: '/home/deploy', first: false },
        },
      },
    ],
    active: 0,
  });
  // As the last session left them.
  await invoke(page, 'save_settings', {
    name: 'openTabs',
    value: saved(['vim', 'a file with a very long name that does not fit on a phone.md']),
    sync: true,
  });
  await restart(page, isMobile);
  await showRouter(page, isMobile);
  const note = page.getByRole('alertdialog', { name: /Resume program\?/ });
  await expect(note).toBeVisible();
  // It fits the screen, and its buttons are within reach.
  const box = await note.boundingBox();
  const viewport = page.viewportSize();
  expect(box && viewport && box.x >= 0 && box.x + box.width <= viewport.width).toBe(true);
  await page.screenshot({ path: `test-results/program-resume-ask-${String(isMobile)}.png` });
  // And in the dark.
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(note).toBeVisible();
  // The colours change with a short transition.
  await page.waitForTimeout(500);
  await page.screenshot({ path: `test-results/program-resume-ask-dark-${String(isMobile)}.png` });
  await note.getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(page.getByTestId('resume-note')).toContainText('Resumed:');
  await expect.poll(() => text(page)).toContain('[mock vim]');

  // The host says no: nothing is asked or run.
  await invoke(page, 'save_settings', {
    name: 'openTabs',
    value: saved(['vim', 'notes.md']),
    sync: true,
  });
  const host = (
    (await invoke(page, 'list_hosts', {})) as {
      id: string;
      config: { ssh: Record<string, unknown> };
    }[]
  ).find((h) => h.id === router?.id);
  expect(host).toBeTruthy();
  if (!host) return;
  await invoke(page, 'save_host', {
    entity: {
      ...host,
      config: { ...host.config, ssh: { ...host.config.ssh, resumePrograms: 'off' } },
    },
  });
  // Locked right away: the open tab (with its running program) is not saved over the document.
  await restart(page, isMobile);
  await showRouter(page, isMobile);
  await expect.poll(() => text(page)).toMatch(/deploy@router:~\$\s*$/);
  await page.waitForTimeout(800);
  await expect(page.getByTestId('resume-note')).toHaveCount(0);
});

test('the settings show the resume options with reopening tabs', async ({ page, isMobile }) => {
  test.skip(isMobile, 'the settings list is a page of its own on phones');
  await page.goto('/?platform=linux');
  await unlock(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page
    .getByRole('navigation', { name: 'Settings' })
    .getByRole('button', { name: 'General' })
    .click();
  // Tabs reopen by default, with their programs resumed.
  const reopen = page.getByRole('switch', { name: 'Reopen tabs on start' });
  await expect(reopen).toBeChecked();
  const resume = page.getByRole('switch', { name: 'Resume programs' });
  await expect(resume).toBeChecked();
  // Not reopening tabs leaves nothing to resume.
  await reopen.click();
  await expect(resume).toHaveCount(0);
  await reopen.click();
  await expect(resume).toBeChecked();
  await expect(page.getByRole('switch', { name: 'Ask before resuming' })).not.toBeChecked();
  await resume.click();
  await expect(page.getByRole('switch', { name: 'Ask before resuming' })).toHaveCount(0);
});
