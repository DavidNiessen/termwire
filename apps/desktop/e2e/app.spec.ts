// SPDX-License-Identifier: GPL-3.0-or-later
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

// The Tauri webview runs with `freezePrototype` (tauri.conf.json); a plain browser does not.
// Freeze it here as well, so a dependency that assigns over an inherited `Object.prototype`
// property fails these tests instead of leaving the packaged app with a blank window.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.freeze(Object.prototype);
  });
});

/** A local terminal tab: named after its profile ("Bash" in the Linux mock) once profiles are detected. */
const LOCAL_TAB = /Local|Bash/;

async function unlock(page: Page) {
  await page.goto('/?platform=linux');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('button', { name: /api-prod-eu-1/ }).first()).toBeVisible();
}

/**
 * Reads the text of the selected tab's terminal (`__terminalText()` with no tab joins every
 * terminal's). Empty until that terminal (and the app chunk that reads it) has loaded.
 */
function activeTerminalText(page: Page) {
  return () =>
    page.evaluate(() => {
      const tab = document.querySelector<HTMLElement>(
        '[data-tab-strip] [role="tab"][aria-selected="true"]',
      );
      const read = (window as unknown as { __terminalText?: (tabId: string) => string })
        .__terminalText;
      const id = tab?.dataset.tabId;
      return id && read ? read(id) : '';
    });
}

/** Turns the context bar on (it is off by default). */
async function contextBarOn(page: Page) {
  await page.evaluate(() =>
    (
      window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Promise<unknown> };
      }
    ).__TAURI_INTERNALS__.invoke('save_settings', {
      name: 'terminal',
      value: { contextBar: true },
      sync: false,
    }),
  );
}

test('rejects a wrong master password', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Master password').fill('nope');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('wrong password');
});

test('unlocks the vault and lists hosts and groups', async ({ page }) => {
  await unlock(page);
  await expect(page.getByRole('button', { name: /Production/ }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: /db-prod-eu-1/ }).first()).toBeVisible();
});

test('filters hosts with the omnibox and recognises ssh commands', async ({ page }) => {
  await unlock(page);
  const omnibox = page.getByLabel('Find a host or type ssh user@hostname…');
  await omnibox.fill('nginx');
  await expect(page.getByRole('button', { name: /web-staging/ }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: /db-prod-eu-1/ })).toHaveCount(0);
  await omnibox.fill('ssh root@10.0.0.9 -p 2222');
  await expect(page.getByText('Press Enter to connect to root@10.0.0.9:2222')).toBeVisible();
});

test('opens a terminal session and runs a command', async ({ page, isMobile }) => {
  await unlock(page);
  const card = page.getByRole('button', { name: /router/ }).first();
  if (isMobile) await card.click();
  else await card.dblclick();
  const text = () =>
    page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());
  await expect.poll(text, { timeout: 10_000 }).toContain('Welcome to router');
  await page.keyboard.type('whoami\r');
  await expect.poll(text).toContain('deploy\n');
});

test('suggests completions while typing and inserts one with Tab', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await unlock(page);
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .dblclick();
  const text = () =>
    page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());
  await expect.poll(text, { timeout: 10_000 }).toContain('Welcome to router');
  await page.keyboard.type('git ch');
  const popup = page.getByTestId('autocomplete');
  await expect(popup.getByRole('option', { name: /checkout/ })).toBeVisible();
  await expect(popup.getByRole('option', { name: /cherry-pick/ })).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Tab');
  await expect(popup).toBeHidden();
  await expect.poll(text).toContain('$ git cherry-pick ');
  await page.keyboard.press('Escape');
  await page.keyboard.type('\r');
  await expect.poll(text).toContain('git: command not found');
});

test('shows commands as blocks, searches history and suggests inline', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await unlock(page);
  await contextBarOn(page);
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .dblclick();
  const text = () =>
    page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());
  await expect.poll(text, { timeout: 10_000 }).toContain('Welcome to router');

  // A failing command gets a red card.
  await page.keyboard.type('false\r');
  const card = page.locator('[data-testid="block-card"][data-failed]').first();
  await expect(card).toContainText('false');
  // The context bar shows the directory, the git branch and the last exit status.
  const bar = page.getByTestId('context-bar');
  await expect(bar).toContainText('~');
  await expect(bar).toContainText('main');
  await expect(bar).toContainText('Exit status 1');
  await card.getByTestId('block-card-menu').click();
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem', { name: 'Run again' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();

  // A mistyped command offers the closest installed one.
  await page.locator('.xterm-helper-textarea').first().focus();
  await page.keyboard.type('gti status\r');
  const fix = page.getByTestId('did-you-mean');
  await expect(fix).toContainText('git status');
  await fix.getByRole('button', { name: 'Run' }).click();
  await expect(fix).toBeHidden();
  await expect.poll(text).toContain('$ git status');
  // It ended (while it runs, Ctrl+R is its key).
  await expect(
    page.getByTestId('block-card').filter({ hasText: 'git status' }).last(),
  ).toContainText('git: command not found');

  // Ctrl+R searches the command history.
  await page.locator('.xterm-helper-textarea').first().focus();
  await page.keyboard.press('Control+r');
  const search = page.getByTestId('history-popup');
  await search.getByRole('combobox').fill('nginx');
  await expect(search.getByRole('option', { name: /systemctl status nginx/ })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(search).toBeHidden();
  await expect.poll(text).toContain('$ systemctl status nginx');
  await page.keyboard.press('Control+u');

  // The rest of a matching history command shows in grey; → accepts it.
  await page.keyboard.type('docker co');
  await expect(page.getByTestId('ghost-text')).toHaveText('mpose up -d');
  await page.keyboard.press('ArrowRight');
  await expect.poll(text).toContain('$ docker compose up -d');
});

test('searches the terminal output with a match count', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await unlock(page);
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .dblclick();
  const text = () =>
    page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());
  await expect.poll(text, { timeout: 10_000 }).toContain('Welcome to router');
  // Ctrl+Shift+F is Find in files: the project explorer's search field, not the terminal's.
  await page.keyboard.press('Control+Shift+f');
  const explorer = page.getByRole('complementary', { name: 'Project explorer' });
  await expect(explorer.getByRole('textbox', { name: 'Search files' })).toBeFocused();
  await expect(page.getByRole('textbox', { name: 'Search output' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+f');
  const box = page.getByRole('textbox', { name: 'Search output' });
  await box.fill('router');
  await expect(page.getByText(/^1\/\d+$/)).toBeVisible();
  await page.getByRole('button', { name: 'Regular expression' }).click();
  await box.fill('rout(er|ing)');
  await expect(page.getByText(/^\d+\/\d+$/)).toBeVisible();
  await box.fill('nothing-here');
  await expect(page.getByText('No results')).toBeVisible();
});

test('opens, closes and reopens terminal tabs from the keyboard', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await unlock(page);
  const tabs = page.getByRole('tablist', { name: 'Tabs' });
  await page.keyboard.press('Control+Shift+t');
  await expect(tabs.getByRole('tab', { name: LOCAL_TAB })).toHaveCount(1);
  await page.keyboard.press('Control+Shift+t');
  await expect(tabs.getByRole('tab', { name: LOCAL_TAB })).toHaveCount(2);
  await page.keyboard.press('Control+Shift+w');
  await expect(tabs.getByRole('tab', { name: LOCAL_TAB })).toHaveCount(1);
  await page.keyboard.press('Control+Alt+Shift+t');
  await expect(tabs.getByRole('tab', { name: LOCAL_TAB })).toHaveCount(2);

  // Ctrl+Shift+D splits the tab into panes; Ctrl+W closes the focused pane. The session of
  // the split tab keeps running (its output stays) instead of reconnecting.
  const text = () =>
    page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());
  // The reopened tab's shell starts a moment after the first one: wait for its own prompt (not
  // another tab's greeting), or the first keys typed land before the shell reads them.
  await expect.poll(activeTerminalText(page), { timeout: 10_000 }).toContain('you@localhost:~$');
  await page.keyboard.type('whoami\r');
  // The output of whoami on a line of its own (the prompt line may wrap on narrow screens).
  // This device's mock user is `you` (home /home/you).
  await expect.poll(activeTerminalText(page)).toContain('\nyou\n');
  await page.keyboard.press('Control+Shift+d');
  await expect(page.getByRole('button', { name: /Close pane/ })).toHaveCount(2);
  await page.keyboard.press('Control+Shift+w');
  await expect(page.getByRole('button', { name: /Close pane/ })).toHaveCount(0);
  await expect(tabs.getByRole('tab', { name: LOCAL_TAB })).toHaveCount(2);
  await expect.poll(text).toContain('\nyou\n');
});

