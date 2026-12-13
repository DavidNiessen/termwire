// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The quick terminal: Settings → Terminal → Quick terminal, its shortcut in Settings →
 * Shortcuts, and its own window (`?window=quick`), against the mock core
 * (`src/lib/ipc/mockQuick.ts`: `?wayland=1` has no global hotkeys, and another app "has"
 * Ctrl+Alt+T).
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

type HotkeyChoice = { kind: 'default' } | { kind: 'none' } | { kind: 'custom'; keys: string };

interface Status {
  registered: boolean;
  problem: string | null;
  placed: boolean;
  hotkey: string | null;
  defaultHotkey: string;
  settings: {
    enabled: boolean;
    hotkey: HotkeyChoice;
    screen: string;
    hideOnBlur: boolean;
    hideOnEscape: boolean;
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
  const card = page.locator('section[data-settings-card]#quick-terminal');
  await expect(card).toBeVisible();
  return card;
}

/** Settings → Shortcuts → Quick terminal, reached from the Terminal card's button. */
async function openShortcutCard(page: Page): Promise<Locator> {
  const terminalCard = await openCard(page);
  await terminalCard.getByRole('button', { name: 'Change in Shortcuts' }).click();
  const card = page.locator('section[data-settings-card]#quick-terminal-shortcut');
  await expect(card).toBeVisible();
  await expect(card.getByRole('heading', { name: 'Quick terminal' })).toBeVisible();
  return card;
}

async function record(page: Page, card: Locator, keys: string) {
  await card.getByRole('button', { name: /^(Record shortcut|Change)$/ }).click();
  const field = card.getByRole('textbox', { name: 'Press the shortcut, or Escape to cancel' });
  await expect(field).toBeFocused();
  await page.keyboard.press(keys);
}

const savedHotkey = async (page: Page) =>
  ((await invoke(page, 'quick_terminal_status')) as Status).settings.hotkey;

test('sets up the quick terminal and its shortcut', async ({ page, isMobile }) => {
  test.skip(isMobile, 'phones have no quick terminal (see below)');
  await unlock(page, 'platform=linux');
  const terminalCard = await openCard(page);

  // On from the start, with Ctrl+Shift+Space registered; the Terminal card only shows it.
  const enable = terminalCard.getByRole('switch', { name: 'Quick terminal', exact: true });
  await expect(enable).toBeChecked();
  await expect(terminalCard.getByLabel('Shortcut: Ctrl Shift Space')).toBeVisible();
  await expect(
    terminalCard.getByRole('button', { name: /^(Record shortcut|Change)$/ }),
  ).toHaveCount(0);
  const first = (await invoke(page, 'quick_terminal_status')) as Status;
  expect(first.registered).toBe(true);
  expect(first.settings.hotkey).toEqual({ kind: 'default' });
  expect(first.hotkey).toBe('Ctrl+Shift+Space');
  // Turned off: no shortcut; on again: the same one.
  await enable.click();
  await expect(enable).not.toBeChecked();
  await expect(terminalCard.getByText('Shortcut', { exact: true })).toHaveCount(0);
  await enable.click();
  await expect(terminalCard.getByLabel('Shortcut: Ctrl Shift Space')).toBeVisible();

  const card = await openShortcutCard(page);
  await expect(card.getByLabel('Shortcut: Ctrl Shift Space')).toBeVisible();
  // The default: nothing to reset.
  await expect(card.getByRole('button', { name: /^Reset to default/ })).toHaveCount(0);

  // A letter with Shift alone would be taken from typing: refused before saving.
  await record(page, card, 'Shift+KeyQ');
  await expect(card.getByRole('alert')).toContainText('would take the key away from typing');
  await expect(card.getByLabel('Shortcut: Ctrl Shift Space')).toBeVisible();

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
  await expect
    .poll(() => savedHotkey(page))
    .toEqual({ kind: 'custom', keys: 'Ctrl+Alt+Backquote' });

  // Escape cancels a recording and keeps the shortcut.
  await record(page, card, 'Escape');
  await expect(card.getByLabel('Shortcut: Ctrl Alt `')).toBeVisible();

  // Reset goes back to the default, and saves it as the default (not its keys).
  const reset = card.getByRole('button', { name: 'Reset to default (Ctrl+Shift+Space)' });
  await reset.click();
  await expect(card.getByLabel('Shortcut: Ctrl Shift Space')).toBeVisible();
  await expect(reset).toHaveCount(0);
  await expect.poll(() => savedHotkey(page)).toEqual({ kind: 'default' });

  // Removing the shortcut: none, and reset brings the default back.
  await card.getByRole('button', { name: 'Remove shortcut' }).click();
  await expect(card.getByText('Not set')).toBeVisible();
  await expect.poll(() => savedHotkey(page)).toEqual({ kind: 'none' });
  await reset.click();
  await expect(card.getByLabel('Shortcut: Ctrl Shift Space')).toBeVisible();

  // Recording the default keys is the default again.
  await record(page, card, 'Control+Alt+KeyQ');
  await expect(card.getByLabel('Shortcut: Ctrl Alt Q')).toBeVisible();
  await record(page, card, 'Control+Shift+Space');
  await expect.poll(() => savedHotkey(page)).toEqual({ kind: 'default' });
  await expect(reset).toHaveCount(0);

  const a11y = await new AxeBuilder({ page })
    .include('section[data-settings-card]#quick-terminal-shortcut')
    // Every settings card is an h3 under the page's h1 (checked by the app-wide scan).
    .disableRules(['heading-order'])
    .analyze();
  expect(a11y.violations).toEqual([]);

  // The other settings stay in Settings → Terminal.
  const terminal = await openCard(page);
  // Where on the screen and how large is set on the window itself: no such settings.
  await expect(terminal.getByRole('slider')).toHaveCount(0);
  await expect(terminal.getByRole('radio')).toHaveCount(0);
  const screen = terminal.getByRole('combobox', { name: 'Screen' });
  await expect(screen).toHaveValue('last');
  await screen.selectOption('primary');
  await terminal.getByRole('switch', { name: 'Hide when it loses focus' }).click();
  // Never moved: nothing to reset.
  await expect(terminal.getByRole('button', { name: 'Reset to centre' })).toBeDisabled();
  const profile = terminal.getByRole('combobox', { name: 'Profile' });
  const second = await profile.locator('option').nth(1).getAttribute('value');
  expect(second).toBeTruthy();
  await profile.selectOption(second ?? '');

  await expect
    .poll(async () => ((await invoke(page, 'quick_terminal_status')) as Status).settings)
    .toEqual({
      enabled: true,
      hotkey: { kind: 'default' },
      screen: 'primary',
      hideOnBlur: false,
      hideOnEscape: true,
    });
  // The profile is the vault's (with its profiles), not a setting of the device.
  await expect
    .poll(
      async () =>
        (
          (await invoke(page, 'get_settings', { name: 'terminalProfiles' })) as {
            quickProfile?: string | null;
          } | null
        )?.quickProfile,
    )
    .toBe(second);
  const status = (await invoke(page, 'quick_terminal_status')) as Status;
  expect(status.registered).toBe(true);

  const a11yTerminal = await new AxeBuilder({ page })
    .include('section[data-settings-card]#quick-terminal')
    .disableRules(['heading-order'])
    .analyze();
  expect(a11yTerminal.violations).toEqual([]);

  // The command palette can show it.
  await page.keyboard.press('Control+Shift+P');
  await page.getByRole('option', { name: 'Show quick terminal' }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Win).__mockQuick.calls()))
    .toContain('toggle');
});

