// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The editor, its viewers, the file explorer and opening files from the terminal, against the
 * mock core and its file system (`src/lib/ipc/mockFs.ts`, home `/home/you`).
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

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

/** Runs a command palette entry and answers its path prompt. */
async function paletteOpen(page: Page, command: 'Open file' | 'Open folder', path: string) {
  await page.keyboard.press('Control+k');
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

/** Opens `query` with quick open in the active editor tab. */
async function quickOpen(page: Page, query: string) {
  await page.getByRole('tree', { name: 'Explorer' }).click();
  await page.keyboard.press('Control+p');
  await page.locator('[cmdk-input]').fill(query);
  await expect(page.getByRole('option').first()).toBeVisible();
  await page.keyboard.press('Enter');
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

  test('asks about unsaved files before locking', async ({ page }) => {
    await unlock(page);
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

  test('quick open goes to a line and find in files lists matches', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open folder', `${HOME}/Projects/site`);
    await expect(page.getByRole('tree', { name: 'Explorer' })).toContainText('style.css');
    await quickOpen(page, 'sty:5');
    await expect(statusBar(page)).toContainText('Ln 5');

    await page.keyboard.press('Control+Shift+f');
    await page.getByRole('textbox', { name: 'Search', exact: true }).fill('accent');
    const results = page.getByRole('tree', { name: 'Search results' });
    await expect(results).toContainText('style.css');
    await expect(results).toContainText('accent');
  });

  test('shows markdown, images, tables, PDFs and binary files', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open folder', HOME);
    await expect(page.getByRole('tree', { name: 'Explorer' })).toBeVisible();

    await quickOpen(page, 'notes.md');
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
      .include('[data-editor-tab]')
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
    await page.keyboard.press('Control+t');
    await expect(page.getByRole('tab', { name: /Local|Bash/ }).first()).toBeVisible();
    await page.keyboard.type('ls\n');
    const link = page.locator('[data-path="deploy.sh"]').first();
    await expect(link).toBeVisible();
    await link.click({ modifiers: ['Control'] });
    await expect(docTab(page, 'deploy.sh')).toHaveAttribute('aria-selected', 'true');

    await page
      .getByRole('tab', { name: /Local|Bash/ })
      .first()
      .click();
    await page.keyboard.type('cd Documents\n');
    await page.keyboard.type('tw open notes.md:9\n');
    await expect(docTab(page, 'notes.md')).toHaveAttribute('aria-selected', 'true');
    await expect(statusBar(page)).toContainText('Ln 9');
  });

  test('tw --wait opens a file and lets the shell go once it is closed', async ({ page }) => {
    await unlock(page);
    await page.keyboard.press('Control+t');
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
    await paletteOpen(page, 'Open folder', HOME);
    await quickOpen(page, 'sunrise.png');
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

  test('opens a terminal panel in the editor folder', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open folder', `${HOME}/Projects/site`);
    await expect(page.getByRole('tree', { name: 'Explorer' })).toContainText('style.css');
    await page.getByRole('button', { name: 'Toggle terminal' }).click();
    const panel = page.getByRole('region', { name: 'Terminal' });
    await expect(panel).toBeVisible();
    // The panel's terminal is not a tab of its own.
    await expect(page.getByRole('tablist', { name: 'Tabs' }).getByRole('tab')).toHaveCount(2);
    const text = () =>
      page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());
    await expect.poll(text, { timeout: 10_000 }).toContain('Welcome to localhost');
    await page.keyboard.type('pwd\n');
    await expect.poll(text).toContain('/home/you/Projects/site');
    // Hidden and shown again: the same terminal.
    await panel.getByRole('button', { name: 'Hide panel' }).click();
    await expect(panel).toHaveCount(0);
    await page.getByRole('tree', { name: 'Explorer' }).click();
    await page.keyboard.press('Control+`');
    await expect(panel).toBeVisible();
    await expect.poll(text).toContain('/home/you/Projects/site');
    await panel.getByRole('button', { name: 'Close terminal' }).click();
    await expect(panel).toHaveCount(0);
  });

  test('opens files dropped from the system file manager', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open folder', `${HOME}/Projects/site`);
    const tree = page.getByRole('tree', { name: 'Explorer' });
    await expect(tree).toContainText('style.css');
    const box = await page.locator('[data-editor-tab]').boundingBox();
    if (!box) throw new Error('no editor tab');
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
    // Both joined the tab they were dropped on.
    await expect(page.getByRole('tablist', { name: 'Tabs' }).getByRole('tab')).toHaveCount(2);
  });

  test('reopens the file closed last with Mod+Shift+T', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open folder', `${HOME}/Projects/site`);
    await quickOpen(page, 'style.css');
    await expect(docTab(page, 'style.css')).toBeVisible();
    await page.locator('[data-close-doc="style.css"]').click();
    await expect(docTab(page, 'style.css')).toHaveCount(0);
    await page.keyboard.press('Control+Shift+t');
    await expect(docTab(page, 'style.css')).toHaveAttribute('aria-selected', 'true');
    // No terminal tab was reopened instead.
    await expect(page.getByRole('tablist', { name: 'Tabs' }).getByRole('tab')).toHaveCount(2);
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
    await page.getByRole('button', { name: 'More actions' }).last().click();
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
    await page.keyboard.press('Control+t');
    await expect(page.getByRole('tab', { name: /Local|Bash/ }).first()).toBeVisible();
    await page.keyboard.type('tw log deploy.sh\n');
    await expect(page.getByRole('log', { name: 'deploy.sh' })).toContainText('#!/usr/bin/env bash');
  });

  test('compares with the saved file and moves between changes', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open file', `${HOME}/Projects/site/style.css`);
    await expect(editorLines(page)).toContainText(':root');
    await editorLines(page).click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n.new { color: red; }\n');
    await page.getByRole('button', { name: 'More actions' }).last().click();
    await page.getByRole('menuitem', { name: 'Compare with saved file' }).click();
    await expect(page.getByText('1 change', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Show inline' }).click();
    await expect(page.getByRole('button', { name: 'Show side by side' })).toBeVisible();
    await page.getByRole('button', { name: 'Next change' }).click();

    // Against the clipboard: the copied text on the left.
    await invoke(page, 'plugin:clipboard-manager|write_text', { text: ':root {\n}\n' });
    await docTab(page, 'style.css').first().click();
    await page.getByRole('button', { name: 'More actions' }).last().click();
    await page.getByRole('menuitem', { name: 'Compare with clipboard' }).click();
    await expect(docTab(page, 'style.css ↔ clipboard')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText('Clipboard', { exact: true })).toBeVisible();
  });

  test('lists recent files in the command palette', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open file', `${HOME}/deploy.sh`);
    await expect(docTab(page, 'deploy.sh')).toBeVisible();
    await page.locator('[data-close-doc="deploy.sh"]').click();
    await page.keyboard.press('Control+k');
    await page.locator('[cmdk-input]').fill('deploy');
    await page
      .getByRole('option', { name: /deploy\.sh/ })
      .first()
      .click();
    await expect(docTab(page, 'deploy.sh')).toHaveAttribute('aria-selected', 'true');
  });

  test('shows the outline of the file', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open file', `${HOME}/Projects/site/app.ts`);
    await expect(editorLines(page)).toContainText('interface Check');
    await page.getByRole('button', { name: 'Outline' }).click();
    const tree = page.getByRole('tree', { name: 'Outline' });
    await expect(tree).toContainText('loadChecks', { timeout: 15_000 });
    await expect(tree).toContainText('summary');
    await page.getByRole('textbox', { name: 'Filter symbols' }).fill('sum');
    await expect(tree).not.toContainText('loadChecks');
    await tree.getByRole('button', { name: 'summary' }).click();
    await expect(statusBar(page)).toContainText('Ln 13');
    // The breadcrumbs show the symbol at the cursor.
    await expect(
      page.getByRole('navigation', { name: `${HOME}/Projects/site/app.ts` }),
    ).toContainText('summary');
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

  test('runs the file and the selection in the terminal panel', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open file', `${HOME}/deploy.sh`);
    await expect(editorLines(page)).toContainText('#!/usr/bin/env bash');
    await editorLines(page).click();
    await page.keyboard.press('F5');
    await expect(page.getByRole('region', { name: 'Terminal' })).toBeVisible();
    const text = () =>
      page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());
    await expect.poll(text, { timeout: 10_000 }).toContain(`bash ${HOME}/deploy.sh`);
    // The cursor's line, sent as typed.
    await editorLines(page).click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\nwhoami');
    await page.keyboard.press('Shift+F5');
    await expect.poll(text).toMatch(/\$ whoami\s+you/);
  });

  test('runs a task of the folder in the terminal panel', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, 'Open folder', `${HOME}/Projects/site`);
    await expect(page.getByRole('tree', { name: 'Explorer' })).toBeVisible();
    await page.getByRole('tree', { name: 'Explorer' }).click();
    await page.keyboard.press('Control+Shift+F5');
    const dialog = page.getByRole('dialog', { name: 'Run task' });
    await expect(dialog.getByRole('option', { name: /build.*tsc.*package\.json/ })).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('region', { name: 'Terminal' })).toBeVisible();
    const text = () =>
      page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());
    await expect
      .poll(text, { timeout: 10_000 })
      .toContain(`cd ${HOME}/Projects/site && npm run build`);
    // The last task is offered first.
    await page.keyboard.press('Control+k');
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
    await page.keyboard.type(':q');
    await page.keyboard.press('Enter');
    await expect(docTab(page, 'app.ts')).toHaveCount(0);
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
    await expect(page.getByRole('region', { name: 'Terminal' })).toBeVisible();
    const text = () =>
      page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());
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
});

test.describe('file explorer beside the terminal', () => {
  test.skip(({ isMobile }) => isMobile, 'a sheet on phones');

  const terminalText = (page: Page) =>
    page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());

  test('follows the terminal folder, opens files and talks to the terminal', async ({ page }) => {
    await unlock(page);
    // No Files tab any more: the explorer is a panel of terminal tabs.
    await expect(page.getByRole('tab', { name: 'Files', exact: true })).toHaveCount(0);
    await page.keyboard.press('Control+t');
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

    // A click opens the file in the editor.
    await tree.getByText('notes.md', { exact: true }).click();
    await expect(docTab(page, 'notes.md')).toHaveAttribute('aria-selected', 'true');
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

  test('shows git status and tw files', async ({ page }) => {
    await unlock(page);
    await page.keyboard.press('Control+t');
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
