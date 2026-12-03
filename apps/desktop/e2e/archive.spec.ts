// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The editor's archive viewer against the mock core: the sample archives in `~/Downloads`
 * (`site-backup.zip`, `logs.tar.gz`; see `src/lib/ipc/mockFiles.ts`), listing, filtering,
 * opening entries and extracting them.
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const HOME = '/home/you';

async function unlock(page: Page) {
  await page.goto('/?platform=linux');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('button', { name: /api-prod-eu-1/ }).first()).toBeVisible();
}

function invoke<T>(page: Page, cmd: string, args: Record<string, unknown>): Promise<T> {
  return page.evaluate(
    ([c, a]) =>
      (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Promise<unknown> };
        }
      ).__TAURI_INTERNALS__.invoke(c, a),
    [cmd, args] as const,
  ) as Promise<T>;
}

async function readText(page: Page, path: string): Promise<string | null> {
  try {
    const f = await invoke<{ text: string }>(page, 'fs_read_text', {
      source: { type: 'local' },
      path,
      maxBytes: null,
    });
    return f.text;
  } catch {
    return null;
  }
}

async function openFile(page: Page, path: string) {
  await page.keyboard.press('Control+Shift+p');
  await page.locator('[cmdk-input]').fill('Open file');
  await page.keyboard.press('Enter');
  await page.getByLabel('File path').fill(path);
  await page.keyboard.press('Enter');
}

const docTab = (page: Page, name: string) =>
  page.locator('[data-doc-tab]:visible', { hasText: name });
const row = (page: Page, path: string) => page.locator(`[role="row"][data-path="${path}"]`);

test.describe('archive viewer', () => {
  test.skip(({ isMobile }) => isMobile, 'needs a hardware keyboard');

  test('lists a zip, opens its entries and extracts it safely', async ({ page }) => {
    await unlock(page);
    await openFile(page, `${HOME}/Downloads/site-backup.zip`);
    const tree = page.getByRole('treegrid', { name: 'site-backup.zip' });
    await expect(tree).toBeVisible();
    await expect(page.getByText(/6 files · .* packed · zip/)).toBeVisible();
    await expect(row(page, 'site')).toBeVisible();
    await expect(row(page, 'notes.txt')).toBeVisible();
    // The entry that tries to leave the destination is marked.
    await expect(
      row(page, '../outside.txt').getByLabel('Unsafe path: never extracted'),
    ).toBeVisible();
    await expect(row(page, 'site/index.html')).toHaveCount(0);

    // Folders open with a double-click and with the keyboard.
    await row(page, 'site').dblclick();
    await expect(row(page, 'site')).toHaveAttribute('aria-expanded', 'true');
    await expect(row(page, 'site/index.html')).toBeVisible();
    await row(page, 'site').click();
    await page.keyboard.press('ArrowLeft');
    await expect(row(page, 'site/index.html')).toHaveCount(0);
    await page.keyboard.press('ArrowRight');
    await expect(row(page, 'site/css')).toBeVisible();

    // Sorting by size puts the largest file first (folders stay on top); again: smallest.
    await page.getByRole('columnheader', { name: 'Size' }).click();
    await expect(page.getByRole('columnheader', { name: 'Size' })).toHaveAttribute(
      'aria-sort',
      'descending',
    );
    await page.getByRole('columnheader', { name: 'Name' }).click();

    // The filter shows matching entries and the folders on the way.
    await page.getByLabel('Filter entries').fill('style');
    await expect(row(page, 'site/css/style.css')).toBeVisible();
    await expect(row(page, 'notes.txt')).toHaveCount(0);
    await page.getByLabel('Filter entries').fill('');

    // Entries open read-only in documents of their own: text, Markdown, images.
    await row(page, 'notes.txt').dblclick();
    await expect(docTab(page, 'site-backup.zip › notes.txt')).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.locator('.monaco-editor .view-lines').first()).toContainText(
      'Backup taken before the migration.',
    );
    await docTab(page, 'site-backup.zip').first().click();
    await row(page, 'site/img').dblclick();
    await row(page, 'site/img/logo.png').dblclick();
    await expect(
      page.getByRole('img', { name: 'site-backup.zip › site/img/logo.png' }),
    ).toBeVisible();
    await docTab(page, 'site-backup.zip').first().click();
    await row(page, 'site/README.md').click();
    await page.keyboard.press('Enter');
    await expect(docTab(page, 'site-backup.zip › site/README.md')).toHaveAttribute(
      'aria-selected',
      'true',
    );

    // Extract all: the unsafe entry is skipped, nothing lands outside the folder.
    await docTab(page, 'site-backup.zip').first().click();
    await page.getByRole('button', { name: 'Extract all…' }).click();
    await expect(page.getByRole('textbox', { name: 'Folder' })).toHaveValue(
      `${HOME}/Downloads/site-backup`,
    );
    await page.getByRole('button', { name: 'Extract', exact: true }).click();
    await expect(page.getByText('Extracted 5 files')).toBeVisible();
    await expect(page.getByText('1 entry was skipped (unsafe path).')).toBeVisible();
    expect(await readText(page, `${HOME}/Downloads/site-backup/site/index.html`)).toContain(
      'It works',
    );
    expect(await readText(page, `${HOME}/Downloads/outside.txt`)).toBeNull();

    // Again: the files exist now, and are kept unless the user agrees to replace them.
    await page.getByRole('button', { name: 'Extract all…' }).click();
    await page.getByRole('button', { name: 'Extract', exact: true }).click();
    await expect(page.getByText('5 files already exist')).toBeVisible();
    await page.getByRole('button', { name: 'Keep mine' }).click();
    await expect(page.getByText('5 existing files were kept.')).toBeVisible();

    const a11y = await new AxeBuilder({ page }).include('[role="treegrid"]').analyze();
    expect(a11y.violations.filter((v) => v.impact === 'critical')).toEqual([]);
  });

  test('lists a tar.gz and extracts the selection', async ({ page }) => {
    await unlock(page);
    await openFile(page, `${HOME}/Downloads/logs.tar.gz`);
    await expect(page.getByRole('treegrid', { name: 'logs.tar.gz' })).toBeVisible();
    await expect(page.getByText(/3 files · .* · tar\.gz/)).toBeVisible();
    await page.getByRole('button', { name: 'Expand all folders' }).click();
    await expect(row(page, 'logs/old/app.1.log')).toBeVisible();
    await expect(row(page, 'logs/latest')).toContainText('→ app.log');

    await row(page, 'logs/error.log').click();
    await row(page, 'logs/old').click({ modifiers: ['ControlOrMeta'] });
    await page.getByRole('button', { name: 'Extract selected…' }).click();
    await page.getByRole('textbox', { name: 'Folder' }).fill(`${HOME}/Downloads/picked`);
    await page.getByRole('button', { name: 'Extract', exact: true }).click();
    await expect(page.getByText('Extracted 2 files')).toBeVisible();
    expect(await readText(page, `${HOME}/Downloads/picked/logs/error.log`)).toContain(
      'disk almost full',
    );
    expect(await readText(page, `${HOME}/Downloads/picked/logs/old/app.1.log`)).toContain(
      'started',
    );
    expect(await readText(page, `${HOME}/Downloads/picked/logs/app.log`)).toBeNull();

    // The archive can still be shown as bytes.
    await page
      .locator('[data-editor-pane]:visible')
      .getByRole('button', { name: /^Pane actions for/ })
      .click();
    await page.getByRole('menuitem', { name: 'Open in hex view' }).click();
    await expect(page.getByText('1f 8b', { exact: false }).first()).toBeVisible();
  });
});