test('starts on Ctrl+Space on Windows', async ({ page, isMobile }) => {
  test.skip(isMobile, 'phones have no quick terminal');
  await unlock(page, 'platform=windows');
  const card = await openShortcutCard(page);
  await expect(card.getByText(/Use Ctrl, Alt or Win with a key/)).toBeVisible();
  await expect(card.getByLabel('Shortcut: Ctrl Space')).toBeVisible();
  // Termwire's own suggestion list has the same keys: the card says the shortcut wins.
  await expect(card.getByText(/Termwire also uses these keys for: Show suggestions/)).toBeVisible();
  expect(((await invoke(page, 'quick_terminal_status')) as Status).defaultHotkey).toBe(
    'Ctrl+Space',
  );
  await record(page, card, 'Control+Alt+KeyQ');
  await expect(card.getByRole('button', { name: 'Reset to default (Ctrl+Space)' })).toBeVisible();
});

test('names the keys as macOS does', async ({ page, isMobile }) => {
  test.skip(isMobile, 'phones have no quick terminal');
  await unlock(page, 'platform=macos');
  const card = await openShortcutCard(page);
  await expect(card.getByText(/Use Ctrl, Alt or ⌘ with a key/)).toBeVisible();
  // The default reads as a Mac names it.
  await expect(card.getByLabel('Shortcut: ⌃ ⇧ Space')).toBeVisible();
  await record(page, card, 'Meta+KeyQ');
  await expect(card.getByRole('alert')).toContainText('⌘Q is needed by every app');
  await record(page, card, 'Meta+Shift+KeyT');
  await expect(card.getByLabel('Shortcut: ⇧ ⌘ T')).toBeVisible();
  await expect(card.getByRole('button', { name: 'Reset to default (⌃⇧Space)' })).toBeVisible();
});

