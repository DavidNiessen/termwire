// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Nested corners: a control that sits close inside a rounded box (a button in a pane's header, a
 * row of a menu) is inset the same on both sides of the box's corner and rounded the box's
 * radius minus that inset, so the gap between them keeps one width around the corner
 * (`--radius-bar`, `--radius-menu-item` … in styles/index.css).
 */
import { expect, test, type Page } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/?platform=linux');
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('button', { name: /api-prod-eu-1/ }).first()).toBeVisible();
});

interface Misfit {
  el: string;
  box: string;
  corner: string;
  radius: number;
  outer: number;
  insetX: number;
  insetY: number;
}

/**
 * The rounded elements on screen that sit in the corner of a rounded box closer than `tight`
 * px, with insets that differ or a radius off the concentric one by more than a pixel.
 */
function misfits(page: Page, tight = 5): Promise<Misfit[]> {
  return page.evaluate((tight) => {
    const drawn = (cs: CSSStyleDeclaration) =>
      !/^(transparent|rgba\(0, 0, 0, 0\))$/.test(cs.backgroundColor) ||
      parseFloat(cs.borderTopWidth) > 0 ||
      cs.boxShadow !== 'none' ||
      cs.overflow !== 'visible';
    const name = (el: Element) =>
      [
        el.tagName.toLowerCase(),
        ...['role', 'aria-label', 'data-view'].map((k) =>
          el.getAttribute(k) ? `[${k}=${el.getAttribute(k)}]` : '',
        ),
      ].join('');
    const corners = [
      ['TopLeft', (r: DOMRect, a: DOMRect) => [r.left - a.left, r.top - a.top]],
      ['TopRight', (r: DOMRect, a: DOMRect) => [a.right - r.right, r.top - a.top]],
      ['BottomLeft', (r: DOMRect, a: DOMRect) => [r.left - a.left, a.bottom - r.bottom]],
      ['BottomRight', (r: DOMRect, a: DOMRect) => [a.right - r.right, a.bottom - r.bottom]],
    ] as const;
    const out: Misfit[] = [];
    for (const el of document.querySelectorAll('body *')) {
      const r = el.getBoundingClientRect();
      if (r.width < 8 || r.height < 8) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none') continue;
      for (const [corner, inset] of corners) {
        const radius = parseFloat(cs.getPropertyValue(`border-${kebab(corner)}-radius`));
        // Pills and circles have no corner to match.
        if (!(radius > 0) || radius >= Math.min(r.width, r.height) / 2 - 0.5) continue;
        for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
          const acs = getComputedStyle(a);
          const outerRadius = parseFloat(acs.getPropertyValue(`border-${kebab(corner)}-radius`));
          if (!(outerRadius > 0) || !drawn(acs)) continue;
          const border = parseFloat(acs.borderTopWidth) || 0;
          const [x, y] = inset(r, a.getBoundingClientRect()).map((d) => d - border);
          const outer = outerRadius - border;
          if (x >= -0.5 && y >= -0.5 && Math.min(x, y) < tight && Math.max(x, y) < outer) {
            const ideal = Math.max(0, outer - Math.max(x, y));
            if (Math.abs(x - y) > 1 || Math.abs(radius - ideal) > 1)
              out.push({
                el: name(el),
                box: name(a),
                corner,
                radius,
                outer,
                insetX: x,
                insetY: y,
              });
          }
          break;
        }
      }
    }
    return out;
    function kebab(s: string) {
      return s.replace(/[A-Z]/g, (c, i: number) => (i ? '-' : '') + c.toLowerCase());
    }
  }, tight);
}

test('the explorer, pane headers and status line fit the pane corners', async ({ page }) => {
  await page.keyboard.press('Control+Shift+t');
  await page.locator('.xterm-helper-textarea').first().focus();
  await page.keyboard.type('cd Projects/site\ntw open app.ts\n');
  await expect(page.locator('[data-doc-tab][aria-selected="true"]').first()).toBeVisible();
  const explorer = page.getByRole('button', { name: 'Project explorer', exact: true });
  if (await explorer.isVisible()) await explorer.click();
  await expect(page.locator('[data-explorer] [role="tab"]').first()).toBeVisible();
  expect(await misfits(page)).toEqual([]);
});

test('menu rows fit the menu', async ({ page }) => {
  await page.getByRole('button', { name: 'More options' }).first().click();
  await expect(page.getByRole('menu')).toBeVisible();
  expect(await misfits(page)).toEqual([]);
});