test('splits, resizes, rearranges and closes panes', async ({ page, isMobile }) => {
  test.skip(isMobile, 'phones show one pane at a time');
  await unlock(page);
  const tabs = page.getByRole('tablist', { name: 'Tabs' });
  const closeButtons = page.getByRole('button', { name: /Close pane/ });
  const dividers = page.getByRole('separator', { name: 'Resize panes' });
  /** The pane ids in the visible split, and which one has the keyboard. */
  const panes = () =>
    page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('[data-drop-pane]')]
        .filter((el) => el.getBoundingClientRect().width > 0 && el.closest('[aria-hidden="false"]'))
        .map((el) => ({ id: el.dataset.dropPane ?? '', focused: el.dataset.focused === 'true' })),
    );

  await page.keyboard.press('Control+Shift+t');
  await expect(tabs.getByRole('tab', { name: LOCAL_TAB })).toHaveCount(1);
  // Split right, then split the new pane down: one tab, three panes, two dividers.
  await page.keyboard.press('Control+Shift+d');
  await page.keyboard.press('Control+Alt+Shift+d');
  await expect(closeButtons).toHaveCount(3);
  await expect(dividers).toHaveCount(2);
  await expect(tabs.getByRole('tab')).toHaveCount(2); // the Vault and the split
  const [left, topRight, bottomRight] = await panes();
  expect(bottomRight.focused).toBe(true);
  const focusedPane = async () => (await panes()).find((p) => p.focused)?.id;
  // The new pane's terminal has the keyboard (it takes it a moment after the split).
  // (Terminals are drawn in a layer above the panes: compare positions.)
  const keyboardIn = (id: string) =>
    page.evaluate((paneId) => {
      const pane = document.querySelector(`[data-drop-pane="${paneId}"]`)?.getBoundingClientRect();
      const input = document.activeElement;
      if (!pane || !input?.classList.contains('xterm-helper-textarea')) return false;
      const term = input.closest('.xterm')?.getBoundingClientRect();
      if (!term) return false;
      const x = term.left + term.width / 2;
      const y = term.top + term.height / 2;
      return x >= pane.left && x <= pane.right && y >= pane.top && y <= pane.bottom;
    }, id);
  await expect.poll(() => keyboardIn(bottomRight.id)).toBe(true);

  // Alt+arrows move the focus by position.
  await page.keyboard.press('Alt+ArrowUp');
  await expect.poll(focusedPane).toBe(topRight.id);
  await page.keyboard.press('Alt+ArrowLeft');
  await expect.poll(focusedPane).toBe(left.id);

  // Dividers resize with the keyboard, the mouse and back to equal with a double-click.
  const vertical = dividers.first();
  await expect(vertical).toHaveAttribute('aria-valuenow', '50');
  await page.keyboard.press('Alt+Shift+ArrowRight');
  await expect(vertical).toHaveAttribute('aria-valuenow', '55');
  const box = await vertical.boundingBox();
  if (!box) throw new Error('divider not visible');
  // Away from where the other divider meets it.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 4);
  await page.mouse.down();
  await page.mouse.move(box.x - 100, box.y + box.height / 4, { steps: 5 });
  await page.mouse.up();
  await expect(vertical).not.toHaveAttribute('aria-valuenow', '55');
  await vertical.dblclick({ position: { x: 0, y: box.height / 4 } });
  await expect(vertical).toHaveAttribute('aria-valuenow', '50');

  // Maximize the focused pane and restore the split.
  await page.keyboard.press('Control+Shift+Enter');
  await expect(closeButtons.filter({ visible: true })).toHaveCount(1);
  // The maximized pane's header restores the split (its buttons show while it is hovered).
  await page.locator('[data-pane-header]').filter({ visible: true }).hover();
  await page
    .getByRole('button', { name: /^Restore panes/ })
    .filter({ visible: true })
    .click();
  await expect(closeButtons.filter({ visible: true })).toHaveCount(3);

  // A pane moves to a tab of its own from its menu…
  await page
    .getByRole('button', { name: /^Pane actions for (Local|Bash)$/ })
    .first()
    .click();
  await page.getByRole('menuitem', { name: 'Move to new tab' }).click();
  await expect(tabs.getByRole('tab')).toHaveCount(3);
  await expect(closeButtons).toHaveCount(0);
  // …and back into the split by dragging its tab onto a pane's right edge.
  await tabs.getByRole('tab').nth(1).click();
  await expect(closeButtons).toHaveCount(2);
  const tab = await tabs.getByRole('tab').nth(2).boundingBox();
  const target = await page.locator('[data-drop-pane][data-focused]').boundingBox();
  if (!tab || !target) throw new Error('tab or pane not visible');
  await page.mouse.move(tab.x + tab.width / 2, tab.y + tab.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + target.width - 10, target.y + target.height / 2, { steps: 8 });
  await expect(page.getByText('Right', { exact: true })).toBeVisible();
  await page.mouse.up();
  await expect(tabs.getByRole('tab')).toHaveCount(2);
  await expect(closeButtons).toHaveCount(3);

  // Ctrl+W closes the focused pane; the last one turns back into a plain tab.
  await page.keyboard.press('Control+Shift+w');
  await page.keyboard.press('Control+Shift+w');
  await expect(closeButtons).toHaveCount(0);
  await expect(tabs.getByRole('tab', { name: LOCAL_TAB })).toHaveCount(1);
});

