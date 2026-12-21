// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * File explorer tabs: opened like terminal tabs (the new-tab menu and dialog, the palette, a
 * shortcut) and split like them into panes, browsing this device and saved hosts over SFTP.
 * Against the mock core's file systems (`src/lib/ipc/mockFs.ts`: home `/home/you`, hosts at
 * `/home/deploy`).
 */
import { expect, test, type Locator, type Page } from '@playwright/test';

// Two panes side by side, pointer drags and OS drops are desktop features.
test.beforeEach(async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'side-by-side desktop layout only');
  await page.addInitScript(() => {
    Object.freeze(Object.prototype);
  });
  await page.goto('/?platform=linux');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await newExplorer(page, 'File explorer on this device');
});

const tabs = (page: Page) => page.getByRole('tablist', { name: 'Tabs' });
/** The file explorers on screen, in reading order (other tabs stay mounted, hidden). */
const panes = (page: Page) => page.locator('section[data-explorer-pane]').filter({ visible: true });
const pane = (page: Page, n: number) => panes(page).nth(n);
const local = (page: Page) => panes(page).and(page.getByRole('region', { name: 'This device' }));
const row = (p: Locator, name: string) =>
  p.getByRole('listbox', { name: 'Files' }).getByRole('option', { name: new RegExp(`^${name}`) });

/** Opens a file explorer tab from the ▾ next to the title bar's +. */
async function newExplorer(page: Page, item: string, host?: string) {
  await page
    .getByRole('button', { name: 'New tab with a terminal profile or file explorer' })
    .click();
  await page.getByRole('menuitem', { name: item }).click();
  if (host) await page.getByRole('menuitem', { name: host }).click();
}

/** Splits the file explorer from its own Split menu. */
async function split(page: Page, item = 'Split right') {
  await panes(page).first().getByRole('button', { name: 'Split', exact: true }).click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}

/** Splits the tab and shows host `name` in the new pane on the right. */
async function openRemote(page: Page, name = 'api-prod-eu-1'): Promise<Locator> {
  await split(page);
  const right = page.locator('section[data-explorer-pane]').filter({ visible: true }).nth(1);
  await expect(right).toBeVisible();
  await right.getByRole('button', { name: /: choose a location$/ }).click();
  await page.getByRole('menuitem', { name }).click();
  await expect(row(right, 'logs')).toBeVisible();
  return right;
}

/** Drags with real pointer events (the app does not use HTML5 drag and drop). */
async function drag(page: Page, from: Locator, to: Locator, check?: () => Promise<void>) {
  const a = await from.boundingBox();
  const b = await to.boundingBox();
  if (!a || !b) throw new Error('not visible');
  await page.mouse.move(a.x + 20, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + 30, a.y + a.height / 2 + 8, { steps: 3 });
  await page.mouse.move(b.x + 20, b.y + b.height / 2, { steps: 8 });
  await check?.();
  await page.mouse.up();
}

