// SPDX-License-Identifier: GPL-3.0-or-later
import { expect, test } from '@playwright/test';

test('pairing a device and exporting a backup ask for proof first', async ({ page }) => {
  await page.goto('/?platform=linux');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('button', { name: /api-prod-eu-1/ }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Sync & backup' }).first().click();

  // Pairing hands the vault key to another device: nothing is offered before proof.
  await page.getByRole('button', { name: 'Pair a device' }).click();
  const dialog = page.getByRole('dialog');
  const show = dialog.getByRole('button', { name: 'Show pairing code' });
  await expect(show).toBeDisabled();
  await dialog.getByLabel('Master password').fill('nope');
  await show.click();
  await expect(dialog).toContainText('wrong password');
  await dialog.getByRole('button', { name: 'Start again' }).click();
  await dialog.getByLabel('Master password').fill('password');
  await dialog.getByRole('button', { name: 'Show pairing code' }).click();
  await expect(dialog.getByText('K7QM-2XPA')).toBeVisible();
  await page.keyboard.press('Escape');

  // So does an export, which carries the key under a passphrase.
  await page.getByRole('button', { name: 'Export' }).click();
  const exportDialog = page.getByRole('dialog');
  await exportDialog.getByLabel('File passphrase').fill('a long passphrase');
  await expect(exportDialog.getByRole('button', { name: 'Export' })).toBeDisabled();
  await exportDialog.getByLabel('Master password').fill('password');
  await expect(exportDialog.getByRole('button', { name: 'Export' })).toBeEnabled();
});

test('restoring a backup from settings locks the vault and opens it as a new one', async ({
  page,
}) => {
  await page.goto('/?platform=linux');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('button', { name: /api-prod-eu-1/ }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Sync & backup' }).first().click();
  await expect(page.getByText(/file becomes a new, separate vault/)).toBeVisible();

  // The core restores only with no vault open: the button locks this one first and shows
  // the restore screen, the same as the vault switcher's "Restore from backup".
  await page.getByRole('button', { name: 'Restore from backup' }).click();
  await expect(page.getByRole('heading', { name: 'Restore an encrypted backup' })).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as { __mockOpenPath: string }).__mockOpenPath = '/backups/vault.termwire';
  });
  await page.getByLabel('Vault name').fill('from-backup');
  await page.getByLabel('File passphrase').fill('a long passphrase');
  await page.getByRole('button', { name: 'Choose backup…' }).click();

  // The file is opened as a new vault; the one that was open is left as it was.
  await expect(
    page.getByRole('button', { name: 'from-backup, Unlocked: switch vault' }),
  ).toBeVisible();
});