test('broadcasts typing to the terminals of a split, not to its other panes', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'covered by the desktop layout');
  await unlock(page);
  const tabs = page.getByRole('tablist', { name: 'Tabs' });
  const appBar = page.getByRole('button', { name: 'Broadcast input' });
  await page.keyboard.press('Control+Shift+t');
  await expect(tabs.getByRole('tab', { name: LOCAL_TAB })).toHaveCount(1);
  // One terminal: nothing to broadcast to.
  await expect(appBar).toHaveCount(0);
  await page.keyboard.press('Control+Shift+d');
  await expect(page.getByRole('button', { name: /Close pane/ })).toHaveCount(2);

  // The app bar button turns it on; each terminal says so and the split's tab turns red.
  await expect(appBar).toHaveAttribute('aria-pressed', 'false');
  await appBar.click();
  await expect(appBar).toHaveAttribute('aria-pressed', 'true');
  const badges = page.locator('[data-broadcast-badge]');
  await expect(badges).toHaveCount(2);
  await expect(tabs.locator('[data-broadcasting]')).toHaveCount(1);

  // A file explorer pane takes no part: no badge, no red outline.
  await page
    .getByRole('button', { name: /^Pane actions for (Local|Bash)$/ })
    .first()
    .click();
  await page.getByRole('menuitem', { name: 'Split right with file explorer' }).click();
  await expect(page.getByRole('button', { name: /Close pane/ })).toHaveCount(3);
  await expect(badges).toHaveCount(2);
  const rings = page.locator('[data-broadcast-ring]');
  await expect(rings).toHaveCount(2);
  // The outline goes all around each terminal pane: over the terminal too (its bottom edge), not
  // only its header.
  // (Hit testing skips what takes no pointer events, so the marks take them for the test.)
  const ringOnTop = await page.evaluate(() => {
    const marks = [...document.querySelectorAll<HTMLElement>('[data-cover] > *')];
    for (const el of marks) el.style.pointerEvents = 'auto';
    const hits = [...document.querySelectorAll<HTMLElement>('[data-terminal-slot]')]
      .filter((slot) => slot.getBoundingClientRect().width > 0)
      .map((slot) => {
        const r = slot.getBoundingClientRect();
        const top = document.elementsFromPoint(r.left + r.width / 2, r.bottom - 0.5)[0];
        // The ring, or the focused pane's edge drawn with it.
        return !!top.closest('[data-cover]')?.querySelector('[data-broadcast-ring]');
      });
    for (const el of marks) el.style.pointerEvents = '';
    return hits;
  });
  expect(ringOnTop).toEqual([true, true]);

  // Typed into one terminal, the text shows in both.
  await page.locator('.xterm-helper-textarea').first().focus();
  await page.keyboard.type('echo zq7');
  // Each terminal of the split shows it.
  const occurrences = () =>
    page.evaluate(
      () =>
        (window as unknown as { __terminalText: () => string }).__terminalText().split('zq7')
          .length - 1,
    );
  await expect.poll(occurrences).toBe(2);
  // A paste of several lines reaches each terminal as one paste: the command edited at each
  // prompt takes it whole, nothing runs and nothing asks.
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData('text/plain', ' \\\n  zq8');
    document
      .querySelector('.terminal-host textarea')
      ?.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
  });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const lines = () =>
    page.evaluate(
      () =>
        (window as unknown as { __terminalText: () => string })
          .__terminalText()
          .split('\n')
          .filter((l) => /^\s+zq8$/.test(l)).length,
    );
  await expect.poll(lines).toBe(2);
  await expect(page.getByTestId('block-card').filter({ hasText: 'zq7' })).toHaveCount(0);

  // The menu of a terminal pane stops it, as does a click on a badge.
  await page
    .getByRole('button', { name: /^Pane actions for (Local|Bash)$/ })
    .first()
    .click();
  await page.getByRole('menuitem', { name: 'Stop broadcasting' }).click();
  await expect(badges).toHaveCount(0);
  await expect(appBar).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('Control+Shift+b');
  await expect(badges).toHaveCount(2);
  await badges.first().click();
  await expect(badges).toHaveCount(0);
});

test('creates a snippet', async ({ page, isMobile }) => {
  test.skip(isMobile, 'covered by the desktop layout');
  await unlock(page);
  await page.getByRole('button', { name: 'Snippets', exact: true }).click();
  await page.getByRole('button', { name: 'New snippet' }).first().click();
  await page.getByLabel('Description').fill('Show uptime');
  await page.getByRole('textbox', { name: 'Script', exact: true }).fill('uptime');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Show uptime').first()).toBeVisible();
});

test('runs a snippet of several lines from the side panel as one command', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'the phone layout has no side panel');
  await unlock(page);
  await page.getByRole('button', { name: 'Snippets', exact: true }).click();
  await page.getByRole('button', { name: 'New snippet' }).first().click();
  await page.getByLabel('Description').fill('Greet');
  await page
    .getByRole('textbox', { name: 'Script', exact: true })
    .fill('echo hello \\\n  world\necho bye');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: 'Hosts', exact: true }).click();
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .dblclick();
  await expect.poll(activeTerminalText(page), { timeout: 10_000 }).toContain('Welcome to router');
  await page.getByRole('button', { name: 'Side panel', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Side panel' });
  const snippet = panel.locator('section').filter({ hasText: 'Greet' });
  // Pasted: the whole script on the prompt, nothing run.
  await snippet.getByRole('button', { name: 'Paste' }).click();
  await expect.poll(activeTerminalText(page)).toContain('echo bye');
  const cards = page.getByTestId('block-card');
  await expect(cards.filter({ hasText: 'echo hello' })).toHaveCount(0);
  // Enter runs it: the continued line with the first, then the next line.
  const hello = cards.filter({ hasText: /echo hello[\s\S]*world[\s\S]*hello world/ });
  const bye = cards.filter({ hasText: 'echo bye' });
  await page.keyboard.press('Enter');
  await expect(hello).toHaveCount(1);
  await expect(bye).toHaveCount(1);
  // Run types and runs it the same way.
  await snippet.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(hello).toHaveCount(2);
  await expect(bye).toHaveCount(2);
  expect(await activeTerminalText(page)()).not.toContain('command not found');
});

test('deletes a snippet package and keeps its snippets', async ({ page, isMobile }) => {
  test.skip(isMobile, 'covered by the desktop layout');
  await unlock(page);
  await page.getByRole('button', { name: 'Snippets', exact: true }).click();
  await page.getByRole('button', { name: 'Maintenance', exact: true }).click();
  await page.getByRole('button', { name: 'Delete package' }).click();
  const confirm = page.getByRole('dialog', { name: 'Delete the package “Maintenance”?' });
  await expect(confirm.getByText('The 2 snippets in it are kept')).toBeVisible();
  await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Maintenance', exact: true })).toHaveCount(0);
  await expect(page.getByText('Disk usage').first()).toBeVisible();
});

test('runs a runbook on two hosts, waits for a confirmation and keeps the log', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'covered by the desktop layout');
  await unlock(page);
  await page.getByRole('button', { name: 'Runbooks', exact: true }).click();
  await page.getByRole('button', { name: 'Run', exact: true }).first().click();
  const start = page.getByRole('dialog', { name: 'Run “Deploy the web app”' });
  await expect(start.getByLabel('branch')).toHaveValue('main');
  await start.getByLabel('branch').fill('release');
  await expect(start.getByText('git pull --ff-only origin release')).toBeVisible();
  await start.getByRole('button', { name: 'Run on 2 hosts' }).click();

  const run = page.getByRole('dialog', { name: 'Deploy the web app' });
  await expect(run.getByRole('alert')).toContainText('Restart the service');
  await expect(
    run.getByRole('button', { name: 'api-prod-eu-1 · Pull the release' }).getByRole('img', {
      name: 'Succeeded',
    }),
  ).toBeVisible();
  await run.getByRole('button', { name: 'Continue' }).click();
  await expect(run.getByText('Succeeded', { exact: true }).first()).toBeVisible();
  await run.getByRole('button', { name: 'web-staging · Health check' }).click();
  await expect(run.getByText('curl -fsS localhost:8080/health')).toBeVisible();
  await run.getByRole('button', { name: 'Close' }).first().click();

  await page.getByRole('button', { name: 'History' }).first().click();
  await expect(page.getByRole('dialog', { name: 'Runs of “Deploy the web app”' })).toContainText(
    '2 hosts',
  );
});

