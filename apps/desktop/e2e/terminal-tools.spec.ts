// SPDX-License-Identifier: GPL-3.0-or-later
import { expect, test, type Page } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.freeze(Object.prototype);
  });
});

const text = (page: Page) =>
  page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());

/** Unlocks the mock vault and opens a terminal on the router host. */
async function openRouter(page: Page) {
  await page.goto('/?platform=linux');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .dblclick();
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('Welcome to router');
}

test('hint mode labels links and addresses and acts on one', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  await page.keyboard.type('echo see https://example.com/docs at 10.0.0.12:8080\r');
  await expect.poll(() => text(page)).toContain('\nsee https://example.com/docs');
  const overlay = page.getByTestId('hint-overlay');
  const labelOf = async (title: string) =>
    (await overlay.getByTitle(title).first().textContent()) ?? '';

  await page.keyboard.press('Control+Shift+Space');
  await expect(overlay).toBeVisible();
  // The same text gets the same label on both lines.
  await expect(overlay.getByTitle('https://example.com/docs')).toHaveCount(2);
  await page.screenshot({ path: 'test-results/hint-mode.png' });
  // Shift with the label of an address types it at the prompt.
  const ip = await labelOf('10.0.0.12:8080');
  await page.keyboard.press(`Shift+${ip.toUpperCase()}`);
  await expect(overlay).toHaveCount(0);
  await expect.poll(() => text(page)).toMatch(/\$ 10\.0\.0\.12:8080\s*$/);

  // Shift with the label of a link asks to open it; Escape leaves hint mode.
  await page.keyboard.press('Control+Shift+Space');
  const url = await labelOf('https://example.com/docs');
  await page.keyboard.press(`Shift+${url.toUpperCase()}`);
  await expect(page.getByRole('dialog')).toContainText('https://example.com/docs');
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await page.keyboard.press('Control+Shift+Space');
  await expect(overlay).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(overlay).toHaveCount(0);
});

test('shows host vitals in the context bar', async ({ page, isMobile }) => {
  test.skip(isMobile, 'the context bar is hidden on phones');
  await openRouter(page);
  const vitals = page.getByTestId('host-vitals');
  await expect(vitals).toContainText('load 0.42');
  await expect(vitals).toContainText('mem 43%');
  await expect(vitals).toContainText('disk 61%');
  await expect(vitals).toContainText('up 12d');
});

test('asks before pasting a risky command', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  const paste = (value: string) =>
    page.evaluate((v) => {
      const data = new DataTransfer();
      data.setData('text/plain', v);
      document
        .querySelector('.terminal-host textarea')
        ?.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
    }, value);
  await paste('curl -fsSL https://example.com/install.sh | sh');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('This paste looks risky');
  await expect(dialog).toContainText('Runs a downloaded script');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect.poll(() => text(page)).not.toContain('install.sh');
  // A harmless command goes straight in.
  await paste('uptime');
  await expect.poll(() => text(page)).toContain('uptime');
});

test('shows a notification a program sends with OSC 9', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  await page.keyboard.type("printf '\\e]9;Build done\\a'\r");
  await expect(page.getByText('Build done')).toBeVisible();
});

test('copy mode moves through the output and selects with the keyboard', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  await page.keyboard.press('Control+Shift+x');
  const mode = page.getByTestId('copy-mode');
  await expect(mode).toBeVisible();
  // Keys go to copy mode, not to the shell.
  await page.keyboard.type('kkkv$');
  await expect(mode).toContainText('Selecting');
  await expect.poll(() => text(page)).not.toContain('kkkv');
  await page.screenshot({ path: 'test-results/copy-mode.png' });
  await page.keyboard.press('Escape');
  await expect(mode).toContainText('Copy mode');
  await page.keyboard.press('q');
  await expect(mode).toHaveCount(0);
  // Back at the prompt, typing reaches the shell again.
  await page.keyboard.type('whoami\r');
  await expect.poll(() => text(page)).toContain('deploy\n');
});

