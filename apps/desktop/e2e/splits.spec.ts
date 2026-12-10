// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Splits that mix terminals and file explorers: splitting one with the other (pane menus, the
 * title bar's split menu, the shortcuts), dragging a file explorer tab into a terminal's split,
 * the keyboard moving between them, copying between the file explorers of a split, dragging a
 * divider or the explorer's edge (terminals fit once, on release), restoring a
 * mixed split after unlocking, and the phone's pane switcher. Against the mock core
 * (`src/lib/ipc/mockFs.ts`: home `/home/you`, hosts at `/home/deploy`).
 */
import { expect, test, type Locator, type Page } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.freeze(Object.prototype);
  });
});

async function unlock(page: Page) {
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  // The app, not only the lock screen gone (the app may still be loading).
  await expect(page.getByRole('main')).toBeVisible();
}

const tabs = (page: Page) => page.getByRole('tablist', { name: 'Tabs' });
/** The file explorers on screen, in reading order (other tabs stay mounted, hidden). */
const explorers = (page: Page) =>
  page.locator('section[data-explorer-pane]').filter({ visible: true });
const row = (p: Locator, name: string) =>
  p.getByRole('listbox', { name: 'Files' }).getByRole('option', { name: new RegExp(`^${name}`) });
const closeButtons = (page: Page) => page.getByRole('button', { name: /^Close pane/ });
/** The terminals on screen. */
const terminals = (page: Page) => page.locator('[data-terminal-slot]').filter({ visible: true });
const terminalText = (page: Page) =>
  page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());

/** The panes of the split on screen, and which one has the keyboard. */
function panes(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[data-drop-pane]')]
      .filter((el) => el.getBoundingClientRect().width > 0 && el.closest('[aria-hidden="false"]'))
      .map((el) => ({
        kind: el.querySelector('[data-explorer-pane]') ? 'explorer' : 'terminal',
        focused: el.dataset.focused === 'true',
      })),
  );
}

/** Drags with real pointer events (the app does not use HTML5 drag and drop). */
async function drag(page: Page, from: Locator, x: number, y: number, hint: string) {
  const a = await from.boundingBox();
  if (!a) throw new Error('not visible');
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, y, { steps: 8 });
  await expect(page.getByText(hint, { exact: true })).toBeVisible();
  await page.mouse.up();
}