test('creates a runbook and stops a failing run', async ({ page, isMobile }) => {
  test.skip(isMobile, 'covered by the desktop layout');
  await unlock(page);
  await page.getByRole('button', { name: 'Runbooks', exact: true }).click();
  await page.getByRole('button', { name: 'New runbook' }).first().click();
  const editor = page.getByRole('dialog', { name: 'New runbook' });
  await editor.getByLabel('Name', { exact: true }).fill('Check disks');
  await editor.getByLabel('Name of step 1').fill('Fail');
  await editor.getByLabel('Script of step 1').fill('exit 3');
  await editor.getByRole('button', { name: 'Add step' }).click();
  await editor.getByLabel('Name of step 2').fill('Never');
  await editor.getByLabel('Script of step 2').fill('df -h');
  await editor.getByRole('button', { name: 'Save' }).click();

  await page
    .getByText('Check disks')
    .locator('xpath=ancestor::div[contains(@class,"flex-col")][1]')
    .getByRole('button', { name: 'Run', exact: true })
    .click();
  const start = page.getByRole('dialog', { name: 'Run “Check disks”' });
  await start.getByRole('checkbox', { name: 'nas' }).check();
  await start.getByRole('button', { name: 'Run on 1 host' }).click();
  const run = page.getByRole('dialog', { name: 'Check disks' });
  await expect(run.getByText('Failed', { exact: true })).toBeVisible();
  await expect(
    run.getByRole('button', { name: 'nas · Never' }).getByRole('img', { name: 'Skipped' }),
  ).toBeVisible();
});

test('has no serious accessibility violations', async ({ page }) => {
  await unlock(page);
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze();
  const serious = results.violations.filter(
    (v) => v.impact === 'critical' || v.impact === 'serious',
  );
  expect(serious, JSON.stringify(serious, null, 2)).toEqual([]);
});

for (const view of [
  'Keychain',
  'Port Forwarding',
  'Snippets',
  'Runbooks',
  'Known Hosts',
  'Logs',
  'Settings',
]) {
  test(`has no serious accessibility violations in ${view}`, async ({ page }, info) => {
    test.skip(info.project.name !== 'desktop', 'the views are the same on smaller screens');
    await unlock(page);
    await page
      .getByRole('button', { name: new RegExp(`^${view}`) })
      .first()
      .click();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
      .analyze();
    const serious = results.violations.filter(
      (v) => v.impact === 'critical' || v.impact === 'serious',
    );
    expect(serious, JSON.stringify(serious, null, 2)).toEqual([]);
  });
}

test('configures AI agent access and approves an agent action', async ({ page, isMobile }) => {
  test.skip(isMobile, 'agents connect to the desktop app');
  await unlock(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'AI agents', exact: true }).click();
  const toggle = page.getByRole('switch', { name: 'Allow AI agents' });
  await toggle.click();
  await expect(toggle).toHaveAttribute('data-state', 'checked');
  await expect(page.getByTestId('agent-config')).toContainText('claude mcp add');
  await page.getByRole('radio', { name: 'Claude Desktop' }).click();
  await expect(page.getByTestId('agent-config')).toContainText('"mcpServers"');

  await page.evaluate(() =>
    (window as unknown as { __mockAgentRequest: (d: string) => string }).__mockAgentRequest(
      'systemctl restart nginx',
    ),
  );
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('An AI agent wants to act');
  await expect(dialog).toContainText('“Claude Code 2.1”');
  await expect(dialog.getByTestId('agent-approval')).toContainText('systemctl restart nginx');
  // A keystroke meant for a terminal must not approve: focus is on Deny.
  await expect(dialog.getByRole('button', { name: 'Deny' })).toBeFocused();
  await dialog.getByRole('button', { name: 'Allow once' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('run_command').first()).toBeVisible();
  await expect(page.getByText('Done', { exact: true }).first()).toBeVisible();
});

