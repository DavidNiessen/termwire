// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Git in the editor against the mock core: `~/Projects/site` is a repository on `main` with a
 * changed `app.ts` (not staged), a staged `style.css` and an untracked `TODO.md`
 * (`src/lib/ipc/mockFs.ts`).
 */
import { expect, test, type Page } from '@playwright/test';

// The packaged app freezes Object.prototype (tauri.conf.json): Monaco must cope.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.freeze(Object.prototype);
  });
});

const HOME = '/home/you';
const SITE = `${HOME}/Projects/site`;

async function unlock(page: Page) {
  await page.goto('/?platform=linux');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('button', { name: /api-prod-eu-1/ }).first()).toBeVisible();
}

/** Runs a command palette entry and answers its path prompt. */
async function paletteOpen(page: Page, command: 'Open file' | 'Open folder', path: string) {
  await page.keyboard.press('Control+k');
  await page.locator('[cmdk-input]').fill(command);
  await page.keyboard.press('Enter');
  await page.getByLabel(command === 'Open file' ? 'File path' : 'Folder path').fill(path);
  await page.keyboard.press('Enter');
}

const statusBar = (page: Page) => page.locator('footer[aria-label="Status bar"]:visible');
const docTab = (page: Page, name: string) =>
  page.locator('[data-doc-tab]:visible', { hasText: name });
const explorer = (page: Page) => page.getByRole('tree', { name: 'Explorer' });
const changes = (page: Page) => page.getByRole('tree', { name: 'Changes' });
const row = (page: Page, name: string) =>
  explorer(page).locator(`[data-tree-path="${SITE}/${name}"]`);
const editorLines = (page: Page) => page.locator('.monaco-editor .view-lines').first();

test.describe('git', () => {
  test.skip(({ isMobile }) => isMobile, 'needs a hardware keyboard');

  test('shows the branch and decorates changed files', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open folder', SITE);
    await expect(explorer(page)).toContainText('style.css');

    await expect(row(page, 'app.ts').locator('[data-git-letter="M"]')).toBeVisible();
    await expect(row(page, 'style.css').locator('[data-git-letter="M"]')).toBeVisible();
    await expect(row(page, 'TODO.md').locator('[data-git-letter="U"]')).toBeVisible();
    await expect(row(page, 'index.html').locator('[data-git-letter]')).toHaveCount(0);
    await expect(row(page, 'app.ts')).toHaveAttribute('title', `${SITE}/app.ts`);

    const branch = statusBar(page).locator('[data-git-branch="main"]');
    await expect(branch).toBeVisible();
    await expect(statusBar(page)).toContainText('↑1');

    // The status bar item opens the Changes view.
    await branch.click();
    await expect(changes(page)).toBeVisible();
  });

  test('lists changes and compares a file with its staged version', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open folder', SITE);
    await explorer(page).click();
    await page.keyboard.press('Control+Shift+g');
    const view = changes(page);
    await expect(view).toBeVisible();
    const staged = view.getByRole('treeitem', { name: 'Staged Changes' });
    const unstaged = view.getByRole('treeitem', { name: 'Changes', exact: true });
    await expect(staged.locator('[data-git-file="style.css"]')).toBeVisible();
    await expect(unstaged.locator('[data-git-file="app.ts"]')).toBeVisible();
    await expect(unstaged.locator('[data-git-file="TODO.md"]')).toContainText('U');
    await expect(staged.locator('[data-git-file]')).toHaveCount(1);

    // Unstaged: the staged version (left) against the file (right).
    await unstaged.locator('[data-git-file="app.ts"]').getByRole('button').first().click();
    await expect(docTab(page, 'app.ts (Working Tree)')).toHaveAttribute('aria-selected', 'true');
    const diff = page.locator('.monaco-diff-editor:visible');
    await expect(diff.locator('.editor.original')).toContainText('latency: number');
    await expect(diff.locator('.editor.modified')).toContainText('export function summary');

    // Staged: the last commit against the staged version.
    await staged.locator('[data-git-file="style.css"]').getByRole('button').first().click();
    await expect(docTab(page, 'style.css (Staged)')).toHaveAttribute('aria-selected', 'true');
    await expect(diff.locator('.editor.modified')).toContainText('.title');
    // Closing it goes back to the previous comparison.
    await docTab(page, 'style.css (Staged)').getByRole('button').click();
    await expect(docTab(page, 'app.ts (Working Tree)')).toHaveAttribute('aria-selected', 'true');
    await expect(diff.locator('.editor.original')).toContainText('latency: number');

    // Untracked: the file itself.
    await unstaged.locator('[data-git-file="TODO.md"]').getByRole('button').first().click();
    await expect(docTab(page, 'TODO.md')).toHaveAttribute('aria-selected', 'true');
  });

  test('marks changed lines in the gutter and follows edits and saves', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open folder', SITE);
    await paletteOpen(page, 'Open file', `${SITE}/app.ts`);
    await expect(editorLines(page)).toContainText('interface Check');
    const gutter = page.locator('.monaco-editor:visible .margin');
    await expect(gutter.locator('.tw-git-modified')).toHaveCount(1);
    await expect(gutter.locator('.tw-git-added').first()).toBeVisible();

    await row(page, 'index.html').click();
    await expect(editorLines(page)).toContainText('All systems operational');
    await expect(gutter.locator('.tw-git-gutter')).toHaveCount(0);
    await editorLines(page).click();
    await page.keyboard.press('Control+Home');
    await page.keyboard.press('Enter');
    await expect(gutter.locator('.tw-git-added')).toHaveCount(1);
    await page.keyboard.press('Control+s');
    await expect(row(page, 'index.html').locator('[data-git-letter="M"]')).toBeVisible();
    await expect(docTab(page, 'index.html').locator('[data-git-letter="M"]')).toBeVisible();
  });

  test('says when a folder is not in a repository', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open folder', `${HOME}/Documents`);
    await explorer(page).click();
    await page.keyboard.press('Control+Shift+g');
    await expect(page.getByText('This folder is not in a git repository')).toBeVisible();
    await expect(statusBar(page).locator('[data-git-branch]')).toHaveCount(0);
  });
});