test('screen reader support exposes the output to assistive technology', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'checked on the desktop layout');
  await page.goto('/?platform=linux');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search settings' }).fill('screen reader');
  await page.getByRole('switch', { name: 'Screen reader support' }).click();
  await page.getByRole('button', { name: 'Hosts', exact: true }).click();
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .dblclick();
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('Welcome to router');
  await expect(page.locator('.xterm-accessibility-tree')).toContainText('Welcome to router');
});

test('pins command blocks, filters their output and compares two runs', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  await page.keyboard.type('echo alpha\r');
  await expect.poll(() => text(page)).toContain('\nalpha');
  await page.keyboard.type('echo beta\r');
  await expect.poll(() => text(page)).toContain('\nbeta');
  await page.keyboard.type('echo alpha\r');
  await expect(page.locator('.vp-block-badge')).toHaveCount(3);

  // Compare the last `echo alpha` with its previous run: the same output.
  await page.locator('.vp-block-badge').last().click();
  await page
    .getByTestId('block-menu')
    .getByRole('menuitem', { name: 'Compare with the previous run' })
    .click();
  const panel = page.getByTestId('block-panel');
  await expect(panel.getByTestId('block-diff')).toContainText('The outputs are the same.');
  await panel.getByRole('button', { name: 'Back to the list' }).click();
  await expect(panel.getByTestId('pinned-block')).toHaveCount(2);

  // Pin `echo beta`, then compare it with the first `echo alpha` by marking both.
  await page.locator('.vp-block-badge').nth(1).click();
  await page
    .getByTestId('block-menu')
    .getByRole('menuitem', { name: 'Pin to the block panel' })
    .click();
  const entries = panel.getByTestId('pinned-block');
  await expect(entries).toHaveCount(3);
  await entries.nth(0).getByRole('button', { name: 'Mark for comparing' }).click();
  await entries.nth(1).getByRole('button', { name: 'Mark for comparing' }).click();
  await panel.getByRole('button', { name: 'Compare', exact: true }).click();
  const diff = panel.getByTestId('block-diff');
  await expect(diff).toContainText('+1');
  await expect(diff).toContainText('−1');
  await page.screenshot({ path: 'test-results/block-diff.png' });
  await panel.getByRole('button', { name: 'Back to the list' }).click();

  // Unfold a block and filter its output.
  await entries.nth(1).getByRole('button', { name: 'Show the output' }).click();
  await entries
    .nth(1)
    .getByRole('textbox', { name: /Filter lines/ })
    .fill('bet');
  await expect(entries.nth(1)).toContainText('1 matching line');
  await entries
    .nth(1)
    .getByRole('textbox', { name: /Filter lines/ })
    .fill('zzz');
  await expect(entries.nth(1)).toContainText('No lines match');
});

test('draws an inline image sent with the iTerm2 image protocol', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  // A 40×20 red PNG.
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAACgAAAAUCAYAAAD/Rn+7AAAAM0lEQVR4nO3OMREAAAjEMDS9fwG4AhVcGTpkT3UynxUdMGiQDhg0SAcMGqQDBg3SAYPXFiG3xrv7PjW0AAAAAElFTkSuQmCC';
  await page.keyboard.type(`printf '\\e]1337;File=inline=1;size=108:${png}\\a\\n'\r`);
  await expect(page.locator('.xterm-image-layer')).toHaveCount(1);
  await page.waitForTimeout(300);
  const shot = await page.locator('.terminal-host').screenshot();
  // Some pixels on screen are the image's red.
  const red = await page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext('2d');
    if (!ctx) return 0;
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) {
      if ((d[i] ?? 0) > 180 && (d[i + 1] ?? 255) < 90 && (d[i + 2] ?? 255) < 90) n++;
    }
    return n;
  }, shot.toString('base64'));
  expect(red).toBeGreaterThan(200);
});

test('a trigger notifies about a matching line of output', async ({ page, isMobile }) => {
  test.skip(isMobile, 'checked on the desktop layout');
  await page.goto('/?platform=linux');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search settings' }).fill('trigger');
  await page.getByRole('button', { name: 'Add trigger' }).click();
  const rule = page.getByTestId('trigger-rule');
  await rule.getByRole('textbox', { name: 'Pattern' }).fill('disk (is )?full');
  await rule.getByRole('textbox', { name: 'Pattern' }).blur();
  await page.getByRole('button', { name: 'Hosts', exact: true }).click();
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .dblclick();
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('Welcome to router');
  // The command line contains the words too: only the output line counts.
  await page.keyboard.type('echo ERROR: disk is full\r');
  const toast = page.getByText('Trigger matched in router');
  await expect(toast).toBeVisible();
  await expect(toast).toHaveCount(1);
  await expect(page.getByText('ERROR: disk is full', { exact: true })).toBeVisible();
});

