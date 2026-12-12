// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The quick terminal: Settings → Terminal → Quick terminal, and its own window
 * (`?window=quick`), against the mock core (`src/lib/ipc/mockQuick.ts`: `?wayland=1` has no
 * global hotkeys, and another app "has" Ctrl+Alt+T).
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';

// The packaged app freezes Object.prototype (tauri.conf.json).
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.freeze(Object.prototype);
  });
});

type Win = Window & {
  __terminalText: () => string;
  __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
  __mockQuick: {
    shown: () => Promise<void>;
    hidden: () => Promise<void>;
    vaultLocked: () => Promise<void>;
    calls: () => string[];
    configure: (patch: Record<string, unknown>, placed?: boolean) => void;
  };
};

const terminalText = (page: Page) =>
  page.evaluate(() => (window as unknown as Win).__terminalText());

function invoke(page: Page, cmd: string, args?: unknown): Promise<unknown> {
  return page.evaluate(([c, a]) => (window as unknown as Win).__TAURI_INTERNALS__.invoke(c, a), [
    cmd,
    args,
  ] as const);
}

interface Status {
  registered: boolean;
  problem: string | null;
  placed: boolean;
  settings: {
    enabled: boolean;
    hotkey: string | null;
    screen: string;
    hideOnBlur: boolean;
    profileId: string | null;
  };
}

async function unlock(page: Page, query: string) {
  await page.goto(`/?${query}`);
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('button', { name: /api-prod-eu-1/ }).first()).toBeVisible();
}

async function openCard(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Terminal', exact: true }).click();
  const card = page.locator('section[data-settings-card]', {
    has: page.getByRole('heading', { name: 'Quick terminal' }),
  });
  await expect(card).toBeVisible();
  return card;
}

async function record(page: Page, card: Locator, keys: string) {
  await card.getByRole('button', { name: /^(Record shortcut|Change)$/ }).click();
  const field = card.getByRole('textbox', { name: 'Press the shortcut, or Escape to cancel' });
  await expect(field).toBeFocused();
  await page.keyboard.press(keys);
}

test('sets up the quick terminal and its hotkey', async ({ page, isMobile }) => {
  test.skip(isMobile, 'phones have no quick terminal (see below)');
  await unlock(page, 'platform=linux');
  const card = await openCard(page);

  // On from the start, with Ctrl+Alt+` registered.
  const enable = card.getByRole('switch', { name: 'Quick terminal', exact: true });
  await expect(enable).toBeChecked();
  await expect(card.getByLabel('Shortcut: Ctrl Alt `')).toBeVisible();
  expect(((await invoke(page, 'quick_terminal_status')) as Status).registered).toBe(true);
  // Turned off: no shortcut; on again: the same one.
  await enable.click();
  await expect(enable).not.toBeChecked();
  await expect(card.getByText('Shortcut', { exact: true })).toHaveCount(0);
  await enable.click();
  await expect(card.getByLabel('Shortcut: Ctrl Alt `')).toBeVisible();

  // A letter with Shift alone would be taken from typing: refused before saving.
  await record(page, card, 'Shift+KeyQ');
  await expect(card.getByRole('alert')).toContainText('would take the key away from typing');
  await expect(card.getByLabel('Shortcut: Ctrl Alt `')).toBeVisible();

  // Copy is everyone's.
  await record(page, card, 'Control+KeyC');
  await expect(card.getByRole('alert')).toContainText('needed by every app');

  // Another app has Ctrl+Alt+T: saved, but the OS refused it.
  await record(page, card, 'Control+Alt+KeyT');
  await expect(card.getByRole('alert')).toContainText('could not be registered');
  await expect(card.getByRole('alert')).toContainText('Ctrl+Alt+T');

  await record(page, card, 'Control+Alt+Backquote');
  await expect(card.getByRole('alert')).toHaveCount(0);
  await expect(card.getByLabel('Shortcut: Ctrl Alt `')).toBeVisible();
  // The focus is back on the button the recording started from.
  await expect(card.getByRole('button', { name: 'Change', exact: true })).toBeFocused();

  // Escape cancels a recording and keeps the shortcut.
  await record(page, card, 'Escape');
  await expect(card.getByLabel('Shortcut: Ctrl Alt `')).toBeVisible();

  // Where on the screen and how large is set on the window itself: no such settings.
  await expect(card.getByRole('slider')).toHaveCount(0);
  await expect(card.getByRole('radio')).toHaveCount(0);
  const screen = card.getByRole('combobox', { name: 'Screen' });
  await expect(screen).toHaveValue('last');
  await screen.selectOption('primary');
  await card.getByRole('switch', { name: 'Hide when it loses focus' }).click();
  // Never moved: nothing to reset.
  await expect(card.getByRole('button', { name: 'Reset to centre' })).toBeDisabled();
  const profile = card.getByRole('combobox', { name: 'Profile' });
  const second = await profile.locator('option').nth(1).getAttribute('value');
  expect(second).toBeTruthy();
  await profile.selectOption(second ?? '');

  await expect
    .poll(async () => ((await invoke(page, 'quick_terminal_status')) as Status).settings)
    .toEqual({
      enabled: true,
      hotkey: 'Ctrl+Alt+Backquote',
      screen: 'primary',
      hideOnBlur: false,
      profileId: second,
    });
  const status = (await invoke(page, 'quick_terminal_status')) as Status;
  expect(status.registered).toBe(true);

  const a11y = await new AxeBuilder({ page })
    .include('section[data-settings-card]')
    // Every settings card is an h3 under the page's h1 (checked by the app-wide scan).
    .disableRules(['heading-order'])
    .analyze();
  expect(a11y.violations).toEqual([]);

  // Removing the shortcut keeps the other settings.
  await card.getByRole('button', { name: 'Remove shortcut' }).click();
  await expect(card.getByText('Not set')).toBeVisible();
  await expect
    .poll(async () => ((await invoke(page, 'quick_terminal_status')) as Status).settings.hotkey)
    .toBeNull();

  // The command palette can show it.
  await page.keyboard.press('Control+Shift+P');
  await page.getByRole('option', { name: 'Show quick terminal' }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Win).__mockQuick.calls()))
    .toContain('toggle');
});