test('recovers a vault with a single-use recovery code', async ({ page, isMobile }) => {
  test.skip(isMobile, 'the settings layout differs on phones');
  await unlock(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Security', exact: true }).click();
  page.on('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'Create recovery codes' }).click();
  // Creating codes needs proof that it is you.
  const proof = page.getByRole('dialog', { name: 'Create recovery codes' });
  await proof.getByLabel('Master password').fill('nope');
  await proof.getByRole('button', { name: 'Create recovery codes' }).click();
  await expect(proof.getByRole('alert')).toContainText('wrong password');
  await proof.getByLabel('Master password').fill('password');
  await proof.getByRole('button', { name: 'Create recovery codes' }).click();
  const dialog = page.getByRole('dialog', { name: 'Your recovery codes' });
  const codes = await dialog
    .getByTestId('recovery-codes')
    .locator('li > span:last-child')
    .allTextContents();
  expect(codes).toHaveLength(8);
  const done = dialog.getByRole('button', { name: 'Done' });
  await expect(done).toBeDisabled();
  await dialog.getByLabel('I have saved these codes somewhere safe').check();
  await done.click();
  await expect(page.getByText('8 unused codes')).toBeVisible();

  await page.getByRole('button', { name: 'Lock vault' }).first().click();
  await page.getByRole('button', { name: /Use a recovery code/ }).click();
  const field = page.getByLabel('Recovery code');
  await field.fill(codes[2].toLowerCase().replace(/-/g, ' '));
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Set a new master password' })).toBeVisible();
  await page.getByLabel('Master password', { exact: true }).fill('a new passphrase');
  await page.getByLabel('Confirm password', { exact: true }).fill('a new passphrase');
  await page.getByRole('button', { name: 'Set new password' }).click();
  await page.getByRole('button', { name: 'Security', exact: true }).click();
  await expect(page.getByText('7 unused codes')).toBeVisible();

  // The code works once.
  await page.getByRole('button', { name: 'Lock vault' }).first().click();
  await page.getByRole('button', { name: /Use a recovery code/ }).click();
  await page.getByLabel('Recovery code').fill(codes[2]);
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('alert').or(page.getByText(/used already/))).toContainText(
    'used already',
  );
});

test('asks for proof before adding a PIN or a security key', async ({ page, isMobile }) => {
  test.skip(isMobile, 'the settings layout differs on phones');
  await unlock(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Security', exact: true }).click();
  await page.getByLabel('PIN', { exact: true }).fill('2468');
  await page.getByLabel('Confirm PIN', { exact: true }).fill('2468');
  await page.getByRole('button', { name: 'Set PIN' }).click();
  const proof = page.getByRole('dialog', { name: 'Set PIN' });
  await proof.getByLabel('Master password').fill('nope');
  await proof.getByRole('button', { name: 'Set PIN' }).click();
  await expect(proof.getByRole('alert')).toContainText('wrong password');
  await proof.getByLabel('Master password').fill('password');
  await proof.getByRole('button', { name: 'Set PIN' }).click();
  await expect(proof).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Change PIN' })).toBeVisible();

  // The new PIN is one of the methods that can prove it is you.
  await page.getByRole('button', { name: 'Add security key' }).click();
  const key = page.getByRole('dialog', { name: 'Add security key' });
  await key.getByLabel('Confirm it is you with').selectOption({ label: 'PIN' });
  await key.getByLabel('PIN', { exact: true }).fill('2468');
  await key.getByRole('button', { name: 'Add security key' }).click();
  await expect(key).toHaveCount(0);
  await expect(page.getByText('Security key added')).toBeVisible();
});

test('deletes a vault only after the user proves they can open it', async ({ page, isMobile }) => {
  test.skip(isMobile, 'the vault switcher is in the desktop sidebar');
  await unlock(page);
  await page.getByRole('button', { name: 'personal, Unlocked: switch vault' }).click();
  await page.getByRole('menuitem', { name: 'Delete this vault…' }).click();
  const dialog = page.getByRole('dialog', { name: /Delete the vault/ });
  const confirm = dialog.getByRole('button', { name: 'Delete vault' });
  await dialog.getByLabel('Type personal to confirm').fill('personal');
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel('Master password', { exact: true }).fill('wrong');
  await confirm.click();
  await expect(dialog.getByRole('alert')).toContainText('wrong password');
  await dialog.getByLabel('Master password', { exact: true }).fill('password');
  await confirm.click();
  await expect(page.getByRole('heading', { name: 'Create your vault' })).toBeVisible();
});

test('offers the local AI once after unlocking', async ({ page, isMobile }) => {
  test.skip(isMobile, 'local terminals and the local AI are desktop features');
  await page.goto('/?platform=linux&aiOffer');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  const offer = page.getByRole('dialog', { name: 'Set up the local AI?' });
  await expect(offer).toBeVisible();
  await offer.getByRole('button', { name: 'No thanks' }).click();
  await expect(offer).toHaveCount(0);
  // Declined: not asked again after locking and unlocking.
  await page.getByRole('button', { name: 'Lock vault' }).first().click();
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await page.waitForTimeout(2000);
  await expect(offer).toHaveCount(0);
});

test('answers a # question inline under the prompt', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await unlock(page);
  await page.evaluate(() =>
    (
      window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Promise<unknown> };
      }
    ).__TAURI_INTERNALS__.invoke('save_settings', {
      name: 'ai',
      value: { enabled: true },
      sync: false,
    }),
  );
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .dblclick();
  const text = () =>
    page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());
  await expect.poll(text, { timeout: 10_000 }).toContain('Welcome to router');

  // While it works, Esc cancels and the question stays on the prompt.
  await page.keyboard.type('# find big files');
  await page.keyboard.press('Enter');
  const panel = page.getByTestId('ai-inline');
  await expect(page.getByTestId('ai-inline-loading')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect.poll(text).toContain('$ # find big files');

  // The answer is pasted onto the prompt in place of the question; Enter runs it.
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('ai-inline-result')).toContainText('Low risk');
  await expect.poll(text).toContain('$ find . -type f -size +100M -exec ls -lh {} +');
  await page.keyboard.press('Enter');
  await expect(panel).toHaveCount(0);
  await expect.poll(text).toContain('find: command not found');

  // A risky command holds back the first Enter; Esc puts the question back.
  await page.keyboard.type('# delete the build folder');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('ai-inline-result')).toContainText('High risk');
  await expect.poll(text).toMatch(/\$ rm -rf \.\/build\s*$/);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toContainText('press Enter again');
  await expect.poll(text).not.toContain('rm: command not found');
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect.poll(text).toMatch(/\$ # delete the build folder\s*$/);
});

test('Ctrl+A selects the typed command and typing replaces it', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await unlock(page);
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .dblclick();
  const text = () =>
    page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());
  await expect.poll(text, { timeout: 10_000 }).toContain('Welcome to router');
  await page.keyboard.type('uname -a');
  await page.keyboard.press('Control+a');
  await page.keyboard.type('whoami\r');
  await expect.poll(text).toContain('deploy\n');
  expect(await text()).not.toContain('Linux router');
});

test('an accent key on macOS sends its character once, and typing leaves nothing behind', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await page.goto('/?platform=macos');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .dblclick();
  const text = () =>
    page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());
  await expect.poll(text, { timeout: 10_000 }).toContain('Welcome to router');
  const textarea = page.locator('.xterm-helper-textarea').first();
  // Capitals and spaces stay in xterm's hidden textarea (xtermjs/xterm.js#6078): emptied after.
  await page.keyboard.type('echo HI ');
  await expect.poll(() => textarea.inputValue()).toBe('');
  // ~ on a German Mac (⌥N, a dead key) and then 7, in the order Safari sends the events.
  const sent = await page.evaluate(async () => {
    const w = window as unknown as {
      __TAURI_INTERNALS__: { invoke: (cmd: string, args: { data?: string }) => Promise<unknown> };
    };
    const writes: string[] = [];
    const invoke = w.__TAURI_INTERNALS__.invoke;
    w.__TAURI_INTERNALS__.invoke = (cmd, args) => {
      if (cmd === 'session_write') writes.push(args.data ?? '');
      return invoke(cmd, args);
    };
    const ta = document.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')!;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const key = (type: string, k: string, code: string, keyCode: number, altKey = false) => {
      const e = new KeyboardEvent(type, { key: k, code, altKey, bubbles: true, cancelable: true });
      Object.defineProperty(e, 'keyCode', { get: () => keyCode });
      ta.dispatchEvent(e);
    };
    const composition = (type: string, data: string) =>
      ta.dispatchEvent(new CompositionEvent(type, { data, bubbles: true }));
    for (let i = 0; i < 2; i++) {
      key('keydown', 'Dead', 'KeyN', 229, true);
      composition('compositionstart', '');
      ta.value += '~';
      composition('compositionupdate', '~');
      await sleep(20);
      key('keyup', 'Dead', 'KeyN', 78, true);
      composition('compositionend', '~');
      key('keydown', '7', 'Digit7', 229);
      ta.value += '7';
      ta.dispatchEvent(
        new InputEvent('input', {
          inputType: 'insertText',
          data: '7',
          bubbles: true,
          composed: true,
        }),
      );
      await sleep(20);
      key('keyup', '7', 'Digit7', 55);
      await sleep(150);
    }
    w.__TAURI_INTERNALS__.invoke = invoke;
    return writes;
  });
  // The app edits the line: the keys stay in it until Enter, which sends the command once.
  expect(sent).toEqual([]);
  await expect.poll(() => textarea.inputValue()).toBe('');
  await expect.poll(text).toContain('echo HI ~7~7');
  await page.keyboard.press('Enter');
  await expect.poll(text).toContain('\nHI ~7~7\n');
});

