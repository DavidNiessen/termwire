// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The data tree of JSON, JSON Lines and YAML files and the Jupyter notebook viewer, against the
 * mock core's files (`src/lib/ipc/mockFiles.ts`, `~/Projects/data`).
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.freeze(Object.prototype);
  });
});

const DATA = '/home/you/Projects/data';

async function unlock(page: Page) {
  await page.goto('/?platform=linux');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('button', { name: /api-prod-eu-1/ }).first()).toBeVisible();
}

/** Opens `path` with the command palette's "Open file". */
async function openFile(page: Page, path: string) {
  await page.keyboard.press('Control+Shift+p');
  await page.locator('[cmdk-input]').fill('Open file');
  // Recently opened files match too.
  await page.getByRole('option', { name: 'Open file…', exact: true }).click();
  await page.getByLabel('File path').fill(path);
  await page.keyboard.press('Enter');
}

/** Runs the command palette entry `label`. */
async function palette(page: Page, label: string) {
  // Mod+K is a chord prefix inside Monaco; Mod+Shift+P opens the palette from anywhere.
  await page.keyboard.press('Control+Shift+p');
  await page.locator('[cmdk-input]').fill(label);
  await page.getByRole('option', { name: label, exact: true }).click();
}

const editorLines = (page: Page) => page.locator('.monaco-editor .view-lines:visible').first();
const tree = (page: Page, name: string) => page.getByRole('tree', { name: `Data tree of ${name}` });
/** The editor pane showing `name`. */
const doc = (page: Page, name: string) => page.getByRole('region', { name });
const item = (page: Page, path: string) => page.locator(`[role="treeitem"][data-path="${path}"]`);

test.describe('data tree', () => {
  test.skip(({ isMobile }) => isMobile, 'needs a hardware keyboard');

  test('shows JSON as a tree, filters it and copies paths', async ({ page }) => {
    await unlock(page);
    await openFile(page, `${DATA}/inventory.json`);
    await expect(editorLines(page)).toContainText('"region"');
    await page.getByRole('radio', { name: 'Tree' }).click();

    const t = tree(page, 'inventory.json');
    await expect(t).toBeVisible();
    // Small files open two levels deep.
    await expect(item(page, '$.hosts')).toContainText('3 items');
    await expect(item(page, '$.hosts[0]')).toContainText('5 keys');
    await expect(item(page, '$.limits.strict')).toContainText('true');
    await expect(item(page, '$.hosts[0].name')).toHaveCount(0);

    // Expand all, collapse all.
    await doc(page, 'inventory.json').getByRole('button', { name: 'Expand all' }).click();
    await expect(item(page, '$.hosts[1].backup')).toContainText('"nightly"');
    await expect(item(page, "$.limits['requests per second']")).toContainText('1200');
    await doc(page, 'inventory.json').getByRole('button', { name: 'Collapse all' }).click();
    await expect(item(page, '$.hosts')).toHaveAttribute('aria-expanded', 'false');
    await expect(item(page, '$.hosts[0]')).toHaveCount(0);

    // The filter matches keys and values and opens the paths to them.
    await page.getByLabel('Filter keys and values').fill('nightly');
    await expect(page.getByText('1 match', { exact: true })).toBeVisible();
    await expect(item(page, '$.hosts[1].backup')).toBeVisible();
    await expect(item(page, '$.hosts[0]')).toHaveCount(0);
    await expect(item(page, '$.region')).toHaveCount(0);
    await item(page, '$.hosts[1].backup').click();
    await expect(page.getByTestId('data-path')).toHaveText('$.hosts[1].backup');
    await expect(page.getByText('.hosts[1].backup', { exact: true })).toBeVisible();

    // Copy path and value from a node's menu.
    await item(page, '$.hosts[1].backup').click({ button: 'right' });
    await expect(
      page.getByRole('menuitem', { name: 'Copy jq path .hosts[1].backup' }),
    ).toBeVisible();
    await page.getByRole('menuitem', { name: 'Copy path $.hosts[1].backup' }).click();
    await expect(page.getByText('Copied').first()).toBeVisible();

    // Keyboard: up to the parent, left closes it.
    await page.getByLabel('Filter keys and values').fill('');
    await item(page, '$.hosts').click();
    await page.keyboard.press('ArrowRight');
    await expect(item(page, '$.hosts[2]')).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('data-path')).toHaveText('$.hosts[0]');
    await page.keyboard.press('ArrowLeft');
    await expect(page.getByTestId('data-path')).toHaveText('$.hosts');

    const a11y = await new AxeBuilder({ page }).include('[role="tree"]').analyze();
    expect(a11y.violations.filter((v) => v.impact === 'critical')).toEqual([]);
  });

  test('reveals nodes in the text and keeps the tree while the text is broken', async ({
    page,
  }) => {
    await unlock(page);
    await openFile(page, `${DATA}/inventory.json`);
    await page.getByRole('radio', { name: 'Split' }).click();
    await expect(editorLines(page)).toContainText('"region"');
    await item(page, '$.limits').click();
    await expect(page.locator('footer[aria-label="Status bar"]:visible')).toContainText('Ln 9,');

    // Break the JSON: an error with its place, and the last good tree stays.
    await editorLines(page).click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('oops');
    const alert = page.getByRole('alert').filter({ hasText: 'Line' });
    await expect(alert).toContainText('Line 11, column 1');
    await expect(item(page, '$.hosts')).toBeVisible();
    await page.keyboard.press('Control+z');
    await expect(alert).toHaveCount(0);

    // Live update while typing.
    await page.keyboard.press('Control+Home');
    await page.keyboard.press('End');
    await page.keyboard.type('\n  "added": 42,');
    await expect(item(page, '$.added')).toContainText('42');
  });

  test('formats, minifies and sorts JSON from the palette', async ({ page }) => {
    await unlock(page);
    await openFile(page, `${DATA}/inventory.json`);
    await expect(editorLines(page)).toContainText('"region"');
    await editorLines(page).click();
    await palette(page, 'Minify JSON');
    await expect(editorLines(page)).toContainText('{"region":"eu-central","updated"');
    await palette(page, 'Sort keys');
    await expect(editorLines(page)).toContainText('"hosts": [');
    const first = page.locator('.monaco-editor .view-line').nth(1);
    await expect(first).toContainText('"hosts"');
    await palette(page, 'Minify JSON');
    await palette(page, 'Format JSON');
    await expect(editorLines(page)).toContainText('"limits": {');
  });

  test('shows YAML and JSON Lines as trees', async ({ page }) => {
    await unlock(page);
    await openFile(page, `${DATA}/services.yaml`);
    await expect(editorLines(page)).toContainText('services:');
    await page.getByRole('radio', { name: 'Tree' }).click();
    await expect(tree(page, 'services.yaml')).toBeVisible();
    await doc(page, 'services.yaml').getByRole('button', { name: 'Expand all' }).click();
    await expect(item(page, '$.services.api.replicas')).toContainText('3');
    await expect(item(page, '$.services.api.ports[0]')).toContainText('"8080:8080"');
    await expect(item(page, '$.services.worker.enabled')).toContainText('false');
    await page.getByRole('radio', { name: 'Split' }).click();
    await item(page, '$.services.worker').click();
    await expect(page.locator('footer[aria-label="Status bar"]:visible')).toContainText('Ln 8,');

    await openFile(page, `${DATA}/events.jsonl`);
    await page.getByRole('radio', { name: 'Tree' }).click();
    await expect(item(page, '$')).toContainText('3 items');
    await expect(item(page, '$[2]')).toContainText('3 keys');
  });
});