test('splits a terminal with a file explorer and moves the keyboard between them', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  await page.goto('/?platform=linux');
  await unlock(page);
  await page.keyboard.press('Control+Shift+t');
  await expect(terminals(page)).toHaveCount(1);
  await expect.poll(() => terminalText(page), { timeout: 10_000 }).toContain('Welcome');

  // The title bar's split menu offers a file explorer beside a terminal: at its folder.
  await page.getByRole('button', { name: 'Split', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Split right with file explorer' }).click();
  await expect(explorers(page)).toHaveCount(1);
  await expect(row(explorers(page), 'Documents')).toBeVisible();
  await expect(terminals(page)).toHaveCount(1);
  await expect(closeButtons(page)).toHaveCount(2);
  await expect(tabs(page).getByRole('tab')).toHaveCount(2); // the Vault and the split
  expect(await panes(page)).toEqual([
    { kind: 'terminal', focused: false },
    { kind: 'explorer', focused: true },
  ]);

  // The new file explorer has the keyboard: the arrows move through its files.
  const list = explorers(page).getByRole('listbox', { name: 'Files' });
  await expect(list).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(explorers(page).locator('footer')).toContainText('1 of 10 selected');
  // Alt+arrows move between the terminal and the file explorer, as between terminals.
  await page.keyboard.press('Alt+ArrowLeft');
  expect((await panes(page)).map((p) => p.focused)).toEqual([true, false]);
  // The terminal takes the keyboard on the next frame.
  await expect(page.locator('.xterm-helper-textarea:focus')).toHaveCount(1);
  await page.keyboard.type('whoami\r');
  await expect.poll(() => terminalText(page)).toContain('\nyou\n');
  await page.keyboard.press('Alt+ArrowRight');
  await expect(list).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(explorers(page).locator('footer')).toContainText('1 of 10 selected');
  await expect(row(explorers(page), 'Downloads')).toHaveAttribute('aria-selected', 'true');

  // The split shortcut splits the focused file explorer with another one; Ctrl+W closes it.
  await page.keyboard.press('Control+Shift+d');
  await expect(explorers(page)).toHaveCount(2);
  await expect(closeButtons(page)).toHaveCount(3);
  await page.keyboard.press('Control+Shift+w');
  await expect(explorers(page)).toHaveCount(1);

  // The pane menu of a file explorer offers a terminal in the folder it shows.
  await page.getByRole('button', { name: /^Pane actions for This device/ }).click();
  await page.getByRole('menuitem', { name: 'Split down with terminal' }).click();
  await expect(terminals(page)).toHaveCount(2);
  await expect(closeButtons(page)).toHaveCount(3);
  expect(await panes(page)).toEqual([
    { kind: 'terminal', focused: false },
    { kind: 'explorer', focused: false },
    { kind: 'terminal', focused: true },
  ]);

  // Closing the terminals leaves the file explorer as a tab of its own.
  await page.keyboard.press('Control+Shift+w');
  await page.getByRole('button', { name: /^Close pane (Local|Bash)/ }).click();
  await expect(closeButtons(page)).toHaveCount(0);
  await expect(tabs(page).getByRole('tab', { selected: true })).toHaveText(/^This device: you/);
  await expect(row(explorers(page), 'Documents')).toBeVisible();
});

test('drags a file explorer tab onto the edge of a terminal and back out', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'dragging tabs is a desktop gesture');
  await page.goto('/?platform=linux');
  await unlock(page);
  await page.keyboard.press('Control+Shift+t');
  await expect(terminals(page)).toHaveCount(1);
  await page.keyboard.press('Control+Shift+h');
  await expect(row(explorers(page), 'Documents')).toBeVisible();
  const files = tabs(page).getByRole('tab', { name: /^This device/ });
  await tabs(page)
    .getByRole('tab', { name: /Local|Bash/ })
    .click();

  // Onto the right edge of the terminal: a split with the file explorer on the right.
  const box = await terminals(page).boundingBox();
  if (!box) throw new Error('terminal not visible');
  await drag(page, files, box.x + box.width - 12, box.y + box.height / 2, 'Right');
  await expect(tabs(page).getByRole('tab')).toHaveCount(2);
  await expect(closeButtons(page)).toHaveCount(2);
  expect((await panes(page)).map((p) => p.kind)).toEqual(['terminal', 'explorer']);
  await expect(row(explorers(page), 'Documents')).toBeVisible();

  // Its header drags it to the top of the terminal instead.
  const header = page.locator('[data-pane-header]').filter({ hasText: 'This device' });
  await drag(page, header, box.x + box.width / 4, box.y + 40, 'Top');
  await expect(page.getByRole('separator', { name: 'Resize panes' })).toHaveAttribute(
    'aria-orientation',
    'horizontal',
  );
  expect((await panes(page)).map((p) => p.kind)).toEqual(['explorer', 'terminal']);

  // Out of the split into a tab of its own again, from its menu.
  await page.getByRole('button', { name: /^Pane actions for This device/ }).click();
  await page.getByRole('menuitem', { name: 'Move to new tab' }).click();
  await expect(tabs(page).getByRole('tab')).toHaveCount(3);
  await expect(closeButtons(page)).toHaveCount(0);
  await expect(tabs(page).getByRole('tab', { selected: true })).toHaveText(/^This device: you/);
});