test('names the keys as macOS does', async ({ page, isMobile }) => {
  test.skip(isMobile, 'phones have no quick terminal');
  await unlock(page, 'platform=macos');
  const card = await openCard(page);
  await expect(card.getByText(/Use Ctrl, Alt or ⌘ with a key/)).toBeVisible();
  // The default reads as a Mac names it.
  await expect(card.getByLabel('Shortcut: ⌃ ⌥ `')).toBeVisible();
  await record(page, card, 'Meta+KeyQ');
  await expect(card.getByRole('alert')).toContainText('⌘Q is needed by every app');
  await record(page, card, 'Meta+Shift+KeyT');
  await expect(card.getByLabel('Shortcut: ⇧ ⌘ T')).toBeVisible();
});

test('explains the fallback on Wayland', async ({ page, isMobile }) => {
  test.skip(isMobile, 'phones have no quick terminal');
  await unlock(page, 'platform=linux&wayland=1');
  const card = await openCard(page);
  await expect(card.getByRole('switch', { name: 'Quick terminal', exact: true })).toBeChecked();
  await expect(card.getByText('Set the shortcut in your desktop’s settings')).toBeVisible();
  await expect(card.getByText('/usr/bin/termwire --toggle-quick')).toBeVisible();
  await expect(card.getByRole('button', { name: /^(Record shortcut|Change)$/ })).toHaveCount(0);
  await card.getByRole('button', { name: 'Copy command' }).click();
  await expect(page.getByText('Command copied')).toBeVisible();
  // The compositor chooses where windows appear: no screen to pick, the size is still kept.
  await expect(card.getByText('Your desktop chooses where windows appear.')).toBeVisible();
  await expect(card.getByRole('combobox', { name: 'Screen' })).toHaveCount(0);
  await expect(card.getByText(/It keeps its size; your desktop chooses/)).toBeVisible();
});

test('phones have no quick terminal', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'the phone layout');
  await unlock(page, '');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Terminal', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Behaviour' }).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Quick terminal' })).toHaveCount(0);
});

