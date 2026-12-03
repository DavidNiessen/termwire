// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * AI agents and the editor: an agent (played by `window.__mockEditorTool`, which sends the
 * same requests to the editor as the core) lists and reads open files, opens one for the
 * user, proposes changes the user accepts or rejects, and reads the problems of open files.
 * Host scope, approvals, limits and secret masking are the core's (tested in Rust).
 */
import { expect, test, type Page } from '@playwright/test';

const HOME = '/home/you';
const APP = `${HOME}/Projects/site/app.ts`;
const PACKAGE = `${HOME}/Projects/site/package.json`;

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

/** Turns auto save off, as if chosen in Settings → Editor (it is on by default). */
async function autoSaveOff(page: Page) {
  await invoke(page, 'save_settings', {
    name: 'editor',
    value: { autoSave: 'off', autoSaveChosen: true },
    deviceOnly: false,
  });
}

async function readText(page: Page, path: string): Promise<string> {
  const f = await invoke<{ text: string }>(page, 'fs_read_text', {
    source: { type: 'local' },
    path,
    maxBytes: null,
  });
  return f.text;
}

async function writeText(page: Page, path: string, text: string) {
  await invoke(page, 'fs_write_text', {
    request: {
      source: { type: 'local' },
      path,
      text,
      encoding: 'utf8',
      mode: { type: 'overwrite' },
      staged: null,
    },
  });
}

/** Calls editor tool `tool` as an agent and waits for its result. */
function tool<T = Record<string, unknown>>(
  page: Page,
  name: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  return page.evaluate(
    ([n, a]) =>
      (
        window as unknown as {
          __mockEditorTool: (n: string, a: unknown) => Promise<unknown>;
        }
      ).__mockEditorTool(n, a),
    [name, args] as const,
  ) as Promise<T>;
}

/** Starts editor tool `tool` without waiting; `result(page)` waits for it later. */
async function startTool(page: Page, name: string, args: Record<string, unknown>) {
  await page.evaluate(
    ([n, a]) => {
      const w = window as unknown as {
        __mockEditorTool: (n: string, a: unknown) => Promise<unknown>;
        __agentCall: Promise<unknown>;
      };
      w.__agentCall = w.__mockEditorTool(n, a);
    },
    [name, args] as const,
  );
}

function result<T = Record<string, unknown>>(page: Page): Promise<T> {
  return page.evaluate(
    () => (window as unknown as { __agentCall: Promise<unknown> }).__agentCall,
  ) as Promise<T>;
}

async function paletteOpen(page: Page, path: string) {
  await page.keyboard.press('Control+Shift+p');
  await page.locator('[cmdk-input]').fill('Open file');
  await page.keyboard.press('Enter');
  await page.getByLabel('File path').fill(path);
  await page.keyboard.press('Enter');
}

const docTab = (page: Page, name: string) =>
  page.locator('[data-doc-tab]:visible', { hasText: name });
const editorLines = (page: Page) => page.locator('.monaco-editor .view-lines').first();
const statusBar = (page: Page) => page.locator('footer[aria-label="Status bar"]:visible');

interface Listed {
  files: { file: string; host: string; unsaved_changes: boolean; active: boolean }[];
}