test('copies to one of several file explorers of a split', async ({ page, isMobile }) => {
  test.skip(isMobile, 'covered by the desktop layout');
  await page.goto('/?platform=linux');
  await unlock(page);
  await page.keyboard.press('Control+Shift+h');
  const first = explorers(page).first();
  await expect(row(first, 'Documents')).toBeVisible();
  // A second file explorer on a host, and a third beside it (this device, beside a host).
  await page.keyboard.press('Control+Shift+d');
  const second = explorers(page).nth(1);
  await second.getByRole('button', { name: /: choose a location$/ }).click();
  await page.getByRole('menuitem', { name: 'api-prod-eu-1' }).click();
  await expect(row(second, 'logs')).toBeVisible();
  await page.keyboard.press('Control+Alt+Shift+d');
  await expect(explorers(page)).toHaveCount(3);

  // Copy names the target panes once there are several.
  await row(first, 'report.pdf').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Copy to pane' }).click();
  await page.getByRole('menuitem', { name: 'api-prod-eu-1: deploy' }).click();
  await expect(row(second, 'report.pdf')).toBeVisible();
  // The footer's copy button too.
  await row(second, 'docker-compose.yml').click();
  await second.locator('footer').getByRole('button', { name: 'Copy to pane' }).click();
  await page.getByRole('menuitem', { name: 'This device: you' }).first().click();
  await expect(row(first, 'docker-compose.yml')).toBeVisible();
});

test('resizes terminals once, when a divider or the explorer edge is let go', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'dividers are dragged with a mouse');
  await page.goto('/?platform=linux');
  await unlock(page);
  await page.keyboard.press('Control+Shift+t');
  await expect.poll(() => terminalText(page), { timeout: 10_000 }).toContain('$');
  await page.keyboard.press('Control+Shift+d');
  await expect(terminals(page)).toHaveCount(2);
  await page.waitForTimeout(1000);
  // Counts the PTY resizes and the writes of the persisted stores (the app store's layout,
  // the explorer's width) from here on.
  await page.evaluate(() => {
    const w = window as unknown as {
      __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown, o?: unknown) => unknown };
      __counts: { resizes: { id: string; cols: number }[]; writes: Record<string, number> };
    };
    const counts: typeof w.__counts = { resizes: [], writes: {} };
    w.__counts = counts;
    const invoke = w.__TAURI_INTERNALS__.invoke.bind(w.__TAURI_INTERNALS__);
    w.__TAURI_INTERNALS__.invoke = (cmd, args, o) => {
      if (cmd === 'session_resize') counts.resizes.push(args as { id: string; cols: number });
      return invoke(cmd, args, o);
    };
    const setItem = Object.getOwnPropertyDescriptor(Storage.prototype, 'setItem')?.value as (
      this: Storage,
      key: string,
      value: string,
    ) => void;
    Storage.prototype.setItem = function (key: string, value: string) {
      counts.writes[key] = (counts.writes[key] ?? 0) + 1;
      setItem.call(this, key, value);
    };
  });
  const counts = () =>
    page.evaluate(() => {
      const c = (
        window as unknown as {
          __counts: { resizes: { id: string; cols: number }[]; writes: Record<string, number> };
        }
      ).__counts;
      return {
        resizes: c.resizes.length,
        sessions: new Set(c.resizes.map((r) => r.id)).size,
        ui: c.writes['termwire:ui'] ?? 0,
        explorer: c.writes['termwire-explorer'] ?? 0,
      };
    });

  // While the divider is dragged the panes follow, but nothing is stored and the terminals
  // keep their size; on release the layout is stored once and each terminal fits once.
  const divider = page.getByRole('separator', { name: 'Resize panes' });
  await expect(divider).toHaveAttribute('aria-valuenow', '50');
  const box = await divider.boundingBox();
  if (!box) throw new Error('divider not visible');
  const left = terminals(page).first();
  const before = (await left.boundingBox())?.width ?? 0;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  // Half of the left terminal's width, in 30 steps.
  for (let i = 1; i <= 30; i++) {
    await page.mouse.move(box.x + box.width / 2 - (i * before) / 60, box.y + box.height / 2);
  }
  await expect(divider).not.toHaveAttribute('aria-valuenow', '50');
  expect((await left.boundingBox())?.width ?? 0).toBeLessThan(before * 0.6);
  // (Not one store write per move: at most a stray one from a terminal's tab.)
  const dragging = await counts();
  expect(dragging.resizes).toBe(0);
  expect(dragging.ui).toBeLessThanOrEqual(1);
  await page.mouse.up();
  await expect.poll(async () => (await counts()).sessions).toBe(2);
  const split = await counts();
  // The layout once, plus what the terminals' redraw after their resize brings (their shells
  // print the prompt again: unread output, activity) — never one per move.
  expect(split.ui).toBeLessThanOrEqual(dragging.ui + 4);
  expect(split.resizes).toBeLessThanOrEqual(4);
  const value = await divider.getAttribute('aria-valuenow');
  expect(Number(value)).toBeLessThan(35);

  // The same for the project explorer's edge.
  await page.getByRole('button', { name: 'Project explorer' }).click();
  const explorer = page.getByRole('complementary', { name: 'Project explorer' });
  await expect(explorer).toBeVisible();
  await expect.poll(async () => (await counts()).resizes).toBeGreaterThan(split.resizes);
  await page.waitForTimeout(300);
  const opened = await counts();
  const edge = await explorer.boundingBox();
  if (!edge) throw new Error('explorer not visible');
  await page.mouse.move(edge.x + edge.width, edge.y + edge.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 30; i++) {
    await page.mouse.move(edge.x + edge.width + i * 3, edge.y + edge.height / 2);
  }
  await expect.poll(async () => (await explorer.boundingBox())?.width).toBe(edge.width + 90);
  expect(await counts()).toMatchObject({ resizes: opened.resizes, explorer: opened.explorer });
  await page.mouse.up();
  await expect.poll(async () => (await counts()).resizes).toBeGreaterThan(opened.resizes);
  const done = await counts();
  expect(done.explorer - opened.explorer).toBe(1);
  expect(done.resizes - opened.resizes).toBeLessThanOrEqual(4);
  // The divider kept its place.
  await expect(divider).toHaveAttribute('aria-valuenow', value ?? '');
});