test('a dead key and a key it does not combine with type both, once, on macOS', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await page.goto('/?platform=macos');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .dblclick();
  const text = () =>
    page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());
  await expect.poll(text, { timeout: 10_000 }).toContain('Welcome to router');
  await page.keyboard.type('echo ');
  // ⌥N (~, a dead key) and then a key, as the macOS web view sends them (xtermjs/xterm.js#5894):
  // the key's keypress carries the accent again, its own character comes with an input event.
  await page.evaluate(async () => {
    const ta = document.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')!;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const fire = (type: string, init: Record<string, unknown>, keyCode: number) => {
      const e = new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init });
      Object.defineProperty(e, 'keyCode', { get: () => keyCode });
      Object.defineProperty(e, 'which', { get: () => keyCode });
      if (type === 'keypress') Object.defineProperty(e, 'charCode', { get: () => keyCode });
      ta.dispatchEvent(e);
    };
    const input = (inputType: string, data: string | null) =>
      ta.dispatchEvent(new InputEvent('input', { inputType, data, bubbles: true, composed: true }));
    const composition = (type: string, data: string) =>
      ta.dispatchEvent(new CompositionEvent(type, { data, bubbles: true }));
    /** ~ and then `key` (`code`, with Shift or not): the web view commits `committed`, then `typed`. */
    const after = async (
      key: string,
      code: string,
      shiftKey: boolean,
      committed: string,
      typed: string,
    ) => {
      fire('keydown', { key: 'Alt', code: 'AltLeft', altKey: true }, 18);
      fire('keydown', { key: 'Dead', code: 'KeyN', altKey: true }, 229);
      composition('compositionstart', '');
      ta.value += '~';
      composition('compositionupdate', '~');
      input('insertCompositionText', '~');
      await sleep(20);
      fire('keyup', { key: 'Dead', code: 'KeyN', altKey: true }, 78);
      fire('keyup', { key: 'Alt', code: 'AltLeft' }, 18);
      if (shiftKey) fire('keydown', { key: 'Shift', code: 'ShiftLeft', shiftKey }, 16);
      fire('keydown', { key, code, shiftKey }, 229);
      ta.value = ta.value.slice(0, -1) + committed;
      composition('compositionend', committed);
      // The rest comes in a later turn of the event loop.
      await sleep(5);
      fire('keypress', { key, code, shiftKey }, committed.charCodeAt(0));
      if (typed) {
        ta.value += typed;
        input('insertText', typed);
      }
      await sleep(20);
      fire('keyup', { key, code, shiftKey }, 55);
      if (shiftKey) fire('keyup', { key: 'Shift', code: 'ShiftLeft' }, 16);
      await sleep(100);
    };
    await after('~/', 'Digit7', true, '~', '/');
    await after(' ', 'Space', false, '~', '');
    await after('ñ', 'KeyN', false, 'ñ', '');
  });
  await expect.poll(text).toContain('echo ~/~ñ');
  await page.keyboard.type('x');
  await page.keyboard.press('Enter');
  await expect.poll(text).toContain('\n~/~ñx\n');
});

test('Shift with the arrows selects in the typed command on macOS', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await page.goto('/?platform=macos');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .dblclick();
  const text = () =>
    page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());
  await expect.poll(text, { timeout: 10_000 }).toContain('Welcome to router');
  // ⇧← by character: typing replaces the selection.
  await page.keyboard.type('whoamiXY');
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Enter');
  await expect.poll(text).toContain('deploy\n');
  // ⌘⇧← to the start of the line.
  await page.keyboard.type('uname -a');
  await page.keyboard.press('Meta+Shift+ArrowLeft');
  await page.keyboard.type('whoami\r');
  await expect.poll(text).toMatch(/deploy\n[^]*deploy\n/);
  expect(await text()).not.toContain('Linux router');
});

test('opens the terminal side panel in a narrow window', async ({ page, isMobile }) => {
  test.skip(isMobile, 'the phone layout has no side panel');
  await page.setViewportSize({ width: 800, height: 700 });
  await unlock(page);
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .dblclick();
  await page.getByRole('button', { name: 'Side panel', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Side panel' });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('heading', { name: 'Snippets' })).toBeVisible();
  await panel.getByRole('button', { name: 'Close' }).click();
  await expect(panel).toHaveCount(0);
});

test('Ctrl+C copies selected text and interrupts otherwise', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await unlock(page);
  // Classic rendering: the interrupted lines stay in the terminal.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search settings' }).fill('block rendering');
  await page.getByRole('switch', { name: 'Block rendering' }).click();
  await page.getByRole('button', { name: 'Hosts', exact: true }).click();
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .dblclick();
  const text = () =>
    page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());
  const interrupts = async () => (await text()).match(/\^C/g)?.length ?? 0;
  await expect.poll(text, { timeout: 10_000 }).toContain('Welcome to router');
  await page.keyboard.type('sleep 10');
  await page.keyboard.press('Control+c');
  await expect.poll(interrupts).toBe(1);

  // A click that moves a little selects only blank cells: Ctrl+C still interrupts.
  const screen = await page.locator('.terminal-host .xterm-screen').boundingBox();
  if (!screen) throw new Error('no terminal');
  await page.mouse.move(screen.x + 300, screen.y + 200);
  await page.mouse.down();
  await page.mouse.move(screen.x + 304, screen.y + 200);
  await page.mouse.up();
  await page.keyboard.press('Control+c');
  await expect.poll(interrupts).toBe(2);
});

test('right-click opens the app menus instead of the browser menu', async ({ page, isMobile }) => {
  test.skip(isMobile, 'right-click is a desktop gesture');
  await unlock(page);
  const omnibox = page.getByLabel('Find a host or type ssh user@hostname…');
  await omnibox.fill('nginx');
  await omnibox.selectText();
  await omnibox.click({ button: 'right' });
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem', { name: 'Copy' })).toBeEnabled();
  await menu.getByRole('menuitem', { name: 'Cut' }).click();
  await expect(omnibox).toHaveValue('');

  await page
    .getByRole('button', { name: /router/ })
    .first()
    .dblclick();
  const text = () =>
    page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());
  await expect.poll(text, { timeout: 10_000 }).toContain('Welcome to router');
  await page.locator('.vp-live').click({ button: 'right' });
  await expect(menu.getByRole('menuitem', { name: 'Copy' })).toBeDisabled();
  await menu.getByRole('menuitem', { name: 'Find…' }).click();
  await expect(page.getByRole('textbox', { name: 'Search output' })).toBeVisible();
});

test('searches the settings of every section', async ({ page, isMobile }) => {
  test.skip(isMobile, 'checked on the desktop layout');
  await unlock(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const search = page.getByRole('searchbox', { name: 'Search settings' });
  await search.fill('blinking');
  await expect(page.getByRole('switch', { name: 'Blinking cursor' })).toBeVisible();
  await expect(page.getByText('Copy on select')).toBeHidden();
  await search.fill('recovery');
  await expect(page.getByRole('button', { name: 'Create recovery codes' })).toBeVisible();
  await search.fill('no such setting');
  await expect(page.getByText('No settings match')).toBeVisible();
  await search.press('Escape');
  // Back to the open section: Appearance, with its tabs.
  await expect(page.getByRole('tab', { name: 'Themes' })).toBeVisible();
});

test('selects part of the command with Shift and replaces or cuts it', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await unlock(page);
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .dblclick();
  const text = () =>
    page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());
  await expect.poll(text, { timeout: 10_000 }).toContain('Welcome to router');
  // Shift+Home selects back to the start; typing replaces the selection.
  await page.keyboard.type('zzz');
  await page.keyboard.press('Shift+Home');
  await page.keyboard.type('whoami\r');
  await expect.poll(text).toContain('deploy\n');
  // Shift+← three times selects "yyy"; Ctrl+X cuts it.
  await page.keyboard.type('yyy');
  for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Control+x');
  await page.keyboard.type('uptime\r');
  await expect.poll(text).toContain('load average');
  const all = await text();
  expect(all).not.toContain('zzz');
  expect(all).not.toContain('yyyuptime');
});

