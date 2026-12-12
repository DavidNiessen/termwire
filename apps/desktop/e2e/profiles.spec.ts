// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Settings → Terminal → Terminal profiles: choosing the default profile with the star on its row
 * (a radio group of the visible profiles), and the row actions, which a narrow list (a phone, a
 * small window) keeps in a menu. Against the mock core's Windows profiles.
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';

// The packaged app freezes Object.prototype (tauri.conf.json).
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.freeze(Object.prototype);
  });
});

type Win = Window & {
  __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
};

interface StoredDoc {
  defaultProfile: string | null;
  profiles: { id: string; name: string; hidden: boolean }[];
}

/** The profiles document as the core stored it. */
function stored(page: Page): Promise<StoredDoc> {
  return page.evaluate(
    () =>
      (window as unknown as Win).__TAURI_INTERNALS__.invoke('get_settings', {
        name: 'terminalProfiles',
      }) as Promise<StoredDoc>,
  );
}

/** Name of the stored default profile. */
async function storedDefault(page: Page): Promise<string | undefined> {
  const doc = await stored(page);
  return doc.profiles.find((p) => p.id === doc.defaultProfile)?.name;
}

async function openCard(page: Page): Promise<Locator> {
  // A Windows computer, also on the phone's screen (a narrow window): phones have no local shells.
  await page.goto('/?platform=windows');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('button', { name: /api-prod-eu-1/ }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Terminal', exact: true }).click();
  const card = page.locator('section[data-settings-card]', {
    has: page.getByRole('heading', { name: 'Terminal profiles' }),
  });
  await expect(card.getByRole('listitem')).toHaveCount(5);
  return card;
}

const star = (card: Locator, name: string) =>
  card.getByRole('radio', { name: `Make ${name} the default profile` });

test('the star on a row makes that profile the default', async ({ page }) => {
  const card = await openCard(page);
  // No separate select for it any more.
  await expect(card.getByRole('combobox', { name: 'Default profile' })).toHaveCount(0);

  const group = card.getByRole('radiogroup', { name: 'Default profile' });
  // Only the visible profiles can be the default: the hidden ones have no star.
  await expect(group.getByRole('radio')).toHaveCount(2);
  await expect(star(card, 'Windows PowerShell')).toBeChecked();
  await expect(star(card, 'Command Prompt')).not.toBeChecked();

  await star(card, 'Command Prompt').click();
  await expect(star(card, 'Command Prompt')).toBeChecked();
  await expect(star(card, 'Windows PowerShell')).not.toBeChecked();
  await expect.poll(() => storedDefault(page)).toBe('Command Prompt');

  // One tab stop; the arrow keys choose another visible profile, as in any radio group.
  await expect(star(card, 'Command Prompt')).toHaveAttribute('tabindex', '0');
  await expect(star(card, 'Windows PowerShell')).toHaveAttribute('tabindex', '-1');
  await star(card, 'Command Prompt').focus();
  await page.keyboard.press('ArrowUp');
  await expect(star(card, 'Windows PowerShell')).toBeChecked();
  await expect(star(card, 'Windows PowerShell')).toBeFocused();
  await expect.poll(() => storedDefault(page)).toBe('Windows PowerShell');

  const a11y = await new AxeBuilder({ page }).include('[data-profile-list]').analyze();
  expect(a11y.violations).toEqual([]);
});

test('hiding the default keeps it chosen until it is shown again', async ({ page, isMobile }) => {
  const card = await openCard(page);
  await star(card, 'Command Prompt').click();
  await expect.poll(() => storedDefault(page)).toBe('Command Prompt');

  const toggle = async (name: string, action: 'Hide' | 'Show') => {
    if (isMobile) {
      // A phone's list is narrow: the row's actions other than the star are in its menu.
      await card.getByRole('button', { name: `More actions for ${name}` }).click();
      const item = action === 'Hide' ? 'Hide from menus' : 'Show in menus';
      await page.getByRole('menuitem', { name: item }).click();
    } else {
      const label =
        action === 'Hide'
          ? `Hide ${name} from the new-tab menus`
          : `Show ${name} in the new-tab menus`;
      await card.getByRole('button', { name: label }).click();
    }
  };

  await toggle('Command Prompt', 'Hide');
  await expect(star(card, 'Command Prompt')).toHaveCount(0);
  // The first visible profile stands in…
  await expect(star(card, 'Windows PowerShell')).toBeChecked();
  // …while the stored choice stays.
  await expect.poll(() => storedDefault(page)).toBe('Command Prompt');

  await toggle('Command Prompt', 'Show');
  await expect(star(card, 'Command Prompt')).toBeChecked();

  // A shown profile gets its star.
  await toggle('Git Bash', 'Show');
  await expect(star(card, 'Git Bash')).not.toBeChecked();
  await star(card, 'Git Bash').click();
  await expect.poll(() => storedDefault(page)).toBe('Git Bash');
});

test('a narrow list keeps the row actions in a menu, with 44px touch targets', async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, 'the desktop list is wide enough for every action on the row');
  const card = await openCard(page);
  await expect(card.getByRole('button', { name: 'Edit Command Prompt' })).toBeHidden();
  const more = card.getByRole('button', { name: 'More actions for Command Prompt' });
  for (const target of [more, star(card, 'Command Prompt')]) {
    const box = await target.boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(44);
    expect(box?.height).toBeGreaterThanOrEqual(44);
  }
  // The name has the room the buttons left.
  const name = card
    .getByRole('listitem')
    .filter({ hasText: 'Command Prompt' })
    .getByText('Command Prompt', { exact: true });
  expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

  await more.click();
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem')).toHaveText([
    'Move up',
    'Move down',
    'Hide from menus',
    'Edit',
  ]);
  await menu.getByRole('menuitem', { name: 'Move up' }).click();
  await expect
    .poll(async () => (await stored(page)).profiles.map((p) => p.name))
    .toEqual(['Windows PowerShell', 'Command Prompt', 'PowerShell', 'Git Bash', 'Ubuntu']);

  await card.getByRole('button', { name: 'More actions for Command Prompt' }).click();
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  await expect(page.getByRole('dialog', { name: 'Edit terminal profile' })).toBeVisible();
});