test.describe('notebook viewer', () => {
  test.skip(({ isMobile }) => isMobile, 'needs a hardware keyboard');

  test('renders cells and outputs safely', async ({ page }) => {
    await unlock(page);
    await openFile(page, `${DATA}/report.ipynb`);
    const view = page.locator('[data-cell]').first();
    await expect(view).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Uptime report' })).toBeVisible();
    await expect(page.getByText('In [1]:')).toBeVisible();
    await expect(page.locator('[data-cell="code"]').first()).toContainText('print(host, up)');
    await expect(page.getByText('api-prod-eu-1 99.98')).toBeVisible();
    // The HTML output: the table without its script, style or remote image.
    const table = page.locator('.nb-html table');
    await expect(table).toContainText('db-primary');
    expect(await page.locator('.nb-html script, .nb-html style').count()).toBe(0);
    expect(await page.locator('.nb-html img').count()).toBe(0);
    expect(
      await page.evaluate(() => 'notebookScript' in window || '__notebookScript' in window),
    ).toBe(false);
    // The image output.
    const img = page.getByRole('img', { name: 'Image output' });
    await expect(img).toBeVisible();
    expect(await img.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBe(48);
    // The traceback in colour, escape codes gone.
    const error = page.locator('[data-output="error"]');
    await expect(error).toContainText('ZeroDivisionError: division by zero');
    await expect(
      error
        .locator('.ansi-fg-1')
        .filter({ hasText: /^ZeroDivisionError$/ })
        .first(),
    ).toBeVisible();
    expect(await error.textContent()).not.toContain('[0;31m');
    await expect(page.getByText('Python 3 · 4 cells')).toBeVisible();

    // The JSON behind it, with the data tree.
    await page.getByRole('radio', { name: 'JSON' }).click();
    await expect(editorLines(page)).toContainText('"cells"');
    await page.getByRole('radio', { name: 'Tree' }).click();
    await expect(item(page, '$.cells')).toContainText('4 items');
    await page.getByRole('radio', { name: 'Notebook' }).click();
    await expect(page.getByText('In [1]:')).toBeVisible();

    // "Open as text" stays available.
    await doc(page, 'report.ipynb')
      .getByRole('button', { name: /^Pane actions for/ })
      .click();
    await page.getByRole('menuitem', { name: 'Open as text' }).click();
    // As text it is JSON with the data tree (still in the mode chosen above).
    await expect(tree(page, 'report.ipynb')).toBeVisible();
    await page.getByRole('radio', { name: 'Source' }).click();
    await expect(editorLines(page)).toContainText('"cells"');
    await expect(page.getByRole('radio', { name: 'Notebook' })).toHaveCount(0);
  });
});