test('opens file explorer tabs like terminal tabs, each with its own place', async ({ page }) => {
  // No pinned SFTP tab any more: only the vault is pinned.
  await expect(tabs(page).getByRole('tab', { name: 'SFTP' })).toHaveCount(0);
  const home = tabs(page).getByRole('tab', { name: 'This device: you' });
  await expect(home).toHaveAttribute('aria-selected', 'true');
  await expect(row(local(page), 'Documents')).toBeVisible();

  // A host, from the submenu of the new-tab menu.
  await newExplorer(page, 'File explorer on a host', 'api-prod-eu-1');
  const prod = tabs(page).getByRole('tab', { name: /^api-prod-eu-1/ });
  await expect(prod).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('region', { name: 'api-prod-eu-1' })).toBeVisible();
  await row(pane(page, 0), 'logs').dblclick();
  await expect(prod).toHaveText(/api-prod-eu-1: logs/);
  await expect(row(pane(page, 0), 'access.log')).toBeVisible();

  // Switching tabs keeps each tab's folder and selection.
  await home.click();
  await row(local(page), 'report.pdf').click();
  await prod.click();
  await expect(row(pane(page, 0), 'access.log')).toBeVisible();
  await home.click();
  await expect(row(local(page), 'report.pdf')).toHaveAttribute('aria-selected', 'true');

  // Rename, close with the middle button and reopen: the name and folder come back.
  await prod.dblclick();
  await page.getByRole('textbox', { name: 'Rename tab' }).fill('Logs');
  await page.keyboard.press('Enter');
  const logs = tabs(page).getByRole('tab', { name: /^Logs/ });
  await expect(logs).toBeVisible();
  await logs.click({ button: 'middle' });
  await expect(logs).toHaveCount(0);
  await page.keyboard.press('Control+Alt+Shift+t');
  await expect(logs).toHaveAttribute('aria-selected', 'true');
  await expect(row(pane(page, 0), 'access.log')).toBeVisible();

  // Ctrl+Shift+H opens another one on this device; the palette has entries too.
  await page.keyboard.press('Control+Shift+h');
  await expect(tabs(page).getByRole('tab', { name: 'This device: you' })).toHaveCount(2);
  await page.keyboard.press('Control+Shift+p');
  await page.locator('[cmdk-input]').fill('File explorer on web-staging');
  await page.keyboard.press('Enter');
  await expect(tabs(page).getByRole('tab', { name: /^web-staging/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
});

test('opens a host from the new-tab dialog and splits it like a terminal', async ({ page }) => {
  await page.getByRole('button', { name: 'New tab', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New tab' });
  await dialog.getByPlaceholder(/Search hosts/).fill('web-staging');
  await dialog.getByRole('button', { name: 'File explorer on web-staging' }).click();
  await expect(tabs(page).getByRole('tab', { name: /^web-staging/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(panes(page)).toHaveCount(1);
  const closeButtons = page.getByRole('button', { name: /^Close pane/ });
  await expect(closeButtons).toHaveCount(0);

  // Split right: a split tab of two file explorers, the new one on this device beside a host.
  await split(page);
  await expect(panes(page)).toHaveCount(2);
  await expect(pane(page, 0)).toHaveAttribute('aria-label', 'web-staging');
  await expect(row(pane(page, 1), 'Documents')).toBeVisible();
  // The panes are in the tab, not in the tab bar; each has a header with its actions.
  await expect(tabs(page).getByRole('tab')).toHaveCount(3); // the Vault, this one and the first
  await expect(closeButtons).toHaveCount(2);
  // Closing the web-staging pane leaves this device as a file explorer tab of its own.
  await page.getByRole('button', { name: /^Close pane web-staging/ }).click();
  await expect(closeButtons).toHaveCount(0);
  await expect(panes(page)).toHaveCount(1);
  await expect(tabs(page).getByRole('tab', { selected: true })).toHaveText('This device: you');
  await expect(tabs(page).getByRole('tab')).toHaveCount(3);
  await expect(row(local(page), 'Documents')).toBeVisible();

  // Split down from the keyboard shortcut: this device's home folder again. Ctrl+W closes the
  // focused pane, as in terminal splits.
  await page.keyboard.press('Control+Alt+Shift+d');
  await expect(local(page)).toHaveCount(2);
  await expect(page.getByRole('separator', { name: 'Resize panes' })).toHaveAttribute(
    'aria-orientation',
    'horizontal',
  );
  await page.keyboard.press('Control+Shift+w');
  await expect(local(page)).toHaveCount(1);
  await expect(closeButtons).toHaveCount(0);
});

test('selects files with modifier clicks and the keyboard, then deletes them', async ({ page }) => {
  const p = local(page);
  const footer = p.locator('footer');
  await expect(footer).toHaveText('10 items');
  await row(p, 'Documents').click();
  await row(p, 'photo.jpg').click({ modifiers: ['Shift'] });
  await expect(footer).toContainText('9 of 10 selected');
  await row(p, 'Downloads').click({ modifiers: ['ControlOrMeta'] });
  await expect(footer).toContainText('8 of 10 selected');
  await expect(row(p, 'Downloads')).toHaveAttribute('aria-selected', 'false');

  await page.keyboard.press('Escape');
  await expect(footer).toHaveText('10 items');
  await page.keyboard.press('ControlOrMeta+a');
  await expect(footer).toContainText('10 of 10 selected');

  await row(p, 'deploy.sh').click();
  await page.keyboard.press('Shift+ArrowDown');
  await expect(footer).toContainText('2 of 10 selected');
  await expect(row(p, 'photo.jpg')).toHaveAttribute('aria-selected', 'true');

  await page.keyboard.press('Delete');
  const dialog = page.getByRole('dialog', { name: 'Delete 2 items' });
  await expect(dialog).toContainText('deploy.sh');
  await expect(dialog).toContainText('photo.jpg');
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(row(p, 'deploy.sh')).toHaveCount(0);
  await expect(row(p, 'photo.jpg')).toHaveCount(0);
  await expect(footer).toHaveText('8 items');
});

test('right-click acts on the whole selection', async ({ page }) => {
  const p = local(page);
  await row(p, 'deploy.sh').click();
  await row(p, 'report.pdf').click({ modifiers: ['ControlOrMeta'] });
  await row(p, 'report.pdf').click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Delete 2 items' })).toBeVisible();
  // No other file explorer in the tab: nothing to copy to.
  await expect(page.getByRole('menuitem', { name: /Copy to/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  // Right-clicking an unselected entry selects just that one.
  await row(p, 'photo.jpg').click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Delete', exact: true })).toBeVisible();
  await expect(p.locator('footer')).toContainText('1 of 10 selected');
});

test('dialogs opened from the context menu take the keyboard', async ({ page }) => {
  const p = local(page);
  // Rename: the name is focused and selected, so typing replaces it.
  await row(p, 'report.pdf').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  const name = page.getByRole('dialog').getByRole('textbox', { name: 'New name' });
  await expect(name).toBeFocused();
  // Still focused once the menu has finished closing (it gives focus back in a later task).
  await page.waitForTimeout(100);
  await expect(name).toBeFocused();
  await page.keyboard.type('summary.pdf');
  await page.keyboard.press('Enter');
  await expect(row(p, 'summary.pdf')).toBeVisible();
  // Permissions: the same for the mode field.
  await row(p, 'summary.pdf').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Permissions' }).click();
  await page.waitForTimeout(100);
  await expect(page.getByRole('dialog').getByRole('textbox')).toBeFocused();
  await page.keyboard.press('Escape');
  // Delete: the confirming button has the keyboard, so Enter confirms.
  await row(p, 'summary.pdf').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  await page.waitForTimeout(100);
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Delete' })).toBeFocused();
  await page.keyboard.press('Escape');
});

test('drags a selection into a folder and back up via the path bar', async ({ page }) => {
  const p = local(page);
  await row(p, 'deploy.sh').click();
  await row(p, 'report.pdf').click({ modifiers: ['ControlOrMeta'] });
  await drag(page, row(p, 'report.pdf'), row(p, 'Documents'), async () => {
    await expect(page.getByRole('status').filter({ hasText: '2 items' })).toContainText(
      'Move to Documents',
    );
    await expect(row(p, 'Documents')).toHaveClass(/ring-2/);
  });
  await expect(row(p, 'report.pdf')).toHaveCount(0);
  await expect(row(p, 'deploy.sh')).toHaveCount(0);

  await row(p, 'Documents').dblclick();
  await expect(row(p, 'report.pdf')).toBeVisible();
  await drag(page, row(p, 'report.pdf'), p.getByRole('button', { name: 'you', exact: true }));
  await expect(row(p, 'report.pdf')).toHaveCount(0);
  await expect(row(p, 'deploy.sh')).toBeVisible();
});

test('refuses to drop a folder into itself', async ({ page }) => {
  const p = local(page);
  await drag(page, row(p, 'Projects'), row(p, 'Projects'), async () => {
    await expect(page.getByRole('status').filter({ hasText: 'Projects' })).toContainText(
      "Can't drop here",
    );
  });
  await expect(row(p, 'Projects')).toBeVisible();
  // Escape cancels a drag in progress.
  await drag(page, row(p, 'deploy.sh'), row(p, 'Documents'), async () => {
    await page.keyboard.press('Escape');
    await expect(page.getByRole('status').filter({ hasText: 'deploy.sh' })).toHaveCount(0);
  });
  await expect(row(p, 'deploy.sh')).toBeVisible();
});

test('copies between panes by dragging and asks about name conflicts', async ({ page }) => {
  const remote = await openRemote(page);
  const p = local(page);
  await drag(page, row(p, 'report.pdf'), row(remote, 'app'), async () => {
    await expect(page.getByRole('status').filter({ hasText: 'report.pdf' })).toContainText(
      'Copy to app',
    );
  });
  await row(remote, 'app').dblclick();
  await expect(row(remote, 'report.pdf')).toBeVisible();

  // Dropping onto the pane copies into the folder it shows; the name is taken now.
  await drag(page, row(p, 'report.pdf'), remote.locator('footer'));
  const dialog = page.getByRole('dialog', { name: '1 item already exists' });
  await expect(dialog).toContainText('report.pdf');
  await dialog.getByRole('button', { name: 'Keep both' }).click();
  await expect(row(remote, 'report \\(1\\).pdf')).toBeVisible();
});

test('copies the selection to the other pane with the copy button', async ({ page }) => {
  const remote = await openRemote(page);
  const p = local(page);
  await row(p, 'report.pdf').click();
  await row(p, 'photo.jpg').click({ modifiers: ['ControlOrMeta'] });
  await p.locator('footer').getByRole('button', { name: 'Upload to api-prod-eu-1' }).click();
  await expect(row(remote, 'photo.jpg')).toBeVisible();
  await expect(row(remote, 'report.pdf')).toBeVisible();
  // Back the other way: a download into the folder this device's pane shows.
  await row(remote, 'docker-compose.yml').click();
  await remote.locator('footer').getByRole('button', { name: 'Download to this device' }).click();
  await expect(row(p, 'docker-compose.yml')).toBeVisible();
});

test('shows transfers that another window or the CLI started', async ({ page }) => {
  const here = local(page);
  await expect(row(here, 'report.pdf')).toBeVisible();
  // Queued without this window asking: only the core's event tells it.
  await page.evaluate(() =>
    (
      window as unknown as {
        __mockTransferElsewhere: (
          from: { type: 'local' },
          path: string,
          to: { type: 'local' },
          toDir: string,
        ) => string;
      }
    ).__mockTransferElsewhere(
      { type: 'local' },
      '/home/you/report.pdf',
      { type: 'local' },
      '/home/you',
    ),
  );
  await expect(row(here, 'report \\(1\\).pdf')).toBeVisible();
});

test('uploads files and folders dropped from the file manager', async ({ page }) => {
  const remote = await openRemote(page);
  const box = await row(remote, 'logs').boundingBox();
  if (!box) throw new Error('not visible');
  await page.evaluate(
    ([x, y]) =>
      (
        window as unknown as { __mockOsDrop: (p: string[], x: number, y: number) => Promise<void> }
      ).__mockOsDrop(['C:\\Users\\you\\Desktop\\holiday.png', 'C:\\Users\\you\\Invoices'], x, y),
    [box.x + 20, box.y + box.height / 2],
  );
  await row(remote, 'logs').dblclick();
  await expect(row(remote, 'holiday.png')).toBeVisible();
  await row(remote, 'Invoices').dblclick();
  await expect(row(remote, 'readme.md')).toBeVisible();
});

test('fits a file explorer into a narrow split', async ({ page }, info) => {
  test.setTimeout(60_000);
  // Beside a terminal, from the title bar's split menu.
  await page.keyboard.press('Control+Shift+t');
  await page.getByRole('button', { name: 'Split', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Split right with file explorer' }).click();
  const p = local(page);
  await expect(row(p, 'Documents')).toBeVisible();
  const divider = page.getByRole('separator', { name: 'Resize panes' });
  const header = p.locator('header');
  const column = (name: string) => p.getByRole('button', { name: new RegExp(`^${name}`) });

  /** Drags the divider until the file explorer is `width` pixels wide. */
  async function resize(width: number) {
    const box = await divider.boundingBox();
    const view = page.viewportSize();
    if (!box || !view) throw new Error('divider not visible');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(view.width - width, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect
      .poll(async () => Math.round((await p.boundingBox())?.width ?? 0))
      .toBeLessThanOrEqual(width);
  }
  /** The rows' heights, whether each name shows on one line, and what overflows sideways. */
  const layout = () =>
    p.evaluate((section) => {
      const list = section.querySelector<HTMLElement>('[role="listbox"]');
      const rows = [...(list?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])];
      const right = section.getBoundingClientRect().right;
      return {
        heights: [...new Set(rows.map((r) => r.getBoundingClientRect().height))],
        names: rows.map((r) => {
          const name = r.querySelector('span[title]');
          const box = name?.getBoundingClientRect();
          return {
            width: Math.round(box?.width ?? 0),
            // What the whole name would take.
            full: name?.scrollWidth ?? 0,
            height: Math.round(box?.height ?? 0),
          };
        }),
        overflow: [section, list, section.querySelector('header'), section.querySelector('nav')]
          .filter((el): el is HTMLElement => el !== null)
          .some((el) => el.scrollWidth > el.clientWidth + 1),
        outside: [...section.querySelectorAll<HTMLElement>('header button, header input')]
          .filter((el) => el.getClientRects().length > 0)
          .some((el) => el.getBoundingClientRect().right > right + 0.5),
      };
    });

  // Wide: every column; this is the row height at every width.
  await resize(720);
  await expect(p.getByText('Permissions', { exact: true })).toBeVisible();
  const wide = await layout();
  expect(wide.heights).toHaveLength(1);
  const rowHeight = wide.heights[0];
  await page.screenshot({ path: info.outputPath('explorer-720.png') });

  // Narrower: permissions go first, then the date, then the size; the names stay readable.
  const steps = [
    { width: 400, shown: ['Modified', 'Size'], hidden: ['Permissions'] },
    { width: 250, shown: ['Size'], hidden: ['Permissions', 'Modified'] },
    { width: 160, shown: [], hidden: ['Permissions', 'Modified', 'Size'] },
  ];
  for (const { width, shown, hidden } of steps) {
    await resize(width);
    for (const name of shown) await expect(column(name)).toBeVisible();
    for (const name of hidden)
      await expect(
        name === 'Permissions' ? p.getByText('Permissions', { exact: true }) : column(name),
      ).toBeHidden();
    const l = await layout();
    expect(l.heights).toEqual([rowHeight]);
    for (const n of l.names) {
      // All of it, or at least the first few letters.
      expect(n.width).toBeGreaterThanOrEqual(Math.min(n.full, 60));
      expect(n.height).toBeLessThanOrEqual(20);
    }
    expect(l.overflow).toBe(false);
    expect(l.outside).toBe(false);
    await expect(column('Name')).toBeVisible();
    await page.screenshot({ path: info.outputPath(`explorer-${String(width)}.png`) });
  }

  // At the narrowest: the filter is a button that opens over the header.
  await expect(header.getByRole('textbox', { name: 'Filter' })).toBeHidden();
  await header.getByRole('button', { name: 'Filter', exact: true }).click();
  const filter = header.getByRole('textbox', { name: 'Filter' });
  await expect(filter).toBeFocused();
  await page.keyboard.type('doc');
  await expect(p.getByRole('option')).toHaveCount(1);
  expect((await layout()).outside).toBe(false);
  // Leaving it keeps the filter, marked on the button; Escape in it clears it.
  await row(p, 'Documents').click();
  await expect(filter).toBeHidden();
  await header.getByRole('button', { name: 'Filter: doc' }).click();
  await expect(filter).toHaveValue('doc');
  await page.keyboard.press('Escape');
  await expect(p.getByRole('option')).toHaveCount(10);

  // Sorting by a column the pane leaves out, from the actions.
  await header.getByRole('button', { name: 'Actions', exact: true }).click();
  // (From the keyboard: the submenu opens to the left, over the pointer's way.)
  await page.getByRole('menuitem', { name: 'Sort by' }).press('Enter');
  await page.getByRole('menuitem', { name: 'Size', exact: true }).press('Enter');
  await expect(p.getByRole('option').last()).toHaveAccessibleName(/^photo\.jpg/);
  await header.getByRole('button', { name: 'Actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Sort by' }).press('Enter');
  await page.getByRole('menuitem', { name: 'Descending' }).press('Enter');
  await expect(p.getByRole('option').last()).toHaveAccessibleName(/^\.bashrc/);

  // The path keeps its last folder; the ones above are in the "…" menu, from the keyboard too.
  const path = p.getByRole('navigation', { name: 'Path' });
  await row(p, 'Projects').dblclick();
  await row(p, 'kit').dblclick();
  await expect(path.getByRole('button', { name: 'kit', exact: true })).toBeVisible();
  await expect(path.getByRole('button', { name: 'home', exact: true })).toHaveCount(0);
  await path.getByRole('button', { name: 'Folders above' }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('menuitem', { name: 'Projects' }).click();
  await expect(row(p, 'kit')).toBeVisible();
  await expect(path.getByRole('button', { name: 'Projects', exact: true })).toBeVisible();
  expect((await layout()).overflow).toBe(false);
  await page.screenshot({ path: info.outputPath('explorer-160-path.png') });
});

test('shows files and folders another program creates at once', async ({ page }) => {
  const here = local(page);
  await expect(row(here, 'Documents')).toBeVisible();
  await expect(row(here, 'Builds')).toHaveCount(0);
  // Made by another program (a terminal, a build): no refresh.
  await page.evaluate(() =>
    (
      window as unknown as {
        __mockMakeDir: (s: { type: 'local' }, path: string, parents: boolean) => string | null;
      }
    ).__mockMakeDir({ type: 'local' }, '/home/you/Builds/nightly', true),
  );
  await expect(row(here, 'Builds')).toBeVisible();
  // Into it: its new folders show too.
  await row(here, 'Builds').dblclick();
  await expect(row(here, 'nightly')).toBeVisible();
  await page.evaluate(() =>
    (
      window as unknown as {
        __mockMakeDir: (s: { type: 'local' }, path: string, parents: boolean) => string | null;
      }
    ).__mockMakeDir({ type: 'local' }, '/home/you/Builds/weekly', false),
  );
  await expect(row(here, 'weekly')).toBeVisible();
});

test('shows hidden files until the setting is turned off', async ({ page }) => {
  // On by default: the file explorer and the project explorer list `~/.bashrc`, and no
  // toggle is left in either.
  await expect(row(local(page), '\\.bashrc')).toBeVisible();
  await local(page).getByRole('button', { name: 'Actions' }).click();
  await expect(page.getByRole('menuitem', { name: /hidden files/i })).toHaveCount(0);
  await page.keyboard.press('Escape');

  await page.keyboard.press('Control+Shift+t');
  await expect(tabs(page).getByRole('tab', { name: /Local|Bash/ })).toBeVisible();
  await page.getByRole('button', { name: 'Project explorer' }).click();
  const explorer = page.getByRole('complementary', { name: 'Project explorer' });
  const tree = explorer.getByRole('tree', { name: 'Files' });
  await expect(tree.getByRole('treeitem', { name: /^\.bashrc/ })).toBeVisible();
  await expect(tree.getByRole('treeitem', { name: /^Documents/ })).toBeVisible();
  await expect(explorer.getByRole('button', { name: /hidden files/i })).toHaveCount(0);

  // Settings → Editor → Files.
  await page.keyboard.press('Control+,');
  await page.getByRole('button', { name: 'Editor' }).first().click();
  const setting = page.getByRole('switch', { name: 'Show hidden files' });
  await expect(setting).toBeChecked();
  await setting.click();
  await expect(setting).not.toBeChecked();
  await page.keyboard.press('Escape');

  // Both leave it out now; other entries stay.
  await tabs(page)
    .getByRole('tab', { name: /Local|Bash/ })
    .click();
  await expect(tree.getByRole('treeitem', { name: /^Documents/ })).toBeVisible();
  await expect(tree.getByRole('treeitem', { name: /^\.bashrc/ })).toHaveCount(0);
  await tabs(page).getByRole('tab', { name: 'This device: you' }).click();
  await expect(row(local(page), 'Documents')).toBeVisible();
  await expect(row(local(page), '\\.bashrc')).toHaveCount(0);
});

test('shows a folder of the project explorer in a file explorer tab', async ({ page }) => {
  await page.keyboard.press('Control+Shift+t');
  await expect(tabs(page).getByRole('tab', { name: /Local|Bash/ })).toBeVisible();
  await page.getByRole('button', { name: 'Project explorer' }).click();
  const explorer = page.getByRole('complementary', { name: 'Project explorer' });
  await expect(explorer.getByRole('tree', { name: 'Files' })).toContainText('Documents');
  await explorer.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Show in file explorer' }).click();
  // The open file explorer tab on this device is reused.
  await expect(tabs(page).getByRole('tab', { name: 'This device: you' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(tabs(page).getByRole('tab', { name: /^This device/ })).toHaveCount(1);
});

test('collapses the project explorer to its top folder and opens it again', async ({ page }) => {
  await page.keyboard.press('Control+Shift+t');
  await expect(tabs(page).getByRole('tab', { name: /Local|Bash/ })).toBeVisible();
  await page.getByRole('button', { name: 'Project explorer' }).click();
  const explorer = page.getByRole('complementary', { name: 'Project explorer' });
  const tree = explorer.getByRole('tree', { name: 'Files' });
  // A subfolder expanded first: it is still expanded after the top folder opens again.
  await tree.getByRole('treeitem', { name: /^Documents/ }).click();
  await expect(tree.getByRole('treeitem', { name: /^Documents/ })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  const top = explorer.getByRole('button', { name: /^Collapse (?!all)/ });
  await expect(top).toHaveAttribute('aria-expanded', 'true');
  await top.click();
  await expect(tree).toBeHidden();
  const expand = explorer.getByRole('button', { name: /^Expand / });
  await expect(expand).toHaveAttribute('aria-expanded', 'false');
  await expand.click();
  await expect(tree).toBeVisible();
  await expect(tree.getByRole('treeitem', { name: /^Documents/ })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
});

test('renders only the rows in view of a large folder, and moves through all of them', async ({
  page,
}) => {
  const here = local(page);
  await page.evaluate(() => {
    const make = (
      window as unknown as {
        __mockMakeDir: (s: { type: 'local' }, path: string, parents: boolean) => string | null;
      }
    ).__mockMakeDir;
    for (let i = 0; i < 500; i++) make({ type: 'local' }, `/home/you/Many/d${String(i)}`, true);
  });
  await row(here, 'Many').dblclick();
  const list = here.getByRole('listbox', { name: 'Files' });
  await expect(row(here, 'd0')).toBeVisible();
  const rendered = await list.getByRole('option').count();
  expect(rendered).toBeGreaterThan(10);
  expect(rendered).toBeLessThan(100);
  await expect(here.getByText('500 items')).toBeVisible();
  // The keyboard reaches rows that were not rendered, and scrolls them into view.
  await row(here, 'd0').click();
  await page.keyboard.press('End');
  await expect(row(here, 'd499')).toBeFocused();
  await expect(row(here, 'd499')).toBeInViewport();
  await expect(row(here, 'd0')).toHaveCount(0);
  await page.keyboard.press('Home');
  await expect(row(here, 'd0')).toBeFocused();
  // Scrolling renders the rows scrolled to, with their context menu.
  await list.evaluate((el) => (el.scrollTop = el.scrollHeight / 2));
  await expect(row(here, 'd250')).toBeVisible();
  await row(here, 'd250').click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Open', exact: true })).toBeVisible();
  // (The rest of the window is hidden from the accessibility tree while the menu is open.)
  await expect(page.locator('[data-index="250"]')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menuitem', { name: 'Open', exact: true })).toHaveCount(0);
});

/** Makes `count` folders `d0`… in `/home/you/Many` as another program would. */
async function makeMany(page: Page, count: number) {
  await page.evaluate((n) => {
    const make = (
      window as unknown as {
        __mockMakeDir: (s: { type: 'local' }, path: string, parents: boolean) => string | null;
      }
    ).__mockMakeDir;
    for (let i = 0; i < n; i++) make({ type: 'local' }, `/home/you/Many/d${String(i)}`, true);
  }, count);
}

test('keeps the keyboard in a large folder when the focused row is scrolled away', async ({
  page,
}) => {
  const here = local(page);
  await makeMany(page, 300);
  await row(here, 'Many').dblclick();
  const list = here.getByRole('listbox', { name: 'Files' });
  await row(here, 'd0').click();
  await expect(row(here, 'd0')).toBeFocused();
  // Scrolled far with the wheel: the focused row is no longer rendered.
  await list.hover();
  await page.mouse.wheel(0, 5000);
  await expect(row(here, 'd0')).toHaveCount(0);
  await expect(list).toBeFocused();
  // The keys go on from it.
  await page.keyboard.press('ArrowDown');
  const next = list.locator('[data-index="1"]');
  await expect(next).toContainText('d1');
  await expect(next).toBeFocused();
  await expect(next).toHaveAttribute('aria-selected', 'true');
  await expect(row(here, 'd0')).toHaveAttribute('aria-selected', 'false');
});

test('keeps the keyboard in the project explorer when the focused row is scrolled away', async ({
  page,
}) => {
  await makeMany(page, 300);
  await page.keyboard.press('Control+Shift+t');
  await expect(tabs(page).getByRole('tab', { name: /Local|Bash/ })).toBeVisible();
  await page.getByRole('button', { name: 'Project explorer' }).click();
  const tree = page
    .getByRole('complementary', { name: 'Project explorer' })
    .getByRole('tree', { name: 'Files' });
  const item = (name: string) => tree.getByRole('treeitem', { name: new RegExp(`^${name}$`) });
  await item('Many').click();
  await expect(item('Many')).toHaveAttribute('aria-expanded', 'true');
  await expect(item('d0')).toBeVisible();
  await tree.hover();
  await page.mouse.wheel(0, 5000);
  await expect(item('Many')).toHaveCount(0);
  await expect(tree).toBeFocused();
  // The keys go on from it (the row the keyboard is on is the tree's tab stop).
  await page.keyboard.press('ArrowDown');
  await expect(item('d0')).toHaveAttribute('tabindex', '0');
});