test.describe('editor and AI agents', () => {
  test.skip(({ isMobile }) => isMobile, 'agents connect to the desktop app');

  test('lists, reads and opens files in the editor', async ({ page }) => {
    await unlock(page);
    await paletteOpen(page, APP);
    await expect(editorLines(page)).toContainText('interface Check');
    // An unsaved change: agents read the editor's text, not the file on disk.
    await editorLines(page).click();
    await page.keyboard.press('Control+Home');
    await page.keyboard.type('// draft\n');
    await expect(docTab(page, 'app.ts')).toHaveAttribute('data-dirty');

    const listed = await tool<Listed>(page, 'list_editor_files');
    expect(listed.files).toContainEqual(
      expect.objectContaining({
        file: APP,
        host: 'this computer',
        language: 'typescript',
        unsaved_changes: true,
        active: true,
      }),
    );

    const read = await tool<{ text: string; cursor: { line: number } | null }>(
      page,
      'read_editor_file',
      { file: APP },
    );
    expect(read.text.startsWith('// draft\ninterface Check {')).toBe(true);
    expect(read.cursor?.line).toBe(2);
    expect(await readText(page, APP)).not.toContain('// draft');

    const lines = await tool<{ text: string; end_line: number }>(page, 'read_editor_file', {
      file: APP,
      start_line: 2,
      end_line: 3,
    });
    expect(lines.text).toBe('interface Check {\n  name: string;');

    // Files that are not open are refused (open_in_editor shows them to the user first).
    await expect(tool(page, 'read_editor_file', { file: PACKAGE })).rejects.toThrow(
      /not open in the editor/,
    );
    await tool(page, 'open_in_editor', { file: PACKAGE, host: 'local', line: 3, column: 5 });
    await expect(docTab(page, 'package.json')).toBeVisible();
    await expect(statusBar(page)).toContainText('Ln 3, Col 5');
    const after = await tool<Listed>(page, 'list_editor_files');
    expect(after.files.find((f) => f.file === PACKAGE)?.active).toBe(true);
  });

  test('applies an accepted proposal as one unsaved, undoable edit', async ({ page }) => {
    await unlock(page);
    // Auto save would save the accepted change a moment later.
    await autoSaveOff(page);
    await paletteOpen(page, APP);
    await expect(editorLines(page)).toContainText('interface Check');

    await startTool(page, 'propose_edit', {
      file: APP,
      edits: [{ search: "'all good'", replace: "'all systems go'" }],
      description: 'A friendlier summary',
    });
    const bar = page.getByTestId('agent-proposal');
    await expect(bar).toContainText('Proposed by Claude Code 2.1');
    await expect(bar).toContainText('A friendlier summary');
    await expect(docTab(page, 'app.ts (proposed change)')).toBeVisible();
    // The comparison shows both versions.
    await expect(page.locator('.monaco-diff-editor').first()).toContainText('all systems go');

    await bar.getByRole('button', { name: 'Accept', exact: true }).click();
    expect(await result(page)).toEqual({ result: 'accepted', saved: false });
    await expect(bar).toBeHidden();
    await expect(docTab(page, 'app.ts (proposed change)')).toBeHidden();
    await expect(docTab(page, 'app.ts')).toHaveAttribute('data-dirty');
    await expect(editorLines(page)).toContainText('all systems go');
    // Not saved: the user saves.
    expect(await readText(page, APP)).toContain("'all good'");

    // One step to undo.
    await editorLines(page).click();
    await page.keyboard.press('Control+z');
    await expect(editorLines(page)).toContainText("'all good'");
    await expect(docTab(page, 'app.ts')).not.toHaveAttribute('data-dirty');
  });

  test('rejected proposals change nothing; accept and save saves', async ({ page }) => {
    await unlock(page);
    const before = await readText(page, PACKAGE);

    // A file that is not open yet: it is read for the comparison.
    await startTool(page, 'propose_edit', {
      file: PACKAGE,
      host: 'local',
      content: before.replace('"tsc"', '"tsc -p ."'),
    });
    const bar = page.getByTestId('agent-proposal');
    await expect(bar).toContainText('Proposed by Claude Code 2.1');
    await bar.getByRole('button', { name: 'Reject' }).click();
    expect(await result(page)).toEqual({ result: 'rejected', saved: false });
    await expect(bar).toBeHidden();
    expect(await readText(page, PACKAGE)).toBe(before);

    // Closing the comparison rejects too.
    await startTool(page, 'propose_edit', {
      file: PACKAGE,
      host: 'local',
      edits: [{ search: '"private": true', replace: '"private": false' }],
    });
    await expect(bar).toBeVisible();
    // The comparison is the only file of its editor: closing the pane closes it.
    await page.getByRole('button', { name: 'Close pane package.json (proposed change)' }).click();
    expect(await result(page)).toEqual({ result: 'rejected', saved: false });

    await startTool(page, 'propose_edit', {
      file: PACKAGE,
      host: 'local',
      edits: [{ search: '"version": "1.0.0"', replace: '"version": "1.1.0"' }],
    });
    await bar.getByRole('button', { name: 'Accept and save' }).click();
    expect(await result(page)).toEqual({ result: 'accepted', saved: true });
    await expect(docTab(page, 'package.json')).not.toHaveAttribute('data-dirty');
    expect(await readText(page, PACKAGE)).toContain('"version": "1.1.0"');
  });

  test('reads the problems of open files', async ({ page }) => {
    await unlock(page);
    const path = `${HOME}/broken.json`;
    await writeText(page, path, '{\n  "name": "x",\n  "port": 80,,\n}\n');
    await paletteOpen(page, path);
    await expect(editorLines(page)).toContainText('"port"');

    let problems: { file: string; line: number; severity: string; message: string }[] = [];
    await expect(async () => {
      ({ problems } = await tool<{ problems: typeof problems }>(page, 'get_diagnostics', {
        file: path,
      }));
      expect(problems.length).toBeGreaterThan(0);
    }).toPass({ timeout: 15_000 });
    expect(problems[0]).toEqual(
      expect.objectContaining({ file: path, line: 3, severity: 'error' }),
    );
    expect(problems.every((p) => p.file === path)).toBe(true);
  });
});
