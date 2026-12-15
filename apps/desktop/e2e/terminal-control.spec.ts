// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * `tw` controlling terminals from the command line: `tw run --split` asks first (the dialog
 * names the terminal it was typed in), opens the pane with the label and runs the command;
 * `tw capture` reads it after approval ("Allow for this session" stops asking); a denial is
 * printed where `tw` ran. Against the mock core (`src/lib/ipc/mockControl.ts`).
 */
import { expect, test, type Page } from '@playwright/test';

async function unlock(page: Page) {
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('main')).toBeVisible();
}

/** The terminals on screen. */
const terminals = (page: Page) => page.locator('[data-terminal-slot]').filter({ visible: true });

/** The text of the terminal in tab or pane `id`. */
const textOf = (page: Page, id: string) =>
  page.evaluate(
    (tabId) =>
      (window as unknown as { __terminalText: (id?: string) => string }).__terminalText(tabId),
    id,
  );

async function slotIds(page: Page): Promise<string[]> {
  return terminals(page).evaluateAll((els) =>
    els.map((e) => (e as HTMLElement).dataset.terminalSlot ?? ''),
  );
}

test('tw runs a command in a new pane, after approval, and captures it', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'splits side by side are a desktop and tablet layout');
  await page.goto('/?platform=linux');
  await unlock(page);
  await page.keyboard.press('Control+Shift+t');
  await expect(terminals(page)).toHaveCount(1);
  const [first = ''] = await slotIds(page);
  await expect.poll(() => textOf(page, first), { timeout: 10_000 }).toContain('$');
  await page.locator('.xterm-helper-textarea').first().focus();
  await page.keyboard.type('tw run --split right --label build -- echo built\r');

  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('A command in a terminal wants to act');
  await expect(dialog).toContainText('Asked by tw in the terminal');
  const details = dialog.getByTestId('agent-approval');
  await expect(details).toContainText('Run in new terminal');
  await expect(details).toContainText('A new pane right of it');
  await expect(details).toContainText('echo built');
  // A keystroke meant for the terminal must not approve.
  await expect(dialog.getByRole('button', { name: 'Deny' })).toBeFocused();
  await dialog.getByRole('button', { name: 'Allow once' }).click();
  await expect(dialog).toHaveCount(0);

  // The new pane opens next to the terminal, named after the label, and runs the command.
  await expect(terminals(page)).toHaveCount(2);
  const second = (await slotIds(page)).find((id) => id !== first) ?? '';
  await expect.poll(() => textOf(page, second), { timeout: 10_000 }).toMatch(/^built$/m);
  await expect(page.getByText('build', { exact: true }).first()).toBeVisible();
  // `tw run` printed the new terminal's id where it ran.
  await expect.poll(() => textOf(page, first)).toMatch(/\n[0-9a-f]{8}-[0-9a-f-]{27}\n/);

  // `tw capture` reads it: asked first, then (allowed for this session) not again.
  // Alt+← moves back to the first pane, which takes the keyboard on the next frame.
  await page.keyboard.press('Alt+ArrowLeft');
  // Its own input, not just any terminal's: keys typed before then would go astray.
  await expect(page.locator(`[data-terminal-box="${first}"] .xterm-helper-textarea`)).toBeFocused();
  await page.keyboard.type('tw capture -t build --lines 3\r');
  await expect(dialog).toContainText('Read terminal output');
  await expect(details).toContainText('“build”');
  await dialog.getByRole('button', { name: 'Allow for this session' }).click();
  await expect(dialog).toHaveCount(0);
  const seen = async () => (await textOf(page, first)).match(/^built$/gm)?.length ?? 0;
  await expect.poll(seen).toBeGreaterThan(0);
  const once = await seen();
  await page.keyboard.type('tw capture -t build --lines 3\r');
  await expect.poll(seen).toBe(once * 2);
  await expect(dialog).toHaveCount(0);
});

test('tw says so when the user denies it', async ({ page, isMobile }) => {
  test.skip(isMobile, 'typed with a keyboard');
  await page.goto('/?platform=linux');
  await unlock(page);
  await page.keyboard.press('Control+Shift+t');
  const [first = ''] = await slotIds(page);
  await expect.poll(() => textOf(page, first), { timeout: 10_000 }).toContain('$');
  await page.locator('.xterm-helper-textarea').first().focus();
  await page.keyboard.type('tw run -- whoami\r');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('A command in a terminal wants to act');
  await dialog.getByRole('button', { name: 'Deny' }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => textOf(page, first)).toContain('tw: The user denied this in Termwire.');
  // No terminal opened.
  await expect(terminals(page)).toHaveCount(1);
});

test('tw answers that terminal control is off when the setting is', async ({ page, isMobile }) => {
  test.skip(isMobile, 'typed with a keyboard');
  await page.goto('/?platform=linux');
  await unlock(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'AI agents', exact: true }).click();
  const toggle = page.getByRole('switch', { name: 'Allow tw in terminals' });
  await expect(toggle).toHaveAttribute('data-state', 'checked');
  await toggle.click();
  await expect(toggle).toHaveAttribute('data-state', 'unchecked');
  await page.keyboard.press('Control+Shift+t');
  const [first = ''] = await slotIds(page);
  await expect.poll(() => textOf(page, first), { timeout: 10_000 }).toContain('$');
  await page.locator('.xterm-helper-textarea').first().focus();
  await page.keyboard.type('tw ls\r');
  await expect.poll(() => textOf(page, first)).toContain('terminal control with tw was turned off');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});
