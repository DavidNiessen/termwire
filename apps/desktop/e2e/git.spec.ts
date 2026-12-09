// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Git in the editor and the project explorer's source control view against the mock core: `~/Projects/site` is a repository on `main` with a
 * changed `app.ts` (not staged), a staged `style.css` and an untracked `TODO.md`
 * (`src/lib/ipc/mockFs.ts`), and two commits by Grace Hopper and Ada Lovelace.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';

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
/** Turns auto save off, as if chosen in Settings → Editor (it is on by default). */
async function autoSaveOff(page: Page) {
  await page.evaluate(
    (value) =>
      (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Promise<unknown> };
        }
      ).__TAURI_INTERNALS__.invoke('save_settings', { name: 'editor', value, deviceOnly: false }),
    { autoSave: 'off', autoSaveChosen: true },
  );
}

async function paletteOpen(page: Page, command: 'Open file', path: string) {
  await page.keyboard.press('Control+Shift+p');
  await page.locator('[cmdk-input]').fill(command);
  await page.keyboard.press('Enter');
  await page.getByLabel('File path').fill(path);
  await page.keyboard.press('Enter');
}

const docTab = (page: Page, name: string) =>
  page.locator('[data-doc-tab]:visible', { hasText: name });
const panel = (page: Page) => page.getByRole('complementary', { name: 'Project explorer' });

/**
 * Opens the git panel's More actions menu and, through the submenus of `path` (Pull, Stash…),
 * chooses its last entry (a submenu's name last: it stays open, to look at its entries).
 */
async function gitMenu(page: Page, ...path: string[]) {
  await panel(page).getByRole('button', { name: 'More actions' }).click();
  // Each name in the menu that opened last (the Fetch submenu has a Fetch entry).
  for (const name of path)
    await page.getByRole('menu').last().getByRole('menuitem', { name, exact: true }).click();
}
const explorer = (page: Page) => panel(page).getByRole('tree', { name: 'Files' });
const changes = (page: Page) => page.getByRole('tree', { name: 'Changes' });
const terminalText = (page: Page) =>
  page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());

/** A terminal in the repository with the project explorer beside it. */
async function inSite(page: Page) {
  await page.keyboard.press('Control+Shift+t');
  await expect(page.getByRole('tab', { name: /Local|Bash/ }).first()).toBeVisible();
  await expect.poll(() => terminalText(page), { timeout: 10_000 }).toContain('$');
  await page.keyboard.type('cd Projects/site\n');
  await page.getByRole('button', { name: 'Project explorer' }).click();
  await expect(explorer(page)).toContainText('style.css');
}

/** The project explorer's source control view. */
async function sourceControl(page: Page) {
  await panel(page)
    .getByRole('tab', { name: /^Source control/ })
    .click();
  await expect(changes(page)).toBeVisible();
}
const row = (page: Page, name: string) =>
  explorer(page).locator(`[data-tree-path="${SITE}/${name}"]`);
const editorLines = (page: Page) => page.locator('.monaco-editor .view-lines').first();

/** Runs command palette entry `label` (Mod+Shift+P: in the code editor, Mod+K starts chords). */
async function runPalette(page: Page, label: string) {
  await page.keyboard.press('Control+Shift+p');
  await page.locator('[cmdk-input]').fill(label);
  await page.keyboard.press('Enter');
}

/** Clicks button `action` of file `path` in a group of the Changes view (shown on hover). */
async function rowAction(group: Locator, path: string, action: string) {
  const r = group.locator(`[data-git-file="${path}"]`);
  await r.hover();
  await r.locator(`[data-git-action="${action}"]`).click();
}

/** Clicks button `action` of a group's header (shown on hover). */
async function groupAction(group: Locator, action: string) {
  const button = group.locator(`[data-git-action="${action}"]`);
  await group.locator('> div').first().hover();
  await button.click();
}

