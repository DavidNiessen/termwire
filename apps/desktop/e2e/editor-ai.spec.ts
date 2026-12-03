// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The local AI in the code editor against the mock core: its canned answers upper-case the
 * selection, explain it in one sentence, and fix the stray comma of a JSON file.
 */
import { expect, test, type Page } from '@playwright/test';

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

/** Switches the local AI on (the mock then reports its model as downloaded). */
async function enableAi(page: Page) {
  await invoke(page, 'save_settings', { name: 'ai', value: { enabled: true }, sync: false });
}

/** Turns auto save off, as if chosen in Settings → Editor (it is on by default). */
async function autoSaveOff(page: Page) {
  await invoke(page, 'save_settings', {
    name: 'editor',
    value: { autoSave: 'off', autoSaveChosen: true },
    deviceOnly: false,
  });
}

async function openFile(page: Page, path: string) {
  await page.keyboard.press('Control+Shift+p');
  await page.locator('[cmdk-input]').fill('Open file');
  await page.keyboard.press('Enter');
  await page.getByLabel('File path').fill(path);
  await page.keyboard.press('Enter');
}

/** Runs a command palette entry (Mod+K belongs to the editor while it has focus). */
async function palette(page: Page, command: string) {
  await page.keyboard.press('Control+Shift+p');
  await page.locator('[cmdk-input]').fill(command);
  await expect(page.getByRole('option', { name: command })).toBeVisible();
  await page.keyboard.press('Enter');
}

const editorLines = (page: Page) => page.locator('.monaco-editor .view-lines').first();
const panel = (page: Page) => page.getByTestId('editor-ai');
const instruction = (page: Page) => page.getByLabel('Instruction for the local AI');

/** Opens app.ts and selects its second line (`  name: string;`). */
async function selectNameLine(page: Page) {
  await openFile(page, `${HOME}/Projects/site/app.ts`);
  await expect(editorLines(page)).toContainText('interface Check', { timeout: 15_000 });
  // Until the editor has settled (it places the cursor once the file is shown), keys typed
  // right away can be undone: select until the status bar shows the selection.
  await expect(async () => {
    await editorLines(page).click();
    await page.keyboard.press('Control+Home');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Shift+End');
    await expect(page.locator('footer[aria-label="Status bar"]:visible')).toContainText(
      /Ln 2, Col \d+ \(\d+ selected\)/,
      { timeout: 1000 },
    );
  }).toPass({ timeout: 20_000 });
}

