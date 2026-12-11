// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The side columns the user resizes by their edge (host details, terminal side panel, settings
 * sections, project explorer): with the mouse and the keyboard, kept across a restart, reset by
 * a double-click, and giving way to the content beside them in a small window.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';

test.beforeEach(async ({ page, isMobile }) => {
  test.skip(isMobile, 'side columns are sheets on phones');
  await page.addInitScript(() => {
    Object.freeze(Object.prototype);
  });
  await unlock(page);
});

async function unlock(page: Page) {
  await page.goto('/?platform=linux');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('main')).toBeVisible();
}

const width = async (el: Locator) => Math.round((await el.boundingBox())?.width ?? 0);

/** Drags `edge` sideways by `dx` with real pointer events, in steps. */
async function drag(page: Page, edge: Locator, dx: number) {
  const box = await edge.boundingBox();
  if (!box) throw new Error('edge not visible');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(x + (dx * i) / 10, y);
  await page.mouse.up();
}

async function openHostDetails(page: Page) {
  await page
    .getByRole('button', { name: /^router\b/ })
    .first()
    .click();
  const edge = page.getByRole('separator', { name: 'Resize the details' });
  await expect(edge).toBeVisible();
  // They slide in: a drag that starts before they stand still misses their edge.
  await page
    .locator('aside[data-region="inspector"]')
    .evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  return edge;
}

test('the host details are resized by their edge, with the mouse and the keyboard', async ({
  page,
}) => {
  const edge = await openHostDetails(page);
  const details = page.locator('aside[data-region="inspector"]');
  await expect(edge).toHaveAttribute('aria-valuenow', '380');
  expect(await width(details)).toBe(380);

  // Its left edge: dragging left makes it wider.
  await drag(page, edge, -100);
  await expect(edge).toHaveAttribute('aria-valuenow', '480');
  expect(await width(details)).toBe(480);

  // The arrows move the edge (Shift more), Home and End take it to the ends.
  await edge.focus();
  await page.keyboard.press('ArrowRight');
  await expect(edge).toHaveAttribute('aria-valuenow', '464');
  await page.keyboard.press('Shift+ArrowLeft');
  await expect(edge).toHaveAttribute('aria-valuenow', '528');
  await page.keyboard.press('Home');
  await expect(edge).toHaveAttribute('aria-valuenow', '320');
  expect(await width(details)).toBe(320);
  await page.keyboard.press('End');
  await expect(edge).toHaveAttribute('aria-valuenow', '640');

  // Kept across a restart; a double-click takes it back.
  await unlock(page);
  const again = await openHostDetails(page);
  await expect(again).toHaveAttribute('aria-valuenow', '640');
  expect(await width(page.locator('aside[data-region="inspector"]'))).toBe(640);
  await again.dblclick();
  await expect(again).toHaveAttribute('aria-valuenow', '380');
});

test('a resized column gives way to the content beside it in a small window', async ({ page }) => {
  const edge = await openHostDetails(page);
  await edge.focus();
  await page.keyboard.press('End');
  await expect(edge).toHaveAttribute('aria-valuenow', '640');

  // The hosts keep at least 20rem; the details are as wide as there is room for.
  await page.setViewportSize({ width: 1100, height: 800 });
  const details = page.locator('aside[data-region="inspector"]');
  const hosts = page.locator('[data-region="main"]').filter({ visible: true }).first();
  await expect.poll(() => width(hosts)).toBeGreaterThanOrEqual(320);
  expect(await width(details)).toBeLessThan(640);
  expect(await width(details)).toBeGreaterThanOrEqual(320);

  // What is kept from here on is the width it is shown at.
  await page.keyboard.press('ArrowLeft');
  await expect(edge).toHaveAttribute('aria-valuenow', String(await width(details)));
});

test('the terminal side panel and the project explorer are resized by their edges', async ({
  page,
}) => {
  await page.keyboard.press('Control+Shift+t');
  await expect(page.locator('.xterm').filter({ visible: true }).first()).toBeVisible();

  await page.keyboard.press('Control+.');
  const panel = page.locator('[data-region="sidePanel"]');
  const panelEdge = page.getByRole('separator', { name: 'Resize the side panel' });
  await expect(panelEdge).toHaveAttribute('aria-valuenow', '320');
  await drag(page, panelEdge, -80);
  await expect(panelEdge).toHaveAttribute('aria-valuenow', '400');
  expect(await width(panel)).toBe(400);

  await page.getByRole('button', { name: 'Project explorer', exact: true }).click();
  const explorer = page.locator('[data-region="explorer"]');
  const explorerEdge = page.getByRole('separator', { name: 'Resize the explorer' });
  await expect(explorerEdge).toHaveAttribute('aria-valuenow', '280');
  // Its right edge: the right arrow makes it wider.
  await explorerEdge.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(explorerEdge).toHaveAttribute('aria-valuenow', '312');
  expect(await width(explorer)).toBe(312);
  await page.keyboard.press('Enter');
  await expect(explorerEdge).toHaveAttribute('aria-valuenow', '280');

  // The side panel kept its width while the explorer opened beside it.
  expect(await width(panel)).toBe(400);
});

test('the settings sections are resized by their edge', async ({ page }) => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const nav = page.getByRole('navigation', { name: 'Settings' });
  const edge = page.getByRole('separator', { name: 'Resize the settings sections' });
  await expect(edge).toHaveAttribute('aria-valuenow', '224');
  await drag(page, edge, 60);
  await expect(edge).toHaveAttribute('aria-valuenow', '284');
  await edge.focus();
  await page.keyboard.press('Home');
  await expect(edge).toHaveAttribute('aria-valuenow', '200');
  // At its narrowest every section's name still stays inside the column.
  const navBox = await nav.boundingBox();
  for (const button of await nav.locator('[data-settings-section]').all()) {
    const box = await button.boundingBox();
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(
      (navBox?.x ?? 0) + (navBox?.width ?? 0) + 0.5,
    );
  }
});