test.describe('git', () => {
  test.skip(({ isMobile }) => isMobile, 'needs a hardware keyboard');

  test('shows the branch and decorates changed files', async ({ page }) => {
    await unlock(page);
    await inSite(page);

    await expect(row(page, 'app.ts').locator('[data-git-letter="M"]')).toBeVisible();
    await expect(row(page, 'style.css').locator('[data-git-letter="M"]')).toBeVisible();
    await expect(row(page, 'TODO.md').locator('[data-git-letter="U"]')).toBeVisible();
    await expect(row(page, 'index.html').locator('[data-git-letter]')).toHaveCount(0);
    await expect(row(page, 'app.ts')).toHaveAttribute('title', `${SITE}/app.ts`);

    // The source control view's tab counts the changed files; the view shows the branch.
    await expect(panel(page).getByRole('tab', { name: 'Source control, 3' })).toBeVisible();
    await sourceControl(page);
    await expect(panel(page).locator('[data-git-branch="main"]')).toBeVisible();
    await expect(panel(page)).toContainText('↑1');
  });

  test('lists changes and compares a file with its staged version', async ({ page }) => {
    await unlock(page);
    await inSite(page);
    await sourceControl(page);
    const view = changes(page);
    const staged = view.getByRole('treeitem', { name: 'Staged Changes' });
    const unstaged = view.getByRole('treeitem', { name: 'Changes', exact: true });
    await expect(staged.locator('[data-git-file="style.css"]')).toBeVisible();
    await expect(unstaged.locator('[data-git-file="app.ts"]')).toBeVisible();
    await expect(unstaged.locator('[data-git-file="TODO.md"]')).toContainText('U');
    await expect(staged.locator('[data-git-file]')).toHaveCount(1);

    // Unstaged: the staged version (left) against the file (right), beside the terminal.
    await unstaged.locator('[data-git-file="app.ts"]').getByRole('button').first().click();
    await expect(docTab(page, 'app.ts (Working Tree)')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('[data-editor-pane]:visible')).toHaveCount(1);
    await expect(page.locator('[data-terminal-slot]').filter({ visible: true })).toHaveCount(1);
    const diff = page.locator('.monaco-diff-editor:visible');
    await expect(diff.locator('.editor.original')).toContainText('latency: number');
    await expect(diff.locator('.editor.modified')).toContainText('export function summary');

    // Staged: the last commit against the staged version, in the same editor pane.
    await staged.locator('[data-git-file="style.css"]').getByRole('button').first().click();
    await expect(docTab(page, 'style.css (Staged)')).toHaveAttribute('aria-selected', 'true');
    await expect(diff.locator('.editor.modified')).toContainText('.title');
    // Closing it goes back to the previous comparison.
    await page.locator('[data-close-doc="style.css (Staged)"]').click();
    await expect(docTab(page, 'app.ts (Working Tree)')).toHaveAttribute('aria-selected', 'true');
    await expect(diff.locator('.editor.original')).toContainText('latency: number');

    // Untracked: the file itself.
    await unstaged.locator('[data-git-file="TODO.md"]').getByRole('button').first().click();
    await expect(docTab(page, 'TODO.md')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('[data-editor-pane]:visible')).toHaveCount(1);
  });

  test('compares a changed file with its last commit', async ({ page }) => {
    await unlock(page);
    await inSite(page);
    const menu = page.getByRole('menu');
    const diff = page.locator('.monaco-diff-editor:visible');

    // From the explorer: only changed files have a version to compare with.
    await row(page, 'index.html').click({ button: 'right' });
    await expect(menu.getByRole('menuitem', { name: 'Open', exact: true })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Compare with HEAD' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await row(page, 'TODO.md').click({ button: 'right' });
    await expect(menu.getByRole('menuitem', { name: 'Open', exact: true })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Compare with HEAD' })).toHaveCount(0);
    await page.keyboard.press('Escape');

    // A staged change is compared with the last commit too (not with the staged version).
    await row(page, 'style.css').click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Compare with HEAD' }).click();
    await expect(docTab(page, 'style.css (HEAD ↔ Working Tree)')).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(diff.locator('.editor.modified')).toContainText('.title');
    await expect(diff.locator('.editor.original')).not.toContainText('.title');
    await expect(diff.locator('.editor.original')).toContainText('body');

    // From the source control view's context menu.
    await sourceControl(page);
    await changes(page).locator('[data-git-file="app.ts"]').click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Compare with HEAD' }).click();
    await expect(docTab(page, 'app.ts (HEAD ↔ Working Tree)')).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(diff.locator('.editor.original')).toContainText('latency: number');
    await expect(diff.locator('.editor.modified')).toContainText('export function summary');

    // The right side is the file itself: an edit there shows in the file's own tab.
    await paletteOpen(page, 'Open file', `${SITE}/app.ts`);
    await expect(editorLines(page)).toContainText('interface Check');
    await runPalette(page, 'Compare with HEAD');
    await expect(docTab(page, 'app.ts (HEAD ↔ Working Tree)')).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(docTab(page, 'app.ts (HEAD ↔ Working Tree)')).toHaveCount(1);
  });

  test('marks changed lines in the gutter and follows edits and saves', async ({ page }) => {
    await unlock(page);
    await inSite(page);
    await row(page, 'app.ts').dblclick();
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

  test('stages, unstages and discards files', async ({ page }) => {
    await unlock(page);
    await inSite(page);
    await sourceControl(page);
    const view = changes(page);
    const staged = view.getByRole('treeitem', { name: 'Staged Changes' });
    const unstaged = view.getByRole('treeitem', { name: 'Changes', exact: true });
    await expect(unstaged.locator('[data-git-file="app.ts"]')).toBeVisible();

    // One file: stage it, then unstage it again.
    await rowAction(unstaged, 'app.ts', 'stage');
    await expect(staged.locator('[data-git-file="app.ts"]')).toBeVisible();
    await expect(unstaged.locator('[data-git-file="app.ts"]')).toHaveCount(0);
    await rowAction(staged, 'app.ts', 'unstage');
    await expect(unstaged.locator('[data-git-file="app.ts"]')).toBeVisible();
    await expect(staged.locator('[data-git-file]')).toHaveCount(1);

    // A whole group.
    await groupAction(unstaged, 'stage-all');
    await expect(staged.locator('[data-git-file]')).toHaveCount(3);
    await expect(unstaged).toHaveCount(0);
    await groupAction(staged, 'unstage-all');
    await expect(staged).toHaveCount(0);
    await expect(unstaged.locator('[data-git-file]')).toHaveCount(3);

    // Discarding asks first; cancelling keeps the change.
    await rowAction(unstaged, 'app.ts', 'discard');
    const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'));
    await expect(dialog).toContainText('Discard the changes of app.ts?');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(unstaged.locator('[data-git-file="app.ts"]')).toBeVisible();
    await rowAction(unstaged, 'app.ts', 'discard');
    await dialog.getByRole('button', { name: 'Discard Changes' }).click();
    await expect(unstaged.locator('[data-git-file="app.ts"]')).toHaveCount(0);
    await panel(page).getByRole('tab', { name: 'Files' }).click();
    await expect(row(page, 'app.ts').locator('[data-git-letter]')).toHaveCount(0);
    await sourceControl(page);

    // An untracked file is deleted.
    await rowAction(unstaged, 'TODO.md', 'discard');
    await expect(dialog).toContainText('untracked file or folder is deleted');
    await dialog.getByRole('button', { name: 'Delete' }).click();
    await expect(view.locator('[data-git-file="TODO.md"]')).toHaveCount(0);
  });

  test('commits what is staged and amends the last commit', async ({ page }) => {
    await unlock(page);
    await inSite(page);
    await sourceControl(page);
    const view = changes(page);
    const staged = view.getByRole('treeitem', { name: 'Staged Changes' });
    const unstaged = view.getByRole('treeitem', { name: 'Changes', exact: true });
    await expect(staged.locator('[data-git-file="style.css"]')).toBeVisible();
    const message = page.getByRole('textbox', { name: 'Commit message' });
    const commit = page.getByRole('button', { name: 'Commit', exact: true });
    await expect(commit).toBeDisabled();

    await message.fill('Style the title');
    await expect(commit).toBeEnabled();
    await message.press('Control+Enter');
    await expect(
      page.locator('[data-sonner-toast]').getByText(/^Committed [0-9a-f]{7}$/),
    ).toBeVisible();
    await expect(staged).toHaveCount(0);
    await expect(message).toHaveValue('');
    await expect(panel(page)).toContainText('↑2');

    // Amend: an empty message keeps the last one.
    await rowAction(unstaged, 'app.ts', 'stage');
    await expect(staged.locator('[data-git-file="app.ts"]')).toBeVisible();
    await page.getByLabel('Amend last commit').check();
    await page.getByRole('button', { name: 'Amend', exact: true }).click();
    await expect(
      page.locator('[data-sonner-toast]').getByText(/Amended the last commit/),
    ).toBeVisible();
    await expect(staged).toHaveCount(0);

    // The new commit is in the file's history, under its kept message.
    await panel(page).getByRole('tab', { name: 'Files' }).click();
    await row(page, 'app.ts').dblclick();
    await expect(editorLines(page)).toContainText('interface Check');
    await editorLines(page).click();
    await runPalette(page, 'File History');
    const history = page.getByRole('dialog');
    await expect(history.locator('[data-git-commit]').first()).toContainText('Style the title');
  });

  test('shows who last changed the current line', async ({ page }) => {
    await unlock(page);
    // Blame of unsaved edits (auto save would save them a moment later).
    await autoSaveOff(page);
    await paletteOpen(page, 'Open file', `${SITE}/app.ts`);
    await expect(editorLines(page)).toContainText('interface Check');
    const blame = page.locator('.monaco-editor:visible .tw-git-blame');
    // The note's text (Monaco may draw a long note in several pieces).
    const note = page.locator('.monaco-editor:visible .view-line', {
      has: page.locator('.tw-git-blame'),
    });
    await editorLines(page).click();
    await page.keyboard.press('Control+Home');
    await expect(blame.first()).toBeVisible();
    await expect(note).toContainText('Grace Hopper');
    await expect(note).toContainText('Start the status page');
    // Line 4 is changed and not committed.
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown');
    await expect(note).toContainText('You, not committed yet');

    // An edited line shows nothing; unchanged lines still do.
    await page.keyboard.press('Control+Home');
    await page.keyboard.type('// ');
    await expect(blame).toHaveCount(0);
    await page.keyboard.press('ArrowDown');
    await expect(note).toContainText('Grace Hopper');

    // Taking the edit out again brings it back (the document still has unsaved changes).
    await page.keyboard.press('Control+Home');
    for (let i = 0; i < 3; i++) await page.keyboard.press('Delete');
    await expect(editorLines(page)).toContainText('interface Check {');
    await expect(note).toContainText('Grace Hopper');
  });

  test('keeps the cursor before the blame note', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open file', `${SITE}/app.ts`);
    await expect(editorLines(page)).toContainText('interface Check');
    const blame = page.locator('.monaco-editor:visible .tw-git-blame');
    await editorLines(page).click();
    await page.keyboard.press('Control+Home');
    // (The note may be drawn in two parts: its leading gap and its text.)
    await expect(blame.first()).toBeVisible();
    // A click far right of the line's end, with the note shown: the cursor goes to the end of
    // the text, not past the note. (The note is drawn again after a short wait: retry until
    // it holds still.)
    await expect(async () => {
      const note = await blame.last().boundingBox({ timeout: 1000 });
      if (!note) throw new Error('no blame note');
      await page.mouse.click(note.x + note.width + 40, note.y + note.height / 2);
      const cursor = await page
        .locator('.monaco-editor:visible .cursor')
        .first()
        .boundingBox({ timeout: 1000 });
      if (!cursor) throw new Error('no cursor');
      const gap = await blame.first().boundingBox({ timeout: 1000 });
      expect(cursor.x).toBeLessThanOrEqual((gap ?? note).x + 1);
      // Right at the end of the text, not further on (a gap before the note must not move it).
      const textEnd = await page.evaluate(() => {
        const line = document.querySelector('.monaco-editor .view-line');
        const spans = [...(line?.querySelectorAll(':scope > span > span') ?? [])].filter(
          (el) => !el.classList.contains('tw-git-blame') && el.textContent.trim() !== '',
        );
        return spans.at(-1)?.getBoundingClientRect().right ?? 0;
      });
      expect(Math.abs(cursor.x - textEnd)).toBeLessThan(4);
    }).toPass({ timeout: 15_000 });

    // On an empty line (line 6) the cursor stays at the start of the line, before the note.
    const lineStart = await page.evaluate(
      () => document.querySelector('.monaco-editor .view-lines')?.getBoundingClientRect().left ?? 0,
    );
    await page.keyboard.press('Control+Home');
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowDown');
    await expect(page.getByText('Ln 6, Col 1')).toBeVisible();
    await expect(async () => {
      await expect(blame.first()).toBeVisible();
      const cursor = await page
        .locator('.monaco-editor:visible .cursor')
        .first()
        .boundingBox({ timeout: 1000 });
      if (!cursor) throw new Error('no cursor');
      expect(Math.abs(cursor.x - lineStart)).toBeLessThan(4);
    }).toPass({ timeout: 15_000 });
  });

  test('compares a version from the file history with the file', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open file', `${SITE}/app.ts`);
    await expect(editorLines(page)).toContainText('interface Check');
    await runPalette(page, 'File History');
    const history = page.getByRole('dialog');
    const items = history.locator('[data-git-commit]');
    await expect(items).toHaveCount(2);
    await expect(items.first()).toContainText('Show the uptime of every check');
    await expect(items.first()).toContainText('Ada Lovelace');
    await expect(items.nth(1)).toContainText('Start the status page');

    await items.nth(1).click();
    const tab = page.locator('[data-doc-tab]:visible', { hasText: '↔ Working Tree' });
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(tab).toContainText(/app\.ts \([0-9a-f]{7} ↔ Working Tree\)/);
    const diff = page.locator('.monaco-diff-editor:visible');
    await expect(diff.locator('.editor.original')).toContainText('latency: number');
    await expect(diff.locator('.editor.modified')).toContainText('export function summary');
  });

  test('switches branches from the branch picker', async ({ page }) => {
    await unlock(page);
    await inSite(page);
    // An open file follows the branch.
    await row(page, 'index.html').click();
    await expect(editorLines(page)).toContainText('All systems operational');
    await sourceControl(page);
    const branchLine = (name: string) => panel(page).locator(`[data-git-branch="${name}"]`);

    await panel(page)
      .getByRole('button', { name: /^Switch branch/ })
      .click();
    const picker = page.getByRole('dialog', { name: 'Switch Branch' });
    const item = (name: string) => picker.locator(`[data-git-branch-item="${name}"]`);
    await expect(item('main')).toContainText('current');
    await expect(item('main')).toContainText('origin/main');
    await expect(item('fix/typo')).toBeVisible();
    await expect(item('feature/dark-mode')).toBeVisible();
    await expect(item('origin/release/1.0')).toBeVisible();
    await expect(picker.getByRole('group', { name: 'Remote Branches' })).toContainText(
      'origin/feature/dark-mode',
    );

    // Typing filters; Enter switches.
    await picker.locator('[cmdk-input]').fill('typo');
    await expect(item('main')).toHaveCount(0);
    await expect(item('fix/typo')).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(item('fix/typo')).toHaveAttribute('data-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(picker).toBeHidden();
    await expect(
      page.locator('[data-sonner-toast]').getByText('Switched to fix/typo'),
    ).toBeVisible();
    await expect(branchLine('fix/typo')).toBeVisible();
    await expect(editorLines(page)).toContainText('All systems go');
    // Changes the branch does not touch come along.
    await expect(changes(page).locator('[data-git-file="app.ts"]')).toBeVisible();

    // A remote branch becomes a local branch that tracks it.
    await panel(page)
      .getByRole('button', { name: /^Switch branch/ })
      .click();
    await picker.locator('[cmdk-input]').fill('release');
    await item('origin/release/1.0').click();
    await expect(branchLine('release/1.0')).toBeVisible();
    await panel(page)
      .getByRole('button', { name: /^Switch branch/ })
      .click();
    await expect(item('release/1.0')).toContainText('current');
    await expect(item('release/1.0')).toContainText('origin/release/1.0');
    await page.keyboard.press('Escape');
    await expect(picker).toBeHidden();
  });

  test('creates branches', async ({ page }) => {
    await unlock(page);
    await inSite(page);
    await sourceControl(page);
    const openPicker = () =>
      panel(page)
        .getByRole('button', { name: /^Switch branch/ })
        .click();
    const branchLine = (name: string) => panel(page).locator(`[data-git-branch="${name}"]`);
    const nameField = page.getByRole('textbox', { name: 'Branch name' });
    const create = page.getByRole('button', { name: 'Create Branch' });

    // What was typed in the filter becomes the name.
    await openPicker();
    await page.locator('[cmdk-input]').fill('topic/idea');
    await expect(page.locator('[data-git-branch-action="create"]')).toContainText(
      'Create new branch “topic/idea”…',
    );
    await page.keyboard.press('Enter');
    await expect(nameField).toHaveValue('topic/idea');
    await expect(page.getByRole('dialog')).toContainText('The branch starts at main');
    await nameField.press('Enter');
    await expect(
      page.locator('[data-sonner-toast]').getByText('Created branch topic/idea and switched to it'),
    ).toBeVisible();
    await expect(branchLine('topic/idea')).toBeVisible();

    // Names git does not allow, or that a branch has, are refused as they are typed.
    await openPicker();
    await page.locator('[data-git-branch-action="create"]').click();
    await nameField.fill('bad..name');
    await expect(page.getByText('Git does not allow this name')).toBeVisible();
    await expect(create).toBeDisabled();
    await nameField.fill('main');
    await expect(page.getByText('A branch with this name already exists.')).toBeVisible();
    await expect(create).toBeDisabled();

    // From another branch.
    await page.getByRole('button', { name: 'Back' }).click();
    await page.locator('[data-git-branch-action="create-from"]').click();
    await expect(page.getByRole('dialog', { name: 'Create New Branch From…' })).toBeVisible();
    await page.locator('[data-git-branch-item="fix/typo"]').click();
    await expect(page.getByRole('dialog')).toContainText('The branch starts at fix/typo');
    await nameField.fill('typo-2');
    await create.click();
    await expect(branchLine('typo-2')).toBeVisible();
    await openPicker();
    await expect(page.locator('[data-git-branch-item="typo-2"]')).toContainText('current');
    await expect(page.locator('[data-git-branch-item="topic/idea"]')).toBeVisible();
  });

  test('offers to stash local changes that are in the way', async ({ page }) => {
    await unlock(page);
    await inSite(page);
    await sourceControl(page);
    const switchTo = async (filter: string) => {
      await panel(page)
        .getByRole('button', { name: /^Switch branch/ })
        .click();
      await page.locator('[cmdk-input]').fill(filter);
      await page.locator('[data-git-branch-item="feature/dark-mode"]').click();
    };
    const blocked = page.getByRole('dialog', {
      name: 'Local changes are in the way of feature/dark-mode',
    });

    // The branch changes app.ts, which has changes: git refuses, nothing changes.
    await switchTo('dark');
    await expect(blocked).toContainText('app.ts');
    await blocked.getByRole('button', { name: 'Cancel' }).click();
    await expect(blocked).toBeHidden();
    await expect(panel(page).locator('[data-git-branch="main"]')).toBeVisible();
    await expect(changes(page).locator('[data-git-file="app.ts"]')).toBeVisible();

    // Stash and switch: the changes (untracked files too) go to the stash.
    await switchTo('dark');
    await blocked.getByRole('button', { name: 'Stash and Switch' }).click();
    const toast = page.locator('[data-sonner-toast]', { hasText: 'Switched to feature/dark-mode' });
    await expect(toast).toBeVisible();
    await expect(toast).toContainText('Pop the stash from Stashes');
    await expect(panel(page).locator('[data-git-branch="feature/dark-mode"]')).toBeVisible();
    await expect(panel(page).getByText('No changes.')).toBeVisible();
    await expect(changes(page).getByRole('treeitem', { name: 'Stashes' })).toContainText('1');
  });

  test('keeps stashes to look at, apply, pop and drop', async ({ page }) => {
    await unlock(page);
    await inSite(page);
    await sourceControl(page);
    const view = changes(page);
    const toast = (text: string | RegExp) => page.locator('[data-sonner-toast]').getByText(text);
    const stashes = view.getByRole('treeitem', { name: 'Stashes' });
    const stash = (i: number) => stashes.locator(`[data-git-stash="${String(i)}"]`);
    const stashAction = async (i: number, action: string) => {
      await stash(i).hover();
      await stash(i).locator(`[data-git-action="${action}"]`).click();
    };
    await expect(stashes).toHaveCount(0);

    // Without untracked files: TODO.md stays.
    await gitMenu(page, 'Stash', 'Stash Changes…');
    const ask = page.getByRole('dialog', { name: 'Stash your changes' });
    await ask.getByLabel('Message').fill('half done');
    await ask.getByRole('button', { name: 'Stash' }).click();
    await expect(toast('Stashed your changes')).toBeVisible();
    await expect(view.locator('[data-git-file="app.ts"]')).toHaveCount(0);
    await expect(view.locator('[data-git-file="TODO.md"]')).toBeVisible();

    // The list is closed at first; a stash lists its files, and a file compares.
    await stashes.getByRole('button', { name: 'Stashes' }).click();
    await expect(stash(0)).toContainText('half done');
    await expect(stash(0)).toContainText('main');
    await stash(0)
      .getByRole('button', { name: /half done/ })
      .click();
    await expect(stashes.locator('[data-git-stash-file="style.css"]')).toBeVisible();
    await stashes.locator('[data-git-stash-file="app.ts"]').click();
    await expect(docTab(page, 'app.ts (stash@{0})')).toBeVisible();

    // With untracked files, and git's message.
    await gitMenu(page, 'Stash', 'Stash Including Untracked…');
    await page
      .getByRole('dialog', { name: 'Stash your changes and untracked files' })
      .getByRole('button', { name: 'Stash' })
      .click();
    await expect(panel(page).getByText('No changes.')).toBeVisible();
    await expect(stash(0)).toContainText('Work in progress on');
    await expect(stash(1)).toContainText('half done');

    // Pop the older one; apply the newer one, which stays.
    await stashAction(1, 'pop-stash');
    await expect(toast('Popped stash@{1}')).toBeVisible();
    await expect(view.locator('[data-git-file="app.ts"]')).toBeVisible();
    await expect(stash(1)).toHaveCount(0);
    await stashAction(0, 'apply-stash');
    await expect(toast('Applied stash@{0}')).toBeVisible();
    await expect(view.locator('[data-git-file="TODO.md"]')).toBeVisible();
    // Again: its file is there now.
    await stashAction(0, 'apply-stash');
    await expect(toast(/in the way of the stash/)).toBeVisible();

    // Dropping asks first.
    await stashAction(0, 'drop-stash');
    const confirm = page.getByRole('alertdialog').or(page.getByRole('dialog'));
    await expect(confirm).toContainText('Drop stash@{0}?');
    await confirm.getByRole('button', { name: 'Drop' }).click();
    await expect(toast('Dropped stash@{0}')).toBeVisible();
    await expect(stashes).toHaveCount(0);
  });

  test('syncs with the remote, asking for the password git needs', async ({ page }) => {
    await unlock(page);
    await inSite(page);
    await sourceControl(page);

    // main has a commit to push; origin has one main lacks (not fetched yet).
    const sync = panel(page).getByRole('button', { name: /^Sync Changes: 0 to pull, 1 to push/ });
    await sync.click();
    await expect(panel(page).getByRole('status', { name: 'Pulling' })).toBeVisible();
    await expect(page.locator('[data-sonner-toast]', { hasText: /^Pulled/ })).toBeVisible();

    // The push needs GitHub credentials: git asks through the app's dialog.
    const ask = page.getByRole('dialog', { name: 'Git asks · site' });
    await expect(ask).toContainText('git or ssh asks this while it talks to a remote');
    await ask.getByLabel("Username for 'https://github.com':").fill('you');
    await ask.getByRole('button', { name: 'Continue' }).click();
    await expect(ask.getByLabel("Password for 'https://you@github.com':")).toBeVisible();
    await ask.getByLabel("Password for 'https://you@github.com':").fill('token');
    await ask.getByRole('button', { name: 'Continue' }).click();
    await expect(ask).toBeHidden();
    await expect(
      page.locator('[data-sonner-toast]', { hasText: 'Pushed to origin/main' }),
    ).toBeVisible();
    await expect(sync).toBeHidden();

    // A fetch can be stopped while it runs.
    await gitMenu(page, 'Fetch', 'Fetch');
    const fetching = panel(page).getByRole('status', { name: 'Fetching' });
    await expect(fetching).toBeVisible();
    await expect(fetching.locator('[data-git-progress]')).toContainText(/Counting objects \d+%/);
    await fetching.getByRole('button', { name: 'Stop' }).click();
    await expect(
      page.locator('[data-sonner-toast]', { hasText: 'Fetching stopped' }),
    ).toBeVisible();
    await expect(fetching).toBeHidden();
  });

  test('fetches on refresh and follows what changes the repository outside the app', async ({
    page,
  }) => {
    await unlock(page);
    await inSite(page);
    await sourceControl(page);
    const watched = () =>
      page.evaluate(() =>
        (window as unknown as { __mockGitWatched: () => string[] }).__mockGitWatched(),
      );
    // The repository on this device is watched while it shows.
    await expect.poll(watched).toEqual([SITE]);

    // Refresh fetches: the commit origin has shows, without a notification for it.
    await expect(
      panel(page).getByRole('button', { name: /^Sync Changes: 0 to pull, 1 to push/ }),
    ).toBeVisible();
    await panel(page).getByRole('button', { name: 'Fetch and refresh' }).click();
    await expect(
      panel(page).getByRole('button', { name: /^Sync Changes: 1 to pull, 1 to push/ }),
    ).toBeVisible();
    await expect(page.locator('[data-sonner-toast]', { hasText: 'Fetched' })).toHaveCount(0);

    // A commit made in a terminal shows in the graph and leaves the changes, unasked.
    const graph = changes(page).getByRole('treeitem', { name: 'Graph' });
    await graph.getByRole('button', { name: 'Graph' }).click();
    await expect(graph.locator('[data-git-graph-commit]').first()).toBeVisible();
    const told = await page.evaluate(() =>
      (
        window as unknown as { __mockGitCommitOutside: (m: string) => Promise<boolean> }
      ).__mockGitCommitOutside('Commit from the terminal'),
    );
    expect(told).toBe(true);
    await expect(
      graph.locator('[data-git-graph-commit]', { hasText: 'Commit from the terminal' }),
    ).toBeVisible();
    await expect(changes(page).locator('[data-git-file="app.ts"]')).toHaveCount(0);
    await expect(changes(page).locator('[data-git-file="style.css"]')).toHaveCount(0);
    await expect(changes(page).locator('[data-git-file="TODO.md"]')).toBeVisible();
    await expect(
      panel(page).getByRole('button', { name: /^Sync Changes: 1 to pull, 2 to push/ }),
    ).toBeVisible();

    // Nothing is watched once the view is gone.
    await panel(page)
      .getByRole('tab', { name: /^Files/ })
      .click();
    await expect.poll(watched).toEqual([]);
  });

  test('publishes a branch that has no upstream', async ({ page }) => {
    await unlock(page);
    await inSite(page);
    await sourceControl(page);
    await panel(page)
      .getByRole('button', { name: /^Switch branch/ })
      .click();
    await page.locator('[cmdk-input]').fill('typo');
    await page.locator('[data-git-branch-item="fix/typo"]').click();
    await expect(panel(page).locator('[data-git-branch="fix/typo"]')).toBeVisible();

    await panel(page).getByRole('button', { name: 'Publish Branch' }).click();
    const ask = page.getByRole('dialog', { name: 'Git asks · site' });
    await ask.getByLabel("Username for 'https://github.com':").fill('you');
    await ask.getByRole('button', { name: 'Continue' }).click();
    await ask.getByLabel("Password for 'https://you@github.com':").fill('token');
    await ask.getByRole('button', { name: 'Continue' }).click();
    const published = page.locator('[data-sonner-toast]', {
      hasText: 'Published fix/typo to origin',
    });
    await expect(published).toBeVisible();
    await expect(panel(page).getByRole('button', { name: 'Publish Branch' })).toBeHidden();
    // On GitHub: a pull request can follow.
    await published.getByRole('button', { name: 'Create Pull Request' }).click();
    await expect(docTab(page, 'New Pull Request')).toBeVisible();
    await expect(
      page.locator('[data-github-new-pull] [data-github-head-state="pushed"]'),
    ).toHaveText('On origin');
  });

  test('publishes a repository without remotes to a new repository on GitHub', async ({ page }) => {
    await unlock(page);
    await inSite(page);
    await sourceControl(page);
    const toast = (text: string) => page.locator('[data-sonner-toast]', { hasText: text });

    // With its remote on GitHub, nothing to publish there.
    await gitMenu(page, 'Remote');
    await expect(page.getByRole('menuitem', { name: 'Publish to GitHub…' })).toHaveCount(0);
    await page.getByRole('menuitem', { name: 'Remove Remote…' }).click();
    await page
      .getByRole('dialog', { name: 'Remove remote origin?' })
      .getByRole('button', { name: 'Remove' })
      .click();
    await expect(toast('Removed remote origin')).toBeVisible();
    await gitMenu(page, 'Remote');
    await expect(page.getByRole('menuitem', { name: 'Publish to GitHub…' })).toBeVisible();
    // No GitHub remote any more: no GitHub submenu.
    await expect(page.getByRole('menuitem', { name: 'GitHub', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');

    // Publishing the branch asks where to: a new repository on GitHub.
    await panel(page).getByRole('button', { name: 'Publish Branch' }).click();
    const where = page.getByRole('dialog', { name: 'Publish where?' });
    await where.getByRole('button', { name: 'New on GitHub…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Publish to GitHub' });
    await expect(dialog.getByLabel('Repository name')).toHaveValue('site');
    await expect(dialog.getByRole('radio', { name: 'Private' })).toBeChecked();
    await expect(dialog).toContainText('Only you and the people given access can see it.');
    await dialog.getByLabel('Repository name').fill('my site');
    await expect(dialog).toContainText('it cannot end in .git');
    await expect(dialog.locator('[data-github-publish]')).toBeDisabled();
    // A name the account has already: GitHub says so, and the dialog stays.
    await dialog.getByLabel('Repository name').fill('site');
    await dialog.locator('[data-github-publish]').click();
    await expect(dialog.getByRole('alert')).toContainText('name already exists on this account');
    // In the organization instead, public.
    await dialog.getByLabel('Owner').selectOption('acme');
    await expect(dialog.getByRole('alert')).toBeHidden();
    await dialog.getByRole('radio', { name: 'Public' }).click();
    await dialog.getByLabel('Description').fill('The site');
    await dialog.locator('[data-github-publish]').click();
    await expect(dialog).toBeHidden();

    // Added as origin, and the branch pushed there.
    const ask = page.getByRole('dialog', { name: 'Git asks · site' });
    await ask.getByLabel("Username for 'https://github.com':").fill('you');
    await ask.getByRole('button', { name: 'Continue' }).click();
    await ask.getByLabel("Password for 'https://you@github.com':").fill('token');
    await ask.getByRole('button', { name: 'Continue' }).click();
    await expect(toast('Published main to origin')).toBeVisible();
    await gitMenu(page, 'Remote');
    await expect(page.getByRole('menuitem', { name: 'Publish to GitHub…' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await gitMenu(page, 'GitHub', 'Open Repository on GitHub');
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as { __openedUrls?: string[] }).__openedUrls?.at(-1) ?? '',
        ),
      )
      .toBe('https://github.com/acme/site');
  });

  test('forks a repository it cannot push to, the fork as origin or beside it', async ({
    page,
  }) => {
    await unlock(page);
    await page.evaluate(() => {
      (window as unknown as { __mockGh: unknown }).__mockGh = { canPush: false };
    });
    await inSite(page);
    await sourceControl(page);
    const toast = (text: string) => page.locator('[data-sonner-toast]', { hasText: text });

    // In the command palette, by a file of a repository on GitHub.
    await panel(page).getByRole('tab', { name: 'Files' }).click();
    await row(page, 'app.ts').click();
    await expect(editorLines(page)).toContainText('interface Check');
    await page.keyboard.press('Control+Shift+p');
    await page.locator('[cmdk-input]').fill('GitHub: Fork');
    await expect(page.getByRole('option', { name: 'GitHub: Fork Repository…' })).toBeVisible();
    await page.keyboard.press('Escape');
    await sourceControl(page);

    // Opening a pull request from a repository you cannot push to offers a fork.
    const group = changes(page).getByRole('treeitem', { name: 'Pull Requests' });
    await group.getByRole('button', { name: 'Pull Requests', exact: true }).click();
    await panel(page)
      .getByRole('button', { name: /^Switch branch/ })
      .click();
    await page.locator('[cmdk-input]').fill('typo');
    await page.locator('[data-git-branch-item="fix/typo"]').click();
    await group.locator('[data-github-suggest-create]').click();
    const notice = page.locator('[data-github-notice="cannotPush"]');
    await expect(notice).toContainText('You cannot push to you/site');
    await notice.locator('[data-github-fork-offer]').click();
    const dialog = page.getByRole('dialog', { name: 'Fork you/site' });
    // Not into the account that owns it.
    await expect(dialog).toContainText('cannot be forked into the account that owns it');
    await expect(dialog.locator('[data-github-fork]')).toBeDisabled();
    await dialog.getByLabel('Owner').selectOption('acme');
    await expect(
      dialog.getByRole('radio', { name: /Your fork as origin, the original as upstream/ }),
    ).toBeChecked();
    await dialog.locator('[data-github-fork]').click();
    await expect(dialog).toBeHidden();
    await expect(
      toast('Forked to acme/site: it is origin now, the original upstream.'),
    ).toBeVisible();

    // origin is the fork now, upstream the original.
    await gitMenu(page, 'Remote', 'Remove Remote…');
    const which = page.getByRole('dialog', { name: 'Remove which remote?' });
    await expect(which.getByRole('button', { name: 'origin' })).toBeVisible();
    await expect(which.getByRole('button', { name: 'upstream' })).toBeVisible();
    await page.keyboard.press('Escape');

    // Again, from the menu: with an upstream already, the fork goes beside the others.
    await gitMenu(page, 'GitHub', 'Fork on GitHub…');
    const again = page.getByRole('dialog', { name: 'Fork acme/site' });
    await expect(again).toContainText('There is an upstream remote already.');
    await expect(again.getByRole('radio', { name: 'Your fork as you' })).toBeChecked();
    await again.getByLabel('Repository name').fill('site-copy');
    await again.locator('[data-github-fork]').click();
    await expect(toast('Forked to you/site-copy, added as you.')).toBeVisible();
  });

  test('merges a branch, stashing the local changes in the way', async ({ page }) => {
    await unlock(page);
    await inSite(page);
    await sourceControl(page);
    const view = changes(page);

    await gitMenu(page, 'Branch', 'Merge Branch…');
    const picker = page.getByRole('dialog', { name: 'Merge into main' });
    // The current branch is not offered.
    await expect(picker.locator('[data-git-branch-item="main"]')).toHaveCount(0);
    await picker.locator('[data-git-branch-item="fix/typo"]').click();

    // git refuses while there are local changes: stash them, merge, put them back.
    const blocked = page.getByRole('dialog', {
      name: 'Merging fix/typo into main would overwrite your changes',
    });
    await blocked.getByRole('button', { name: 'Stash and Go On' }).click();
    await expect(
      page.locator('[data-sonner-toast]').getByText('Merged fix/typo into main'),
    ).toBeVisible();
    await expect(view.locator('[data-git-file="app.ts"]')).toBeVisible();
    await panel(page).getByRole('tab', { name: 'Files' }).click();
    await row(page, 'index.html').click();
    await expect(editorLines(page)).toContainText('All systems go');
  });

  test('resolves the conflicts of a merge and commits it', async ({ page }) => {
    await unlock(page);
    await inSite(page);
    // The palette's git commands act on the repository of the file in the editor.
    await row(page, 'app.ts').click();
    await expect(editorLines(page)).toContainText('interface Check');
    await sourceControl(page);
    const view = changes(page);
    const merge = view.getByRole('treeitem', { name: 'Merge Changes' });
    const banner = panel(page).getByRole('region', { name: 'Operation in progress' });

    await runPalette(page, 'Git: Merge Branch');
    await page.locator('[data-git-branch-item="feature/dark-mode"]').click();
    await page.getByRole('button', { name: 'Stash and Go On' }).click();
    await expect(
      page.locator('[data-sonner-toast]').getByText('Stopped with a conflict'),
    ).toBeVisible();
    await expect(banner).toContainText('Merging.');
    await expect(banner).toContainText('Resolve the conflict and stage the file.');
    await expect(merge.locator('[data-git-file="app.ts"]')).toBeVisible();
    const message = page.getByRole('textbox', { name: 'Commit message' });
    await expect(message).toHaveValue(/^Merge branch 'feature\/dark-mode'/);
    const commit = page.getByRole('button', { name: 'Commit Merge' });
    await expect(commit).toBeDisabled();

    // The file has git's markers; staging it as it is asks first.
    await expect(editorLines(page)).toContainText('<<<<<<< HEAD');
    await groupAction(merge, 'stage-conflicts');
    const markers = page.getByRole('dialog', { name: 'A file still has conflict markers' });
    await expect(markers).toContainText('app.ts');
    await markers.getByRole('button', { name: 'Cancel' }).click();
    await expect(merge.locator('[data-git-file="app.ts"]')).toBeVisible();
    await groupAction(merge, 'stage-conflicts');
    await markers.getByRole('button', { name: 'Stage Anyway' }).click();
    await expect(merge).toHaveCount(0);
    await expect(banner).toContainText('Everything is resolved: commit to finish the merge.');

    await commit.click();
    await expect(
      page.locator('[data-sonner-toast]').getByText(/^Committed [0-9a-f]{7}$/),
    ).toBeVisible();
    await expect(banner).toBeHidden();
    // The stashed changes are back.
    await expect(
      view.getByRole('treeitem', { name: 'Changes', exact: true }).locator('[data-git-file]'),
    ).not.toHaveCount(0);
  });

  test('resolves a conflict in the merge editor', async ({ page }) => {
    await unlock(page);
    await inSite(page);
    await row(page, 'app.ts').click();
    await expect(editorLines(page)).toContainText('interface Check');
    await sourceControl(page);
    const merge = changes(page).getByRole('treeitem', { name: 'Merge Changes' });
    const banner = panel(page).getByRole('region', { name: 'Operation in progress' });
    await runPalette(page, 'Git: Merge Branch');
    await page.locator('[data-git-branch-item="feature/dark-mode"]').click();
    await page.getByRole('button', { name: 'Stash and Go On' }).click();
    await expect(banner).toContainText('Merging.');

    // A conflicted file opens in the merge editor: yours, the result and theirs.
    await merge.locator('[data-git-file="app.ts"] button').first().click();
    await expect(docTab(page, 'app.ts · Merge')).toBeVisible();
    const yours = page.getByRole('region', { name: 'Yours · main' });
    const theirs = page.getByRole('region', { name: 'Theirs · feature/dark-mode' });
    const result = page.getByRole('region', { name: 'Result' });
    await expect(yours.locator('.view-lines')).toContainText('name: string;');
    await expect(theirs.locator('.view-lines')).toContainText('label: string;');
    // What merged cleanly is in: main dropped the fetch option, the branch added the theme.
    const text = result.locator('.view-lines');
    await expect(text).toContainText("export const theme = 'dark';");
    await expect(text).not.toContainText('no-store');
    // The conflict starts as the version both came from.
    await expect(text).toContainText('title: string;');
    await expect(page.getByText('1 conflict left')).toBeVisible();

    // Yours first, then theirs after it.
    await page.getByRole('button', { name: 'Take yours' }).click();
    await expect(text).toContainText('name: string;');
    await expect(text).not.toContainText('title: string;');
    await page.getByRole('button', { name: 'Add theirs after yours' }).click();
    await expect(text).toContainText('label: string;');
    await expect(page.getByText('All conflicts resolved')).toBeVisible();

    // Undo takes the decision back with the text.
    await text.click();
    await page.keyboard.press('Control+z');
    await expect(text).not.toContainText('label: string;');
    await expect(page.getByText('1 conflict left')).toBeVisible();
    await page.getByRole('button', { name: 'Ignore theirs' }).click();
    await expect(page.getByText('All conflicts resolved')).toBeVisible();

    // Applying writes the file, stages it and closes the merge.
    await page.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(
      page.locator('[data-sonner-toast]').getByText('app.ts merged and staged'),
    ).toBeVisible();
    await expect(docTab(page, 'app.ts · Merge')).toHaveCount(0);
    await expect(merge).toHaveCount(0);
    await expect(banner).toContainText('Everything is resolved: commit to finish the merge.');
    await docTab(page, 'app.ts').first().click();
    await expect(editorLines(page)).toContainText("export const theme = 'dark';");
    await expect(editorLines(page)).toContainText('name: string;');
    await expect(editorLines(page)).not.toContainText('<<<<<<<');
    await expect(editorLines(page)).not.toContainText('label: string;');
  });

  test('takes a whole side of a conflict from the Changes view', async ({ page }) => {
    await unlock(page);
    await inSite(page);
    await row(page, 'app.ts').click();
    await sourceControl(page);
    const merge = changes(page).getByRole('treeitem', { name: 'Merge Changes' });
    await runPalette(page, 'Git: Merge Branch');
    await page.locator('[data-git-branch-item="feature/dark-mode"]').click();
    await page.getByRole('button', { name: 'Stash and Go On' }).click();

    await merge.locator('[data-git-file="app.ts"]').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Accept Theirs' }).click();
    await expect(
      page.locator('[data-sonner-toast]').getByText('Conflict in app.ts resolved'),
    ).toBeVisible();
    await expect(merge).toHaveCount(0);
    await expect(editorLines(page)).toContainText('label: string;');
    await expect(editorLines(page)).not.toContainText('<<<<<<<');
  });

  test('opens the repository, a branch, a file and a commit on GitHub', async ({ page }) => {
    const opened = () =>
      page.evaluate(() => (window as unknown as { __openedUrls?: string[] }).__openedUrls ?? []);
    await unlock(page);
    await inSite(page);
    await sourceControl(page);

    // origin is github.com/you/site; main tracks origin/main.
    await gitMenu(page, 'GitHub', 'Open Repository on GitHub');
    await expect.poll(opened).toEqual(['https://github.com/you/site']);
    await gitMenu(page, 'GitHub', 'Open Branch on GitHub');
    await expect.poll(opened).toContain('https://github.com/you/site/tree/main');

    // A file at the selected lines, from the editor's menu.
    await panel(page).getByRole('tab', { name: 'Files' }).click();
    await row(page, 'app.ts').click();
    await expect(editorLines(page)).toContainText('interface Check');
    await editorLines(page).getByText('interface Check').click();
    await page.keyboard.press('Shift+ArrowDown');
    await page.keyboard.press('Shift+ArrowDown');
    await editorLines(page).getByText('interface Check').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Open on GitHub' }).click();
    await expect.poll(opened).toContain('https://github.com/you/site/blob/main/app.ts#L1-L3');

    // A link to it: main is ahead of origin, so it names the branch, not a commit GitHub lacks.
    await runPalette(page, 'GitHub: Copy Link to File');
    await expect(page.locator('[data-sonner-toast]').getByText('Link copied')).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() =>
          (
            window as unknown as {
              __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Promise<string> };
            }
          ).__TAURI_INTERNALS__.invoke('plugin:clipboard-manager|read_text', {}),
        ),
      )
      .toMatch(/^https:\/\/github\.com\/you\/site\/blob\/main\/app\.ts#L\d+/);

    // A commit, from the graph.
    await sourceControl(page);
    const graph = changes(page).getByRole('treeitem', { name: 'Graph' });
    await graph.getByRole('button', { name: 'Graph' }).click();
    await graph
      .locator('[data-git-graph-commit]', { hasText: 'Start the status page' })
      .click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Open Commit on GitHub' }).click();
    await expect
      .poll(async () => (await opened()).at(-1) ?? '')
      .toMatch(/^https:\/\/github\.com\/you\/site\/commit\/[0-9a-f]{40}$/);
  });

  test('lists pull requests and opens one in a tab', async ({ page }) => {
    const opened = () =>
      page.evaluate(() => (window as unknown as { __openedUrls?: string[] }).__openedUrls ?? []);
    await unlock(page);
    await inSite(page);
    await sourceControl(page);

    // The open pull requests of you/site, read once the group is opened.
    const group = changes(page).getByRole('treeitem', { name: 'Pull Requests' });
    await group.getByRole('button', { name: 'Pull Requests', exact: true }).click();
    const pull = (n: number) => group.locator(`[data-github-pull="${String(n)}"]`);
    await expect(pull(12)).toContainText('Add a dark mode');
    await expect(pull(9)).toBeVisible();
    await expect(pull(7).locator('[data-github-checks="failure"]')).toBeVisible();
    await expect(pull(5)).toHaveCount(0);

    // Filters and search.
    await group.getByRole('button', { name: 'Show: Open' }).click();
    await page.getByRole('menuitem', { name: 'Created by Me' }).click();
    await expect(pull(9)).toBeVisible();
    await expect(pull(12)).toHaveCount(0);
    await group.getByRole('button', { name: 'Show: Created by Me' }).click();
    await page.getByRole('menuitem', { name: 'Closed' }).click();
    await expect(pull(5)).toBeVisible();
    await expect(pull(3)).toBeVisible();
    await group.getByRole('button', { name: 'Show: Closed' }).click();
    await page.getByRole('menuitem', { name: 'Open' }).click();
    await group.getByRole('searchbox', { name: 'Search pull requests' }).fill('dark');
    await expect(pull(9)).toHaveCount(0);
    await expect(pull(12)).toBeVisible();

    // The pull request in a tab.
    await pull(12)
      .getByRole('button', { name: /Add a dark mode/ })
      .click();
    await expect(docTab(page, '#12 Add a dark mode')).toBeVisible();
    const view = page.locator('[data-github-pull-view="12"]');
    await expect(view.getByRole('heading', { name: /Add a dark mode/ })).toBeVisible();
    await expect(view.locator('[data-github-state="open"]')).toHaveText('Open');
    await expect(view).toContainText(
      'ana wants to merge 2 commits into main from feature/dark-mode',
    );

    // The description, rendered: the image is a link, GitHub's links open, others ask first.
    await expect(view.getByRole('heading', { name: 'What' })).toBeVisible();
    await expect(view.getByRole('link', { name: 'Screenshot' })).toBeVisible();
    await expect(view.locator('img')).toHaveCount(0);
    await view.getByRole('link', { name: 'the design' }).click();
    await expect.poll(opened).toContain('https://github.com/you/site/issues/4');
    await view.getByRole('link', { name: 'the blog' }).click();
    const ask = page.getByRole('alertdialog').or(page.getByRole('dialog'));
    await expect(ask).toContainText('https://example.com/blog');
    await ask.getByRole('button', { name: 'Cancel' }).click();
    await expect.poll(opened).not.toContain('https://example.com/blog');

    // The conversation, the reviewers and whether it can be merged.
    await expect(view.locator('[data-github-event]')).toHaveCount(3);
    await expect(view).toContainText('2 comments on code');
    await expect(view).toContainText('Ship it');
    await expect(view.locator('[data-github-reviewer="cy"]')).toBeVisible();
    await expect(view.locator('[data-github-reviewer="you"]')).toBeVisible();
    await expect(view.locator('[data-github-status-row="checks"]')).toHaveText(
      'All checks have passed',
    );
    await expect(view.locator('[data-github-status-row="review"]')).toHaveText('Changes approved');
    await expect(view.locator('[data-github-status-row="merge"]')).toHaveText(
      'No conflicts with main',
    );

    // Commits and checks.
    await view.getByRole('tab', { name: /Commits/ }).click();
    await expect(view.locator('[data-github-commit]')).toHaveCount(2);
    await view.locator('[data-github-commit]').first().click();
    await expect
      .poll(async () => (await opened()).at(-1) ?? '')
      .toBe(`https://github.com/you/site/commit/${'d'.repeat(40)}`);
    // The arrow keys move between the sections.
    await view.getByRole('tab', { name: /Commits/ }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(view.getByRole('tab', { name: /Checks/ })).toBeFocused();
    await expect(view.getByRole('tab', { name: /Checks/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(view.getByRole('tabpanel')).toHaveAccessibleName(/Checks/);
    await expect(view.locator('[data-github-check]')).toHaveCount(3);
    await expect(view.locator('[data-github-check="preview"]')).toHaveAttribute(
      'data-state',
      'skipped',
    );

    // Files: a changed one compares the branch with where it started; an image cannot.
    await view.getByRole('tab', { name: /Files/ }).click();
    await expect(view.locator('[data-github-file]')).toHaveCount(4);
    await expect(view.locator('[data-github-file="docs/README.md"]')).toContainText('README.md');
    await view.locator('[data-github-file="app.ts"]').click();
    await expect(docTab(page, 'app.ts · #12')).toBeVisible();
    await expect(page.locator('.monaco-diff-editor').first()).toContainText(
      "export const theme = 'dark';",
    );
    await docTab(page, '#12 Add a dark mode').click();
    await view.locator('[data-github-file="logo.png"]').click();
    await expect(page.locator('[data-sonner-toast]')).toContainText(
      'logo.png is not text and cannot be compared here',
    );
  });

  test('checks pull requests out from their branch or from a fork', async ({ page }) => {
    await unlock(page);
    await inSite(page);
    await sourceControl(page);
    const group = changes(page).getByRole('treeitem', { name: 'Pull Requests' });
    await group.getByRole('button', { name: 'Pull Requests', exact: true }).click();
    await group
      .locator('[data-github-pull="12"]')
      .getByRole('button', { name: /Add a dark mode/ })
      .click();
    const view = page.locator('[data-github-pull-view="12"]');

    // From a branch of the repository: that branch, tracking it (app.ts has local changes).
    await view.locator('[data-github-checkout="checkout"]').click();
    const ask = page.getByRole('alertdialog').or(page.getByRole('dialog'));
    await ask.getByRole('button', { name: 'Stash and Switch' }).click();
    await expect(panel(page).locator('[data-git-branch="feature/dark-mode"]')).toBeVisible();
    await expect(group.locator('[data-github-pull="12"]')).toHaveAttribute('data-current', 'true');
    await view.locator('[data-github-checkout="update"]').click();
    await expect(
      page.locator('[data-sonner-toast]', {
        hasText: "feature/dark-mode already has the pull request's latest commits",
      }),
    ).toBeVisible();

    // From a fork: pr/7, from the pull request's head.
    await group.locator('[data-github-pull="7"]').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Check Out' }).click();
    await expect(panel(page).locator('[data-git-branch="pr/7"]')).toBeVisible();
    await expect(group.locator('[data-github-pull="7"]')).toHaveAttribute('data-current', 'true');
  });

  test('opens a pull request from a branch', async ({ page }) => {
    await unlock(page);
    await inSite(page);
    await sourceControl(page);
    const group = changes(page).getByRole('treeitem', { name: 'Pull Requests' });
    await group.getByRole('button', { name: 'Pull Requests', exact: true }).click();
    await expect(group.locator('[data-github-pull="12"]')).toBeVisible();
    // The default branch gets no suggestion.
    await expect(group.locator('[data-github-suggest-create]')).toHaveCount(0);

    // A branch without a pull request: the list offers to open one.
    await panel(page)
      .getByRole('button', { name: /^Switch branch/ })
      .click();
    await page.locator('[cmdk-input]').fill('typo');
    await page.locator('[data-git-branch-item="fix/typo"]').click();
    await expect(panel(page).locator('[data-git-branch="fix/typo"]')).toBeVisible();
    await group.locator('[data-github-suggest-create]').click();
    await expect(docTab(page, 'New Pull Request')).toBeVisible();
    const view = page.locator('[data-github-new-pull]');
    await expect(view.locator('[data-github-head-state="unpublished"]')).toHaveText(
      'Not published',
    );
    await expect(view.locator('[data-github-new-base]')).toHaveAttribute(
      'data-github-new-base',
      'main',
    );
    // The only commit's subject, and the repository's template.
    await expect(view.locator('[data-github-new-title]')).toHaveValue(
      'Fix a typo on the status page',
    );
    await expect(view.locator('[data-github-new-body]')).toHaveValue('## What\n\n## Why\n');
    await expect(view.locator('[data-github-commit]')).toHaveCount(1);

    // What it changes, compared with where it left main.
    await view.getByRole('tab', { name: /Files/ }).click();
    await view.locator('[data-github-file="index.html"]').click();
    await expect(docTab(page, 'index.html · into main')).toBeVisible();
    await expect(page.locator('.monaco-diff-editor').first()).toContainText('All systems go');
    await docTab(page, 'New Pull Request').click();

    // Another base branch, searched on GitHub.
    await view.locator('[data-github-new-base]').click();
    const picker = page.getByRole('dialog', { name: 'Base branch' });
    await picker.getByPlaceholder('Search branches').fill('rel');
    await picker.locator('[data-github-base-branch="release/1.0"]').click();
    await expect(view.locator('[data-github-new-base]')).toHaveAttribute(
      'data-github-new-base',
      'release/1.0',
    );
    await view.locator('[data-github-new-base]').click();
    await picker.locator('[data-github-base-branch="main"]').click();

    // Written, previewed, as a draft.
    await view.locator('[data-github-new-body]').fill('## What\n\nFixes the **status** text.');
    await view.getByRole('radio', { name: 'Preview' }).click();
    await expect(view.locator('[data-github-new-preview] strong')).toHaveText('status');
    await view.locator('[data-github-new-draft]').check();
    await expect(view.locator('[data-github-create]')).toHaveText('Create Draft Pull Request');
    await expect(view).toContainText('Creating it publishes the branch first.');
    await view.locator('[data-github-create]').click();

    // The branch is published first (git asks who you are), then the pull request opens.
    const ask = page.getByRole('dialog', { name: 'Git asks · site' });
    await ask.getByLabel("Username for 'https://github.com':").fill('you');
    await ask.getByRole('button', { name: 'Continue' }).click();
    await ask.getByLabel("Password for 'https://you@github.com':").fill('token');
    await ask.getByRole('button', { name: 'Continue' }).click();
    const opened = page.locator('[data-github-pull-view="13"]');
    await expect(opened.locator('[data-github-state="draft"]')).toBeVisible();
    await expect(opened).toContainText('Fixes the status text.');
    await expect(docTab(page, 'New Pull Request')).toHaveCount(0);
    await expect(
      page.locator('[data-sonner-toast]', { hasText: 'Opened pull request #13' }),
    ).toBeVisible();
    await expect(group.locator('[data-github-pull="13"]')).toHaveAttribute('data-current', 'true');
    await expect(group.locator('[data-github-suggest-create]')).toHaveCount(0);
  });

  test('says when a branch has a pull request or would go into itself', async ({ page }) => {
    await unlock(page);
    await inSite(page);
    await sourceControl(page);
    const group = changes(page).getByRole('treeitem', { name: 'Pull Requests' });
    await groupAction(group, 'create-pull');
    const view = page.locator('[data-github-new-pull]');
    // main into main.
    await expect(view.locator('[data-github-notice="itself"]')).toContainText(
      'The pull request would go into main, the branch it comes from',
    );
    await expect(view.locator('[data-github-create]')).toBeDisabled();

    // The tab follows the current branch: feature/dark-mode has #12.
    await panel(page)
      .getByRole('button', { name: /^Switch branch/ })
      .click();
    await page.locator('[cmdk-input]').fill('dark');
    await page.locator('[data-git-branch-item="feature/dark-mode"]').click();
    await page.getByRole('button', { name: 'Stash and Switch' }).click();
    await expect(view.locator('[data-github-notice="existing"]')).toContainText(
      'feature/dark-mode already has an open pull request: #12 Add a dark mode',
    );
    await expect(view.locator('[data-github-create]')).toBeDisabled();
    await view.getByRole('button', { name: 'View #12' }).click();
    await expect(page.locator('[data-github-pull-view="12"]')).toBeVisible();
  });

  test('comments on and reviews pull requests, and chooses who reviews them', async ({ page }) => {
    await unlock(page);
    await inSite(page);
    await sourceControl(page);
    const group = changes(page).getByRole('treeitem', { name: 'Pull Requests' });
    await group.getByRole('button', { name: 'Pull Requests', exact: true }).click();
    const toast = (text: string) => page.locator('[data-sonner-toast]', { hasText: text });
    await group
      .locator('[data-github-pull="12"]')
      .getByRole('button', { name: /Add a dark mode/ })
      .click();
    const view = page.locator('[data-github-pull-view="12"]');
    const composer = view.locator('[data-github-composer]');
    await expect(view.locator('[data-github-event]')).toHaveCount(3);

    // A comment, previewed first; nothing to send while the box is empty.
    await expect(composer.locator('[data-github-comment]')).toBeDisabled();
    await composer.locator('[data-github-comment-text]').fill('Works **here** too');
    await composer.getByRole('radio', { name: 'Preview' }).click();
    await expect(composer.locator('strong')).toHaveText('here');
    await composer.locator('[data-github-comment]').click();
    await expect(toast('Comment added')).toBeVisible();
    await expect(view.locator('[data-github-event]')).toHaveCount(4);
    await expect(view.locator('[data-github-event]').last()).toContainText('Works here too');
    await expect(composer.locator('[data-github-comment-text]')).toHaveValue('');

    // Ctrl+Enter comments too; then an approval, which the reviewers show.
    await composer.locator('[data-github-comment-text]').fill('One more thing');
    await composer.locator('[data-github-comment-text]').press('Control+Enter');
    await expect(view.locator('[data-github-event]')).toHaveCount(5);
    await composer.locator('[data-github-review-menu]').click();
    await expect(page.getByRole('menuitem', { name: 'Request Changes' })).toBeDisabled();
    await page.getByRole('menuitem', { name: 'Approve' }).click();
    await expect(toast('Pull request approved')).toBeVisible();
    await expect(view.locator('[data-github-event]')).toHaveCount(6);
    await expect(
      view.locator('[data-github-reviewer="you"]').getByRole('img', { name: 'Approved' }),
    ).toBeVisible();

    // Reviewers: anyone but the author, found by name.
    await view.locator('[data-github-edit-reviewers]').click();
    const dialog = page.getByRole('dialog', { name: 'Reviewers' });
    await expect(dialog.locator('[data-github-candidate="bo"]')).toBeVisible();
    await expect(dialog.locator('[data-github-candidate="ana"]')).toHaveCount(0);
    await expect(dialog.locator('[data-github-save-reviewers]')).toBeDisabled();
    await dialog.getByPlaceholder('Search people…').fill('okafor');
    await expect(dialog.locator('[data-github-candidate]')).toHaveCount(1);
    await dialog.locator('[data-github-candidate="dee"]').click();
    await dialog.locator('[data-github-save-reviewers]').click();
    await expect(toast('Reviewers updated')).toBeVisible();
    await expect(dialog).toBeHidden();
    await expect(view.locator('[data-github-reviewer="dee"]')).toBeVisible();

    // Your own draft: no approving it, but it can be marked ready, and back.
    await group
      .locator('[data-github-pull="9"]')
      .getByRole('button', { name: /Fix the footer links/ })
      .click();
    const own = page.locator('[data-github-pull-view="9"]');
    await own.locator('[data-github-review-menu]').click();
    await expect(page.getByRole('menuitem', { name: 'Approve' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(own.locator('[data-github-merge]')).toHaveCount(0);
    await own.locator('[data-github-ready]').click();
    await expect(toast('Pull request is ready for review')).toBeVisible();
    await expect(own.locator('[data-github-merge]')).toBeVisible();
    await own.locator('[data-github-to-draft]').click();
    await expect(toast('Pull request is a draft again')).toBeVisible();
    await expect(own.locator('[data-github-ready]')).toBeVisible();
  });

  test('merges, updates, closes and reopens pull requests', async ({ page }) => {
    await unlock(page);
    await inSite(page);
    await sourceControl(page);
    const group = changes(page).getByRole('treeitem', { name: 'Pull Requests' });
    await group.getByRole('button', { name: 'Pull Requests', exact: true }).click();
    const toast = (text: string) => page.locator('[data-sonner-toast]', { hasText: text });
    const open = async (n: number) => {
      await group
        .locator(`[data-github-pull="${String(n)}"]`)
        .locator('button')
        .first()
        .click();
      return page.locator(`[data-github-pull-view="${String(n)}"]`);
    };

    // Squashed, with the commit GitHub would make shown, and its branch deleted.
    const view = await open(12);
    await view.locator('[data-github-merge-method]').click();
    await page.getByRole('menuitem', { name: 'Squash and Merge' }).click();
    await view.locator('[data-github-merge="squash"]').click();
    await expect(view.locator('[data-github-merge-title]')).toHaveAttribute(
      'placeholder',
      'Add a dark mode (#12)',
    );
    await expect(view.getByRole('textbox', { name: 'Commit message' })).toHaveAttribute(
      'placeholder',
      '* Add the dark colours\n* Follow the system',
    );
    await expect(view.locator('[data-github-delete-branch]')).toBeChecked();
    await view.locator('[data-github-confirm-merge]').click();
    await expect(
      toast('Pull request #12 merged into main, feature/dark-mode deleted'),
    ).toBeVisible();
    await expect(view.locator('[data-github-status="merged"]')).toBeVisible();
    await expect(view.locator('[data-github-state="merged"]')).toBeVisible();
    await expect(view.locator('[data-github-delete-branch-now]')).toHaveCount(0);
    await expect(view.locator('[data-github-toggle-open]')).toHaveCount(0);
    await expect(view.locator('[data-github-review-menu]')).toHaveCount(0);
    // The method is remembered for the repository.
    const fork = await open(7);
    await expect(fork.locator('[data-github-merge="squash"]')).toBeVisible();

    // Behind its base: brought up to date on GitHub.
    await expect(fork.locator('[data-github-status-row="merge"]')).toHaveText(
      'This branch is out of date with main',
    );
    await fork.locator('[data-github-update-branch]').click();
    await expect(toast('Branch brought up to date with main')).toBeVisible();
    await expect(fork.locator('[data-github-update-branch]')).toHaveCount(0);

    // Requirements not met: merging asks first.
    await fork.locator('[data-github-merge="squash"]').click();
    await expect(fork.locator('[data-github-delete-branch]')).toHaveCount(0);
    await fork.locator('[data-github-confirm-merge]').click();
    const ask = page.getByRole('alertdialog').or(page.getByRole('dialog'));
    await expect(ask).toContainText('Merge without the requirements?');
    await ask.getByRole('button', { name: 'Cancel' }).click();
    await expect(fork.locator('[data-github-state="open"]')).toBeVisible();

    // Closed with a comment, then reopened.
    await fork.getByRole('button', { name: 'Cancel' }).click();
    await fork.locator('[data-github-comment-text]').fill('Not now');
    await expect(fork.locator('[data-github-toggle-open="close"]')).toHaveText(
      'Close with Comment',
    );
    await fork.locator('[data-github-toggle-open="close"]').click();
    await expect(toast('Pull request closed')).toBeVisible();
    await expect(fork.locator('[data-github-status="closed"]')).toBeVisible();
    await expect(fork.locator('[data-github-event]').last()).toContainText('Not now');
    await fork.locator('[data-github-toggle-open="reopen"]').click();
    await expect(toast('Pull request reopened')).toBeVisible();
    await expect(fork.locator('[data-github-status="open"]')).toBeVisible();

    // A merged pull request whose branch is still there.
    await group.getByRole('button', { name: 'Show: Open' }).click();
    await page.getByRole('menuitem', { name: 'Closed' }).click();
    const merged = await open(5);
    await merged.locator('[data-github-delete-branch-now]').click();
    await expect(toast('Branch header deleted')).toBeVisible();
    await expect(merged.locator('[data-github-delete-branch-now]')).toHaveCount(0);
  });

  test('says what the GitHub CLI needs for pull requests', async ({ page }) => {
    const opened = () =>
      page.evaluate(() => (window as unknown as { __openedUrls?: string[] }).__openedUrls ?? []);
    await unlock(page);
    await page.evaluate(() => {
      (window as unknown as { __mockGh: unknown }).__mockGh = { installed: false };
    });
    await inSite(page);
    await sourceControl(page);
    const group = changes(page).getByRole('treeitem', { name: 'Pull Requests' });
    await group.getByRole('button', { name: 'Pull Requests', exact: true }).click();
    const gate = group.locator('[data-github-gate]');
    await expect(gate).toContainText('GitHub CLI needed');
    await gate.getByRole('button', { name: 'Get GitHub CLI' }).click();
    await expect.poll(opened).toContain('https://cli.github.com');

    // Installed, but not logged in: it offers to log in from a terminal.
    await page.evaluate(() => {
      (window as unknown as { __mockGh: unknown }).__mockGh = { loggedIn: false };
    });
    await gate.getByRole('button', { name: 'Check Again' }).click();
    await expect(gate).toContainText('Log in to github.com');
    await expect(gate).toContainText('gh auth login');
    await expect(gate.getByRole('button', { name: 'Log In in Terminal' })).toBeVisible();

    // Logged in: the list.
    await page.evaluate(() => {
      (window as unknown as { __mockGh: unknown }).__mockGh = {};
    });
    await gate.getByRole('button', { name: 'Check Again' }).click();
    await expect(group.locator('[data-github-pull="12"]')).toBeVisible();
  });

  test('aborts a rebase that stopped with conflicts', async ({ page }) => {
    await unlock(page);
    await inSite(page);
    await sourceControl(page);
    const banner = panel(page).getByRole('region', { name: 'Operation in progress' });

    await gitMenu(page, 'Branch', 'Rebase Branch…');
    await page
      .getByRole('dialog', { name: 'Rebase main onto' })
      .locator('[data-git-branch-item="feature/dark-mode"]')
      .click();
    await page.getByRole('button', { name: 'Stash and Go On' }).click();
    await expect(banner).toContainText('Rebasing main, commit 1 of 1.');
    await expect(banner.getByRole('button', { name: 'Continue' })).toBeVisible();
    // Committing is part of continuing a rebase.
    await expect(page.getByRole('textbox', { name: 'Commit message' })).toBeHidden();

    await banner.getByRole('button', { name: 'Abort' }).click();
    const ask = page.getByRole('alertdialog').or(page.getByRole('dialog'));
    await expect(ask).toContainText('Abort the rebase?');
    await ask.getByRole('button', { name: 'Abort' }).click();
    await expect(page.locator('[data-sonner-toast]').getByText('Aborted the rebase')).toBeVisible();
    await expect(banner).toBeHidden();
    await expect(
      changes(page)
        .getByRole('treeitem', { name: 'Changes', exact: true })
        .locator('[data-git-file="app.ts"]'),
    ).toBeVisible();
    await panel(page).getByRole('tab', { name: 'Files' }).click();
    await row(page, 'app.ts').click();
    await expect(editorLines(page)).toContainText('interface Check');
    await expect(editorLines(page)).not.toContainText('<<<<<<<');
  });

  test('renames and deletes branches, also on the remote', async ({ page }) => {
    await unlock(page);
    await inSite(page);
    await sourceControl(page);
    const openPicker = () =>
      panel(page)
        .getByRole('button', { name: /^Switch branch/ })
        .click();
    const item = (name: string) => page.locator(`[data-git-branch-item="${name}"]`);
    const actionsOf = async (name: string) => {
      await openPicker();
      await item(name).hover();
      await page.locator(`[data-git-branch-actions="${name}"]`).click();
      await expect(page.getByRole('dialog', { name: `Actions for ${name}` })).toBeVisible();
    };
    const op = (id: string) => page.locator(`[data-git-branch-op="${id}"]`);
    const toast = (text: string) => page.locator('[data-sonner-toast]').getByText(text);

    // Rename: names git refuses are caught as they are typed.
    await actionsOf('fix/typo');
    await expect(op('merge')).toContainText('Merge fix/typo into main');
    await op('rename').click();
    const name = page.getByRole('textbox', { name: 'Branch name' });
    await expect(name).toHaveValue('fix/typo');
    await name.fill('main');
    await expect(page.getByText('A branch with this name already exists.')).toBeVisible();
    await name.fill('fix/typos');
    await name.press('Enter');
    await expect(toast('Renamed fix/typo to fix/typos')).toBeVisible();
    await openPicker();
    await expect(item('fix/typos')).toBeVisible();
    await expect(item('fix/typo')).toHaveCount(0);
    await page.keyboard.press('Escape');

    // Delete: a branch with commits nothing else has asks again before it goes.
    await actionsOf('feature/dark-mode');
    await op('delete').click();
    const ask = page.getByRole('alertdialog').or(page.getByRole('dialog'));
    await expect(ask).toContainText('Delete feature/dark-mode?');
    await ask.getByRole('button', { name: 'Delete' }).click();
    await expect(ask).toContainText('feature/dark-mode is not fully merged');
    await ask.getByRole('button', { name: 'Delete Anyway' }).click();
    await expect(toast('Deleted feature/dark-mode')).toBeVisible();

    // On the remote, with the credentials git asks for.
    await actionsOf('origin/feature/dark-mode');
    await expect(op('rename')).toHaveCount(0);
    await op('delete-remote').click();
    await expect(ask).toContainText('Delete origin/feature/dark-mode on the remote?');
    await ask.getByRole('button', { name: 'Delete' }).click();
    const git = page.getByRole('dialog', { name: 'Git asks · site' });
    await git.getByLabel("Username for 'https://github.com':").fill('you');
    await git.getByRole('button', { name: 'Continue' }).click();
    await git.getByLabel("Password for 'https://you@github.com':").fill('token');
    await git.getByRole('button', { name: 'Continue' }).click();
    await expect(toast('Deleted origin/feature/dark-mode on the remote')).toBeVisible();
    await openPicker();
    await expect(item('origin/feature/dark-mode')).toHaveCount(0);
    await expect(item('feature/dark-mode')).toHaveCount(0);
  });

  test('creates, pushes and deletes tags', async ({ page }) => {
    await unlock(page);
    await inSite(page);
    await sourceControl(page);
    const toast = (text: string) => page.locator('[data-sonner-toast]').getByText(text);
    const tags = changes(page).getByRole('treeitem', { name: 'Tags' });
    const tag = (name: string) => tags.locator(`[data-git-tag="${name}"]`);
    const credentials = async () => {
      const git = page.getByRole('dialog', { name: 'Git asks · site' });
      await git.getByLabel("Username for 'https://github.com':").fill('you');
      await git.getByRole('button', { name: 'Continue' }).click();
      await git.getByLabel("Password for 'https://you@github.com':").fill('token');
      await git.getByRole('button', { name: 'Continue' }).click();
    };

    // Closed at first, with its count.
    await expect(tags).toContainText('1');
    await tags.getByRole('button', { name: 'Tags' }).click();
    await expect(tag('v0.9.0')).toContainText('First beta');

    // A name is checked as it is typed; a message makes it annotated.
    await groupAction(tags, 'create-tag');
    const dialog = page.getByRole('dialog', { name: 'Create Tag' });
    await expect(dialog).toContainText('The tag points at main.');
    const create = dialog.getByRole('button', { name: 'Create Tag' });
    await dialog.getByLabel('Tag name').fill('v0.9.0');
    await expect(dialog.getByText('A tag with this name already exists.')).toBeVisible();
    await expect(create).toBeDisabled();
    await dialog.getByLabel('Tag name').fill('v1.0.0');
    await dialog.getByLabel('Message').fill('Release 1.0');
    await create.click();
    const created = page.locator('[data-sonner-toast]', { hasText: 'Created tag v1.0.0 at main' });
    await expect(created).toBeVisible();
    await expect(tag('v1.0.0')).toContainText('Release 1.0');
    // The notification pushes it.
    await created.getByRole('button', { name: 'Push' }).click();
    await credentials();
    await expect(toast('Pushed v1.0.0 to origin')).toBeVisible();

    // A branch's tip, from the branch actions.
    await panel(page)
      .getByRole('button', { name: /^Switch branch/ })
      .click();
    await page.locator('[data-git-branch-item="fix/typo"]').hover();
    await page.locator('[data-git-branch-actions="fix/typo"]').click();
    await page.locator('[data-git-branch-op="tag"]').click();
    await expect(dialog).toContainText('The tag points at fix/typo.');
    await dialog.getByLabel('Tag name').fill('typo-fixed');
    await dialog.getByLabel('Tag name').press('Enter');
    await expect(toast('Created tag typo-fixed at fix/typo')).toBeVisible();

    // Deleting asks first; on the remote too.
    await tag('typo-fixed').hover();
    await tag('typo-fixed').locator('[data-git-action="delete-tag"]').click();
    const ask = page.getByRole('alertdialog').or(page.getByRole('dialog'));
    await expect(ask).toContainText('Delete tag typo-fixed?');
    await ask.getByRole('button', { name: 'Delete' }).click();
    await expect(toast('Deleted tag typo-fixed')).toBeVisible();
    await expect(tag('typo-fixed')).toHaveCount(0);
    await tag('v0.9.0').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Delete on Remote…' }).click();
    await expect(ask).toContainText('Delete tag v0.9.0 on origin?');
    await ask.getByRole('button', { name: 'Delete' }).click();
    await expect(toast('Deleted tag v0.9.0 on origin')).toBeVisible();
    await expect(tag('v0.9.0')).toBeVisible();

    await groupAction(tags, 'push-tags');
    await expect(toast('Pushed all tags to origin')).toBeVisible();
  });

  test('shows the commit graph and acts on its commits', async ({ page }) => {
    await unlock(page);
    await inSite(page);
    await sourceControl(page);
    const toast = (text: string | RegExp) => page.locator('[data-sonner-toast]').getByText(text);
    const graph = changes(page).getByRole('treeitem', { name: 'Graph' });
    const commit = (subject: string) =>
      graph.locator('[data-git-graph-commit]', { hasText: subject });
    const ref = (subject: string, name: string) =>
      commit(subject).locator(`[data-git-ref="${name}"]`);

    // Closed at first, and only read once opened: the current branch and its upstream.
    await expect(graph).toHaveAttribute('aria-expanded', 'false');
    await graph.getByRole('button', { name: 'Graph' }).click();
    await expect(graph.locator('[data-git-graph-commit]')).toHaveCount(2);
    await expect(graph).toContainText('The current branch and its upstream.');
    await expect(ref('Show the uptime of every check', 'main')).toBeVisible();
    // One badge, the most telling; the others in the count after it.
    await expect(ref('Start the status page', 'v0.9.0')).toBeVisible();
    await expect(commit('Start the status page').locator('[data-git-more-refs]')).toHaveAttribute(
      'title',
      'origin/main',
    );
    await expect(graph.locator('[data-git-ref="fix/typo"]')).toHaveCount(0);

    // Every branch, each forked from the first commit.
    await groupAction(graph, 'graph-scope');
    await expect(graph).toContainText('Every branch, remote branch and tag.');
    await expect(ref('Work on fix/typo', 'fix/typo')).toBeVisible();
    // A branch in sync with its remote branch: one badge for both.
    await expect(ref('Work on feature/dark-mode', 'feature/dark-mode')).toHaveAttribute(
      'title',
      'feature/dark-mode, origin/feature/dark-mode',
    );
    await expect(ref('Work on release/1.0', 'origin/release/1.0')).toBeVisible();
    await expect(graph.locator('[data-git-graph-commit]')).toHaveCount(5);
    await groupAction(graph, 'graph-scope');
    await expect(graph.locator('[data-git-ref="fix/typo"]')).toHaveCount(0);

    // Opening a commit shows its message, author and files; a file opens the diff.
    await commit('Show the uptime of every check').click();
    const detail = graph.locator('[data-git-commit-detail]');
    await expect(detail).toContainText(/Ada Lovelace · 2 days ago/);
    await expect(detail).toContainText(/parent [0-9a-f]{7}/);
    await detail.locator('[data-git-commit-file="app.ts"]').getByRole('button').click();
    await expect(docTab(page, 'app.ts (3f2c1ab)')).toBeVisible();
    await expect(page.locator('.monaco-diff-editor:visible')).toBeVisible();

    // The commit's menu.
    await commit('Start the status page').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Copy Commit Hash' }).click();
    await expect(toast(/^Copied [0-9a-f]{7}$/)).toBeVisible();
    await commit('Start the status page').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Create Branch Here…' }).click();
    const ask = page.getByRole('dialog', { name: /^Create a branch at [0-9a-f]{7}$/ });
    await ask.getByLabel('Branch name').fill('fix/typo');
    await expect(ask.getByText('A branch with this name already exists.')).toBeVisible();
    await ask.getByLabel('Branch name').fill('hotfix');
    await ask.getByLabel('Branch name').press('Enter');
    // The first commit's files differ from the changed ones: they are stashed first.
    await page
      .getByRole('dialog', { name: 'Local changes are in the way of hotfix' })
      .getByRole('button', { name: 'Stash and Switch' })
      .click();
    await expect(panel(page).getByRole('button', { name: /^Switch branch/ })).toContainText(
      'hotfix',
    );

    // From the command palette, once a file is open.
    await graph.getByRole('button', { name: 'Graph' }).click();
    await expect(commit('Start the status page')).toHaveCount(0);
    await paletteOpen(page, 'Open file', `${SITE}/index.html`);
    await expect(docTab(page, 'index.html')).toBeVisible();
    await runPalette(page, 'Git: Show Commit Graph');
    await expect(commit('Start the status page')).toBeVisible();
  });

  test('runs the hooks of a repository only once its folder is trusted', async ({ page }) => {
    await unlock(page);
    await inSite(page);
    await sourceControl(page);

    const note = panel(page).getByRole('note');
    await expect(note).toContainText('Its hooks (commit-msg, pre-commit) do not run here.');
    await note.getByRole('button', { name: 'Trust folder' }).click();
    const ask = page.getByRole('alertdialog').or(page.getByRole('dialog'));
    await expect(ask).toContainText('Trust site?');
    await expect(ask).toContainText(`Code from the project in ${SITE} can then run`);

    // Not trusted: nothing changes.
    await ask.getByRole('button', { name: 'Cancel' }).click();
    await expect(ask).toBeHidden();
    await expect(note).toBeVisible();

    await note.getByRole('button', { name: 'Trust folder' }).click();
    await ask.getByRole('button', { name: 'Trust folder' }).click();
    await expect(note).toBeHidden();
    // The same list as the language servers' trusted folders.
    const trusted = await page.evaluate(async () => {
      const lsp = (await (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Promise<unknown> };
        }
      ).__TAURI_INTERNALS__.invoke('get_settings', { name: 'editor-lsp' })) as {
        trusted?: string[];
      } | null;
      return lsp?.trusted ?? [];
    });
    expect(trusted).toEqual([SITE]);
  });

  test('says when a folder is not in a repository', async ({ page }) => {
    await unlock(page);
    await page.keyboard.press('Control+Shift+t');
    await expect.poll(() => terminalText(page), { timeout: 10_000 }).toContain('$');
    await page.keyboard.type('cd Documents\n');
    await page.getByRole('button', { name: 'Project explorer' }).click();
    await expect(explorer(page)).toContainText('notes.md');
    await panel(page)
      .getByRole('tab', { name: /^Source control/ })
      .click();
    await expect(page.getByText('This folder is not in a git repository')).toBeVisible();
    await expect(panel(page).locator('[data-git-branch]')).toHaveCount(0);
  });
  test('clones a repository into a folder that is not one', async ({ page }) => {
    await unlock(page);
    await page.keyboard.press('Control+Shift+t');
    await expect.poll(() => terminalText(page), { timeout: 10_000 }).toContain('$');
    await page.keyboard.type('cd Documents\n');
    await page.getByRole('button', { name: 'Project explorer' }).click();
    await expect(explorer(page)).toContainText('notes.md');
    await panel(page)
      .getByRole('tab', { name: /^Source control/ })
      .click();
    await panel(page).getByRole('button', { name: 'Clone Repository…' }).click();

    const dialog = page.getByRole('dialog', { name: 'Clone Repository' });
    await expect(dialog.getByLabel('Clone into')).toHaveValue(`${HOME}/Documents`);
    // A URL git cannot find: the dialog stays, with git's message.
    await dialog.getByLabel('Repository URL').fill('https://github.com/team/missing.git');
    await expect(dialog.getByLabel('Folder name')).toHaveValue('missing');
    await dialog.getByRole('button', { name: 'Clone', exact: true }).click();
    await expect(dialog.getByRole('alert')).toContainText('Repository not found');

    // The folder name follows the URL, and says where the repository goes.
    await dialog.getByLabel('Repository URL').fill('git@github.com:team/tools.git');
    await expect(dialog.getByLabel('Folder name')).toHaveValue('tools');
    await expect(dialog).toContainText(`The repository goes in ${HOME}/Documents/tools`);
    await dialog.getByRole('button', { name: 'Clone', exact: true }).click();
    await expect(dialog.getByRole('status', { name: 'Cloning' })).toBeVisible();
    await expect(page.locator('[data-sonner-toast]', { hasText: 'Cloned tools' })).toBeVisible();
    await expect(dialog).toBeHidden();
    // The new folder shows in the explorer.
    await expect(explorer(page)).toContainText('README.md');
    await expect(explorer(page)).toContainText('src');

    // Again into the same folder: refused, nothing changes.
    await runPalette(page, 'Git: Clone Repository');
    await dialog.getByLabel('Clone into').fill(`${HOME}/Documents`);
    await dialog.getByLabel('Repository URL').fill('https://github.com/team/tools');
    await dialog.getByRole('button', { name: 'Clone', exact: true }).click();
    await expect(dialog.getByRole('alert')).toContainText('already a folder named “tools” here');
    // Stopped while it clones: the dialog stays.
    await dialog.getByLabel('Folder name').fill('tools-2');
    await dialog.getByRole('button', { name: 'Clone', exact: true }).click();
    await dialog
      .getByRole('status', { name: 'Cloning' })
      .getByRole('button', { name: 'Stop' })
      .click();
    await expect(dialog.getByRole('alert')).toContainText('Cloning stopped');
  });

  test('clones one of the repositories of the GitHub account', async ({ page }) => {
    await unlock(page);
    // Logged out first: the dialog says how to log in.
    await page.evaluate(() => {
      (window as unknown as { __mockGh: unknown }).__mockGh = { loggedIn: false };
    });
    await runPalette(page, 'GitHub: Clone Repository');
    const dialog = page.getByRole('dialog', { name: 'Clone Repository' });
    await expect(dialog.getByRole('radio', { name: 'GitHub' })).toBeChecked();
    const gate = dialog.locator('[data-github-gate]');
    await expect(gate).toContainText('Log in to github.com');
    await expect(dialog.getByRole('button', { name: 'Clone', exact: true })).toBeDisabled();
    await page.evaluate(() => {
      (window as unknown as { __mockGh: unknown }).__mockGh = {};
    });
    await gate.getByRole('button', { name: 'Check Again' }).click();

    // The account's repositories, most recently pushed first, found by name, owner or text.
    const repos = dialog.locator('[data-github-repo]');
    await expect(repos).toHaveCount(5);
    await expect(repos.first()).toHaveAttribute('data-github-repo', 'you/site');
    await expect(dialog.locator('[data-github-repo="acme/legacy"]')).toContainText('Archived');
    await dialog.getByPlaceholder('Search your repositories…').fill('tooling');
    await expect(repos).toHaveCount(1);
    await expect(repos).toHaveAttribute('data-github-repo', 'you/vite');
    await dialog.getByPlaceholder('Search your repositories…').fill('');
    await dialog.getByRole('combobox', { name: 'Owner' }).selectOption('acme');
    await expect(repos).toHaveCount(2);
    await dialog.getByRole('combobox', { name: 'Owner' }).selectOption('');

    // Picking one fills in its URL and the folder name.
    await dialog.locator('[data-github-repo="you/dotfiles"]').click();
    await expect(dialog.locator('[data-github-clone-url]')).toHaveText(
      'Clones https://github.com/you/dotfiles.git',
    );
    await expect(dialog.getByLabel('Folder name')).toHaveValue('dotfiles');
    await dialog.getByRole('radio', { name: 'URL' }).click();
    await expect(dialog.getByLabel('Repository URL')).toHaveValue(
      'https://github.com/you/dotfiles.git',
    );
    await dialog.getByRole('radio', { name: 'GitHub' }).click();
    await expect(dialog.locator('[data-github-repo="you/dotfiles"]')).toHaveAttribute(
      'data-picked',
      'true',
    );
    await dialog.getByRole('button', { name: 'Clone', exact: true }).click();
    await expect(page.locator('[data-sonner-toast]', { hasText: 'Cloned dotfiles' })).toBeVisible();
    await expect(dialog).toBeHidden();
  });

  test('writes the filtered files of a clone once its folder is trusted', async ({ page }) => {
    await unlock(page);
    await inSite(page);
    await runPalette(page, 'Git: Clone Repository');
    const dialog = page.getByRole('dialog', { name: 'Clone Repository' });
    // Nothing remembered yet: the home folder.
    await expect(dialog.getByLabel('Clone into')).toHaveValue(HOME);
    await expect(dialog.getByRole('switch', { name: 'Trust the new folder' })).toHaveAttribute(
      'aria-checked',
      'false',
    );
    await dialog.getByLabel('Repository URL').fill('https://github.com/team/assets-lfs.git');
    await dialog.getByRole('button', { name: 'Clone', exact: true }).click();

    const ask = page.getByRole('dialog', { name: 'Trust assets-lfs to write its files?' });
    await expect(ask).toContainText('2 files of the repository use a git filter');
    await expect(ask).toContainText('assets/logo.psd');
    await ask.getByRole('button', { name: 'Trust and Write Files' }).click();
    await expect(
      page.locator('[data-sonner-toast]', { hasText: 'Cloned assets-lfs' }),
    ).toBeVisible();
    await expect(explorer(page)).toContainText('assets');
    const trusted = await page.evaluate(async () => {
      const lsp = (await (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Promise<unknown> };
        }
      ).__TAURI_INTERNALS__.invoke('get_settings', { name: 'editor-lsp' })) as {
        trusted?: string[];
      } | null;
      return lsp?.trusted ?? [];
    });
    expect(trusted).toEqual([`${HOME}/assets-lfs`]);

    // The next clone starts in the same folder; trusting the new folder up front writes its
    // files at once.
    await runPalette(page, 'Git: Clone Repository');
    await expect(dialog.getByLabel('Clone into')).toHaveValue(HOME);
    await dialog.getByLabel('Repository URL').fill('https://github.com/team/media-lfs.git');
    await dialog.getByRole('switch', { name: 'Trust the new folder' }).click();
    await dialog.getByRole('button', { name: 'Clone', exact: true }).click();
    await expect(
      page.locator('[data-sonner-toast]', { hasText: 'Cloned media-lfs' }),
    ).toBeVisible();
    await expect(page.getByRole('dialog', { name: /to write its files/ })).toHaveCount(0);
  });
});