test('keeps a terminal and an editor at their size while a divider is dragged', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'dividers are dragged with a mouse');
  await page.goto('/?platform=linux');
  await unlock(page);
  await page.keyboard.press('Control+Shift+t');
  await expect.poll(() => terminalText(page), { timeout: 10_000 }).toContain('$');
  // A file opens beside the terminal.
  await page.locator('.xterm-helper-textarea').first().focus();
  await page.keyboard.type('tw open deploy.sh\n');
  const editor = page.locator('[data-editor-pane]:visible .monaco-editor').first();
  await expect(editor).toBeVisible({ timeout: 20_000 });
  const divider = page.getByRole('separator', { name: 'Resize panes' });
  await expect(divider).toHaveAttribute('aria-valuenow', '50');
  await page.waitForTimeout(500);

  /** The widths of the terminal's slot and box, of the editor's pane and of the editor. */
  const widths = () =>
    page.evaluate(() => {
      const w = (sel: string) =>
        document.querySelector(sel)?.getBoundingClientRect().width ?? Number.NaN;
      const id = document.querySelector<HTMLElement>('[data-terminal-slot]')?.dataset.terminalSlot;
      return {
        slot: w(`[data-terminal-slot="${id}"]`),
        box: w(`[data-terminal-box="${id}"]`),
        clip: document.querySelector<HTMLElement>(`[data-terminal-box="${id}"]`)?.style.clipPath,
        pane: w('[data-editor-pane] [data-editor-code]'),
        editor: w('[data-editor-pane] .monaco-editor'),
        drag: document.documentElement.dataset.layoutDrag ?? null,
      };
    });
  const before = await widths();
  expect(before.drag).toBeNull();
  expect(before.box).toBeCloseTo(before.slot, 0);
  expect(Math.abs(before.editor - before.pane)).toBeLessThanOrEqual(1);

  const box = await divider.boundingBox();
  if (!box) throw new Error('divider not visible');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 20; i++) {
    await page.mouse.move(box.x + box.width / 2 - i * 10, box.y + box.height / 2);
  }
  // While dragging: the panes follow the divider, but the terminal (moved, clipped to its slot)
  // and the editor keep their size; nothing inside them is laid out every frame.
  await expect.poll(async () => (await widths()).slot).toBeLessThan(before.slot - 150);
  const during = await widths();
  expect(during.drag).toBe('x');
  expect(during.box).toBeCloseTo(before.box, 0);
  expect(during.clip).toMatch(/^inset\(/);
  expect(during.pane).toBeGreaterThan(before.pane + 150);
  expect(during.editor).toBe(before.editor);

  // Once let go, both take their new size.
  await page.mouse.up();
  await expect.poll(async () => (await widths()).drag).toBeNull();
  await expect
    .poll(async () => {
      const w = await widths();
      return Math.abs(w.editor - during.pane) <= 1;
    })
    .toBe(true);
  const after = await widths();
  expect(after.box).toBeCloseTo(after.slot, 0);
  expect(after.clip).toBe('');
});

