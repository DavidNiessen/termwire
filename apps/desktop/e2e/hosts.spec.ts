// SPDX-License-Identifier: GPL-3.0-or-later
import { expect, test, type Locator, type Page } from '@playwright/test';

// Moving hosts by dragging needs a mouse; touch presses scroll the list instead.
test.beforeEach(async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'mouse drags on the desktop layout only');
  await page.addInitScript(() => {
    Object.freeze(Object.prototype);
  });
  await page.goto('/?platform=linux');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(hostCard(page, 'router')).toBeVisible();
});

const hostCard = (page: Page, label: string) =>
  page.getByRole('button', { name: new RegExp(`^${label}\\b`) }).first();
const groupCard = (page: Page, label: string) =>
  page.getByRole('button', { name: new RegExp(`^${label} \\d+ hosts?$`) });
/** Opens a group from its context menu (a double-click can land elsewhere once the inspector opens). */
async function openGroup(page: Page, label: string) {
  await groupCard(page, label).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Open group' }).click();
  await expect(page.getByRole('navigation', { name: 'Group path' })).toContainText(label);
}
const preview = (page: Page) => page.getByRole('status').filter({ hasText: /Move|Already|host/ });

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

test('moves a host onto a group by dragging its card', async ({ page }) => {
  await expect(groupCard(page, 'Staging')).toHaveAccessibleName('Staging 1 host');
  await drag(page, hostCard(page, 'router'), groupCard(page, 'Staging'), async () => {
    await expect(preview(page)).toHaveText('Move 1 host to Staging');
    await expect(groupCard(page, 'Staging')).toHaveClass(/ring-2/);
  });
  await expect(preview(page)).toHaveCount(0);
  await expect(groupCard(page, 'Staging')).toHaveAccessibleName('Staging 2 hosts');
  await expect(groupCard(page, 'Home lab')).toHaveAccessibleName('Home lab 2 hosts');

  await openGroup(page, 'Staging');
  await expect(hostCard(page, 'router')).toBeVisible();
  await expect(hostCard(page, 'web-staging')).toBeVisible();
  await expect(hostCard(page, 'nas')).toHaveCount(0);
});

test('moves the multi-selection and back out via the breadcrumb', async ({ page }) => {
  await hostCard(page, 'nas').click({ modifiers: ['ControlOrMeta'] });
  await hostCard(page, 'raspberry-pi').click({ modifiers: ['ControlOrMeta'] });
  await expect(page.getByText('2 selected')).toBeVisible();
  await drag(page, hostCard(page, 'nas'), groupCard(page, 'Production'), async () => {
    await expect(preview(page)).toHaveText('Move 2 hosts to Production');
  });
  await expect(groupCard(page, 'Production')).toHaveAccessibleName('Production 5 hosts');
  await expect(groupCard(page, 'Home lab')).toHaveAccessibleName('Home lab 1 host');

  // Inside Production, hosts of its subgroups show too; drag one of them out of all groups.
  await openGroup(page, 'Production');
  const crumbs = page.getByRole('navigation', { name: 'Group path' });
  await drag(
    page,
    hostCard(page, 'nas'),
    crumbs.getByRole('button', { name: 'All hosts' }),
    async () => {
      await expect(preview(page)).toHaveText('Move 1 host to All hosts');
    },
  );
  await expect(hostCard(page, 'nas')).toHaveCount(0);
  await crumbs.getByRole('button', { name: 'All hosts' }).click();
  await expect(groupCard(page, 'Production')).toHaveAccessibleName('Production 4 hosts');
  await expect(hostCard(page, 'nas')).toBeVisible();
});

test('ignores drops onto the same group, elsewhere, or after Escape', async ({ page }) => {
  await drag(page, hostCard(page, 'web-staging'), groupCard(page, 'Staging'), async () => {
    await expect(preview(page)).toContainText('Already in Staging');
    await expect(groupCard(page, 'Staging')).not.toHaveClass(/ring-2/);
  });
  await expect(groupCard(page, 'Staging')).toHaveAccessibleName('Staging 1 host');

  await drag(page, hostCard(page, 'router'), groupCard(page, 'Staging'), async () => {
    await page.keyboard.press('Escape');
    await expect(preview(page)).toHaveCount(0);
  });
  await expect(groupCard(page, 'Staging')).toHaveAccessibleName('Staging 1 host');

  await drag(page, hostCard(page, 'router'), page.getByRole('heading', { name: 'Hosts' }).first());
  await expect(groupCard(page, 'Home lab')).toHaveAccessibleName('Home lab 3 hosts');

  // Releasing a drag on the card itself is not a click that selects it…
  await drag(page, hostCard(page, 'router'), hostCard(page, 'router'));
  await page.waitForTimeout(400);
  await expect(page.getByRole('heading', { name: 'Host details' })).toHaveCount(0);
  // …while a plain click still opens the inspector.
  await hostCard(page, 'router').click();
  await expect(page.getByRole('heading', { name: 'Host details' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Address' })).toHaveValue('192.168.1.1');
});
