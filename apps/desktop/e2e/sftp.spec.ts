// SPDX-License-Identifier: GPL-3.0-or-later
import { expect, test, type Locator, type Page } from '@playwright/test';

// The SFTP view's dual panes, pointer drags and OS drops are desktop features.
test.beforeEach(async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'dual-pane desktop layout only');
  await page.addInitScript(() => {
    Object.freeze(Object.prototype);
  });
  await page.goto('/?platform=linux');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await page.getByRole('tab', { name: 'SFTP' }).click();
});

const local = (page: Page) => page.getByRole('region', { name: 'This device' });
const row = (pane: Locator, name: string) =>
  pane
    .getByRole('listbox', { name: 'Files' })
    .getByRole('option', { name: new RegExp(`^${name}`) });

async function openRemote(page: Page): Promise<Locator> {
  await page.getByLabel('Choose a location').selectOption({ index: 2 });
  const pane = page.locator('section[data-drop-side="right"]');
  await expect(row(pane, 'logs')).toBeVisible();
  return pane;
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

test('selects files with modifier clicks and the keyboard, then deletes them', async ({ page }) => {
  const pane = local(page);
  const footer = pane.locator('footer');
  await expect(footer).toHaveText('9 items');
  await row(pane, 'Documents').click();
  await row(pane, 'photo.jpg').click({ modifiers: ['Shift'] });
  await expect(footer).toContainText('8 of 9 selected');
  await row(pane, 'Downloads').click({ modifiers: ['ControlOrMeta'] });
  await expect(footer).toContainText('7 of 9 selected');
  await expect(row(pane, 'Downloads')).toHaveAttribute('aria-selected', 'false');

  await page.keyboard.press('Escape');
  await expect(footer).toHaveText('9 items');
  await page.keyboard.press('ControlOrMeta+a');
  await expect(footer).toContainText('9 of 9 selected');

  await row(pane, 'deploy.sh').click();
  await page.keyboard.press('Shift+ArrowDown');
  await expect(footer).toContainText('2 of 9 selected');
  await expect(row(pane, 'photo.jpg')).toHaveAttribute('aria-selected', 'true');

  await page.keyboard.press('Delete');
  const dialog = page.getByRole('dialog', { name: 'Delete 2 items' });
  await expect(dialog).toContainText('deploy.sh');
  await expect(dialog).toContainText('photo.jpg');
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(row(pane, 'deploy.sh')).toHaveCount(0);
  await expect(row(pane, 'photo.jpg')).toHaveCount(0);
  await expect(footer).toHaveText('7 items');
});

test('right-click acts on the whole selection', async ({ page }) => {
  const pane = local(page);
  await row(pane, 'deploy.sh').click();
  await row(pane, 'report.pdf').click({ modifiers: ['ControlOrMeta'] });
  await row(pane, 'report.pdf').click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Delete 2 items' })).toBeVisible();
  await page.keyboard.press('Escape');
  // Right-clicking an unselected entry selects just that one.
  await row(pane, 'photo.jpg').click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Delete', exact: true })).toBeVisible();
  await expect(pane.locator('footer')).toContainText('1 of 9 selected');
});

test('drags a selection into a folder and back up via the path bar', async ({ page }) => {
  const pane = local(page);
  await row(pane, 'deploy.sh').click();
  await row(pane, 'report.pdf').click({ modifiers: ['ControlOrMeta'] });
  await drag(page, row(pane, 'report.pdf'), row(pane, 'Documents'), async () => {
    await expect(page.getByRole('status').filter({ hasText: '2 items' })).toContainText(
      'Move to Documents',
    );
    await expect(row(pane, 'Documents')).toHaveClass(/ring-2/);
  });
  await expect(row(pane, 'report.pdf')).toHaveCount(0);
  await expect(row(pane, 'deploy.sh')).toHaveCount(0);

  await row(pane, 'Documents').dblclick();
  await expect(row(pane, 'report.pdf')).toBeVisible();
  await drag(page, row(pane, 'report.pdf'), pane.getByRole('button', { name: 'you', exact: true }));
  await expect(row(pane, 'report.pdf')).toHaveCount(0);
  await expect(row(pane, 'deploy.sh')).toBeVisible();
});

test('refuses to drop a folder into itself', async ({ page }) => {
  const pane = local(page);
  await drag(page, row(pane, 'Projects'), row(pane, 'Projects'), async () => {
    await expect(page.getByRole('status').filter({ hasText: 'Projects' })).toContainText(
      "Can't drop here",
    );
  });
  await expect(row(pane, 'Projects')).toBeVisible();
  // Escape cancels a drag in progress.
  await drag(page, row(pane, 'deploy.sh'), row(pane, 'Documents'), async () => {
    await page.keyboard.press('Escape');
    await expect(page.getByRole('status').filter({ hasText: 'deploy.sh' })).toHaveCount(0);
  });
  await expect(row(pane, 'deploy.sh')).toBeVisible();
});

test('copies between panes by dragging and asks about name conflicts', async ({ page }) => {
  const remote = await openRemote(page);
  const pane = local(page);
  await drag(page, row(pane, 'report.pdf'), row(remote, 'app'), async () => {
    await expect(page.getByRole('status').filter({ hasText: 'report.pdf' })).toContainText(
      'Copy to app',
    );
  });
  await row(remote, 'app').dblclick();
  await expect(row(remote, 'report.pdf')).toBeVisible();

  // Dropping onto the pane copies into the folder it shows; the name is taken now.
  await drag(page, row(pane, 'report.pdf'), remote.locator('footer'));
  const dialog = page.getByRole('dialog', { name: '1 item already exists' });
  await expect(dialog).toContainText('report.pdf');
  await dialog.getByRole('button', { name: 'Keep both' }).click();
  await expect(row(remote, 'report \\(1\\).pdf')).toBeVisible();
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