test.describe('local AI in the editor', () => {
  test.skip(({ isMobile }) => isMobile, 'needs a hardware keyboard');

  test('Ask AI proposes a change to accept or discard', async ({ page }) => {
    await unlock(page);
    await enableAi(page);
    // The accepted change stays unsaved here (auto save would save it a moment later).
    await autoSaveOff(page);
    await selectNameLine(page);

    // Mod+I opens the prompt at the selection; the proposal waits for review.
    await page.keyboard.press('Control+i');
    await expect(instruction(page)).toBeFocused();
    await page.keyboard.type('shout it');
    await page.keyboard.press('Enter');
    const review = page.getByTestId('editor-ai-review');
    await expect(review).toContainText('NAME: STRING;');
    await expect(review).toContainText('Upper-cases the selected code.');
    await expect(editorLines(page)).toContainText('name: string;');

    // Discard: nothing changes.
    await review.getByRole('button', { name: 'Discard' }).click();
    await expect(panel(page)).toHaveCount(0);
    await expect(editorLines(page)).not.toContainText('NAME: STRING;');

    // Esc while the model works cancels it and keeps the instruction.
    await page.keyboard.press('Control+i');
    await page.keyboard.type('shout it');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('editor-ai-busy')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('editor-ai-busy')).toHaveCount(0);
    await expect(instruction(page)).toHaveValue('shout it');

    // Accept applies it as one edit that a single undo takes back.
    await instruction(page).press('Enter');
    await review.getByRole('button', { name: 'Accept' }).click();
    await expect(panel(page)).toHaveCount(0);
    await expect(editorLines(page)).toContainText('NAME: STRING;');
    await expect(page.locator('[data-doc-tab]:visible', { hasText: 'app.ts' })).toHaveAttribute(
      'data-dirty',
      'true',
    );
    await page.keyboard.press('Control+z');
    await expect(editorLines(page)).toContainText('name: string;');
    await expect(editorLines(page)).not.toContainText('NAME: STRING;');
  });

  test('Ask AI is in the context menu', async ({ page }) => {
    // Opening the editor, selecting and the context menu add up on a busy machine.
    test.slow();
    await unlock(page);
    await enableAi(page);
    await selectNameLine(page);
    // On the selected text, as a user would: elsewhere the click moves the cursor (and drops
    // the selection), and low in the editor the menu may not fit.
    await editorLines(page)
      .locator('.view-line', { hasText: 'name: string;' })
      .click({ button: 'right', position: { x: 40, y: 8 } });
    await expect(page.locator('footer[aria-label="Status bar"]:visible')).toContainText(
      /Ln 2, Col \d+ \(\d+ selected\)/,
    );
    await page.getByRole('menuitem', { name: 'Ask AI…' }).click();
    await expect(instruction(page)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(panel(page)).toHaveCount(0);
  });

  test('explains the selection', async ({ page }) => {
    await unlock(page);
    await enableAi(page);
    await selectNameLine(page);
    await palette(page, 'Explain with AI');
    const explanation = page.getByTestId('editor-ai-explanation');
    await expect(explanation).toContainText('This typescript code has 1 line(s).');
    await explanation.getByRole('button', { name: 'Close' }).click();
    await expect(panel(page)).toHaveCount(0);
  });

  test('fixes a problem with AI', async ({ page }) => {
    await unlock(page);
    await enableAi(page);
    const path = `${HOME}/broken.json`;
    await invoke(page, 'fs_write_text', {
      request: {
        source: { type: 'local' },
        path,
        text: '{\n  "name": "demo",\n  "tags": ["a",, "b"]\n}\n',
        encoding: 'utf-8',
        mode: { type: 'new' },
        staged: null,
      },
    });
    await openFile(page, path);
    await expect(editorLines(page)).toContainText('"tags"', { timeout: 15_000 });

    // The Problems panel lists the error; "Fix with AI" asks for a fix of its line.
    await editorLines(page).click();
    await page.keyboard.press('Control+Shift+m');
    const problems = page.getByRole('tree', { name: 'Problems' });
    await expect(problems).toContainText('Value expected');
    await problems.getByRole('button', { name: /^Fix with AI: Value expected/ }).click();
    const review = page.getByTestId('editor-ai-review');
    await expect(review).toContainText('"tags": ["a", "b"]');
    await review.getByRole('button', { name: 'Accept' }).click();
    await expect(editorLines(page)).toContainText('"tags": ["a", "b"]');
    await expect(problems).not.toContainText('Value expected');

    // The quick fix of a diagnostic does the same.
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n,');
    await expect(problems).toContainText(/expected/i);
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Control+.');
    await page.getByText('Fix with AI', { exact: false }).first().click();
    await expect(page.getByTestId('editor-ai-review')).toBeVisible();
    await page.getByTestId('editor-ai-review').getByRole('button', { name: 'Discard' }).click();
    await expect(panel(page)).toHaveCount(0);
  });

  test('offers to set up the local AI while it is off', async ({ page }) => {
    await unlock(page);
    await selectNameLine(page);
    await page.keyboard.press('Control+i');
    const offer = page.getByRole('dialog', { name: 'Set up the local AI?' });
    await expect(offer).toBeVisible();
    await offer.getByRole('button', { name: 'No thanks' }).click();
    await expect(offer).toHaveCount(0);
    await expect(panel(page)).toHaveCount(0);
  });
});
