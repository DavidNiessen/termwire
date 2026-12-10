// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The containers picker: Docker containers and Kubernetes pods on this device or a saved host,
 * opened as shells, logs and file explorers. Against the mock core (`src/lib/ipc/mockContainers.ts`:
 * a Compose project `shop`, `redis-cache` and an exited container; two kube contexts).
 */
import { expect, test, type Page } from '@playwright/test';

test.beforeEach(async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'the picker is the same on every layout');
  await page.addInitScript(() => {
    Object.freeze(Object.prototype);
  });
  await page.goto('/?platform=linux');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
});

const text = (page: Page) =>
  page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());

const tabs = (page: Page) => page.getByRole('tablist', { name: 'Tabs' });
const picker = (page: Page) => page.getByRole('dialog', { name: 'Containers' });

/** Opens the picker from the command palette. */
async function openPicker(page: Page) {
  await page.getByRole('button', { name: 'Command palette' }).first().click();
  await page.locator('[cmdk-input]').fill('containers');
  await page.getByRole('option', { name: 'Containers…' }).click();
  await expect(picker(page)).toBeVisible();
}

test('opens shells, files and logs of Docker containers on this device', async ({ page }) => {
  await openPicker(page);
  const dialog = picker(page);
  await expect(dialog.getByLabel('Look on')).toHaveValue('local');
  await expect(dialog.getByText('shop-web-1', { exact: true })).toBeVisible();
  await expect(dialog.getByText('redis-cache', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('heading', { name: /^shop/ })).toBeVisible();
  // An exited container has logs, but no shell and no files.
  await expect(dialog.getByRole('button', { name: 'Shell in shop-migrate-1' })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Files of shop-migrate-1' })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Logs of shop-migrate-1' })).toBeEnabled();
  // Podman is not installed: not worth a word while Docker works.
  await expect(dialog.getByText('Podman', { exact: true })).toHaveCount(0);

  // The filter.
  await dialog.getByRole('searchbox', { name: 'Filter containers and pods' }).fill('redis');
  await expect(dialog.getByText('shop-web-1', { exact: true })).toHaveCount(0);
  await expect(dialog.getByText('redis-cache', { exact: true })).toBeVisible();
  await dialog.getByRole('searchbox', { name: 'Filter containers and pods' }).fill('');

  // A shell: a terminal tab named after the container, at root's prompt.
  await dialog.getByRole('button', { name: 'Shell in shop-api-1' }).click();
  await expect(dialog).toBeHidden();
  await expect(tabs(page).getByRole('tab', { name: /^shop-api-1/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('root@shop-api-1:/#');

  // Its files, in a file explorer.
  await openPicker(page);
  await picker(page).getByRole('button', { name: 'Files of shop-api-1' }).click();
  const files = page
    .locator('section[data-explorer-pane]')
    .filter({ visible: true })
    .getByRole('listbox', { name: 'Files' });
  await expect(files.getByRole('option', { name: /^app/ })).toBeVisible();
  await expect(files.getByRole('option', { name: /^etc/ })).toBeVisible();

  // The logs of another one, followed in a terminal tab.
  await openPicker(page);
  await picker(page).getByRole('button', { name: 'Logs of shop-web-1' }).click();
  await expect(tabs(page).getByRole('tab', { name: /^shop-web-1 logs/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('Starting shop-web-1');
});

test('lists Kubernetes pods by context and namespace', async ({ page }) => {
  await openPicker(page);
  const dialog = picker(page);
  await expect(dialog.getByLabel('Context')).toHaveValue('kind-dev');
  await expect(dialog.getByLabel('Namespace')).toHaveValue('shop');
  await expect(dialog.getByText('worker-0', { exact: true })).toBeVisible();
  await expect(dialog.getByText('coredns-5d78c9869d-8k2lm')).toHaveCount(0);

  // All namespaces.
  await dialog.getByLabel('Namespace').selectOption({ label: 'All namespaces' });
  await expect(dialog.getByText('coredns-5d78c9869d-8k2lm', { exact: true })).toBeVisible();

  // A context whose namespaces may not be listed: one is typed.
  await dialog.getByLabel('Context').selectOption('prod-eu');
  await expect(dialog.getByRole('textbox', { name: 'Namespace' })).toHaveValue('team-a');
  await expect(dialog.getByText('billing-6f7c9d8b4-qq7wz', { exact: true })).toBeVisible();
  await dialog.getByLabel('Context').selectOption('kind-dev');

  // The sidecar of a pod with two containers.
  const pod = 'api-7d9f8b6c5d-x2kqp';
  await dialog.getByLabel(`Container of ${pod}`).selectOption('envoy');
  await dialog.getByRole('button', { name: `Shell in ${pod}/envoy` }).click();
  await expect(tabs(page).getByRole('tab', { name: new RegExp(`^${pod}/envoy`) })).toBeVisible();
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain(`root@${pod}/envoy:/#`);
});

test('opens from a host, where Docker runs through sudo', async ({ page }) => {
  await page
    .getByRole('button', { name: /api-prod-eu-1/ })
    .first()
    .click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Containers…' }).click();
  const dialog = picker(page);
  await expect(dialog.getByLabel('Look on')).toHaveValue(/^host:/);
  await expect(dialog.getByText('shop-web-1', { exact: true })).toBeVisible();
  await expect(dialog.getByText('sudo', { exact: true }).first()).toBeVisible();
  // No cluster there.
  await expect(dialog.getByLabel('Context')).toHaveCount(0);
});