test('the quick terminal’s window: locked, a shell, and a new one after exit', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'a desktop window');
  await page.goto('/?window=quick&platform=linux');
  const calls = () => page.evaluate(() => (window as unknown as Win).__mockQuick.calls());

  // Locked: unlocking happens in the main window.
  await expect(page.getByText('Termwire is locked')).toBeVisible();
  const unlockButton = page.getByRole('button', { name: 'Unlock', exact: true });
  await expect(unlockButton).toBeFocused();
  await unlockButton.click();
  await expect.poll(calls).toContain('openMain');
  await page.keyboard.press('Escape');
  await expect.poll(calls).toContain('hide');

  // Unlocked in the main window; the next show starts a shell with the focus in it.
  await invoke(page, 'vault_unlock', {
    name: 'personal',
    request: { method: 'password', password: 'password' },
  });
  await page.evaluate(() => (window as unknown as Win).__mockQuick.shown());
  const terminal = page.locator('[data-quick-terminal] .xterm');
  await expect(terminal).toBeVisible();
  await expect(page.locator('[data-quick-terminal] .xterm-helper-textarea')).toBeFocused();
  const a11y = await new AxeBuilder({ page }).exclude('.xterm').analyze();
  expect(a11y.violations).toEqual([]);

  // Hidden and shown again: the same shell.
  await expect.poll(() => terminalText(page), { timeout: 10_000 }).toContain('$');
  await page.keyboard.type('echo kept-marker');
  await page.keyboard.press('Enter');
  await expect.poll(() => terminalText(page)).toContain('kept-marker');
  await page.evaluate(() => (window as unknown as Win).__mockQuick.hidden());
  await page.evaluate(() => (window as unknown as Win).__mockQuick.shown());
  await expect(terminal).toBeVisible();
  await expect.poll(() => terminalText(page)).toContain('kept-marker');

  // The shell exits: the window hides, and the next show starts a new shell.
  const hides = (await calls()).filter((c) => c === 'hide').length;
  await page.keyboard.type('exit');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await calls()).filter((c) => c === 'hide').length).toBe(hides + 1);
  await expect(page.locator('[data-quick-terminal] .xterm')).toHaveCount(0);
  await page.evaluate(() => (window as unknown as Win).__mockQuick.shown());
  await expect(page.locator('[data-quick-terminal] .xterm')).toBeVisible();
  await expect.poll(() => terminalText(page), { timeout: 10_000 }).toContain('$');
  expect(await terminalText(page)).not.toContain('kept-marker');

  // Locking closes the shell and shows the lock again.
  await invoke(page, 'vault_lock', { reason: 'auto' });
  await page.evaluate(() => (window as unknown as Win).__mockQuick.vaultLocked());
  await expect(page.getByText('Termwire is locked')).toBeVisible();
  await expect(page.locator('.xterm')).toHaveCount(0);
});

test('the quick terminal’s window moves by its grab bar and resizes from its edges', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'a desktop window');
  await page.goto('/?window=quick&platform=windows');
  const calls = () => page.evaluate(() => (window as unknown as Win).__mockQuick.calls());
  await expect(page.getByText('Termwire is locked')).toBeVisible();

  // The grab bar runs along the whole top, above the pane.
  const bar = page.locator('[data-quick-grab]');
  const barBox = await bar.boundingBox();
  const viewport = page.viewportSize();
  expect(barBox && viewport).toBeTruthy();
  if (!barBox || !viewport) return;
  expect(barBox.x).toBe(0);
  expect(barBox.width).toBe(viewport.width);
  expect(barBox.y).toBe(0);
  const pane = await page.locator('main > div').last().boundingBox();
  expect(pane && pane.y >= barBox.y + barBox.height).toBe(true);

  // A drag on it: the core is told when it starts, and when the button is released.
  await page.mouse.move(barBox.x + barBox.width / 2, barBox.y + barBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(barBox.x + barBox.width / 2 + 40, barBox.y + 60, { steps: 4 });
  await expect(page.locator('html')).toHaveAttribute('data-quick-drag', 'move');
  await page.mouse.up();
  await expect.poll(calls).toEqual(expect.arrayContaining(['drag:move', 'dragEnd']));
  await expect(page.locator('html')).not.toHaveAttribute('data-quick-drag', /.*/);

  // Every edge and corner resizes.
  const grips = await page
    .locator('[data-quick-resize]')
    .evaluateAll((els) => els.map((e) => e.getAttribute('data-quick-resize')));
  expect(grips.sort()).toEqual(
    ['east', 'north', 'northEast', 'northWest', 'south', 'southEast', 'southWest', 'west'].sort(),
  );
  const corner = await page.locator('[data-quick-resize="southEast"]').boundingBox();
  if (!corner) return;
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(calls).toContain('drag:southEast');

  // Another button does not drag.
  const drags = async () => (await calls()).filter((c) => c.startsWith('drag')).length;
  const before = await drags();
  await page.mouse.move(barBox.x + 20, barBox.y + barBox.height / 2);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.up({ button: 'middle' });
  expect(await drags()).toBe(before);
});

test('a moved quick terminal can be put back in the centre', async ({ page, isMobile }) => {
  test.skip(isMobile, 'phones have no quick terminal');
  await unlock(page, 'platform=windows');
  await page.evaluate(() =>
    (window as unknown as Win).__mockQuick.configure({ enabled: true }, true),
  );
  const card = await openCard(page);
  await expect(card.getByText(/Drag the bar at the top of the quick terminal/)).toBeVisible();
  const reset = card.getByRole('button', { name: 'Reset to centre' });
  await expect(reset).toBeEnabled();
  await reset.click();
  await expect(reset).toBeDisabled();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Win).__mockQuick.calls()))
    .toContain('resetPlacement');
});
