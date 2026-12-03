// SPDX-License-Identifier: GPL-3.0-or-later
import { expect, test, type Page } from '@playwright/test';

/** Ember (production): the theme the mock's "Production" group sets. */
const EMBER_BACKGROUND = 'rgb(26, 13, 15)';

const text = (page: Page) =>
  page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());

const invoke = (page: Page, cmd: string, args?: unknown) =>
  page.evaluate(
    ([c, a]) =>
      (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Promise<unknown> };
        }
      ).__TAURI_INTERNALS__.invoke(c, a),
    [cmd, args] as const,
  );

/** Unlocks the mock vault and opens a terminal on a host. */
async function openHost(page: Page, label: string) {
  await page.goto('/?platform=linux');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await page
    .getByRole('button', { name: new RegExp(label) })
    .first()
    .dblclick();
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain(`Welcome to ${label}`);
}

/** The background the terminal draws behind its text (its colour scheme's). */
const backdrop = (page: Page) =>
  page.evaluate(() => {
    let el = document.querySelector('.xterm')?.parentElement ?? null;
    while (el && !el.style.background) el = el.parentElement;
    return el?.style.background ?? null;
  });

const fontSize = (page: Page) =>
  page.locator('.vp-cards').evaluate((el) => (el as HTMLElement).style.fontSize);

test('a host takes the terminal theme and font size of its groups', async ({ page }) => {
  // api-prod-eu-1 is in "EU West", inside "Production" (theme Ember); neither sets a font size.
  await openHost(page, 'api-prod-eu-1');
  await expect.poll(() => backdrop(page)).toBe(EMBER_BACKGROUND);
  await expect.poll(() => fontSize(page)).toBe('14px');

  // A font size set on the outer group applies, to the open terminal too.
  const groups = (await invoke(page, 'list_groups')) as {
    label: string;
    config: { terminal: Record<string, unknown> };
  }[];
  const prod = groups.find((g) => g.label === 'Production');
  if (!prod) throw new Error('no Production group');
  await invoke(page, 'save_group', {
    entity: {
      ...prod,
      config: { ...prod.config, terminal: { ...prod.config.terminal, fontSize: 17 } },
    },
  });
  await expect.poll(() => fontSize(page)).toBe('17px');
  await expect.poll(() => backdrop(page)).toBe(EMBER_BACKGROUND);
});

test('a host outside the group keeps the default theme', async ({ page }) => {
  // router is in "Home lab", which sets no theme.
  await openHost(page, 'router');
  await expect.poll(() => backdrop(page)).not.toBeNull();
  expect(await backdrop(page)).not.toBe(EMBER_BACKGROUND);
});