test('reopens a mixed split after locking and unlocking', async ({ page, isMobile }) => {
  test.skip(isMobile, 'local terminals are a desktop feature');
  await page.goto('/?platform=linux');
  await unlock(page);
  // Turn "Reopen tabs on start" on; it applies from the next unlock.
  await page.evaluate(() =>
    (
      window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Promise<unknown> };
      }
    ).__TAURI_INTERNALS__.invoke('save_settings', {
      name: 'terminal',
      value: { restoreTabs: true },
      sync: false,
    }),
  );
  await page.getByRole('button', { name: 'Lock vault' }).first().click();
  await unlock(page);

  await page.keyboard.press('Control+Shift+t');
  await expect(terminals(page)).toHaveCount(1);
  await page.getByRole('button', { name: 'Split', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Split down with file explorer' }).click();
  await row(explorers(page), 'Documents').dblclick();
  await expect(row(explorers(page), 'notes.md')).toBeVisible();
  // Saving is debounced.
  await page.waitForTimeout(1500);
  await page.getByRole('tab', { name: 'Home' }).click();
  await page.getByRole('button', { name: 'Lock vault' }).first().click();
  await unlock(page);

  // The split comes back with its terminal and its file explorer in the same folder.
  await expect(tabs(page).getByRole('tab')).toHaveCount(2);
  await tabs(page).getByRole('tab').nth(1).click();
  await expect(closeButtons(page)).toHaveCount(2);
  expect((await panes(page)).map((p) => p.kind)).toEqual(['terminal', 'explorer']);
  await expect(row(explorers(page), 'notes.md')).toBeVisible();
  await expect(page.getByRole('separator', { name: 'Resize panes' })).toHaveAttribute(
    'aria-orientation',
    'horizontal',
  );
});

test('switches between a file explorer and a terminal of a split on a phone', async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, 'checks the phone layout');
  await page.goto('/?platform=linux');
  await unlock(page);
  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('button', { name: /Connections/ })
    .click();
  await page.getByRole('button', { name: 'New tab', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'New tab' })
    .getByRole('button', { name: 'File explorer on this device' })
    .click();
  const files = page.getByRole('region', { name: /This device|api-prod-eu-1/ });
  await files.getByRole('button', { name: /: choose a location$/ }).click();
  await page.getByRole('menuitem', { name: 'api-prod-eu-1' }).click();
  await expect(row(files, 'logs')).toBeVisible();

  // A terminal on the host, in the folder shown: one pane at a time, switched from the chips.
  await files.getByRole('button', { name: 'Split', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Split right with terminal' }).click();
  const switcher = page.getByRole('tablist', { name: 'Panes' });
  await expect(switcher.getByRole('tab')).toHaveCount(2);
  await expect(switcher.getByRole('tab', { selected: true })).toHaveText(/api-prod-eu-1/);
  await expect(terminals(page)).toHaveCount(1);
  await expect(files).toBeHidden();
  await switcher.getByRole('tab', { name: /api-prod-eu-1: deploy/ }).click();
  await expect(row(files, 'logs')).toBeVisible();
  await expect(terminals(page)).toHaveCount(0);

  // The file explorer's own close button closes its pane; the terminal is left as a tab.
  await files.getByRole('button', { name: 'Close pane' }).click();
  await expect(switcher).toHaveCount(0);
  await expect(terminals(page)).toHaveCount(1);
});