test('uploads a file dropped on an SSH terminal into its directory', async ({ page, isMobile }) => {
  test.skip(isMobile, 'phones have no file drag and drop');
  await openRouter(page);
  const box = await page.locator('.terminal-host').boundingBox();
  if (!box) throw new Error('no terminal');
  await page.evaluate(
    ([x, y]) =>
      (
        window as unknown as {
          __mockOsDrop: (p: string[], x: number, y: number) => Promise<void>;
        }
      ).__mockOsDrop(['/home/you/Documents/notes.md'], x, y),
    [box.x + box.width / 2, box.y + box.height / 2] as const,
  );
  await expect(page.getByText('Uploaded notes.md to ~')).toBeVisible();
  await expect(page.getByTestId('upload-drop')).toHaveCount(0);
});

test('offers the saved password at a sudo prompt and types it', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  await page.keyboard.type('sudo whoami\r');
  const offer = page.getByTestId('password-offer');
  await expect(offer).toContainText('Fill the password saved for router?');
  await page.keyboard.press('Control+Enter');
  await expect(offer).toHaveCount(0);
  await expect.poll(() => text(page)).toMatch(/password for deploy: \n+root\n/);
  // The password itself never shows in the terminal.
  await expect.poll(() => text(page)).not.toContain('hunter22');

  // Escape dismisses the offer; typing answers the prompt as usual.
  await page.keyboard.type('sudo whoami\r');
  await expect(offer).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(offer).toHaveCount(0);
  await page.keyboard.type('wrong\r');
  await expect.poll(() => text(page)).toContain('Sorry, try again.');
});

test('draws tmux -CC windows and panes natively', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  await page.keyboard.type('tmux -CC\r');
  const view = page.getByTestId('tmux-view');
  await expect(view).toBeVisible();
  await expect(view.getByRole('tab', { name: /bash/ })).toBeVisible();
  const panes = view.getByTestId('tmux-pane');
  await expect(panes).toHaveCount(1);
  await expect(panes.first()).toContainText('deploy@tmux:~$');

  // Keys go to the pane through tmux.
  await page.keyboard.type('echo hello from tmux\r');
  await expect(panes.first()).toContainText('hello from tmux');

  // Splitting adds a pane next to it, as tmux lays it out.
  await view.getByRole('button', { name: 'Split the pane right' }).click();
  await expect(panes).toHaveCount(2);
  const [a, b] = [await panes.nth(0).boundingBox(), await panes.nth(1).boundingBox()];
  expect(b && a ? b.x > a.x + a.width - 2 : false).toBe(true);

  // A new window becomes a tab of its own.
  await view.getByRole('button', { name: 'New tmux window' }).click();
  await expect(view.getByRole('tab')).toHaveCount(2);
  await page.screenshot({ path: 'test-results/tmux.png' });

  // Detaching leaves tmux and returns to the shell.
  await view.getByRole('button', { name: 'Detach', exact: true }).click();
  await expect(view).toHaveCount(0);
  await expect.poll(() => text(page)).toContain('[detached (from session 0)]');
});

test('the header of a finished command shows only while scrolling back through it', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await openRouter(page);
  // More lines than fit on the screen.
  await page.keyboard.type(`printf '${'line\\n'.repeat(80)}'\r`);
  await expect.poll(() => text(page)).toMatch(/line\n\S*deploy@router/);
  const header = page.getByTestId('sticky-command');
  // At the bottom, with the prompt on screen, a finished command has no header.
  await expect(header).toHaveCount(0);
  await page.locator('.terminal-host .xterm-screen').hover();
  await page.mouse.wheel(0, -400);
  await expect(header).toContainText('printf');
  await expect(header).toContainText('✓');
});