test('reaches the vault menu, palette, file explorer and session tools from a phone', async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, 'checks the phone layout');
  await unlock(page);
  const nav = page.getByRole('navigation', { name: 'Main navigation' });

  // Vault switcher with lock, create, restore and pair.
  await page
    .getByRole('button', { name: /personal/ })
    .first()
    .click();
  await expect(page.getByRole('menuitem', { name: 'Lock vault' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Pair with another device' })).toBeVisible();
  await page.keyboard.press('Escape');

  // Command palette from the top bar.
  await page.getByRole('button', { name: 'Command palette' }).click();
  await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
  await page.keyboard.press('Escape');

  // File explorers are session tabs, opened from the new-tab flow of Connections.
  await expect(nav.getByRole('button')).toHaveCount(3);
  await nav.getByRole('button', { name: /Connections/ }).click();
  await page.getByRole('button', { name: 'New tab', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'New tab' })
    .getByRole('button', { name: 'File explorer on this device' })
    .click();
  const files = page.getByRole('region', { name: 'This device' });
  await expect(files.getByRole('option', { name: /^Documents/ })).toBeVisible();
  // Split: one pane at a time, switched from the bar above them.
  await files.getByRole('button', { name: 'Split', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Split right', exact: true }).click();
  const panes = page.getByRole('tablist', { name: 'Panes' });
  await expect(panes.getByRole('tab')).toHaveCount(2);
  await panes.getByRole('tab').nth(1).click();
  await page
    .getByRole('region', { name: 'This device' })
    .filter({ visible: true })
    .getByRole('button', { name: 'Close pane' })
    .click();
  await expect(panes).toHaveCount(0);
  // The session bar's back button (the pane has one of its own for the folder history).
  await page.getByRole('button', { name: 'Back' }).first().click();
  await expect(page.getByRole('button', { name: /^This device: you/ })).toBeVisible();
  await nav.getByRole('button', { name: /Home/ }).click();

  // A session: tab actions and the side panel (as a sheet).
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .click();
  await page.getByRole('button', { name: 'Tab actions' }).click();
  await expect(page.getByRole('menuitem', { name: 'Split right' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Rename tab' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Side panel' }).click();
  await expect(page.getByRole('dialog', { name: 'Side panel' })).toBeVisible();
  await expect(page.getByPlaceholder('Search snippets')).toBeVisible();
});

test('keeps every vault section within the phone screen', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'checks the phone layout');
  await unlock(page);
  for (const name of [
    'Hosts',
    'Keychain',
    'Port Forwarding',
    'Snippets',
    'Runbooks',
    'Known Hosts',
    'Logs',
  ]) {
    await page.getByRole('tab', { name: new RegExp(`^${name}`) }).click();
    const overflow = await page.evaluate(() => {
      const vw = document.documentElement.clientWidth;
      return [...document.querySelectorAll('main button')]
        .filter((el) => !el.closest('[role=tablist], [aria-hidden=true]'))
        .some((el) => el.getBoundingClientRect().right > vw + 1);
    });
    expect(overflow, `${name} has buttons off screen`).toBe(false);
  }
});

test('number settings keep what is typed until it is done', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await unlock(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search settings' }).fill('font');
  // The terminal's (the editor has a font size of its own further down).
  const size = page.getByLabel('Font size', { exact: true }).first();
  // Typed key by key: `1` on the way to `16` must not jump to the smallest size.
  await size.click();
  await size.press('Control+a');
  await page.keyboard.type('16');
  await expect(size).toHaveValue('16');
  await size.blur();
  await expect(size).toHaveValue('16');
  // Out of range is brought into range when the field is left.
  await size.click();
  await size.press('Control+a');
  await page.keyboard.type('99');
  await size.blur();
  await expect(size).toHaveValue('32');
});

test('the inline AI answer stays inside the terminal at the bottom', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await unlock(page);
  await contextBarOn(page);
  await page.evaluate(() =>
    (
      window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Promise<unknown> };
      }
    ).__TAURI_INTERNALS__.invoke('save_settings', {
      name: 'ai',
      value: { enabled: true },
      sync: false,
    }),
  );
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .dblclick();
  const text = () =>
    page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());
  await expect.poll(text, { timeout: 10_000 }).toContain('Welcome to router');
  // Enough output that the prompt is on the last row.
  await page.keyboard.insertText(`printf '${'line\\n'.repeat(80)}'`);
  await page.keyboard.press('Enter');
  await expect.poll(text).toMatch(/line\n\S*deploy@router/);
  await page.keyboard.type('# find big files');
  await page.keyboard.press('Enter');
  // While it works the panel is a single row, which fitted over the context bar.
  await expect(page.getByTestId('ai-inline-loading')).toBeVisible();
  const overlap = await page.evaluate(() => {
    const panel = document.querySelector('[data-placement]')?.getBoundingClientRect();
    const bar = document.querySelector('[data-testid="context-bar"]')?.getBoundingClientRect();
    return panel && bar ? panel.bottom - bar.top : null;
  });
  expect(overlap).not.toBeNull();
  expect(overlap ?? 1).toBeLessThanOrEqual(0);
  // It is under the prompt, not over the output above it: the terminal moved up to make room.
  const below = await page.evaluate(() => {
    const panel = document.querySelector('[data-placement]')?.getBoundingClientRect();
    const cursor = document.querySelector('.xterm-helper-textarea')?.getBoundingClientRect();
    return panel && cursor ? panel.top - cursor.top : null;
  });
  expect(below).not.toBeNull();
  expect(below ?? 0).toBeGreaterThan(0);
  const live = page.locator('.vp-live');
  await expect(live).toHaveAttribute('style', /translateY\(-/);
  // Closing it gives the room back.
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('ai-inline-loading')).toBeHidden();
  await expect(live).not.toHaveAttribute('style', /translateY/);
});

test('resets a changed shortcut, one at a time or all at once', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await unlock(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Shortcuts', exact: true }).click();
  const add = page.getByRole('button', { name: 'Add a shortcut for New terminal tab' });
  const reset = page.getByRole('button', { name: 'Reset to default' });
  const added = page.getByRole('button', { name: 'Remove Mod+Alt+N' });
  await add.click();
  await page.keyboard.press('Control+Alt+n');
  await expect(added).toHaveCount(1);
  await expect(reset).toHaveCount(1);
  await reset.click();
  await expect(added).toHaveCount(0);
  await expect(reset).toHaveCount(0);

  await add.click();
  await page.keyboard.press('Control+Alt+n');
  await expect(added).toHaveCount(1);
  await page.getByRole('button', { name: 'Reset all shortcuts' }).click();
  await expect(added).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Reset all shortcuts' })).toHaveCount(0);
});

