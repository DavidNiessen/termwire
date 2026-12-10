// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The editor, its viewers, the project explorer and opening files from the terminal (as a split
 * beside it), against the mock core and its file system (`src/lib/ipc/mockFs.ts`,
 * home `/home/you`).
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';

// The packaged app freezes Object.prototype (tauri.conf.json): Monaco and pdf.js must cope.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.freeze(Object.prototype);
  });
});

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

async function readText(page: Page, path: string): Promise<string> {
  const f = await invoke<{ text: string }>(page, 'fs_read_text', {
    source: { type: 'local' },
    path,
    maxBytes: null,
  });
  return f.text;
}

/**
 * Sets auto save as if chosen in Settings → Editor (`off` for tests about unsaved files; it
 * is on by default). Call it right after unlocking, before files open.
 */
async function setAutoSave(
  page: Page,
  autoSave: 'off' | 'onFocusChange' | 'afterDelay',
  autoSaveDelay = 1000,
) {
  await invoke(page, 'save_settings', {
    name: 'editor',
    value: { autoSave, autoSaveChosen: true, autoSaveDelay },
    deviceOnly: false,
  });
}

/** Runs a command palette entry and answers its path prompt. */
async function paletteOpen(page: Page, command: 'Open file' | 'Open folder', path: string) {
  await page.keyboard.press('Control+Shift+p');
  await page.locator('[cmdk-input]').fill(command);
  await page.keyboard.press('Enter');
  await page.getByLabel(command === 'Open file' ? 'File path' : 'Folder path').fill(path);
  await page.keyboard.press('Enter');
}

const statusBar = (page: Page) => page.locator('footer[aria-label="Status bar"]:visible');
/** The document tab of `name` in the editor. */
const docTab = (page: Page, name: string) =>
  page.locator('[data-doc-tab]:visible', { hasText: name });
const editorLines = (page: Page) => page.locator('.monaco-editor .view-lines').first();

/** The editor panes on screen. */
const editorPanes = (page: Page) => page.locator('[data-editor-pane]:visible');
/** The terminals on screen. */
const terminals = (page: Page) => page.locator('[data-terminal-slot]').filter({ visible: true });
const tabBar = (page: Page) => page.getByRole('tablist', { name: 'Tabs' });
const terminalText = (page: Page) =>
  page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());

/** Opens a local terminal tab, in folder `dir` (relative to the home folder) if given. */
async function terminal(page: Page, dir?: string) {
  await page.keyboard.press('Control+Shift+t');
  await expect(page.getByRole('tab', { name: /Local|Bash/ }).first()).toBeVisible();
  await expect.poll(() => terminalText(page), { timeout: 10_000 }).toContain('$');
  if (dir) await page.keyboard.type(`cd ${dir}\n`);
}

/** Clicks into the terminal on screen, as the mouse would; it takes the keyboard. */
async function clickTerminal(page: Page) {
  const box = await terminals(page).first().boundingBox();
  if (!box) throw new Error('no terminal on screen');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.locator('.xterm-helper-textarea:focus')).toHaveCount(1);
}

/** Types `command` at the prompt of the terminal on screen. */
async function inTerminal(page: Page, command: string) {
  await page.locator('.xterm-helper-textarea').first().focus();
  await page.keyboard.type(`${command}\n`);
}

/** `tw open FILE` in the terminal on screen; waits until the file shows. */
async function twOpen(page: Page, file: string) {
  await inTerminal(page, `tw open ${file}`);
  const name = file.split('/').pop()?.replace(/:\d+$/, '') ?? file;
  await expect(docTab(page, name)).toHaveAttribute('aria-selected', 'true');
  // The file takes the keyboard: wait for it before typing elsewhere.
  await expect
    .poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('.monaco-editor'))))
    .toBe(true);
}

/** Gives the keyboard to the editor pane on screen (a click on its header). */
async function focusEditor(page: Page) {
  await editorPanes(page)
    .first()
    .locator('[data-pane-header]')
    .click({ position: { x: 4, y: 4 } });
}

/** The menu (⋮) of the editor pane on screen. */
async function editorMenu(page: Page) {
  await editorPanes(page)
    .first()
    .getByRole('button', { name: /^Pane actions for/ })
    .click();
}

/** Drags with real pointer events (the app does not use HTML5 drag and drop). */
async function drag(page: Page, from: Locator, x: number, y: number, hint: string) {
  const a = await from.boundingBox();
  if (!a) throw new Error('not visible');
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, y, { steps: 8 });
  await expect(page.getByText(hint, { exact: true }).first()).toBeVisible();
  await page.mouse.up();
}

/** Opens `query` with quick open in the editor pane on screen. */
async function quickOpen(page: Page, query: string) {
  await focusEditor(page);
  await page.keyboard.press('Control+p');
  await page.locator('[cmdk-input]').fill(query);
  // The file found, selected (the list fills in as the folder is searched).
  const name = query.replace(/:\d+$/, '');
  await expect(page.getByRole('option').first()).toContainText(name.slice(0, 3));
  await expect(page.getByRole('option').first()).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('[cmdk-input]')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('[cmdk-input]')).toHaveCount(0);
}

/**
 * A Rust project `greeter` (`greet` declared in `src/lib.rs`, called twice in `src/main.rs`)
 * with the mock rust-analyzer installed and running, `src/main.rs` open. Resolves its folder
 * and the text of `src/lib.rs`.
 */
async function greeterProject(page: Page): Promise<{ dir: string; lib: string }> {
  await unlock(page);
  await setAutoSave(page, 'off');
  const dir = `${HOME}/Projects/greeter`;
  for (const d of [dir, `${dir}/src`])
    await invoke(page, 'fs_mkdir', { source: { type: 'local' }, path: d });
  const write = (path: string, text: string) =>
    invoke(page, 'fs_write_text', {
      request: {
        source: { type: 'local' },
        path: `${dir}/${path}`,
        text,
        encoding: 'utf8',
        mode: { type: 'overwrite' },
        staged: null,
      },
    });
  const lib = 'pub fn greet(name: &str) -> String {\n    format!("Hello {name}")\n}\n';
  await write('Cargo.toml', '[package]\nname = "greeter"\n');
  await write('src/lib.rs', lib);
  await write(
    'src/main.rs',
    'fn main() {\n    let msg = greet("you");\n    println!("{msg}");\n    greet("again");\n}\n',
  );
  await page.keyboard.press('Control+,');
  await page.getByRole('button', { name: 'Editor' }).first().click();
  await page.getByRole('button', { name: 'Install rust-analyzer' }).click();
  await expect(page.locator('[data-lsp-server="rust-analyzer"]')).toContainText(
    'Installed by Termwire',
    { timeout: 10_000 },
  );
  await page.keyboard.press('Control+,');
  await terminal(page, 'Projects/greeter');
  await twOpen(page, 'src/main.rs');
  const status = statusBar(page);
  await status.getByRole('button', { name: /^rust-analyzer: / }).click();
  await page.getByRole('menuitem', { name: /^Start rust-analyzer/ }).click();
  await page
    .getByRole('alertdialog')
    .or(page.getByRole('dialog'))
    .getByRole('button', { name: 'Trust and start' })
    .click();
  await expect(status.getByRole('button', { name: /^rust-analyzer: running/i })).toBeVisible({
    timeout: 10_000,
  });

  return { dir, lib };
}

