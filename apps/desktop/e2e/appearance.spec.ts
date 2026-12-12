// SPDX-License-Identifier: GPL-3.0-or-later
import { readFile } from 'node:fs/promises';

import { expect, test, type Page } from '@playwright/test';

async function openAppearance(page: Page) {
  await page.goto('/?platform=linux');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('button', { name: /api-prod-eu-1/ }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Themes' })).toBeVisible();
}

const root = (page: Page, name: string) =>
  page.evaluate((n) => document.documentElement.getAttribute(n), name);

test.use({ colorScheme: 'dark' });

test.beforeEach(({ isMobile }) => {
  test.skip(isMobile, 'the editor is checked on the desktop layout');
});

test('applies a flat theme and an animated one', async ({ page }) => {
  await openAppearance(page);
  // The default: Basalt, solid panes on a solid frame.
  expect(await root(page, 'data-theme-id')).toBe('basalt');
  expect(await root(page, 'data-surfaces')).toBe('solid');
  await expect(page.locator('.backdrop')).toHaveAttribute('data-background', 'solid');

  // The previous default, Pulse · Iris: glass over the glow.
  await page.getByRole('button', { name: 'Pulse · Iris', exact: true }).click();
  await expect.poll(() => root(page, 'data-theme-id')).toBe('pulse-iris');
  expect(await root(page, 'data-surfaces')).toBe('glass');

  await page.getByRole('button', { name: 'Graphite', exact: true }).click();
  await expect.poll(() => root(page, 'data-theme-id')).toBe('graphite');
  expect(await root(page, 'data-surfaces')).toBe('solid');
  await expect(page.locator('.backdrop')).toHaveAttribute('data-background', 'solid');
  await expect(page.locator('.backdrop canvas')).toHaveCount(0);

  await page.getByRole('button', { name: 'Crimson Pixel', exact: true }).click();
  await expect.poll(() => root(page, 'data-theme-id')).toBe('crimson-pixel');
  await expect(page.locator('.backdrop')).toHaveAttribute('data-effect', 'pixel');

  // Light mode shows the light theme: Graphite's partner, chosen along with it.
  await page.getByRole('radio', { name: 'Light' }).first().click();
  await expect.poll(() => root(page, 'data-theme')).toBe('light');
  expect(await root(page, 'data-theme-id')).toBe('paper');
});

test('choosing a light theme in dark mode shows it, even one with a dark partner', async ({
  page,
}) => {
  await openAppearance(page);
  await page.getByRole('button', { name: 'Paper', exact: true }).click();
  await expect.poll(() => root(page, 'data-theme-id')).toBe('paper');
  expect(await root(page, 'data-theme')).toBe('light');
  await expect(page.getByRole('radio', { name: 'Light' }).first()).toBeChecked();
  await expect(page.getByRole('button', { name: 'Paper', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  // The toast says why the mode changed and can undo it.
  await expect(page.getByText('Switched to light mode to show it')).toBeVisible();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => root(page, 'data-theme-id')).toBe('basalt');
  expect(await root(page, 'data-theme')).toBe('dark');

  // Choosing Paper again keeps Graphite, its partner, for dark mode.
  await page.getByRole('button', { name: 'Paper', exact: true }).click();
  await expect.poll(() => root(page, 'data-theme-id')).toBe('paper');
  await page.getByRole('radio', { name: 'Dark' }).first().click();
  await expect.poll(() => root(page, 'data-theme-id')).toBe('graphite');
});

test('changing a built-in theme saves a copy of it', async ({ page }) => {
  await openAppearance(page);
  await page.getByRole('tab', { name: 'Colours' }).click();
  await page.getByRole('textbox', { name: 'Accent (hex)', exact: true }).fill('#ff5500');
  await expect.poll(() => root(page, 'data-theme-id')).not.toBe('basalt');
  await expect(page.getByRole('textbox', { name: 'Theme name' })).toHaveValue('Basalt (custom)');
  await page.getByRole('tab', { name: 'Themes' }).click();
  await expect(page.getByRole('combobox', { name: 'Dark theme' })).toHaveValue(
    (await root(page, 'data-theme-id')) ?? '',
  );
  // The original is untouched.
  await expect(page.getByRole('button', { name: 'Basalt', exact: true })).toBeVisible();
  // Reset brings back the original's colours.
  await page.getByRole('button', { name: 'Reset' }).click();
  await page.getByRole('tab', { name: 'Colours' }).click();
  await expect(page.getByRole('textbox', { name: 'Accent (hex)', exact: true })).toHaveValue(
    '#a594ff',
  );
});

test('an image background stays chosen before an image is picked', async ({ page }) => {
  await openAppearance(page);
  await page.getByRole('tab', { name: 'Background' }).click();
  const image = page.getByRole('radio', { name: 'Image', exact: true });
  await image.click();
  await expect(image).toBeChecked();
  await expect(page.locator('.backdrop')).toHaveAttribute('data-background', 'image');
  // Saved to the vault and read back (debounced), and still there after a reload.
  await page.waitForTimeout(1500);
  await expect(image).toBeChecked();
  await expect(page.locator('.backdrop')).toHaveAttribute('data-background', 'image');
  await page.reload();
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.locator('.backdrop')).toHaveAttribute('data-background', 'image');
});

test('exports a theme and imports it again under a new name', async ({ page }) => {
  await openAppearance(page);
  await page.getByRole('button', { name: 'Actions for Graphite' }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'Export' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('graphite.termwire-theme.json');
  const path = await file.path();
  const text = await readFile(path, 'utf8');
  expect(JSON.parse(text)).toMatchObject({ format: 'termwire-theme', theme: { id: 'graphite' } });

  await page.getByLabel('Import', { exact: true }).setInputFiles(path);
  await expect(page.getByText('Imported Graphite 2')).toBeVisible();
  await expect.poll(() => root(page, 'data-theme-id')).toBe('graphite-2');
  await expect(page.getByRole('button', { name: 'Graphite 2', exact: true })).toBeVisible();

  // Pasted text that is not a theme is refused with a reason.
  await page.getByRole('button', { name: 'Paste' }).click();
  await page.getByRole('textbox', { name: 'Import a theme' }).fill('{"hello": 1}');
  await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
  await expect(page.getByRole('dialog').getByText('The theme has no name.')).toBeVisible();
});

test('searching settings finds rows on every appearance tab', async ({ page }) => {
  await openAppearance(page);
  await page.getByRole('searchbox', { name: 'Search settings' }).fill('vignette');
  await expect(page.getByRole('slider', { name: 'Vignette' })).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search settings' }).fill('letter spacing');
  await expect(page.getByRole('slider', { name: 'Letter spacing' })).toBeVisible();
});

test("the editor's colours, bold and backdrop come from the theme", async ({ page }) => {
  await openAppearance(page);
  await page.getByRole('tab', { name: 'Editor' }).click();
  await page.getByRole('textbox', { name: 'Keywords (hex)', exact: true }).fill('#ff5500');
  await page.getByRole('button', { name: 'Bold Keywords' }).click();
  await expect(page.getByRole('button', { name: 'Bold Keywords' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  // A built-in theme stays as it was: the change makes a copy.
  await expect(page.getByRole('textbox', { name: 'Theme name' })).toHaveValue('Basalt (custom)');
  await page.getByRole('radio', { name: 'Solid', exact: true }).click();
  await page.getByRole('textbox', { name: 'Background (hex)', exact: true }).fill('#102030');

  // Open a file: its keywords are orange and bold, on the editor's own background.
  await page.keyboard.press('Control+Shift+p');
  await page.locator('[cmdk-input]').fill('Open file');
  await page.keyboard.press('Enter');
  await page.getByLabel('File path').fill('/home/you/Projects/site/app.ts');
  await page.keyboard.press('Enter');
  const lines = page.locator('.monaco-editor .view-lines').first();
  await expect(lines).toBeVisible();
  const keyword = lines.locator('span span', { hasText: /^(export|const|function|import)$/ });
  await expect(keyword.first()).toHaveCSS('color', 'rgb(255, 85, 0)');
  await expect(keyword.first()).toHaveCSS('font-weight', '700');
  await expect(page.locator('.monaco-editor .monaco-editor-background').first()).toHaveCSS(
    'background-color',
    'rgb(16, 32, 48)',
  );
});

test('the settings list scrolls when the window is too short for it, on a panel or not', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 520 });
  await openAppearance(page);
  const nav = page.getByRole('navigation', { name: 'Settings', exact: true });
  const last = nav.getByRole('button', { name: 'About', exact: true });
  const reachLast = async () => {
    await nav.evaluate((el) => el.scrollTo({ top: 0 }));
    // Taller than the room it has: only scrolling brings the last sections into view.
    expect(await nav.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    await expect(last).not.toBeInViewport();
    await nav.hover();
    await page.mouse.wheel(0, 1000);
    await expect(last).toBeInViewport();
    await last.click();
    await expect(last).toHaveAttribute('aria-current', 'page');
  };

  // Basalt: the list on the page itself.
  expect(await root(page, 'data-busy')).toBeNull();
  await reachLast();

  await nav.getByRole('button', { name: 'Appearance', exact: true }).click();
  await page.getByRole('button', { name: 'Plasma', exact: true }).click();
  await expect.poll(() => root(page, 'data-busy')).toBe('');
  await reachLast();
});

test('in a narrow window the settings sections are a strip above the settings', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'a phone always has the strip');
  await openAppearance(page);
  const nav = page.getByRole('navigation', { name: 'Settings', exact: true });
  const content = page.locator('[data-settings-content]');
  const box = async () => ({
    nav: (await nav.boundingBox())!,
    content: (await content.boundingBox())!,
  });
  // Wide: a column beside the settings.
  let b = await box();
  expect(b.nav.x + b.nav.width).toBeLessThanOrEqual(b.content.x + 1);
  // Narrow: a strip above them, which leaves them the width of the view.
  await page.setViewportSize({ width: 700, height: 800 });
  await expect
    .poll(async () => (await box()).nav.y + (await box()).nav.height)
    .toBeLessThanOrEqual((await box()).content.y + 1);
  b = await box();
  expect(b.content.width).toBeGreaterThan(560);
  expect(await nav.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  // A section past the end of the strip comes into view when it opens.
  const about = nav.getByRole('button', { name: 'About', exact: true });
  await expect(about).not.toBeInViewport();
  await about.focus();
  await page.keyboard.press('Enter');
  await expect(about).toHaveAttribute('aria-current', 'page');
  await expect(about).toBeInViewport();
});

test('another settings section opens at its top', async ({ page }) => {
  await openAppearance(page);
  const content = page.locator('[data-settings-content]');
  const nav = page.getByRole('navigation', { name: 'Settings', exact: true });
  await content.evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
  expect(await content.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await nav.getByRole('button', { name: 'Terminal', exact: true }).click();
  await expect.poll(() => content.evaluate((el) => el.scrollTop)).toBe(0);
  // So do the results of a search.
  await content.evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
  await nav.getByRole('searchbox', { name: 'Search settings' }).fill('font');
  await expect.poll(() => content.evaluate((el) => el.scrollTop)).toBe(0);
});

test('a busy background puts the settings list on a panel, with no pad behind the title', async ({
  page,
}) => {
  await openAppearance(page);
  const nav = page.getByRole('navigation', { name: 'Settings', exact: true });
  const look = () =>
    nav.evaluate((el) => {
      const s = getComputedStyle(el);
      const title = document.querySelector('h1');
      return {
        background: s.backgroundColor,
        radius: parseFloat(s.borderTopLeftRadius),
        pad: title?.parentElement ? getComputedStyle(title.parentElement, '::before').content : '',
      };
    });

  await page.getByRole('button', { name: 'Plasma', exact: true }).click();
  await expect.poll(() => root(page, 'data-busy')).toBe('');
  await expect.poll(async () => (await look()).background).not.toBe('rgba(0, 0, 0, 0)');
  const busy = await look();
  expect(busy.radius).toBeGreaterThan(0);
  expect(busy.pad).toBe('none');
  // The panel hugs its items instead of running the full height as a smear.
  const height = (await nav.boundingBox())!.height;
  const view = (await page.locator('main').first().boundingBox())!.height;
  expect(height).toBeLessThan(view);

  await page.getByRole('button', { name: 'Graphite', exact: true }).click();
  await expect.poll(() => root(page, 'data-busy')).toBeNull();
  expect((await look()).background).toBe('rgba(0, 0, 0, 0)');
});

test("a terminal on a transparent backdrop shows the window's background through its pane", async ({
  page,
}) => {
  await openAppearance(page);
  // Pulse · Iris: glass panes, frosted, over the glow.
  await page.getByRole('button', { name: 'Pulse · Iris', exact: true }).click();
  await expect.poll(() => root(page, 'data-theme-id')).toBe('pulse-iris');
  await page.getByRole('button', { name: 'New tab', exact: true }).first().click();
  await page
    .getByRole('dialog', { name: 'New tab' })
    .getByRole('button', { name: 'Bash', exact: true })
    .click();
  const pane = page.locator('[data-region="main"]').filter({ visible: true });
  await expect(pane.locator('[data-terminal-slot]')).toBeVisible();
  const surface = () =>
    pane.evaluate((el) => {
      const s = getComputedStyle(el);
      return { background: s.backgroundColor, frost: s.backdropFilter };
    });
  // The theme's own backdrop (tinted) lies on the pane: a frosted panel.
  const panel = await surface();
  expect(panel.background).not.toBe('rgba(0, 0, 0, 0)');
  expect(panel.frost).toContain('blur');

  // "Behind the text: Transparent" leaves the pane clear: no panel colour, no frost.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('tab', { name: 'Terminal', exact: true }).click();
  await page.getByRole('radio', { name: 'Transparent', exact: true }).click();
  await page.getByRole('tab', { name: 'Bash' }).click();
  await expect.poll(surface).toEqual({ background: 'rgba(0, 0, 0, 0)', frost: 'none' });

  // Tinted again: the panel is back.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('radio', { name: 'Tinted', exact: true }).click();
  await page.getByRole('tab', { name: 'Bash' }).click();
  await expect.poll(async () => (await surface()).frost).toContain('blur');
});

/** A 2×2 PNG, picked as a background image. */
const PIXELS = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGM8EaDBwMDAxMDAwMDAAAAPygFEiUmOcwAAAABJRU5ErkJggg==',
  'base64',
);

test('an imported background image can be deleted again, and the deletion undone', async ({
  page,
}) => {
  await openAppearance(page);
  await page.getByRole('tab', { name: 'Background' }).click();
  await page.getByRole('radio', { name: 'Image', exact: true }).click();
  const input = page.locator('input[type=file][accept="image/*"]');
  await input.setInputFiles({ name: 'dunes.png', mimeType: 'image/png', buffer: PIXELS });
  await input.setInputFiles({ name: 'forest.png', mimeType: 'image/png', buffer: PIXELS });
  const images = page.getByRole('group', { name: 'Imported images' });
  // The newest is the one shown.
  await expect(images.getByRole('button', { name: 'forest', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('.backdrop [style*="url("]').first()).toBeAttached();

  // Deleting the image shown: the background shows its colour, the other image stays.
  await images.getByRole('button', { name: 'Delete forest' }).click();
  await expect(images.getByRole('button', { name: 'forest', exact: true })).toHaveCount(0);
  await expect(images.getByRole('button', { name: 'dunes', exact: true })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await expect(page.locator('.backdrop [style*="url("]')).toHaveCount(0);

  // Undo brings it back, shown again.
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(images.getByRole('button', { name: 'forest', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('.backdrop [style*="url("]').first()).toBeAttached();

  // Deleting the last ones leaves no list.
  await images.getByRole('button', { name: 'Delete forest' }).click();
  await images.getByRole('button', { name: 'Delete dunes' }).click();
  await expect(images).toHaveCount(0);
});