test('scrolls the tab bar with the mouse wheel, with or without Shift', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'phones list tabs instead of a tab bar');
  await unlock(page);
  await page.setViewportSize({ width: 900, height: 700 });
  const strip = page.locator('[data-tab-strip]');
  // A few tabs show their titles; more shrink to their icons before the bar scrolls.
  for (let i = 0; i < 3; i++) await page.keyboard.press('Control+Shift+t');
  await expect(strip.getByRole('tab')).toHaveCount(3);
  await expect(strip.getByRole('tab').first().locator('span').first()).toBeVisible();
  // Then the bar scrolls: tabs are opened until it does, by a few tabs' width (each tab is a
  // terminal, and opening one is not cheap, so no more than that).
  const overflow = () => strip.evaluate((el) => el.scrollWidth - el.clientWidth);
  for (let n = 4; (await overflow()) < 120; n++) {
    expect(n, 'the tab bar scrolls').toBeLessThanOrEqual(30);
    await page.keyboard.press('Control+Shift+t');
    await expect(strip.getByRole('tab')).toHaveCount(n);
  }
  // The active (newest) tab is in view.
  await expect(strip.getByRole('tab', { selected: true })).toBeInViewport();
  const scrollLeft = () => strip.evaluate((el) => el.scrollLeft);
  await strip.evaluate((el) => {
    el.scrollLeft = 0;
  });
  await strip.hover();
  // The wheel alone…
  await page.mouse.wheel(0, 200);
  await expect.poll(scrollLeft).toBeGreaterThan(0);
  // …and with Shift (sideways), back.
  const before = await scrollLeft();
  await page.keyboard.down('Shift');
  await page.mouse.wheel(0, -200);
  await page.keyboard.up('Shift');
  await expect.poll(scrollLeft).toBeLessThan(before);
});

test('draws the terminals shown last with the GPU, however many tabs are open', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'phones list tabs instead of a tab bar');
  // Ten terminals, most of them drawn with WebGL (in software on a machine without a GPU).
  test.slow();
  // A webview keeps 16 WebGL contexts: a page that creates more loses its oldest. Each terminal
  // drawing with the GPU has one, so no more than 8 draw with it however many are open: two
  // more tabs than that show it (each tab costs a terminal, slow on a busy machine).
  const lost: string[] = [];
  page.on('console', (m) => {
    if (/too many active webgl contexts|webglcontextlost/i.test(m.text())) lost.push(m.text());
  });
  await unlock(page);
  const strip = page.locator('[data-tab-strip]');
  const tabs = strip.getByRole('tab');
  const open = 10;
  for (let n = 1; n <= open; n++) {
    await page.keyboard.press('Control+Shift+t');
    await expect(tabs).toHaveCount(n);
  }
  /** Per terminal (in the order opened): on screen, and drawn with the GPU (not in DOM rows). */
  const renderers = () =>
    page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('[data-terminal-box]')].map((box) => ({
        shown: box.style.visibility === 'visible',
        gpu: box.querySelector('.xterm') !== null && box.querySelector('.xterm-rows') === null,
      })),
    );
  const gpu = (all: { gpu: boolean }[]) => all.filter((r) => r.gpu).length;
  let now = await renderers();
  expect(now).toHaveLength(open);
  // The one on screen and a few shown before it.
  expect(now.at(-1)).toEqual({ shown: true, gpu: true });
  expect(gpu(now)).toBeGreaterThan(1);
  expect(gpu(now)).toBeLessThanOrEqual(8);
  // The first, shown long ago, draws with the GPU again once it is shown.
  expect(now[0].gpu).toBe(false);
  await tabs.first().click();
  await expect.poll(async () => (await renderers())[0]).toEqual({ shown: true, gpu: true });
  now = await renderers();
  expect(gpu(now)).toBeLessThanOrEqual(8);
  // It still has what it showed.
  await expect.poll(activeTerminalText(page)).toContain('$');
  expect(lost).toEqual([]);
});

test('renames a tab from its menu, typing straight into the name', async ({ page, isMobile }) => {
  test.skip(isMobile, 'phones rename from the tab list');
  await unlock(page);
  await page.keyboard.press('Control+Shift+t');
  const tab = page.locator('[data-tab-strip] [role="tab"]').first();
  await expect(tab).toBeVisible();
  await tab.click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Rename/ }).click();
  const input = page.getByRole('textbox', { name: 'Rename tab' });
  // The name field is shown once the menu has closed, and keeps the keyboard.
  await expect(input).toBeFocused();
  await page.keyboard.type('build box');
  await page.keyboard.press('Enter');
  await expect(
    page.locator('[data-tab-strip]').getByRole('tab', { name: /build box/ }),
  ).toBeVisible();
});

test('ctrl+b shows and hides the project explorer from a terminal', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await unlock(page);
  await page.keyboard.press('Control+Shift+t');
  await expect
    .poll(
      () =>
        page.evaluate(() =>
          (window as unknown as { __terminalText: () => string }).__terminalText(),
        ),
      { timeout: 10_000 },
    )
    .toContain('$');
  await page.locator('.xterm-helper-textarea').first().focus();
  const explorer = page.getByRole('complementary', { name: 'Project explorer' });
  // No block selected: Ctrl+B is the explorer's key, as in the editor (a selected block
  // is bookmarked instead).
  await page.keyboard.press('Control+b');
  await expect(explorer).toBeVisible();
  await page.keyboard.press('Control+b');
  await expect(explorer).toBeHidden();
  await expect
    .poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('.xterm'))))
    .toBe(true);
});

test('answers a shell that asks for the cursor before the session is ready', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  // The session's id comes a while after its shell started, and the shell asks where the cursor
  // is first (as some login files do): the terminal's answer must reach it all the same.
  await page.goto('/?platform=macos&prompt=termwire&slowOpen=1');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  // The unlocked app is a chunk loaded after the unlock: it defines `__terminalText` (and
  // handles the key that opens a tab).
  await page.waitForFunction(
    () => typeof (window as { __terminalText?: unknown }).__terminalText === 'function',
  );
  await page.keyboard.press('Meta+t');
  const text = () =>
    page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());
  await expect.poll(text, { timeout: 10_000 }).toContain('Welcome to localhost');
  await expect(
    page.locator('[data-testid="surface-chips"] [data-testid="prompt-chips"]').last(),
  ).toBeVisible();
  await page.keyboard.type('echo hi');
  await expect.poll(text).toMatch(/echo hi\s*$/);
});

test('keeps the window from scrolling past the app', async ({ page }) => {
  await unlock(page);
  // Content taller than the window inside the app, scrolled to and wheeled over, as a block
  // or popup that overflows its pane can be: the app stays put, with nothing below it.
  const offsets = await page.evaluate(async () => {
    const main = document.querySelector('main');
    if (!main) throw new Error('missing main');
    const tall = document.createElement('div');
    tall.style.height = '3000px';
    main.append(tall);
    tall.scrollIntoView({ block: 'end' });
    window.scrollBy(0, 3000);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const root = document.getElementById('root');
    const result = {
      window: window.scrollY,
      document: document.scrollingElement?.scrollTop ?? 0,
      body: document.body.scrollTop,
      root: root?.scrollTop ?? 0,
    };
    tall.remove();
    return result;
  });
  expect(offsets).toEqual({ window: 0, document: 0, body: 0, root: 0 });
});

test('a desktop window as narrow as a phone keeps its window controls', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 640 });
  await unlock(page);
  // The phone layout, with the bar the window is moved and closed by above it.
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible();
  await expect(page.locator('header.drag-region')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Minimize' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Close', exact: true })).toBeVisible();
  // A phone draws its own frame: no such bar there.
  await page.goto('/?platform=android');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible();
  await expect(page.locator('header.drag-region')).toHaveCount(0);
});