test.describe('editor', () => {
  test.skip(({ isMobile }) => isMobile, 'needs a hardware keyboard');

  test('opens, edits and saves a file', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open file', `${HOME}/Projects/site/app.ts`);
    await expect(editorLines(page)).toContainText('interface Check');
    await expect(statusBar(page)).toContainText('TypeScript');

    await editorLines(page).click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n// edited in termwire\n');
    await expect(docTab(page, 'app.ts')).toHaveAttribute('data-dirty', 'true');
    await page.keyboard.press('Control+s');
    await expect
      .poll(() => readText(page, `${HOME}/Projects/site/app.ts`))
      .toContain('// edited in termwire');
    await expect(docTab(page, 'app.ts')).not.toHaveAttribute('data-dirty');
  });

  test('app shortcuts work in the editor, its editing keys stay', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open file', `${HOME}/Projects/site/app.ts`);
    await expect(editorLines(page)).toContainText('interface Check');
    const inEditor = () =>
      page.evaluate(() => Boolean(document.activeElement?.closest('.monaco-editor')));
    await editorLines(page).click();

    // Mod+K opens the command palette (not one of Monaco's Mod+K chords); Esc gives the
    // keyboard back to the editor.
    await page.keyboard.press('Control+k');
    await expect(page.locator('[cmdk-input]')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('[cmdk-input]')).toHaveCount(0);
    await expect.poll(inEditor).toBe(true);

    // Editing keys: Ctrl+/ toggles the line comment, Alt+↓/↑ move the line, Ctrl+S saves.
    await page.keyboard.press('Control+Home');
    await page.keyboard.press('Control+/');
    await expect(editorLines(page)).toContainText('// interface Check {');
    await page.keyboard.press('Control+/');
    await page.keyboard.press('Alt+ArrowDown');
    await page.keyboard.press('Control+s');
    const file = () => readText(page, `${HOME}/Projects/site/app.ts`);
    await expect.poll(file).toMatch(/^ {2}name: string;\ninterface Check \{\n/);
    await page.keyboard.press('Alt+ArrowUp');
    await page.keyboard.press('Control+s');
    await expect.poll(file).toMatch(/^interface Check \{\n {2}name/);
    await expect(docTab(page, 'app.ts')).not.toHaveAttribute('data-dirty');
    // Monaco's command list does not show the Mod+K chords, which can no longer start.
    await page.keyboard.press('F1');
    await page.keyboard.type('Fold All');
    const row = page.locator('.quick-input-list .monaco-list-row', { hasText: /^Fold All$/ });
    await expect(row.first()).toBeVisible();
    await expect(row.first().locator('.monaco-keybinding-key')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect.poll(inEditor).toBe(true);

    // Splits: Ctrl+Shift+D splits the editor, Alt+←/→ move between the panes, Ctrl+Shift+Enter
    // maximizes the one with the keyboard.
    await page.keyboard.press('Control+Shift+d');
    await expect(editorPanes(page)).toHaveCount(2);
    const focusedPane = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('[data-editor-pane]')].findIndex((p) =>
          p.contains(document.activeElement),
        ),
      );
    await expect.poll(focusedPane).toBe(1);
    await expect.poll(inEditor).toBe(true);
    await page.keyboard.press('Alt+ArrowLeft');
    await expect.poll(focusedPane).toBe(0);
    await expect.poll(inEditor).toBe(true);
    await page.keyboard.press('Control+Shift+Enter');
    await expect(editorPanes(page)).toHaveCount(1);
    await page.keyboard.press('Control+Shift+Enter');
    await expect(editorPanes(page)).toHaveCount(2);

    // Tabs: Ctrl+T opens a terminal tab, Ctrl+Shift+Tab goes back, Ctrl+, opens the settings.
    const tabs = await tabBar(page).getByRole('tab').count();
    await editorLines(page).click();
    await page.keyboard.press('Control+Shift+t');
    await expect(tabBar(page).getByRole('tab')).toHaveCount(tabs + 1);
    await expect(terminals(page)).toHaveCount(1);
    await page.keyboard.press('Control+Shift+Tab');
    await expect(editorPanes(page)).toHaveCount(2);
    await editorLines(page).click();
    await page.keyboard.press('Control+,');
    await expect(page.getByRole('button', { name: 'Editor' }).first()).toBeVisible();
    await expect(editorPanes(page)).toHaveCount(0);
  });

  test('app shortcuts work in the viewers and the project explorer', async ({ page }) => {
    await unlock(page);
    const palette = page.locator('[cmdk-input]');
    await paletteOpen(page, 'Open file', `${HOME}/Documents/notes.md`);
    await page.getByRole('radio', { name: 'Preview' }).click();
    await page.locator('article.md-preview').getByRole('heading', { name: 'Notes' }).click();
    await page.keyboard.press('Control+Shift+p');
    await expect(palette).toBeFocused();
    await page.keyboard.press('Escape');

    await paletteOpen(page, 'Open file', `${HOME}/Downloads/firmware.bin`);
    const hex = page.getByRole('textbox', { name: 'Hex view of firmware.bin' });
    await hex.locator('[data-o="0"][data-pane="hex"]').click();
    await page.keyboard.press('Control+Shift+p');
    await expect(palette).toBeFocused();
    await page.keyboard.press('Escape');

    // In the project explorer's tree too.
    await focusEditor(page);
    await page.keyboard.press('Control+b');
    const explorer = page.getByRole('complementary', { name: 'Project explorer' });
    await explorer.getByRole('treeitem').first().click();
    await page.keyboard.press('Control+Shift+p');
    await expect(palette).toBeFocused();
    await page.keyboard.press('Escape');
  });

  test('asks about unsaved files before locking', async ({ page }) => {
    await unlock(page);
    // Auto save would save the file when the tab strip takes the keyboard.
    await setAutoSave(page, 'off');
    await paletteOpen(page, 'Open file', `${HOME}/Projects/site/style.css`);
    await expect(editorLines(page)).toContainText(':root');
    await editorLines(page).click();
    await page.keyboard.type('draft ');
    // Inside the editor Mod+Shift+L selects all occurrences; from the tab strip it locks.
    await docTab(page, 'style.css').first().click();
    await page.keyboard.press('Control+Shift+l');
    const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'));
    await expect(dialog).toContainText('Save changes to style.css?');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(docTab(page, 'style.css')).toHaveAttribute('data-dirty', 'true');

    await docTab(page, 'style.css').first().click();
    await page.keyboard.press('Control+Shift+l');
    await dialog.getByRole('button', { name: "Don't save" }).click();
    await expect(page.getByLabel('Master password')).toBeVisible();
  });

  test('warns when the file changed on disk', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open file', `${HOME}/deploy.sh`);
    await expect(editorLines(page)).toContainText('#!/usr/bin/env bash');
    await editorLines(page).click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\necho mine\n');
    await page.evaluate(
      (p) =>
        (
          window as unknown as {
            __mockTouch: (s: unknown, path: string, text: string) => void;
          }
        ).__mockTouch({ type: 'local' }, p, 'echo theirs\n'),
      `${HOME}/deploy.sh`,
    );
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.getByText('This file was changed by another program.')).toBeVisible();
    await page.getByRole('button', { name: 'Reload' }).click();
    await expect(editorLines(page)).toContainText('echo theirs');
  });

  test('auto saves when the terminal beside the file takes the keyboard', async ({ page }) => {
    await unlock(page);
    // Only on leaving the file: a pause in typing does not save here.
    await setAutoSave(page, 'onFocusChange');
    await terminal(page, 'Projects/site');
    await twOpen(page, 'style.css');
    const path = `${HOME}/Projects/site/style.css`;
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n/* left for the terminal */');
    await expect(docTab(page, 'style.css')).toHaveAttribute('data-dirty', 'true');
    await page.waitForTimeout(1500);
    expect(await readText(page, path)).not.toContain('left for the terminal');

    await clickTerminal(page);
    await expect.poll(() => readText(page, path)).toContain('/* left for the terminal */');
    await expect(docTab(page, 'style.css')).not.toHaveAttribute('data-dirty');
  });

  test('auto saves after a pause in typing, and undo goes past it', async ({ page }) => {
    await unlock(page);
    const path = `${HOME}/Projects/site/app.ts`;
    await paletteOpen(page, 'Open file', path);
    await expect(editorLines(page)).toContainText('interface Check');
    await editorLines(page).click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n// paused here');
    // On by default: saved a moment later, while the editor keeps the keyboard.
    await expect.poll(() => readText(page, path)).toContain('// paused here');
    await expect(docTab(page, 'app.ts')).not.toHaveAttribute('data-dirty');
    await expect
      .poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('.monaco-editor'))))
      .toBe(true);
    await page.keyboard.press('Control+z');
    await expect(editorLines(page)).not.toContainText('paused here');
    await expect.poll(() => readText(page, path)).not.toContain('paused here');
  });

  test('locking saves files instead of asking', async ({ page }) => {
    await unlock(page);
    const path = `${HOME}/Projects/site/style.css`;
    // A long pause: leaving the editor for the lock saves the file, not the pause.
    await setAutoSave(page, 'afterDelay', 60_000);
    await paletteOpen(page, 'Open file', path);
    await expect(editorLines(page)).toContainText(':root');
    await editorLines(page).click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n/* saved on lock */');
    await docTab(page, 'style.css').first().click();
    await page.keyboard.press('Control+Shift+l');
    await expect(page.getByLabel('Master password')).toBeVisible();
    expect(await readText(page, path)).toContain('/* saved on lock */');
  });

  test('never auto saves a new file', async ({ page }) => {
    await unlock(page);
    await terminal(page, 'Projects/site');
    await twOpen(page, 'app.ts');
    await page.keyboard.press('Control+n');
    await expect(docTab(page, 'Untitled-1')).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.type('scratch');
    await expect(docTab(page, 'Untitled-1')).toHaveAttribute('data-dirty', 'true');
    // Leaving it and pausing neither saves it nor asks where to.
    await clickTerminal(page);
    await page.waitForTimeout(1500);
    await expect(docTab(page, 'Untitled-1')).toHaveAttribute('data-dirty', 'true');
    await expect(page.getByLabel('File path')).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('never auto saves over a file changed on disk', async ({ page }) => {
    await unlock(page);
    const path = `${HOME}/deploy.sh`;
    await paletteOpen(page, 'Open file', path);
    await expect(editorLines(page)).toContainText('#!/usr/bin/env bash');
    await editorLines(page).click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\necho mine');
    await page.evaluate(
      (p) =>
        (
          window as unknown as {
            __mockTouch: (s: unknown, path: string, text: string) => void;
          }
        ).__mockTouch({ type: 'local' }, p, 'echo theirs\n'),
      path,
    );
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.getByText('This file was changed by another program.')).toBeVisible();
    // Leaving the window and pausing keep their file; the notice decides.
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await page.waitForTimeout(1500);
    expect(await readText(page, path)).toBe('echo theirs\n');
    await expect(docTab(page, 'deploy.sh')).toHaveAttribute('data-dirty', 'true');
    await page.getByRole('button', { name: 'Overwrite' }).click();
    await expect.poll(() => readText(page, path)).toContain('echo mine');
  });

  test('a failed auto save says so once', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open file', '/etc/hosts');
    await expect(editorLines(page)).toContainText('127.0.0.1 localhost');
    await editorLines(page).click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('10.0.0.5 db-primary');
    const error = page.getByText(/permission denied: \/etc\/hosts/);
    await expect(error).toBeVisible();
    await expect(
      page.getByText('Auto save is paused for this file until you save it.'),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save with sudo' })).toBeVisible();
    // More typing and leaving the window do not try again.
    await page.keyboard.type('\n10.0.0.6 db-replica');
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await page.waitForTimeout(1500);
    await expect(error).toHaveCount(1);
    await expect(docTab(page, 'hosts')).toHaveAttribute('data-dirty', 'true');
  });

  test('auto save off leaves files unsaved', async ({ page }) => {
    await unlock(page);
    // Turned off in Settings → Editor.
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('button', { name: 'Editor', exact: true }).click();
    const mode = page.getByRole('combobox', { name: 'Auto save' });
    await expect(mode).toHaveValue('afterDelay');
    await mode.selectOption('off');
    await expect(page.getByLabel('Pause (milliseconds)')).toHaveCount(0);

    await terminal(page, 'Projects/site');
    await twOpen(page, 'style.css');
    const path = `${HOME}/Projects/site/style.css`;
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n/* not saved */');
    await clickTerminal(page);
    await page.waitForTimeout(1500);
    await expect(docTab(page, 'style.css')).toHaveAttribute('data-dirty', 'true');
    expect(await readText(page, path)).not.toContain('not saved');
  });

  test('quick open goes to a line and find in files lists matches', async ({ page }) => {
    await unlock(page);
    await terminal(page, 'Projects/site');
    await inTerminal(page, 'tw open app.ts');
    await expect(docTab(page, 'app.ts')).toHaveAttribute('aria-selected', 'true');
    // The editor's folder is the terminal's: quick open finds the files around it.
    await quickOpen(page, 'sty:5');
    await expect(statusBar(page)).toContainText('Ln 5');
    await expect(docTab(page, 'style.css')).toHaveAttribute('aria-selected', 'true');

    // Find in files is the search field above the project explorer's files.
    await page.keyboard.press('Control+Shift+f');
    const explorer = page.getByRole('complementary', { name: 'Project explorer' });
    await expect(explorer.getByRole('tab', { name: 'Files' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    const field = explorer.getByRole('textbox', { name: 'Search files' });
    await expect(field).toBeFocused();
    await page.keyboard.type('accent');
    const results = explorer.getByRole('tree', { name: 'Search results' });
    await expect(results).toContainText('style.css');
    await expect(results).toContainText('accent');

    // Down moves into the results, Esc clears the field, a second Esc returns to the terminal
    // the explorer follows.
    await page.keyboard.press('ArrowDown');
    await expect(explorer.locator('[data-result]').first()).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(field).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(field).toHaveValue('');
    await expect(explorer.getByRole('tree', { name: 'Files' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect
      .poll(() =>
        page.evaluate(
          () => document.activeElement?.classList.contains('xterm-helper-textarea') ?? false,
        ),
      )
      .toBe(true);
  });

  test('shows markdown, images, tables, PDFs and binary files', async ({ page }) => {
    await unlock(page);
    await terminal(page);
    await inTerminal(page, 'tw open Documents/notes.md');
    await expect(docTab(page, 'notes.md')).toBeVisible();

    await page.getByRole('radio', { name: 'Preview' }).click();
    const preview = page.locator('article.md-preview');
    await expect(preview.getByRole('heading', { name: 'Notes' })).toBeVisible();
    await expect(preview.getByRole('table')).toContainText('api-prod-eu-1');

    await quickOpen(page, 'data.csv');
    await expect(page.getByRole('grid', { name: 'data.csv' })).toContainText('host');

    await quickOpen(page, 'sunrise.png');
    await expect(page.getByRole('img', { name: 'sunrise.png' })).toBeVisible();

    await quickOpen(page, 'guide.pdf');
    await expect(page.locator('[data-page] canvas').first()).toBeVisible({ timeout: 15_000 });
    await page.getByRole('textbox', { name: 'Search in document' }).fill('selectable');
    await expect(page.getByText('On 1 page')).toBeVisible();
    await expect(page.locator('.pdf-hit').first()).toBeAttached();

    const a11y = await new AxeBuilder({ page })
      .include('[data-editor-pane]')
      // Monaco's own DOM is checked by its authors and uses roles axe misreads.
      .exclude('.monaco-editor')
      .analyze();
    expect(a11y.violations.filter((v) => v.impact === 'critical')).toEqual([]);
  });

  test('edits binary files in the hex view', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open file', `${HOME}/Downloads/firmware.bin`);
    const hex = page.getByRole('textbox', { name: 'Hex view of firmware.bin' });
    await expect(hex).toContainText('7f 45 4c 46');
    const inspector = page.locator('footer[aria-label="Data inspector"]');
    await expect(inspector).toContainText('uint32 1179403647');

    // Find DEADBEEF, then the text after it is selected.
    await page.getByRole('textbox', { name: 'Find bytes' }).fill('de ad be ef');
    await page.keyboard.press('Enter');
    await expect(inspector).toContainText('Offset 0x32');
    await expect(inspector).toContainText('Selected 4');

    // Overwrite the first byte, undo, redo, save.
    await hex.locator('[data-o="0"][data-pane="hex"]').click();
    await page.keyboard.type('41');
    await expect(hex.locator('[data-o="0"][data-pane="hex"]')).toHaveText('41');
    await expect(page.getByText('1 byte changed')).toBeVisible();
    await expect(docTab(page, 'firmware.bin')).toHaveAttribute('data-dirty', 'true');
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    await expect(hex.locator('[data-o="0"][data-pane="hex"]')).toHaveText('7f');
    await page.keyboard.press('Control+y');
    await page.keyboard.press('Control+y');
    await hex.locator('[data-o="1"][data-pane="text"]').click();
    await page.keyboard.type('Z');
    await expect(hex.locator('[data-o="1"][data-pane="hex"]')).toHaveText('5a');
    await page.keyboard.press('Control+s');
    await expect(page.getByText('2 bytes changed')).toBeHidden();
    const saved = await invoke<string>(page, 'fs_read_range', {
      source: { type: 'local' },
      path: `${HOME}/Downloads/firmware.bin`,
      offset: 0,
      length: 4,
    });
    expect(saved).toBe(Buffer.from('AZLF').toString('base64'));
  });

  test('saves an image pasted into Markdown next to the file', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open file', `${HOME}/Documents/notes.md`);
    await page.getByRole('radio', { name: 'Source' }).click();
    await expect(editorLines(page)).toContainText('Notes');
    await editorLines(page).click();
    await page.keyboard.press('Control+End');
    await page.evaluate(() => {
      // A 1×1 PNG, as a screenshot tool would put it on the clipboard.
      const png = Uint8Array.from(
        atob(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        ),
        (c) => c.charCodeAt(0),
      );
      const dt = new DataTransfer();
      dt.items.add(new File([png], 'image.png', { type: 'image/png' }));
      const target = document.activeElement ?? document.body;
      target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }));
    });
    await expect(editorLines(page)).toContainText('](images/notes-');
    await expect(docTab(page, 'notes.md')).toHaveAttribute('data-dirty', 'true');
    const listing = await invoke<{ entries: { name: string }[] }>(page, 'fs_list', {
      source: { type: 'local' },
      path: `${HOME}/Documents/images`,
    });
    expect(listing.entries.map((e) => e.name)).toEqual([
      expect.stringMatching(/^notes-\d{8}-\d{6}\.png$/),
    ]);
  });

  test('opens file names from terminal output and tw open', async ({ page }) => {
    await unlock(page);
    await terminal(page);
    await page.keyboard.type('ls\n');
    // A name in the folder's listing is a link to that entry, by its full path.
    const link = page.locator(`[data-path="${HOME}/deploy.sh"]`).first();
    await expect(link).toBeVisible();
    await link.click({ modifiers: ['Control'] });
    await expect(docTab(page, 'deploy.sh')).toHaveAttribute('aria-selected', 'true');
    // A split of the terminal and an editor on its right, in the same tab.
    await expect(tabBar(page).getByRole('tab')).toHaveCount(2);
    await expect(editorPanes(page)).toHaveCount(1);
    await expect(terminals(page)).toHaveCount(1);
    const [term, editor] = await Promise.all([
      terminals(page).boundingBox(),
      editorPanes(page).boundingBox(),
    ]);
    expect(editor?.x ?? 0).toBeGreaterThan(term?.x ?? 0);

    // The next file opens in the same editor pane, as a tab of its header.
    await inTerminal(page, 'cd Documents');
    await inTerminal(page, 'tw open notes.md:9');
    await expect(docTab(page, 'notes.md')).toHaveAttribute('aria-selected', 'true');
    await expect(editorPanes(page)).toHaveCount(1);
    await expect(docTab(page, 'deploy.sh')).toHaveAttribute('aria-selected', 'false');
    await expect(statusBar(page)).toContainText('Ln 9');
  });

  test('opens names that only the folder tells from words', async ({ page }) => {
    await unlock(page);
    await terminal(page, 'Projects/kit');
    await inTerminal(page, 'ls -a');
    // Dotfiles, names without an extension and folders are links to that entry.
    const kit = `${HOME}/Projects/kit`;
    for (const name of ['.gitignore', '.editorconfig', 'LICENSE', 'Makefile', 'tests', 'src']) {
      await expect(page.locator(`[data-path="${kit}/${name}"]`).first()).toBeVisible();
    }
    // Names with an extension are found as before.
    await expect(page.locator(`[data-path="${kit}/README.md"]`).first()).toBeVisible();
    await page
      .locator(`[data-path="${kit}/LICENSE"]`)
      .first()
      .click({ modifiers: ['Control'] });
    await expect(docTab(page, 'LICENSE')).toHaveAttribute('aria-selected', 'true');
    await page
      .locator(`[data-path="${kit}/.gitignore"]`)
      .first()
      .click({ modifiers: ['Control'] });
    await expect(docTab(page, '.gitignore')).toHaveAttribute('aria-selected', 'true');
  });

  test('opens names from listings of other folders', async ({ page }) => {
    await unlock(page);
    await terminal(page);
    // One folder: its names are in it, not in the folder the command ran in.
    await inTerminal(page, 'ls Projects/kit');
    const kit = `${HOME}/Projects/kit`;
    await expect(page.locator(`[data-path="${kit}/LICENSE"]`).first()).toBeVisible();
    await expect(page.locator(`[data-path="${kit}/tests"]`).first()).toBeVisible();
    // Several: each under its header.
    await inTerminal(page, 'ls Documents Projects/site');
    await expect(page.locator(`[data-path="${HOME}/Documents/notes.md"]`).first()).toBeVisible();
    await expect(
      page.locator(`[data-path="${HOME}/Projects/site/style.css"]`).first(),
    ).toBeVisible();
    await page
      .locator(`[data-path="${kit}/LICENSE"]`)
      .first()
      .click({ modifiers: ['Control'] });
    await expect(docTab(page, 'LICENSE')).toHaveAttribute('aria-selected', 'true');
  });

  test('opens names that only the folder tells from words without blocks', async ({ page }) => {
    await unlock(page);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('searchbox', { name: 'Search settings' }).fill('block rendering');
    await page.getByRole('switch', { name: 'Block rendering' }).click();
    await terminal(page, 'Projects/kit');
    await inTerminal(page, 'ls -a');
    await expect.poll(() => terminalText(page)).toContain('LICENSE');
    /** Ctrl+clicks `name` where the terminal shows it (its link is found on hover). */
    const ctrlClick = async (name: string) => {
      const screen = page.locator('.terminal-host .xterm-screen');
      let at = { x: 0, y: 0 };
      // Where it is once the layout settles (an editor opening beside the terminal narrows it):
      // found and hovered again until its link is there.
      await expect(async () => {
        const found = await page.evaluate((word) => {
          const shown = (
            window as unknown as {
              __terminalScreen: () => { rows: string[]; cols: number } | null;
            }
          ).__terminalScreen();
          const el = document.querySelector('.terminal-host .xterm-screen');
          if (!shown || !el) return null;
          const box = el.getBoundingClientRect();
          const row = shown.rows.findLastIndex((r) => r.split(/\s+/).includes(word));
          // Where the word starts (the space added before the row makes up for the one before it).
          const col = ` ${shown.rows[row] ?? ''} `.indexOf(` ${word} `);
          if (row < 0 || col < 0) return null;
          return {
            x: box.left + (col + 0.5) * (box.width / shown.cols),
            y: box.top + (row + 0.5) * (box.height / shown.rows.length),
          };
        }, name);
        if (!found) throw new Error(`${name} is not on screen`);
        at = found;
        const box = await screen.boundingBox();
        await page.mouse.move(box?.x ?? 0, box?.y ?? 0);
        await page.mouse.move(at.x, at.y);
        await expect(screen).toHaveClass(/xterm-cursor-pointer/, { timeout: 1000 });
      }).toPass();
      await page.keyboard.down('Control');
      await page.mouse.click(at.x, at.y);
      await page.keyboard.up('Control');
    };
    await ctrlClick('LICENSE');
    await expect(docTab(page, 'LICENSE')).toHaveAttribute('aria-selected', 'true');
    await ctrlClick('.gitignore');
    await expect(docTab(page, '.gitignore')).toHaveAttribute('aria-selected', 'true');
    // A listing of another folder: its names, read where the command ran (it still is).
    await inTerminal(page, 'cd ~');
    await inTerminal(page, 'ls Projects/site');
    await expect.poll(() => terminalText(page)).toContain('style.css');
    await ctrlClick('style.css');
    await expect(docTab(page, 'style.css')).toHaveAttribute('aria-selected', 'true');
  });

  test('tw --wait opens a file and lets the shell go once it is closed', async ({ page }) => {
    await unlock(page);
    await page.keyboard.press('Control+Shift+t');
    await expect(page.getByRole('tab', { name: /Local|Bash/ }).first()).toBeVisible();
    await page.keyboard.type('tw --wait deploy.sh\n');
    await expect(docTab(page, 'deploy.sh')).toHaveAttribute('aria-selected', 'true');
    const notice = page.getByText('A program is waiting for this file to be closed.');
    await expect(notice).toBeVisible();
    const markers = () =>
      invoke<{ entries: { name: string }[] }>(page, 'fs_list', {
        source: { type: 'local' },
        path: '/tmp',
      }).then((l) => l.entries.filter((e) => e.name.startsWith('termwire-wait-')).length);
    expect(await markers()).toBe(1);
    await page.getByRole('button', { name: 'Done' }).click();
    await expect(docTab(page, 'deploy.sh')).toHaveCount(0);
    await expect.poll(markers).toBe(0);
  });

  test('edits an image: rotate, crop, resize and save', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open file', `${HOME}/Pictures/sunrise.png`);
    await expect(page.getByRole('img', { name: 'sunrise.png' })).toBeVisible();
    await page.getByRole('button', { name: 'Edit image' }).click();
    await expect(page.getByText('48 × 32')).toBeVisible();
    await page.getByRole('button', { name: 'Rotate right' }).click();
    await expect(page.getByText('32 × 48')).toBeVisible();
    await expect(docTab(page, 'sunrise.png')).toHaveAttribute('data-dirty', 'true');
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByText('48 × 32')).toBeVisible();
    await page.getByRole('button', { name: 'Crop', exact: true }).click();
    await page.getByLabel('Aspect ratio').selectOption('1:1');
    await page.getByRole('button', { name: 'Crop', exact: true }).click();
    await expect(page.getByText('32 × 32')).toBeVisible();
    await page.getByRole('button', { name: 'Resize' }).click();
    const dialog = page.getByRole('dialog', { name: 'Resize image' });
    await dialog.getByLabel('Width').fill('16');
    await dialog.getByLabel('Width').press('Tab');
    await expect(dialog.getByLabel('Height')).toHaveValue('16');
    await dialog.getByRole('button', { name: 'Resize' }).click();
    await expect(page.getByText('16 × 16')).toBeVisible();
    await page.keyboard.press('Control+s');
    await expect(docTab(page, 'sunrise.png')).not.toHaveAttribute('data-dirty');
    // The file is a 16 × 16 PNG now (width and height are bytes 16–23 of the header).
    const header = await invoke<string>(page, 'fs_read_range', {
      source: { type: 'local' },
      path: `${HOME}/Pictures/sunrise.png`,
      offset: 0,
      length: 24,
    });
    const bytes = Buffer.from(header, 'base64');
    expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([16, 16]);
  });

  test('Ctrl+` opens a terminal below the editor, in its folder', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open file', `${HOME}/Projects/site/app.ts`);
    await expect(editorLines(page)).toContainText('interface Check');
    // Without a terminal around, a file opens as an editor tab of its own.
    await expect(tabBar(page).getByRole('tab')).toHaveCount(2);
    await expect(terminals(page)).toHaveCount(0);
    await editorLines(page).click();
    await page.keyboard.press('Control+`');
    // A split: the editor above, a terminal in the editor's folder below.
    await expect(terminals(page)).toHaveCount(1);
    await expect(tabBar(page).getByRole('tab')).toHaveCount(2);
    const [editor, term] = await Promise.all([
      editorPanes(page).boundingBox(),
      terminals(page).boundingBox(),
    ]);
    expect(term?.y ?? 0).toBeGreaterThan(editor?.y ?? 0);
    await expect.poll(() => terminalText(page), { timeout: 10_000 }).toContain('Welcome');
    await page.keyboard.type('pwd\n');
    await expect.poll(() => terminalText(page)).toContain('/home/you/Projects/site');
    // Again from the editor: the same terminal gets the keyboard, no second one opens.
    await editorLines(page).click();
    await page.keyboard.press('Control+`');
    await page.keyboard.type('echo again\n');
    await expect.poll(() => terminalText(page)).toContain('again');
    await expect(terminals(page)).toHaveCount(1);
  });

  test('enables TypeScript support from the status line', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open file', `${HOME}/Projects/site/app.ts`);
    await expect(editorLines(page)).toContainText('interface Check');
    // No server for TypeScript is installed (in the mock core): one click installs one.
    const enable = statusBar(page).getByRole('button', { name: 'Enable TypeScript support' });
    await expect(enable).toBeVisible();
    await enable.click();
    // Inline progress (the Node.js runtime comes with the first Node-based server).
    const progress = statusBar(page).getByRole('progressbar', {
      name: 'Installing TypeScript support',
    });
    await expect(progress).toBeVisible();
    await expect(progress).toContainText(/Installing TypeScript support… \d+%/);
    await expect
      .poll(async () => Number(await progress.getAttribute('aria-valuenow')), { timeout: 10_000 })
      .toBeGreaterThan(0);
    // The folder is not trusted yet: Termwire asks right away, then the server runs.
    const trust = page.getByRole('alertdialog').or(page.getByRole('dialog'));
    await expect(trust).toContainText('Start TypeScript?', { timeout: 10_000 });
    await trust.getByRole('button', { name: 'Trust and start' }).click();
    await expect(statusBar(page).getByRole('button', { name: 'TypeScript: running' })).toBeVisible({
      timeout: 10_000,
    });
    await expect(enable).toHaveCount(0);
    // Settings: installed by Termwire, with the Node.js runtime.
    await page.keyboard.press('Control+,');
    await page.getByRole('button', { name: 'Editor' }).first().click();
    const row = page.locator('[data-lsp-server="typescript"]');
    await expect(row).toContainText('Installed by Termwire');
    await expect(page.locator('[data-lsp-runtime]')).toContainText('Version 24.23.0');
  });

  test('a failed install says why and retries', async ({ page }) => {
    await unlock(page);
    await page.evaluate(() =>
      (window as unknown as { __mockLspFailNext: (id: string) => void }).__mockLspFailNext(
        'typescript',
      ),
    );
    await paletteOpen(page, 'Open file', `${HOME}/Projects/site/app.ts`);
    await expect(editorLines(page)).toContainText('interface Check');
    await statusBar(page).getByRole('button', { name: 'Enable TypeScript support' }).click();
    const toast = page.locator('[data-sonner-toast]', {
      hasText: 'TypeScript support could not be installed',
    });
    await expect(toast).toContainText('connection reset', { timeout: 10_000 });
    await expect(
      statusBar(page).getByRole('button', { name: 'Enable TypeScript support' }),
    ).toBeVisible();
    // Cancel from the status line: nothing is installed, no error.
    await page.evaluate(() =>
      (window as unknown as { __mockLspHoldNext: (id: string) => void }).__mockLspHoldNext(
        'typescript',
      ),
    );
    await statusBar(page).getByRole('button', { name: 'Enable TypeScript support' }).click();
    await statusBar(page).getByRole('button', { name: 'Stop installing TypeScript' }).click();
    await expect(
      statusBar(page).getByRole('button', { name: 'Enable TypeScript support' }),
    ).toBeVisible();
    // Retry from the toast.
    await toast.getByRole('button', { name: 'Retry' }).click();
    const trust = page.getByRole('alertdialog').or(page.getByRole('dialog'));
    await expect(trust).toContainText('Start TypeScript?', { timeout: 10_000 });
  });

  test('an outdated server on the PATH is replaced by the current one', async ({ page }) => {
    await unlock(page);
    // Only fwcd's kotlin-language-server is installed: it runs in place of JetBrains' server.
    await page.evaluate(() =>
      (
        window as unknown as { __mockLspOnPath: (id: string, command: string) => void }
      ).__mockLspOnPath('kotlin', 'kotlin-language-server'),
    );
    await paletteOpen(page, 'Open file', `${HOME}/Projects/kit/src/Redirects.kt`);
    await expect(editorLines(page)).toContainText('class Redirects');
    const notice = page.locator('[data-sonner-toast]', {
      hasText: 'Kotlin: kotlin-language-server is outdated',
    });
    await expect(notice).toContainText('can report errors that are not there');
    await expect(notice).toContainText('(358 MB)');
    // Start it from the status line (the folder is not trusted yet).
    await statusBar(page).getByRole('button', { name: 'Kotlin: not started' }).click();
    await page.getByRole('menuitem', { name: 'Start Kotlin in this folder' }).click();
    const trust = page.getByRole('alertdialog').or(page.getByRole('dialog'));
    await trust.getByRole('button', { name: 'Trust and start' }).click();
    const status = statusBar(page).getByRole('button', { name: 'Kotlin: running' });
    await expect(status).toBeVisible({ timeout: 10_000 });
    await expect(status.locator('[data-lsp-outdated]')).toHaveText('Outdated');
    // Its menu offers the current server.
    await status.click();
    await expect(
      page.getByRole('menuitem', { name: 'Install the current Kotlin server (358 MB)' }),
    ).toBeVisible();
    await page.keyboard.press('Escape');
    // Settings say so too: install it from there.
    await page.keyboard.press('Control+,');
    await page.getByRole('button', { name: 'Editor' }).first().click();
    const row = page.locator('[data-lsp-server="kotlin"]');
    await expect(row).toHaveAttribute('data-lsp-status', 'fallback');
    await expect(row).toContainText('kotlin-language-server');
    await expect(row.locator('[data-lsp-fallback-hint]')).toBeVisible();
    await row.getByRole('button', { name: 'Install Kotlin' }).click();
    await expect(row).toHaveAttribute('data-lsp-status', 'managed', { timeout: 10_000 });
    await expect(row.locator('[data-lsp-fallback-hint]')).toHaveCount(0);
    // The running server is replaced by Termwire's install, in the same folder.
    await expect
      .poll(() =>
        page.evaluate(() =>
          (window as unknown as { __mockLspStarted: () => string[] }).__mockLspStarted(),
        ),
      )
      .toEqual([
        '/usr/local/bin/kotlin-language-server',
        '/home/you/.local/share/termwire/lsp/kotlin/271.3588.0/kotlin-lsp',
      ]);
    // Said once per run.
    await expect(notice).toHaveCount(1);
  });

  test('a server that needs a toolchain shows how to install it yourself', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open file', `${HOME}/Projects/kit/src/worker.go`);
    await expect(editorLines(page)).toContainText('package');
    // gopls comes with Go, which Termwire does not install.
    const hint = statusBar(page).getByRole('button', { name: /Needs Go/ });
    await expect(hint).toContainText('Language support is not enabled');
    await expect(hint).toContainText('Needs Go');
    await hint.click();
    const dialog = page.getByRole('dialog', { name: 'Use your own gopls' });
    await expect(dialog).toContainText('gopls comes with Go');
    const command = 'go install golang.org/x/tools/gopls@latest';
    await expect(dialog.locator('[data-lsp-install-command]')).toHaveText(command);
    // Copy.
    await dialog.getByRole('button', { name: 'Copy command' }).click();
    await expect
      .poll(() => invoke<string>(page, 'plugin:clipboard-manager|read_text', {}))
      .toBe(command);
    // Check again: still not there.
    await dialog.getByRole('button', { name: 'Check again' }).click();
    await expect(page.getByText('gopls is still not found')).toBeVisible();

    // Run in terminal: a terminal opens below the editor with the command typed, not run.
    await expect(terminals(page)).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Run in terminal' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(terminals(page)).toHaveCount(1);
    const [editor, term] = await Promise.all([
      editorPanes(page).boundingBox(),
      terminals(page).boundingBox(),
    ]);
    expect(term?.y ?? 0).toBeGreaterThan(editor?.y ?? 0);
    await expect.poll(() => terminalText(page), { timeout: 10_000 }).toContain(`$ ${command}`);
    const lines = (await terminalText(page)).trimEnd().split('\n');
    expect(lines[lines.length - 1]).toContain(command);
    // The terminal has the keyboard.
    await expect(page.locator('.xterm-helper-textarea:focus')).toHaveCount(1);

    // Language server settings: Settings → Editor, at the Language servers card.
    await hint.click();
    await dialog.getByRole('button', { name: 'Language server settings' }).click();
    await expect(page.locator('#settings-language-servers')).toBeInViewport();
    await expect(page.locator('#settings-language-servers')).toContainText('gopls');
  });

  test('opens files dropped from the system file manager', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open file', `${HOME}/Projects/site/app.ts`);
    await expect(editorLines(page)).toContainText('interface Check');
    const box = await editorPanes(page).boundingBox();
    if (!box) throw new Error('no editor pane');
    await page.evaluate(
      ([x, y]) =>
        (
          window as unknown as {
            __mockOsDrop: (p: string[], x: number, y: number) => Promise<void>;
          }
        ).__mockOsDrop(['/home/you/deploy.sh', '/home/you/Documents/notes.md'], x, y),
      [box.x + box.width / 2, box.y + box.height / 2],
    );
    await expect(docTab(page, 'deploy.sh')).toBeVisible();
    await expect(docTab(page, 'notes.md')).toHaveAttribute('aria-selected', 'true');
    // Both joined the editor they were dropped on.
    await expect(tabBar(page).getByRole('tab')).toHaveCount(2);
    await expect(editorPanes(page)).toHaveCount(1);
  });

  test('reopens the file closed last with Mod+Shift+T', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open file', `${HOME}/Projects/site/app.ts`);
    await quickOpen(page, 'style.css');
    await expect(docTab(page, 'style.css')).toBeVisible();
    await page.locator('[data-close-doc="style.css"]').click();
    await expect(docTab(page, 'style.css')).toHaveCount(0);
    await focusEditor(page);
    await page.keyboard.press('Control+Alt+Shift+t');
    await expect(docTab(page, 'style.css')).toHaveAttribute('aria-selected', 'true');
    // No terminal tab was reopened instead.
    await expect(tabBar(page).getByRole('tab')).toHaveCount(2);
  });

  test('opens a file in the view the last one of its type was left in', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open file', `${HOME}/Documents/notes.md`);
    await expect(docTab(page, 'notes.md')).toBeVisible();
    const preview = page.getByRole('radio', { name: 'Preview' });
    await expect(preview).not.toBeChecked();
    await preview.click();
    await page.getByRole('button', { name: 'Close pane notes.md' }).click();
    await expect(docTab(page, 'notes.md')).toHaveCount(0);

    // The same file, and another of its type, open in the preview.
    await paletteOpen(page, 'Open file', `${HOME}/Documents/notes.md`);
    await expect(page.getByRole('radio', { name: 'Preview' })).toBeChecked();
    await paletteOpen(page, 'Open file', `${HOME}/Projects/site/TODO.md`);
    await expect(docTab(page, 'TODO.md')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('radio', { name: 'Preview' })).toBeChecked();
    await expect(page.locator('article.md-preview:visible')).toBeVisible();
  });

  test('exports markdown as an HTML page', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open file', `${HOME}/Documents/notes.md`);
    await expect(page.getByText('Rotate the deploy key').first()).toBeAttached();
    await page.getByRole('button', { name: 'Export as HTML' }).click();
    const prompt = page.getByRole('dialog');
    await expect(prompt.getByRole('textbox')).toHaveValue(`${HOME}/Documents/notes.html`);
    await prompt.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Exported notes.html')).toBeVisible();
    const html = await readText(page, `${HOME}/Documents/notes.html`);
    expect(html).toContain('<title>Notes</title>');
    expect(html).toContain('Rotate the deploy key');
  });

  test('edits a CSV table and saves it', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open file', `${HOME}/Projects/site/data.csv`);
    const grid = page.getByRole('grid', { name: 'data.csv' });
    await expect(grid).toContainText('host');
    const cell = grid.getByRole('gridcell').first();
    const before = await cell.innerText();
    await cell.dblclick();
    const input = page.getByRole('textbox', { name: 'Edit cell' });
    await input.fill('edge, one');
    await input.press('Enter');
    await expect(grid.getByRole('gridcell', { name: 'edge, one' })).toBeVisible();
    await page.getByRole('button', { name: 'Add row' }).click();
    await expect(docTab(page, 'data.csv')).toHaveAttribute('data-dirty', 'true');
    await page.keyboard.press('Control+s');
    await expect(docTab(page, 'data.csv')).not.toHaveAttribute('data-dirty');
    const text = await readText(page, `${HOME}/Projects/site/data.csv`);
    // Only the edited field changed (quoted, as it holds a comma); a row was added.
    expect(text).toContain('"edge, one"');
    expect(text).not.toContain(`${before},`);
    expect(text.trimEnd().split('\n').at(-1)).toMatch(/^,+$/);
  });

  test('follows .editorconfig', async ({ page }) => {
    await unlock(page);
    await invoke(page, 'fs_write_text', {
      request: {
        source: { type: 'local' },
        path: `${HOME}/Projects/.editorconfig`,
        text: 'root = true\n\n[*.css]\nindent_style = tab\ntab_width = 8\n',
        encoding: 'utf8',
        mode: { type: 'overwrite' },
        staged: null,
      },
    });
    await paletteOpen(page, 'Open file', `${HOME}/Projects/site/style.css`);
    await expect(editorLines(page)).toContainText(':root');
    await expect(statusBar(page)).toContainText('Tab size: 8');
    // Other files keep the detected indentation.
    await quickOpen(page, 'app.ts');
    await expect(statusBar(page)).toContainText('Spaces: 2');
  });

  test('follows a growing log file', async ({ page }) => {
    await unlock(page);
    const path = `${HOME}/app.log`;
    const write = (text: string) =>
      page.evaluate(
        ([p, t]) =>
          (
            window as unknown as {
              __mockTouch: (s: unknown, path: string, text: string) => void;
            }
          ).__mockTouch({ type: 'local' }, p, t),
        [path, text] as const,
      );
    await invoke(page, 'fs_write_text', {
      request: {
        source: { type: 'local' },
        path,
        text: 'boot ok\nWARN disk 91% full\n',
        encoding: 'utf8',
        mode: { type: 'new' },
        staged: null,
      },
    });
    await paletteOpen(page, 'Open file', path);
    await expect(editorLines(page)).toContainText('boot ok');
    await editorMenu(page);
    await page.getByRole('menuitem', { name: 'Follow as log' }).click();
    const log = page.getByRole('log', { name: 'app.log' });
    await expect(log).toContainText('WARN disk 91% full');
    await write('boot ok\nWARN disk 91% full\nERROR db timeout after 5000ms\n');
    await expect(log).toContainText('ERROR db timeout');
    await page.getByRole('textbox', { name: 'Filter lines' }).fill('timeout');
    await expect(page.getByText('1 matching line')).toBeVisible();
  });

  test('tw log opens a file in the log view', async ({ page }) => {
    await unlock(page);
    await page.keyboard.press('Control+Shift+t');
    await expect(page.getByRole('tab', { name: /Local|Bash/ }).first()).toBeVisible();
    await page.keyboard.type('tw log deploy.sh\n');
    await expect(page.getByRole('log', { name: 'deploy.sh' })).toContainText('#!/usr/bin/env bash');
  });

  test('compares with the saved file and moves between changes', async ({ page }) => {
    await unlock(page);
    // Unsaved changes to compare: auto save would save them when the menu opens.
    await setAutoSave(page, 'off');
    await paletteOpen(page, 'Open file', `${HOME}/Projects/site/style.css`);
    await expect(editorLines(page)).toContainText(':root');
    await editorLines(page).click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n.new { color: red; }\n');
    await editorMenu(page);
    await page.getByRole('menuitem', { name: 'Compare with saved file' }).click();
    await expect(page.getByText('1 change', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Show inline' }).click();
    await expect(page.getByRole('button', { name: 'Show side by side' })).toBeVisible();
    await page.getByRole('button', { name: 'Next change' }).click();

    // Against the clipboard: the copied text on the left.
    await invoke(page, 'plugin:clipboard-manager|write_text', { text: ':root {\n}\n' });
    await docTab(page, 'style.css').first().click();
    await editorMenu(page);
    await page.getByRole('menuitem', { name: 'Compare with clipboard' }).click();
    await expect(docTab(page, 'style.css ↔ clipboard')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText('Clipboard', { exact: true })).toBeVisible();
  });

  test('lists recent files in the command palette', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open file', `${HOME}/deploy.sh`);
    await expect(docTab(page, 'deploy.sh')).toBeVisible();
    // An editor pane with one file closes with it.
    await page.getByRole('button', { name: 'Close pane deploy.sh' }).click();
    await expect(editorPanes(page)).toHaveCount(0);
    await page.keyboard.press('Control+Shift+p');
    await page.locator('[cmdk-input]').fill('deploy');
    await page
      .getByRole('option', { name: /deploy\.sh/ })
      .first()
      .click();
    await expect(docTab(page, 'deploy.sh')).toHaveAttribute('aria-selected', 'true');
  });

  test('shows the outline of the file in the project explorer', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open file', `${HOME}/Projects/site/app.ts`);
    await expect(editorLines(page)).toContainText('interface Check');
    await page.getByRole('button', { name: 'Project explorer' }).click();
    const explorer = page.getByRole('complementary', { name: 'Project explorer' });
    await explorer.getByRole('tab', { name: 'Outline' }).click();
    const tree = page.getByRole('tree', { name: 'Outline' });
    await expect(tree).toContainText('loadChecks', { timeout: 15_000 });
    await expect(tree).toContainText('summary');
    await page.getByRole('textbox', { name: 'Filter symbols' }).fill('sum');
    await expect(tree).not.toContainText('loadChecks');
    await tree.getByRole('button', { name: 'summary' }).click();
    await expect(statusBar(page)).toContainText('Ln 13');
  });

  test('inserts a snippet with its variables as tab stops', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open file', `${HOME}/deploy.sh`);
    await expect(editorLines(page)).toContainText('#!/usr/bin/env bash');
    await editorLines(page).click();
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Command palette' }).click();
    await page.locator('[cmdk-input]').fill('systemctl restart');
    await page
      .getByRole('option', { name: /Restart/ })
      .first()
      .click();
    await expect(editorLines(page)).toContainText('sudo systemctl restart nginx');
    // The variable's default is selected: typing replaces it.
    await page.keyboard.type('apache2');
    await expect(editorLines(page)).toContainText('sudo systemctl restart apache2');
  });

  test('runs the file and the selection in a terminal below the editor', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open file', `${HOME}/deploy.sh`);
    await expect(editorLines(page)).toContainText('#!/usr/bin/env bash');
    await editorLines(page).click();
    await page.keyboard.press('F5');
    await expect(terminals(page)).toHaveCount(1);
    await expect
      .poll(() => terminalText(page), { timeout: 10_000 })
      .toContain(`bash ${HOME}/deploy.sh`);
    // The cursor's line, sent as typed, to the same terminal.
    await editorLines(page).click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\nwhoami');
    await page.keyboard.press('Shift+F5');
    await expect.poll(() => terminalText(page)).toMatch(/\$ whoami\s+you/);
    await expect(terminals(page)).toHaveCount(1);
  });

  test('runs a task of the folder in a terminal beside the editor', async ({ page }) => {
    await unlock(page);
    await terminal(page, 'Projects/site');
    await inTerminal(page, 'tw open app.ts');
    await expect(editorLines(page)).toContainText('interface Check');
    await editorLines(page).click();
    await page.keyboard.press('Control+Shift+F5');
    const dialog = page.getByRole('dialog', { name: 'Run task' });
    await expect(dialog.getByRole('option', { name: /build.*tsc.*package\.json/ })).toBeVisible();
    await page.keyboard.press('Enter');
    // The split's terminal runs it: no other terminal opens.
    await expect
      .poll(() => terminalText(page), { timeout: 10_000 })
      .toContain(`cd ${HOME}/Projects/site && npm run build`);
    await expect(terminals(page)).toHaveCount(1);
    // The last task is offered first.
    await editorLines(page).click();
    await page.keyboard.press('Control+Shift+p');
    await page.locator('[cmdk-input]').fill('Run task');
    await page.keyboard.press('Enter');
    await expect(dialog.getByRole('option').first()).toContainText('Last run');
  });

  test('edits with Vim key bindings', async ({ page }) => {
    await unlock(page);
    await page.keyboard.press('Control+,');
    await page.getByRole('button', { name: 'Editor' }).first().click();
    await page.getByRole('combobox', { name: 'Key bindings' }).selectOption('vim');
    await page.keyboard.press('Escape');
    await paletteOpen(page, 'Open file', `${HOME}/Projects/site/app.ts`);
    await expect(editorLines(page)).toContainText('interface Check');
    const status = page.getByRole('status', { name: 'Vim status' });
    await expect(status).toContainText('NORMAL');
    await editorLines(page).click();
    // gg, delete the first line, then insert a comment above the new first line.
    await page.keyboard.type('ggddO');
    await expect(status).toContainText('INSERT');
    await page.keyboard.type('// vim was here');
    await page.keyboard.press('Escape');
    await expect(status).toContainText('NORMAL');
    await page.keyboard.type(':w');
    await page.keyboard.press('Enter');
    await expect
      .poll(() => readText(page, `${HOME}/Projects/site/app.ts`))
      .toMatch(/^\/\/ vim was here\n/);
    // App shortcuts work in Vim too (Ctrl+K), and Vim keeps its control keys (Ctrl+R redoes).
    await page.keyboard.press('Control+Shift+p');
    await expect(page.locator('[cmdk-input]')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect
      .poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('.monaco-editor'))))
      .toBe(true);
    await page.keyboard.type('ggdd');
    await expect(editorLines(page)).not.toContainText('vim was here');
    await page.keyboard.type('u');
    await expect(editorLines(page)).toContainText('vim was here');
    await page.keyboard.press('Control+r');
    await expect(editorLines(page)).not.toContainText('vim was here');
    await page.keyboard.type('u');
    await expect(editorLines(page)).toContainText('vim was here');
    // Ctrl+O jumps back in Vim (elsewhere it opens a file).
    await page.keyboard.type('gg');
    await page.keyboard.type('G');
    await expect(statusBar(page)).not.toContainText('Ln 1,');
    await page.keyboard.press('Control+o');
    await expect(statusBar(page)).toContainText('Ln 1,');
    await expect(page.getByLabel('File path')).toHaveCount(0);
    await page.keyboard.type(':q');
    await page.keyboard.press('Enter');
    await expect(docTab(page, 'app.ts')).toHaveCount(0);
  });

  test('edits with IntelliJ key bindings on Windows and Linux', async ({ page }) => {
    await unlock(page);
    await page.keyboard.press('Control+,');
    await page.getByRole('button', { name: 'Editor' }).first().click();
    await page.getByRole('combobox', { name: 'Key bindings' }).selectOption('intellij');
    // Settings → Shortcuts says which app keys the code editor takes (Ctrl+B, not Ctrl+S).
    await page.getByRole('button', { name: 'Shortcuts', exact: true }).click();
    await expect(page.getByText(/With the IntelliJ key bindings/)).toBeVisible();
    const editorKey = (keys: string) =>
      page.locator('[data-editor-key]', {
        has: page.getByRole('button', { name: `Remove ${keys}`, exact: true }),
      });
    await expect(editorKey('Mod+B')).toHaveCount(1);
    await expect(editorKey('Mod+W')).toHaveCount(1);
    await expect(editorKey('Mod+S')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await paletteOpen(page, 'Open file', `${HOME}/Projects/site/app.ts`);
    await expect(editorLines(page)).toContainText('interface Check');
    await editorLines(page).click();
    const file = () => readText(page, `${HOME}/Projects/site/app.ts`);

    // Alt+J selects the word, then adds its next occurrence; typing replaces both.
    await page.keyboard.press('Control+Home');
    await page.keyboard.press('Control+ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Alt+j');
    await page.keyboard.press('Alt+j');
    await page.keyboard.type('Probe');
    await expect(editorLines(page)).toContainText('interface Probe {');
    await expect(editorLines(page)).toContainText('Promise<Probe[]>');
    await expect(editorLines(page)).toContainText('as Check[]');

    // Ctrl+D duplicates the line; Ctrl+W extends the selection to the word instead of closing
    // the file, and Ctrl+Shift+U toggles its case.
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+d');
    await page.keyboard.press('Control+s');
    await expect.poll(file).toMatch(/^interface Probe \{\ninterface Probe \{\n {2}name/);
    await page.keyboard.press('Control+w');
    await page.keyboard.press('Control+Shift+u');
    await expect(editorLines(page)).toContainText('interface PROBE {');
    await expect(docTab(page, 'app.ts')).toHaveCount(1);
    // Ctrl+Y deletes the line (not redo).
    await page.keyboard.press('Control+y');
    await page.keyboard.press('Control+s');
    await expect.poll(file).toMatch(/^interface Probe \{\n {2}name/);
    // Outside the code editor the app keeps its keys: Ctrl+W closes the tab.
    await page.keyboard.press('Control+Shift+F6');
    await expect
      .poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('.monaco-editor'))))
      .toBe(false);
    await page.keyboard.press('Control+w');
    await expect(docTab(page, 'app.ts')).toHaveCount(0);
  });

  test.describe('on macOS', () => {
    // Monaco tells macOS from the user agent, the app from the mock core's platform.
    test.use({
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
    });

    test("edits with IntelliJ's macOS key bindings", async ({ page }) => {
      await page.goto('/?platform=macos');
      await page.getByLabel('Master password').fill('password');
      await page.getByRole('button', { name: 'Unlock', exact: true }).click();
      await expect(page.getByRole('button', { name: /api-prod-eu-1/ }).first()).toBeVisible();
      await page.keyboard.press('Meta+,');
      await page.getByRole('button', { name: 'Editor' }).first().click();
      await page.getByRole('combobox', { name: 'Key bindings' }).selectOption('intellij');
      await page.keyboard.press('Escape');
      await page.keyboard.press('Meta+Shift+p');
      await page.locator('[cmdk-input]').fill('Open file');
      await page.keyboard.press('Enter');
      await page.getByLabel('File path').fill(`${HOME}/Projects/site/app.ts`);
      await page.keyboard.press('Enter');
      await expect(editorLines(page)).toContainText('interface Check');
      await editorLines(page).click();
      const file = () => readText(page, `${HOME}/Projects/site/app.ts`);

      // ⌃G selects the word, then adds its next occurrence.
      await page.keyboard.press('Meta+ArrowUp');
      await page.keyboard.press('Alt+ArrowRight');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Control+g');
      await page.keyboard.press('Control+g');
      await page.keyboard.type('Probe');
      await expect(editorLines(page)).toContainText('Promise<Probe[]>');
      await page.keyboard.press('Escape');

      // ⌘D duplicates the line (not split right), ⌘⌫ deletes it.
      await page.keyboard.press('Meta+d');
      await expect(editorPanes(page)).toHaveCount(1);
      await page.keyboard.press('Meta+s');
      await expect.poll(file).toMatch(/^interface Probe \{\ninterface Probe \{\n {2}name/);
      await page.keyboard.press('Meta+Backspace');
      await page.keyboard.press('Meta+s');
      await expect.poll(file).toMatch(/^interface Probe \{\n {2}name/);

      // ⌥⌥↓ (Option pressed twice and held) clones the caret below; ⌥↓ alone does not.
      await page.keyboard.press('Meta+ArrowUp');
      await page.keyboard.press('Alt');
      await page.keyboard.down('Alt');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.up('Alt');
      await page.keyboard.type('// ');
      await page.keyboard.press('Escape');
      await page.keyboard.press('Meta+s');
      await expect.poll(file).toMatch(/^\/\/ interface Probe \{\n\/\/ {3}name/);
    });
  });

  test('saves a protected file with sudo', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open file', '/etc/hosts');
    await expect(editorLines(page)).toContainText('127.0.0.1 localhost');
    await editorLines(page).click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('10.0.0.5 db-primary\n');
    await page.keyboard.press('Control+s');
    await expect(page.getByText(/permission denied: \/etc\/hosts/)).toBeVisible();
    await page.getByRole('button', { name: 'Save with sudo' }).click();
    // A terminal below the editor asks for the password.
    await expect(terminals(page)).toHaveCount(1);
    const text = () => terminalText(page);
    await expect.poll(text, { timeout: 10_000 }).toContain('[sudo] password for');
    await page.keyboard.type('hunter22\n');
    await expect
      .poll(() => readText(page, '/etc/hosts'), { timeout: 10_000 })
      .toContain('10.0.0.5 db-primary');
    await expect(docTab(page, 'hosts')).not.toHaveAttribute('data-dirty');
  });

  test('expands Emmet abbreviations in HTML', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open file', `${HOME}/Projects/site/index.html`);
    await expect(editorLines(page)).toContainText('<!doctype html>');
    await editorLines(page).click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\nul.hosts>li*2');
    await expect(page.locator('.suggest-widget .monaco-list-row').first()).toContainText(
      'ul.hosts>li*2',
    );
    await page.keyboard.press('Enter');
    await expect(editorLines(page)).toContainText('<ul class="hosts">');
    await expect(editorLines(page)).toContainText('<li></li>');
  });

  test('resizes the minimap by dragging its edge', async ({ page }) => {
    await unlock(page);
    // Off by default: turn it on.
    await page.keyboard.press('Control+,');
    await page.getByRole('button', { name: 'Editor' }).first().click();
    await page.getByRole('switch', { name: 'Minimap' }).click();
    await page.keyboard.press('Escape');
    await paletteOpen(page, 'Open file', `${HOME}/Projects/site/app.ts`);
    await expect(editorLines(page)).toContainText('interface Check');
    const minimap = page.locator('.monaco-editor:visible .minimap').first();
    const before = await minimap.boundingBox();
    if (!before) throw new Error('no minimap');
    // The handle sits on the minimap's left edge.
    await page.mouse.move(before.x, before.y + 40);
    await page.mouse.down();
    await page.mouse.move(before.x - 60, before.y + 40, { steps: 5 });
    await page.mouse.up();
    await expect
      .poll(async () => (await minimap.boundingBox())?.width ?? 0)
      .toBeGreaterThan(before.width + 30);
    // Saved as the setting.
    await page.keyboard.press('Control+,');
    await page.getByRole('button', { name: 'Editor' }).first().click();
    await expect(page.getByRole('textbox', { name: 'Minimap width' })).not.toHaveValue('120');
  });

  test('the project explorer scrolls sideways to long names', async ({ page }) => {
    await unlock(page);
    const name = `a-file-with-a-name-much-longer-than-the-project-explorer-is-wide-${'x'.repeat(40)}.txt`;
    await invoke(page, 'fs_write_text', {
      request: {
        source: { type: 'local' },
        path: `${HOME}/Projects/site/${name}`,
        text: 'long\n',
        encoding: 'utf8',
        mode: { type: 'new' },
        staged: null,
      },
    });
    await terminal(page, 'Projects/site');
    await page.keyboard.press('Control+b');
    const tree = page
      .getByRole('complementary', { name: 'Project explorer' })
      .getByRole('tree', { name: 'Files' });
    const row = tree.getByRole('treeitem', { name });
    await expect(row).toBeVisible();
    // The whole name shows (not cut off), and the tree is wider than the panel.
    const label = row.getByText(name, { exact: true });
    await expect.poll(() => label.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect
      .poll(() => tree.evaluate((el) => el.scrollWidth > el.clientWidth + 100))
      .toBe(true);
    // Every row spans the tree's width, so a short name's highlight reaches across too.
    const short = tree.getByRole('treeitem', { name: 'app.ts' });
    const [a, b] = await Promise.all([row.boundingBox(), short.boundingBox()]);
    expect(a?.width).toBe(b?.width);
    await tree.evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
    });
    await expect.poll(() => tree.evaluate((el) => el.scrollLeft)).toBeGreaterThan(100);
  });

  test('the project explorer shows files and folders created outside it at once', async ({
    page,
  }) => {
    await unlock(page);
    await terminal(page, 'Projects/site');
    await page.keyboard.press('Control+b');
    const tree = page
      .getByRole('complementary', { name: 'Project explorer' })
      .getByRole('tree', { name: 'Files' });
    // A row's name starts with the file's (its git status follows).
    const item = (name: string) =>
      tree.getByRole('treeitem', { name: new RegExp(`^${name.replace('.', '\\.')}(\\s|$)`) });
    await expect(item('app.ts')).toBeVisible();
    await expect(item('deploy.sh')).toHaveCount(0);
    // Created by a program in the terminal: no refresh, no focus change.
    await clickTerminal(page);
    await page.keyboard.type('touch deploy.sh\n');
    await expect(item('deploy.sh')).toBeVisible();
    // Folders, with the folders above them.
    await page.keyboard.type('mkdir -p tools/scripts\n');
    await expect(item('tools')).toBeVisible();
    // Inside an open folder.
    await item('tools').click();
    await expect(item('scripts')).toBeVisible();
    await inTerminal(page, 'mkdir tools/bin');
    await expect(item('bin')).toBeVisible();
    // A closed folder is not watched: opened again, it shows what changed meanwhile.
    await item('tools').click();
    await expect(item('bin')).toHaveCount(0);
    await inTerminal(page, 'touch tools/release.sh');
    await item('tools').click();
    await expect(item('release.sh')).toBeVisible();
    await expect(item('bin')).toBeVisible();
  });

  test('the sidebar keys work with the keyboard in the project explorer', async ({ page }) => {
    await unlock(page);
    await terminal(page, 'Projects/site');
    await twOpen(page, 'app.ts');
    const explorer = page.getByRole('complementary', { name: 'Project explorer' });
    await page.keyboard.press('Control+b');
    await expect(explorer).toBeVisible();
    // The keyboard in the panel's tree: its keys still switch views and close it.
    const inPanel = () =>
      page.evaluate(() => Boolean(document.activeElement?.closest('[data-explorer]')));
    await explorer.getByRole('tree', { name: 'Files' }).getByRole('treeitem').first().focus();
    await expect.poll(inPanel).toBe(true);
    await page.keyboard.press('Control+Shift+g');
    await expect(explorer.getByRole('tab', { name: 'Source control' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await page.keyboard.press('Control+Shift+e');
    await expect(explorer.getByRole('tab', { name: 'Files' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await explorer.getByRole('tree', { name: 'Files' }).getByRole('treeitem').first().focus();
    await expect.poll(inPanel).toBe(true);
    await page.keyboard.press('Control+b');
    await expect(explorer).toBeHidden();
    // The keyboard goes back to the split (the terminal the panel follows).
    await expect
      .poll(() =>
        page.evaluate(() => Boolean(document.activeElement?.closest('.xterm, .monaco-editor'))),
      )
      .toBe(true);
  });

  test('a maximized editor pane does not show over Home or Settings', async ({ page }) => {
    await unlock(page);
    await terminal(page, 'Projects/site');
    await twOpen(page, 'app.ts');
    const editor = page.locator('.monaco-editor').first();
    // The file has the keyboard: maximize its pane.
    await page.keyboard.press('Control+Shift+Enter');
    await expect(page.locator('[data-terminal-slot]').filter({ visible: true })).toHaveCount(0);
    await expect(editor).toBeVisible();
    // Settings (the Home tab) shows alone; the split's maximized pane stays hidden.
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
    await expect(editor).toBeHidden();
    // Back on the split, the pane is still maximized and shows.
    await tabBar(page).getByRole('tab').nth(1).click();
    await expect(editor).toBeVisible();
  });

  test('drags a file tab onto the tab bar: an editor tab of its own', async ({ page }) => {
    await unlock(page);
    await terminal(page, 'Projects/site');
    await twOpen(page, 'app.ts');
    await twOpen(page, 'style.css');
    // Two files: the header shows their tabs.
    await expect(docTab(page, 'app.ts')).toHaveAttribute('aria-selected', 'false');
    await expect(docTab(page, 'style.css')).toHaveAttribute('aria-selected', 'true');
    await expect(tabBar(page).getByRole('tab')).toHaveCount(2);

    const bar = await tabBar(page).boundingBox();
    if (!bar) throw new Error('no tab bar');
    await drag(
      page,
      docTab(page, 'style.css'),
      bar.x + bar.width - 20,
      bar.y + bar.height / 2,
      'Move to new tab',
    );
    // A full editor tab with the file, last in the tab bar and shown.
    await expect(tabBar(page).getByRole('tab')).toHaveCount(3);
    await expect(tabBar(page).getByRole('tab', { selected: true })).toContainText('style.css');
    await expect(terminals(page)).toHaveCount(0);
    await expect(docTab(page, 'style.css')).toHaveAttribute('aria-selected', 'true');
    // The split keeps the other file.
    await tabBar(page).getByRole('tab').nth(1).click();
    await expect(docTab(page, 'app.ts')).toHaveAttribute('aria-selected', 'true');
    await expect(docTab(page, 'style.css')).toHaveCount(0);
  });

  test('drags a file tab onto a pane edge, then into another editor pane', async ({ page }) => {
    await unlock(page);
    await terminal(page, 'Projects/site');
    await twOpen(page, 'app.ts');
    await twOpen(page, 'style.css');
    await twOpen(page, 'index.html');
    await expect(docTab(page, 'index.html')).toHaveAttribute('aria-selected', 'true');
    const term = await terminals(page).boundingBox();
    if (!term) throw new Error('no terminal');
    // Onto the bottom edge of the terminal: a new editor pane there, with the file.
    await drag(
      page,
      docTab(page, 'app.ts'),
      term.x + term.width / 2,
      term.y + term.height - 12,
      'Bottom',
    );
    await expect(editorPanes(page)).toHaveCount(2);
    await expect(tabBar(page).getByRole('tab')).toHaveCount(2);
    await expect(docTab(page, 'app.ts')).toHaveCount(1);
    const lower = editorPanes(page).filter({ has: docTab(page, 'app.ts') });
    const [box, upper] = await Promise.all([
      lower.boundingBox(),
      editorPanes(page)
        .filter({ has: docTab(page, 'index.html') })
        .boundingBox(),
    ]);
    expect(box?.y ?? 0).toBeGreaterThan(upper?.y ?? 0);

    // Onto the header of the other editor pane: it moves there.
    const header = await lower.locator('[data-pane-header]').boundingBox();
    if (!header) throw new Error('no header');
    await drag(
      page,
      docTab(page, 'style.css'),
      header.x + header.width / 2 + 40,
      header.y + header.height / 2,
      'Move here',
    );
    await expect(lower.locator('[data-doc-tab]')).toHaveCount(2);
    await expect(lower.locator('[data-doc-tab]', { hasText: 'style.css' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(docTab(page, 'style.css')).toHaveCount(1);
    await expect(editorPanes(page)).toHaveCount(2);
  });

  test('the editor pane menu maximizes, copies the path and reveals the file', async ({ page }) => {
    await unlock(page);
    await terminal(page, 'Projects/site');
    await inTerminal(page, 'tw open app.ts');
    await expect(docTab(page, 'app.ts')).toHaveAttribute('aria-selected', 'true');
    await editorMenu(page);
    await page.getByRole('menuitem', { name: 'Maximize pane' }).click();
    await expect(terminals(page)).toHaveCount(0);
    await editorMenu(page);
    await page.getByRole('menuitem', { name: 'Restore panes' }).click();
    await expect(terminals(page)).toHaveCount(1);

    await editorMenu(page);
    await page.getByRole('menuitem', { name: 'Copy path', exact: true }).click();
    await expect
      .poll(() => invoke<string>(page, 'plugin:clipboard-manager|read_text', {}))
      .toBe(`${HOME}/Projects/site/app.ts`);

    await editorMenu(page);
    await page.getByRole('menuitem', { name: 'Reveal in project explorer' }).click();
    const tree = page
      .getByRole('complementary', { name: 'Project explorer' })
      .getByRole('tree', { name: 'Files' });
    await expect(tree.getByRole('treeitem', { name: /app\.ts/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  test('closing an editor pane asks about unsaved files, then the split collapses', async ({
    page,
  }) => {
    await unlock(page);
    // Auto save would save the file as the pane closes.
    await setAutoSave(page, 'off');
    await terminal(page, 'Projects/site');
    await inTerminal(page, 'tw open style.css');
    await expect(editorLines(page)).toContainText(':root');
    await editorLines(page).click();
    await page.keyboard.type('draft ');
    await expect(docTab(page, 'style.css')).toHaveAttribute('data-dirty', 'true');
    await page.getByRole('button', { name: 'Close pane style.css' }).click();
    const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'));
    await expect(dialog).toContainText('Save changes to style.css?');
    await dialog.getByRole('button', { name: "Don't save" }).click();
    await expect(editorPanes(page)).toHaveCount(0);
    // The terminal is a tab on its own again.
    await expect(terminals(page)).toHaveCount(1);
    await expect(page.locator('[data-pane-header]:visible')).toHaveCount(0);
    expect(await readText(page, `${HOME}/Projects/site/style.css`)).not.toContain('draft');
  });

  test('lists language servers and adds one', async ({ page }) => {
    await unlock(page);
    await page.keyboard.press('Control+,');
    await page.getByRole('button', { name: 'Editor' }).first().click();
    await expect(page.getByRole('heading', { name: 'Language servers' })).toBeVisible();
    await expect(page.getByText('rust-analyzer').first()).toBeVisible();
    await page.getByRole('button', { name: 'Add server' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Name', { exact: true }).fill('Zig');
    await dialog.getByLabel('Languages').fill('zig');
    await dialog.getByLabel('Command').fill('zls --stdio');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Zig', { exact: true })).toBeVisible();
    await expect(page.getByText('zls --stdio')).toBeVisible();
  });

  test("a language server's progress never widens the pane", async ({ page }) => {
    // A narrow window: half of it is less than the status line's items need side by side.
    await page.setViewportSize({ width: 900, height: 700 });
    await unlock(page);
    await invoke(page, 'fs_write_text', {
      request: {
        source: { type: 'local' },
        path: `${HOME}/Projects/site/build.rs`,
        text: 'fn main() {\n    println!("cargo:rerun-if-changed=build.rs");\n}\n',
        encoding: 'utf8',
        mode: { type: 'overwrite' },
        staged: null,
      },
    });
    await page.keyboard.press('Control+,');
    await page.getByRole('button', { name: 'Editor' }).first().click();
    await page.getByRole('button', { name: 'Install rust-analyzer' }).click();
    await expect(page.locator('[data-lsp-server="rust-analyzer"]')).toContainText(
      'Installed by Termwire',
      { timeout: 10_000 },
    );
    await page.keyboard.press('Control+,');
    await terminal(page, 'Projects/site');
    await twOpen(page, 'build.rs');
    const status = page.locator('footer[aria-label="Status bar"]:visible');
    await status.getByRole('button', { name: /^rust-analyzer: / }).click();
    await page.getByRole('menuitem', { name: /^Start rust-analyzer/ }).click();
    await page
      .getByRole('alertdialog')
      .or(page.getByRole('dialog'))
      .getByRole('button', { name: 'Trust and start' })
      .click();
    await expect(
      status.getByRole('button', { name: /^rust-analyzer: (running|starting)/i }),
    ).toBeVisible({
      timeout: 10_000,
    });
    // As rust-analyzer reports while it builds a large project.
    await page.evaluate(() =>
      (
        window as unknown as { __mockLspProgress: (t: string, m: string) => void }
      ).__mockLspProgress(
        'Building compile-time-deps',
        'building proc-macros: some-crate-with-a-long-name, another-crate, and-one-more (42/317)',
      ),
    );
    await expect(status).toContainText('Building compile-time-deps');
    // The text is cut short: nothing in the window scrolls sideways, the status line stays
    // inside its pane and the window.
    const overflow = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('body *')]
        .filter((el) => {
          const style = getComputedStyle(el);
          return (
            /(auto|scroll)/.test(style.overflowX) &&
            el.scrollWidth > el.clientWidth + 1 &&
            !el.closest('.monaco-editor, .xterm, footer')
          );
        })
        .map((el) => el.className.slice(0, 80)),
    );
    expect(overflow).toEqual([]);
    const footer = await status.evaluate((el) => {
      const pane = el.closest('[data-editor-pane]')?.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      return {
        right: r.right,
        paneRight: pane?.right ?? 0,
        scroll: el.scrollWidth - el.clientWidth,
      };
    });
    expect(footer.right).toBeLessThanOrEqual(footer.paneRight + 1);
    expect(footer.right).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
    expect(footer.scroll).toBeLessThanOrEqual(1);
  });

  test('finds the usages of a symbol and renames it in every file, with a preview and undo', async ({
    page,
  }) => {
    const { dir, lib } = await greeterProject(page);
    // The cursor on `greet` in `let msg = greet("you");`.
    const toGreet = async () => {
      await editorLines(page).click();
      await page.keyboard.press('Control+Home');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Home');
      for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowRight');
    };
    await toGreet();
    await page.keyboard.press('Alt+F7');
    const usages = page.getByRole('tree', { name: 'Usages' });
    await expect(page.getByText('Usages of greet')).toBeVisible();
    await expect(page.getByText('2 usages in 1 file')).toBeVisible();
    const declaration = usages.getByRole('group', { name: 'Declaration' });
    await expect(declaration).toContainText('pub fn greet(name: &str) -> String {');
    const found = usages.getByRole('group', { name: 'Usages' });
    await expect(found.getByRole('treeitem', { name: 'main.rs' })).toBeVisible();
    await expect(found).toContainText('let msg = greet("you");');
    await expect(found).toContainText('greet("again");');

    // Rename, previewed: one change is left out.
    await toGreet();
    await page.keyboard.press('F2');
    const ask = page.getByRole('dialog', { name: 'Rename greet' });
    await ask.getByLabel('New name').fill('welcome');
    await ask.getByRole('button', { name: 'Preview' }).click();
    const preview = page.getByRole('tree', { name: 'Rename preview' });
    await expect(page.getByText('3 changes in 2 files')).toBeVisible();
    await preview.getByRole('checkbox', { name: 'Include the change on line 4' }).uncheck();
    await expect(preview.getByRole('treeitem', { name: 'main.rs' })).toContainText('1/2');
    await page.getByRole('button', { name: 'Do Refactor' }).click();
    await expect(page.getByText('Renamed greet to welcome')).toBeVisible();
    // A file that is not open is saved; the open one is changed in the editor (one undo step).
    await expect
      .poll(() => readText(page, `${dir}/src/lib.rs`))
      .toBe(lib.replace('greet', 'welcome'));
    await expect(editorLines(page)).toContainText('let msg = welcome("you");');
    await expect(editorLines(page)).toContainText('greet("again");');
    expect(await readText(page, `${dir}/src/main.rs`)).toContain('let msg = greet("you");');

    // Undo puts every file back.
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(page.getByText('Rename undone')).toBeVisible();
    await expect.poll(() => readText(page, `${dir}/src/lib.rs`)).toBe(lib);
    await expect(editorLines(page)).toContainText('let msg = greet("you");');

    // The declaration opens from the Usages view.
    await toGreet();
    await page.keyboard.press('Alt+F7');
    await page
      .getByRole('tree', { name: 'Usages' })
      .getByRole('group', { name: 'Declaration' })
      .getByRole('button')
      .first()
      .click();
    await expect(docTab(page, 'lib.rs')).toHaveAttribute('aria-selected', 'true');
  });

  test('goes to a declaration with Ctrl+click, and from a declaration to its usages', async ({
    page,
  }) => {
    await greeterProject(page);
    /** The middle of the `nth` "greet" the editor shows (Monaco joins tokens of one colour). */
    const greet = async (nth = 0) => {
      const box = await editorLines(page).evaluate((root, n) => {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        let seen = 0;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const text = node.textContent ?? '';
          for (let i = text.indexOf('greet'); i !== -1; i = text.indexOf('greet', i + 1)) {
            if (seen++ !== n) continue;
            const range = document.createRange();
            range.setStart(node, i);
            range.setEnd(node, i + 5);
            const r = range.getBoundingClientRect();
            return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
          }
        }
        return null;
      }, nth);
      if (!box) throw new Error('no greet in the editor');
      return box;
    };
    const click = async (opts: { modifiers?: 'Control'[]; button?: 'middle' } = {}) => {
      const { x, y } = await greet();
      await page.mouse.move(x, y);
      for (const k of opts.modifiers ?? []) await page.keyboard.down(k);
      await page.mouse.click(x, y, opts.button ? { button: opts.button } : {});
      for (const k of opts.modifiers ?? []) await page.keyboard.up(k);
    };

    // Holding Ctrl over a call underlines it; Ctrl+click opens its declaration in another file.
    const at = await greet();
    await page.mouse.move(at.x, at.y);
    await page.keyboard.down('Control');
    await page.mouse.move(at.x + 1, at.y);
    await expect(page.locator('.monaco-editor .goto-definition-link').first()).toHaveText('greet');
    await page.keyboard.up('Control');
    await click({ modifiers: ['Control'] });
    await expect(docTab(page, 'lib.rs')).toHaveAttribute('aria-selected', 'true');
    await expect(editorLines(page)).toContainText('pub fn greet(name: &str) -> String {');
    // The cursor is on the declaration's name: Ctrl+click there lists its usages.
    await click({ modifiers: ['Control'] });
    const popup = page.getByRole('dialog', { name: 'Usages of greet' });
    await expect(popup).toBeVisible();
    await expect(popup).toContainText('2 usages');
    const rows = popup.getByRole('option');
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText('let msg = greet("you");');
    await expect(rows.nth(1)).toContainText('greet("again");');
    // Arrows choose, Enter goes there.
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(popup).toBeHidden();
    await expect(docTab(page, 'main.rs')).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.type('X');
    await expect(editorLines(page)).toContainText('Xgreet("again");');
    await page.keyboard.press('Control+z');

    // A middle click goes to the declaration as well.
    await click({ button: 'middle' });
    await expect(docTab(page, 'lib.rs')).toHaveAttribute('aria-selected', 'true');

    // Escape closes the list without going anywhere.
    await click({ modifiers: ['Control'] });
    await expect(popup).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(popup).toBeHidden();
    await expect(docTab(page, 'lib.rs')).toHaveAttribute('aria-selected', 'true');

    // Back returns to where the last jump started, Forward goes there again.
    await page.keyboard.press('Control+Minus');
    await expect(docTab(page, 'main.rs')).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Control+Shift+Minus');
    await expect(docTab(page, 'lib.rs')).toHaveAttribute('aria-selected', 'true');
  });

  test('installs and removes managed servers in Settings', async ({ page }) => {
    await unlock(page);
    await page.keyboard.press('Control+,');
    await page.getByRole('button', { name: 'Editor' }).first().click();
    const row = (id: string) => page.locator(`[data-lsp-server="${id}"]`);
    await expect(row('rust-analyzer')).toContainText('Not installed');
    await expect(row('gopls')).toContainText('Needs Go');
    await expect(page.locator('[data-lsp-runtime]')).toContainText('Not installed');

    // A single-binary server: progress, then installed with its version and size.
    await page.getByRole('button', { name: 'Install rust-analyzer' }).click();
    await expect(row('rust-analyzer').getByRole('progressbar')).toBeVisible();
    await expect(row('rust-analyzer')).toContainText('Installed by Termwire', { timeout: 10_000 });
    await expect(row('rust-analyzer')).toContainText('Version 2026-11-30');
    await expect(page.locator('[data-lsp-runtime]')).toContainText('Not installed');

    // A Node-based server brings the Node.js runtime.
    await page.getByRole('button', { name: 'Install Pyright' }).click();
    await expect(row('pyright')).toContainText('Installed by Termwire', { timeout: 10_000 });
    await expect(page.locator('[data-lsp-runtime]')).toContainText('Version 24.23.0');

    // Remove one, then everything.
    await page.getByRole('button', { name: 'Remove rust-analyzer' }).click();
    await expect(row('rust-analyzer')).toContainText('Not installed');
    await page.getByRole('button', { name: 'Remove all managed servers' }).click();
    const confirm = page.getByRole('alertdialog').or(page.getByRole('dialog'));
    await confirm.getByRole('button', { name: 'Remove all managed servers' }).click();
    await expect(row('pyright')).toContainText('Not installed');
    await expect(page.locator('[data-lsp-runtime]')).toContainText('Not installed');

    // Your own installation: how to install it yourself.
    await row('gopls').getByRole('button', { name: 'Use your own' }).click();
    await expect(page.getByRole('dialog', { name: 'Use your own gopls' })).toContainText(
      'go install golang.org/x/tools/gopls@latest',
    );
  });
});

test.describe('file explorer beside the terminal', () => {
  test.skip(({ isMobile }) => isMobile, 'a sheet on phones');

  const terminalText = (page: Page) =>
    page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());

  test('follows the terminal folder, opens files and talks to the terminal', async ({ page }) => {
    await unlock(page);
    // No Files tab any more: the explorer is a panel of terminal tabs.
    await expect(page.getByRole('tab', { name: 'Files', exact: true })).toHaveCount(0);
    await page.keyboard.press('Control+Shift+t');
    await expect(page.getByRole('tab', { name: /Local|Bash/ }).first()).toBeVisible();
    await expect.poll(() => terminalText(page)).toContain('$');

    await page.getByRole('button', { name: 'Project explorer' }).click();
    const explorer = page.getByRole('complementary', { name: 'Project explorer' });
    const tree = explorer.getByRole('tree', { name: 'Files' });
    await expect(tree).toContainText('Documents');

    // It follows `cd`.
    await page.locator('.xterm-helper-textarea').first().focus();
    await page.keyboard.type('cd Documents\n');
    await expect(explorer.locator('[data-explorer-root]')).toHaveAttribute(
      'data-explorer-root',
      `${HOME}/Documents`,
    );
    await expect(tree).toContainText('notes.md');

    // Right-click: insert a path at the prompt.
    await tree.getByText('guide.pdf', { exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Insert path in terminal' }).click();
    await expect.poll(() => terminalText(page)).toMatch(/\$ guide\.pdf/);
    await page.keyboard.press('Control+u');

    // Up one folder, then back to following the terminal.
    await explorer.getByRole('button', { name: 'Up one folder' }).click();
    await expect(explorer.locator('[data-explorer-root]')).toHaveAttribute(
      'data-explorer-root',
      HOME,
    );
    await explorer.getByRole('button', { name: "Follow the terminal's folder" }).click();
    await expect(explorer.locator('[data-explorer-root]')).toHaveAttribute(
      'data-explorer-root',
      `${HOME}/Documents`,
    );

    // A click opens the file in an editor beside the terminal, as a split.
    await tree.getByText('notes.md', { exact: true }).click();
    await expect(docTab(page, 'notes.md')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('[data-editor-pane]:visible')).toHaveCount(1);
    await expect(page.locator('[data-terminal-slot]').filter({ visible: true })).toHaveCount(1);
    await expect(
      page.locator('article.md-preview:visible, .monaco-editor:visible').first(),
    ).toContainText('Rotate the deploy key');

    // Back in the terminal the panel is still open; its shortcut hides it.
    await page
      .getByRole('tab', { name: /Local|Bash/ })
      .first()
      .click();
    await expect(explorer).toBeVisible();
    await page.locator('.xterm-helper-textarea').first().focus();
    await page.keyboard.press('Control+Shift+Backslash');
    await expect(explorer).toHaveCount(0);
    await page.keyboard.press('Control+Shift+Backslash');
    await expect(explorer).toBeVisible();
  });

  test('searches file names and contents from the field above the files', async ({ page }) => {
    await unlock(page);
    await terminal(page);
    await page.getByRole('button', { name: 'Project explorer' }).click();
    const explorer = page.getByRole('complementary', { name: 'Project explorer' });
    // Search is no view of its own any more.
    await expect(explorer.getByRole('tab', { name: 'Search' })).toHaveCount(0);
    const tree = explorer.getByRole('tree', { name: 'Files' });
    // A folder expanded in the tree stays expanded across a search.
    await tree.getByText('Projects', { exact: true }).click();
    await expect(tree).toContainText('site');

    const field = explorer.getByRole('textbox', { name: 'Search files' });
    await expect(field).toHaveAttribute('placeholder', 'Search in you');
    await field.fill('style');
    // File names first (fuzzy), then the contents of the files; they take the tree's place.
    const names = explorer.getByRole('group', { name: 'File names' });
    await expect(names.getByRole('button').first()).toContainText('style.css');
    await expect(names).toContainText('Projects/site');
    const contents = explorer.getByRole('tree', { name: 'Search results' });
    await expect(contents).toContainText('index.html');
    await expect(contents).toContainText('stylesheet');
    await expect(tree).toBeHidden();

    // A content match opens its file at the line, beside the terminal.
    await contents
      .getByRole('button', { name: /stylesheet/ })
      .first()
      .click();
    await expect(docTab(page, 'index.html')).toHaveAttribute('aria-selected', 'true');
    await expect(statusBar(page)).toContainText('Ln 6');
    await expect(terminals(page)).toHaveCount(1);
    // A file name opens the file.
    await names.getByRole('button', { name: /style\.css/ }).click();
    await expect(docTab(page, 'style.css')).toHaveAttribute('aria-selected', 'true');

    // ✕ clears the field: the tree is back as it was.
    await explorer.getByRole('button', { name: 'Clear the search' }).click();
    await expect(field).toHaveValue('');
    await expect(tree).toBeVisible();
    await expect(tree.getByRole('treeitem', { name: /Projects/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await expect(names).toHaveCount(0);

    // The search stays while other views show.
    await field.fill('summary');
    await explorer.getByRole('tab', { name: 'Problems' }).click();
    await explorer.getByRole('tab', { name: 'Files' }).click();
    await expect(field).toHaveValue('summary');
    await expect(explorer.getByRole('tree', { name: 'Search results' })).toContainText('app.ts');
  });

  test('replaces in files from the explorer search', async ({ page }) => {
    await unlock(page);
    // The replaced documents stay unsaved for review (auto save would save them).
    await setAutoSave(page, 'off');
    await terminal(page, 'Projects/site');
    await page.getByRole('button', { name: 'Project explorer' }).click();
    const explorer = page.getByRole('complementary', { name: 'Project explorer' });
    await expect(explorer.locator('[data-explorer-root]')).toHaveAttribute(
      'data-explorer-root',
      `${HOME}/Projects/site`,
    );
    // The chevron left of the field expands the replace field (also before anything is typed).
    const chevron = explorer.getByRole('button', { name: 'Toggle replace' });
    await expect(chevron).toHaveAttribute('aria-expanded', 'false');
    const replaceField = explorer.getByRole('textbox', { name: 'Replace' });
    await expect(replaceField).toHaveCount(0);
    await chevron.click();
    await expect(chevron).toHaveAttribute('aria-expanded', 'true');
    await expect(replaceField).toBeFocused();

    await explorer.getByRole('textbox', { name: 'Search files' }).fill('accent');
    const results = explorer.getByRole('tree', { name: 'Search results' });
    await expect(results).toContainText('style.css');
    await replaceField.fill('brand');
    // It stays expanded while another view shows.
    await explorer.getByRole('tab', { name: 'Problems' }).click();
    await explorer.getByRole('tab', { name: 'Files' }).click();
    await expect(replaceField).toHaveValue('brand');

    // Replace all asks first, then changes the files' documents (unsaved, for review).
    await explorer.getByRole('button', { name: 'Replace all' }).click();
    const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'));
    await expect(dialog).toContainText('Replace all matches?');
    await expect(dialog).toContainText('“brand”');
    await dialog.getByRole('button', { name: 'Replace all' }).click();
    // The files' documents are read first, and with them the code editor itself (no editor was
    // open yet), which takes a while on a busy machine.
    await expect(results.getByRole('treeitem')).toHaveCount(0, { timeout: 20_000 });
    await expect(docTab(page, 'style.css')).toBeVisible();
    expect(await readText(page, `${HOME}/Projects/site/style.css`)).toContain('--accent');
    // Saved, the file on disk has the replacement.
    await docTab(page, 'style.css').click();
    await expect(editorLines(page)).toContainText('--brand');
    await focusEditor(page);
    await page.keyboard.press('Control+s');
    await expect
      .poll(() => readText(page, `${HOME}/Projects/site/style.css`))
      .toContain('--brand: #7c6cf2');
    const saved = await readText(page, `${HOME}/Projects/site/style.css`);
    expect(saved).toContain('var(--brand)');
    expect(saved).not.toContain('accent');

    // The chevron folds it away again.
    await chevron.click();
    await expect(replaceField).toHaveCount(0);
  });

  test('shows git status and tw files', async ({ page }) => {
    await unlock(page);
    await page.keyboard.press('Control+Shift+t');
    await expect(page.getByRole('tab', { name: /Local|Bash/ }).first()).toBeVisible();
    await expect.poll(() => terminalText(page)).toContain('$');
    await page.keyboard.type('cd Projects/site\n');
    await page.getByRole('button', { name: 'Project explorer' }).click();
    const tree = page
      .getByRole('complementary', { name: 'Project explorer' })
      .getByRole('tree', { name: 'Files' });
    await expect(
      tree.getByRole('treeitem', { name: /app\.ts/ }).locator('[data-git-letter="M"]'),
    ).toBeVisible();
    await expect(
      tree.getByRole('treeitem', { name: /TODO\.md/ }).locator('[data-git-letter="U"]'),
    ).toBeVisible();

    // `tw files DIR` points the explorer at a folder.
    await page.locator('.xterm-helper-textarea').first().focus();
    await page.keyboard.type('tw files ~/Downloads\n');
    await expect(tree).toContainText('firmware.bin');
  });
});

test('searches from the explorer sheet on phones', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'checks the phone sheet');
  await unlock(page);
  await terminal(page, 'Projects/site');
  await page.getByRole('button', { name: 'Project explorer' }).click();
  const explorer = page.getByRole('complementary', { name: 'Project explorer' });
  const field = explorer.getByRole('textbox', { name: 'Search files' });
  await expect(explorer.locator('[data-explorer-root]')).toHaveAttribute(
    'data-explorer-root',
    `${HOME}/Projects/site`,
  );
  await field.fill('accent');
  const contents = explorer.getByRole('tree', { name: 'Search results' });
  await expect(contents).toContainText('style.css');
  await explorer.getByRole('button', { name: 'Clear the search' }).click();
  await expect(explorer.getByRole('tree', { name: 'Files' })).toContainText('app.ts');
});