test('turns the quick terminal on from its shortcut', async ({ page, isMobile }) => {
  test.skip(isMobile, 'phones have no quick terminal');
  await unlock(page, 'platform=linux');
  const terminalCard = await openCard(page);
  await terminalCard.getByRole('switch', { name: 'Quick terminal', exact: true }).click();
  await page.getByRole('button', { name: 'Shortcuts', exact: true }).click();
  const card = page.locator('section[data-settings-card]#quick-terminal-shortcut');
  await expect(card.getByText('The quick terminal is off')).toBeVisible();
  await card.getByRole('button', { name: 'Turn it on' }).click();
  await expect(card.getByText('The quick terminal is off')).toHaveCount(0);
  await expect
    .poll(async () => ((await invoke(page, 'quick_terminal_status')) as Status).registered)
    .toBe(true);
});

test('explains the fallback on Wayland', async ({ page, isMobile }) => {
  test.skip(isMobile, 'phones have no quick terminal');
  await unlock(page, 'platform=linux&wayland=1');
  const terminalCard = await openCard(page);
  await expect(
    terminalCard.getByRole('switch', { name: 'Quick terminal', exact: true }),
  ).toBeChecked();
  await expect(terminalCard.getByText(/Set in your desktop’s keyboard settings/)).toBeVisible();
  // The compositor chooses where windows appear: no screen to pick, the size is still kept.
  await expect(terminalCard.getByText('Your desktop chooses where windows appear.')).toBeVisible();
  await expect(terminalCard.getByRole('combobox', { name: 'Screen' })).toHaveCount(0);
  await expect(terminalCard.getByText(/It keeps its size; your desktop chooses/)).toBeVisible();

  const card = await openShortcutCard(page);
  await expect(card.getByText('Set the shortcut in your desktop’s settings')).toBeVisible();
  await expect(card.getByText('/usr/bin/termwire --toggle-quick')).toBeVisible();
  await expect(card.getByRole('button', { name: /^(Record shortcut|Change)$/ })).toHaveCount(0);
  await card.getByRole('button', { name: 'Copy command' }).click();
  await expect(page.getByText('Command copied')).toBeVisible();
});

test('phones have no quick terminal', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'the phone layout');
  await unlock(page, '');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Terminal', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Behaviour' }).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Quick terminal' })).toHaveCount(0);
  // Nor a shortcut for one.
  await page.getByRole('button', { name: 'Shortcuts', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Leader key' })).toBeVisible();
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

test('Esc at an empty prompt hides the quick terminal; programs and typed commands keep it', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'a desktop window');
  await page.goto('/?window=quick&platform=linux');
  await expect(page.getByText('Termwire is locked')).toBeVisible();
  await invoke(page, 'vault_unlock', {
    name: 'personal',
    request: { method: 'password', password: 'password' },
  });
  await page.evaluate(() => (window as unknown as Win).__mockQuick.shown());
  await expect(page.locator('[data-quick-terminal] .xterm-helper-textarea')).toBeFocused();
  await expect.poll(() => terminalText(page), { timeout: 10_000 }).toContain('$');
  const hides = async () =>
    (await page.evaluate(() => (window as unknown as Win).__mockQuick.calls())).filter(
      (c) => c === 'hide',
    ).length;

  // A command being typed keeps Esc.
  await page.keyboard.type('echo typed');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  expect(await hides()).toBe(0);
  await page.keyboard.press('Control+U');

  // So does a full-screen program.
  await page.keyboard.type('vim notes.txt');
  await page.keyboard.press('Enter');
  await expect.poll(() => terminalText(page)).toContain('[mock vim]');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  expect(await hides()).toBe(0);
  await page.keyboard.type(':q');
  await page.keyboard.press('Enter');
  await expect.poll(() => terminalText(page)).not.toContain('[mock vim]');

  // At the empty prompt, Esc hides it, as the shortcut does.
  await expect.poll(() => terminalText(page)).toMatch(/\$\s*$/);
  await page.keyboard.press('Escape');
  await expect.poll(hides).toBe(1);

  // Turned off in the settings: Esc goes to the shell.
  await page.evaluate(() =>
    (window as unknown as Win).__mockQuick.configure({ hideOnEscape: false }),
  );
  await page.waitForTimeout(300);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  expect(await hides()).toBe(1);
});

test('a small quick terminal on a desktop has no touch key bar', async ({ page, isMobile }) => {
  test.skip(isMobile, 'a desktop window');
  // Made as small as a phone's screen: still a desktop with a keyboard.
  await page.setViewportSize({ width: 420, height: 320 });
  await page.goto('/?window=quick&platform=linux');
  await expect(page.getByText('Termwire is locked')).toBeVisible();
  await invoke(page, 'vault_unlock', {
    name: 'personal',
    request: { method: 'password', password: 'password' },
  });
  await page.evaluate(() => (window as unknown as Win).__mockQuick.shown());
  await expect(page.locator('[data-quick-terminal] .xterm')).toBeVisible();
  await expect.poll(() => terminalText(page), { timeout: 10_000 }).toContain('$');
  await expect(page.getByRole('toolbar', { name: 'Terminal keys' })).toHaveCount(0);
});

test('the quick terminal’s window moves by its grab bar and resizes from its edges', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'a desktop window');
  await page.goto('/?window=quick&platform=linux');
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
