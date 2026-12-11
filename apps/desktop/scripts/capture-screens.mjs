// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Regenerates the product screenshots: docs/public/screens/*.webp for the website and
 * .github/screenshots/*.png for the README. Every scene runs against the in-browser mock
 * backend with a clock that starts at the same time, so each run shows the same hosts, files,
 * output and dates.
 *
 * Start the mock UI first, then run the script from anywhere:
 *
 *   cd apps/desktop && VITE_MOCK_IPC=1 pnpm exec vite --port 1420 --strictPort
 *   node apps/desktop/scripts/capture-screens.mjs
 *
 * `TERMWIRE_URL` points it at another server (default http://localhost:1420), and
 * `PW_CHROMIUM_PATH` at a Chromium to use instead of Playwright's own (as in the e2e config).
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { chromium } from '@playwright/test';

const BASE = (process.env.TERMWIRE_URL ?? 'http://localhost:1420').replace(/\/$/, '');
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const DOCS = join(ROOT, 'docs/public/screens');
/** Where the hero's floating interface parts and its chips' anchors are (see `heroScene`). */
const HERO_SCENE = join(ROOT, 'docs/.vitepress/theme/components/home/heroScene.json');
/** Where the parts the website's app tour frames are in its screenshots (see `hotspot`). */
const TOUR_HOTSPOTS = join(ROOT, 'docs/.vitepress/theme/components/home/tourHotspots.json');
const README = join(ROOT, '.github/screenshots');
/** The website's phone mockup, which the README's phone picture uses too (see `composePhones`). */
const PHONE_MOCKUP = join(ROOT, 'docs/.vitepress/theme/components/phone');
/** Where the colours the phone mockup extends above and below each phone shot are kept. */
const PHONE_STRIPS = join(PHONE_MOCKUP, 'shots.json');
/** The website's interface font, for the phone mockup's status bar in the README picture. */
const INTER = join(
  ROOT,
  'docs/node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2',
);

/**
 * The mock shell prints dates (e.g. "Last login"); a clock that starts here keeps them the same.
 * It keeps running: Termwire waits for a quiet prompt before it loads shell integration.
 */
const NOW = new Date('2026-11-27T23:49:32Z');
/**
 * After the first prompt, the app sets up shell integration and loads the shell's commands.
 * Typing before that leaves known commands uncoloured or underlined as unknown.
 */
const SHELL_READY_MS = 2000;
const WEBP_QUALITY = 0.9;
const WEBP_MAX_BYTES = 350 * 1024;

/**
 * Website images: 2000×1250, and 786×1518 for phones (an iPhone 15's app area between the status
 * bar and the home indicator, which the site's phone mockup draws itself). README: 2880×1800.
 */
const DESKTOP_DOCS = { viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1.25 };
const DESKTOP_README = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 };
const PHONE = { viewport: { width: 393, height: 759 }, isMobile: true, hasTouch: true };

/** Hosts whose mock shells have shell integration, so every command becomes a block. */
const WORKSPACE_HOSTS = ['router', 'nas', 'db-prod-eu-1', 'web-staging'];
/** The project the editor scenes open: a git repository with changes (src/lib/ipc/mockFs.ts). */
const PROJECT = 'Projects/site';

/*
 * The hero lifts parts of each screen off the window. For each part: a CSS selector, its height
 * above the window (px at full size) and how much that height varies between repeated matches.
 */
const TERMINAL_LIFTS = [
  { sel: 'header.drag-region', z: 16 },
  // The failed command's block.
  { sel: '[data-testid="block-card"][data-failed]', z: 34 },
  { sel: '[data-testid="autocomplete"]', z: 64 },
];
const EDITOR_LIFTS = [
  { sel: 'header.drag-region', z: 16 },
  // The explorer's whole column: its pane is drawn by a box around the explorer itself.
  { sel: '[data-region="explorer"]', z: 26, radiusOf: '.rounded-pane' },
  { sel: '[data-editor-pane] [data-pane-header]', z: 40 },
  { sel: '[data-editor-pane] footer[aria-label="Status bar"]', z: 48 },
];
const HOSTS_LIFTS = [
  { sel: 'header.drag-region', z: 16 },
  { sel: 'nav.bg-sidebar', z: 22 },
  { sel: 'main header.flex-wrap > div:last-child', z: 34 },
  // The omnibox with its search icon and Connect button, rounded like the field inside it.
  { sel: 'form:has(> input[aria-label^="Find a host"])', z: 48, radiusOf: 'input' },
  { sel: 'main button[class*="rounded-[var(--radius-card)]"]', z: 26, step: 9 },
];
/*
 * The parts of each hero screen its chips point at: a CSS selector and which of its matches on
 * screen (`nth`, from the end when negative). The website places each chip by its part's box.
 */
const TERMINAL_ANCHORS = {
  failed: { sel: '[data-testid="block-card"][data-failed]' },
  context: { sel: '[data-testid="block-card"]:not([data-failed]) .vp-card-head' },
  autocomplete: { sel: '[data-testid="autocomplete"]' },
  ghost: { sel: '[data-testid="ghost-text"]' },
};
const EDITOR_ANCHORS = {
  opened: { sel: '[data-testid="block-card"]', nth: -1 },
  editor: { sel: '[data-editor-pane]' },
  explorer: { sel: '[data-region="explorer"]' },
  blame: { sel: '[data-editor-pane] .tw-git-blame' },
  status: { sel: '[data-editor-pane] footer[aria-label="Status bar"]' },
};
const HOSTS_ANCHORS = {
  vault: { sel: 'nav.bg-sidebar' },
  omnibox: { sel: 'form:has(> input[aria-label^="Find a host"])' },
  groups: { sel: 'main button[class*="rounded-[var(--radius-card)]"]', nth: 2 },
  hosts: { sel: 'main button[class*="rounded-[var(--radius-card)]"]', nth: -1 },
};

const written = [];
/** The app tour's parts, by screenshot, as the scenes note them (`hotspot`). */
const hotspots = {};
/** Whether the scenes being shot are the website's, whose app tour frames `hotspots`. */
let noteHotspots = false;
/** The browser of the current scale factor (see `withScale`). */
let browser;

// Sharper phones for the README, where each one is drawn about 1.16 times as large.
const phones = await withScale(3, () =>
  Promise.all([
    capture({ ...PHONE, deviceScaleFactor: 3 }, hostsScene),
    capture({ ...PHONE, deviceScaleFactor: 3 }, phoneTerminalScene),
  ]),
);

await withScale(DESKTOP_DOCS.deviceScaleFactor, async () => {
  noteHotspots = true;
  await desktopScenes(DESKTOP_DOCS, (name, png) => saveWebp(name, png));
  noteHotspots = false;
  await writeFile(TOUR_HOTSPOTS, `${JSON.stringify(hotspots, null, 2)}\n`);
  written.push(relative(ROOT, TOUR_HOTSPOTS));
  // Website only: the hero's three screens, each with a clean plate, its floating parts and
  // where its chips point.
  const heroScenes = {};
  for (const [name, scene, specs, anchors] of [
    ['terminal-pro', terminalProScene, TERMINAL_LIFTS, TERMINAL_ANCHORS],
    ['editor-pro', editorSplitScene, EDITOR_LIFTS, EDITOR_ANCHORS],
    ['hosts', async (page) => page, HOSTS_LIFTS, HOSTS_ANCHORS],
  ]) {
    const hero = await capture(DESKTOP_DOCS, async (page) =>
      heroScene(await scene(page), specs, anchors),
    );
    await saveWebp(name, hero.full);
    await saveWebp(`${name}-base`, hero.base);
    heroScenes[name] = { lifts: hero.lifts, anchors: hero.anchors };
  }
  await writeFile(HERO_SCENE, `${JSON.stringify(heroScenes, null, 2)}\n`);
  written.push(relative(ROOT, HERO_SCENE));
});

await withScale(2, async () => {
  await desktopScenes(DESKTOP_README, (name, png) =>
    savePng(join(README, `${name === 'agent' ? 'agent-approval' : name}.png`), png),
  );
  const phone = { ...PHONE, deviceScaleFactor: 2 };
  const strips = {};
  for (const [name, scene] of [
    ['phone-hosts', hostsScene],
    ['phone-terminal', phoneTerminalScene],
    ['phone-editor', phoneEditorScene],
  ]) {
    const png = await capture(phone, scene);
    await saveWebp(name, png);
    strips[name] = await edgeStrips(png);
  }
  await writeFile(PHONE_STRIPS, `${JSON.stringify(strips, null, 2)}\n`);
  written.push(relative(ROOT, PHONE_STRIPS));
  await savePng(join(README, 'phones.png'), await composePhones(phones));
});

for (const line of written) console.log(line);

/**
 * Runs `fn` with a browser whose screen has `scale` device pixels per CSS pixel. Contexts
 * emulate the same factor: when the emulated factor differs from the real one, xterm's WebGL
 * renderer sizes its canvas for the wrong one and draws the terminal text too large.
 */
async function withScale(scale, fn) {
  browser = await chromium.launch({
    args: [`--force-device-scale-factor=${scale}`],
    ...(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {}),
  });
  try {
    return await fn();
  } finally {
    await browser.close();
  }
}

/** The hosts, terminal, agent, workspace and editor images at the size of `options`. */
async function desktopScenes(options, save) {
  await save('hosts', await capture(options, hostsScene));
  const [terminal, agent] = await capture(options, terminalAndAgentScene);
  await save('terminal', terminal);
  await save('agent', agent);
  await save('workspace', await capture(options, workspaceScene));
  await save('editor', await capture(options, editorGitScene));
}

// Scenes. Each gets an unlocked app and returns one or more PNG buffers.

async function hostsScene(page) {
  await hotspot(page, 'hosts', 'form:has(> input[aria-label^="Find a host"])', 'input');
  return shot(page);
}

async function terminalAndAgentScene(page) {
  await openHost(page, 'router');
  await run(page, ['uname -a', 'systemctl status nginx', 'df -h', 'ls']);
  await page.getByRole('button', { name: 'Side panel', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Side panel' });
  await panel.getByRole('heading', { name: 'Snippets' }).waitFor();
  await panel.getByText('Disk usage').first().waitFor();
  await hotspot(page, 'terminal', '[data-region="sidePanel"]', '.rounded-pane');
  const terminal = await shot(page);

  await page.evaluate(() => window.__mockAgentRequest('systemctl restart nginx'));
  await page.getByRole('dialog').getByText('systemctl restart nginx').waitFor();
  await hotspot(page, 'agent', '[role="dialog"]');
  return [terminal, await shot(page)];
}

/** Four servers in one tab, with broadcast input typing each command into all of them. */
async function workspaceScene(page) {
  await page.keyboard.press('Meta+Shift+N');
  const dialog = page.getByRole('dialog', { name: 'New tab' });
  for (const host of WORKSPACE_HOSTS) {
    await dialog.getByRole('checkbox', { name: `Select ${host}`, exact: true }).check();
  }
  await dialog.getByRole('button', { name: /^Create workspace/ }).click();
  await dialog.waitFor({ state: 'hidden' });
  await page.waitForFunction(
    (hosts) => hosts.every((h) => (window.__terminalText?.() ?? '').includes(`Welcome to ${h}`)),
    WORKSPACE_HOSTS,
    { timeout: 15_000 },
  );
  await acceptShellIntegration(page);
  await waitForPrompt(page);
  await page.waitForTimeout(SHELL_READY_MS);

  await page.getByRole('button', { name: 'Broadcast input', exact: true }).click();
  await page.locator('.xterm-helper-textarea').first().focus();
  for (const command of ['uptime', 'df -h']) {
    const before = await blocks(page);
    await page.keyboard.type(`${command}\r`);
    await waitForBlocks(page, before + WORKSPACE_HOSTS.length);
  }
  await hotspot(page, 'workspace', 'button[aria-label="Broadcast input"]');
  return shot(page);
}

/**
 * The terminal at work: command blocks (one failed) under Termwire's prompt, syntax
 * highlighting, and the autocomplete popup open on a half-typed git command.
 */
async function terminalProScene(page) {
  await openHost(page, 'router');
  // Enough commands to fill the screen; a mistyped one fails, as the hero's chip says.
  await run(page, [
    'uptime',
    'uname -a',
    'systemctl status nginx',
    'sytemctl restart nginx',
    'df -h',
    'ls',
  ]);
  await page.keyboard.type('git ch');
  await page
    .getByTestId('autocomplete')
    .getByRole('option', { name: /checkout/ })
    .waitFor();
  // The inline suggestion (the rest of `checkout`, in grey) and the prompt's chips above it.
  await page.getByTestId('ghost-text').waitFor();
  await page.locator('[data-testid="prompt-chips"]:visible').last().waitFor();
  // Let the terminal's canvas catch up with the scroll the new prompt caused.
  await page.waitForTimeout(800);
  return page;
}

/**
 * A local terminal in a git project, two of its files opened with `tw open` as an editor pane
 * beside it, and the project explorer on the left.
 */
async function editorSplitScene(page) {
  await page.keyboard.press('Meta+t');
  await waitForPrompt(page);
  await page.waitForTimeout(SHELL_READY_MS);
  await run(page, ['uptime', 'df -h', `cd ${PROJECT}`, 'ls']);
  for (const file of ['style.css', 'app.ts']) await twOpen(page, file);
  await page.getByRole('button', { name: 'Project explorer', exact: true }).click();
  const explorer = page.getByRole('complementary', { name: 'Project explorer' });
  await explorer.getByRole('tree', { name: 'Files' }).getByText('app.ts').waitFor();
  // A little more room for the code than for the terminal.
  const divider = await page.getByRole('separator', { name: 'Resize panes' }).boundingBox();
  const { width } = page.viewportSize();
  const y = divider.y + divider.height / 2;
  await page.mouse.move(divider.x + divider.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(divider.x - width * 0.08, y, { steps: 8 });
  await page.mouse.up();
  // The line's blame note, which one of the hero's chips points at.
  await page.locator('[data-editor-pane] .tw-git-blame').first().waitFor();
  return page;
}

/** The same split with the explorer's source control view: staged and unstaged changes. */
async function editorGitScene(page) {
  await editorSplitScene(page);
  const explorer = page.getByRole('complementary', { name: 'Project explorer' });
  await explorer.getByRole('tab', { name: /^Source control/ }).click();
  await page.getByRole('tree', { name: 'Changes' }).getByText('TODO.md').waitFor();
  await explorer.getByRole('textbox').first().fill('Show the latency of each check');
  await hotspot(page, 'editor', '[data-region="explorer"]', '.rounded-pane');
  return shot(page);
}

/**
 * Where the parts `list` names are on the page, in the website images' pixels: for each,
 * every match on screen, with its corners (its own, or those of the element inside it that
 * `radiusOf` names, which draws its shape) and its height above the window (`z`, stepped by
 * `step` between repeated matches).
 */
function measure(page, list) {
  return page.evaluate(
    ([parts, k]) =>
      parts.flatMap(({ sel, z = 0, step = 0, radiusOf }) =>
        [...document.querySelectorAll(sel)]
          .map((el) => [el, el.getBoundingClientRect()])
          // Only parts on screen (cards scrolled away and hidden panes are left out).
          .filter(([, r]) => r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight)
          .map(([el, r], i) => {
            const shape = (radiusOf && el.querySelector(radiusOf)) || el;
            const own = parseFloat(getComputedStyle(shape).borderTopLeftRadius) || 0;
            return {
              x: Math.round(r.x * k),
              y: Math.round(r.y * k),
              w: Math.round(r.width * k),
              h: Math.round(r.height * k),
              r: Math.round(Math.min(own, r.height / 2) * k),
              z: z + (i % 3) * step,
            };
          }),
      ),
    [list, DESKTOP_DOCS.deviceScaleFactor],
  );
}

/**
 * Notes where the part the website's app tour frames in screenshot `name` is (see
 * `TOUR_HOTSPOTS`), as the scene is shot. Only the website's images keep them.
 */
async function hotspot(page, name, sel, radiusOf) {
  if (!noteHotspots) return;
  const [box] = await measure(page, [{ sel, radiusOf }]);
  if (!box) throw new Error(`no ${sel} on the ${name} screen`);
  const { x, y, w, h, r } = box;
  hotspots[name] = { x, y, w, h, r };
}

/**
 * The boxes of the parts in `anchors` (see TERMINAL_ANCHORS), in image pixels, by name.
 */
async function anchorBoxes(page, anchors) {
  const boxes = await page.evaluate(
    ([list, k]) =>
      Object.fromEntries(
        Object.entries(list).map(([name, { sel, nth = 0 }]) => {
          const shown = [...document.querySelectorAll(sel)]
            .map((el) => el.getBoundingClientRect())
            .filter((r) => r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight);
          const r = shown.at(nth);
          if (!r) return [name, null];
          const box = { x: r.x, y: r.y, w: r.width, h: r.height };
          return [
            name,
            Object.fromEntries(Object.entries(box).map(([a, v]) => [a, Math.round(v * k)])),
          ];
        }),
      ),
    [anchors, DESKTOP_DOCS.deviceScaleFactor],
  );
  for (const [name, box] of Object.entries(boxes)) {
    if (!box) throw new Error(`no ${anchors[name].sel} on screen for the hero's ${name} chip`);
  }
  return boxes;
}

/**
 * The scene as it is (`full`), the same scene with the parts in `specs` hidden so the window's
 * own background shows where they were (`base`), where each part is, in image pixels, and the
 * boxes of the parts the chips point at (`anchors`).
 */
async function heroScene(page, specs, anchors) {
  const lifts = await measure(page, specs);
  const anchorsAt = await anchorBoxes(page, anchors);
  const full = await shot(page);
  await page.evaluate(
    (sels) =>
      sels.forEach((sel) =>
        document.querySelectorAll(sel).forEach((el) => (el.style.visibility = 'hidden')),
      ),
    specs.map((s) => s.sel),
  );
  const base = await shot(page);
  return { full, base, lifts, anchors: anchorsAt };
}

async function phoneTerminalScene(page) {
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .tap();
  await waitForPrompt(page);
  await page.waitForTimeout(SHELL_READY_MS);
  await run(page, ['uptime', 'ls']);
  return shot(page);
}

/** The editor on a phone: a file on the server, opened from its terminal with `tw open`. */
async function phoneEditorScene(page) {
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .tap();
  await waitForPrompt(page);
  await page.waitForTimeout(SHELL_READY_MS);
  await twOpen(page, 'app/server.js');
  return shot(page);
}

// Helpers.

/** Opens a new page in a fresh context with `options`, unlocks the vault and runs `scene`. */
async function capture(options, scene) {
  const context = await browser.newContext({
    ...options,
    colorScheme: 'dark',
    reducedMotion: 'reduce',
    locale: 'en-US',
    timezoneId: 'UTC',
  });
  try {
    await context.clock.install({ time: NOW });
    const page = await context.newPage();
    // `platform=macos` shows ⌘ shortcuts and no Windows or Linux window buttons; phones are
    // iPhones (a narrow macOS window keeps a bar to move it by, which a phone does not have).
    // `prompt=termwire` has the mock shell use Termwire's prompt, as the app does by default.
    const platform = options.isMobile ? 'ios' : 'macos';
    await page.goto(`${BASE}/?platform=${platform}&prompt=termwire`);
    await page.getByLabel('Master password').fill('password');
    await page.getByRole('button', { name: 'Unlock', exact: true }).click();
    await page
      .getByRole('button', { name: /api-prod-eu-1/ })
      .first()
      .waitFor();
    // The terminal measures its cells once: with the font still loading, the text comes out
    // spaced as wide as the fallback font's letters.
    await page.evaluate(() =>
      Promise.all(['400', '700'].map((w) => document.fonts.load(`${w} 16px "JetBrains Mono"`))),
    );
    return await scene(page);
  } finally {
    await context.close();
  }
}

/** Opens a session to `host` from its card in the hosts grid and waits for its prompt. */
async function openHost(page, host) {
  await page
    .getByRole('button', { name: new RegExp(host) })
    .first()
    .dblclick();
  await acceptShellIntegration(page);
  await waitForPrompt(page);
  await page.waitForTimeout(SHELL_READY_MS);
}

/** Answers "Enable shell integration for …?" for every host that asks. */
async function acceptShellIntegration(page) {
  const dialog = page.getByRole('dialog', { name: /^Enable shell integration for/ });
  for (;;) {
    try {
      await dialog.waitFor({ timeout: 2_500 });
    } catch {
      return;
    }
    await dialog.getByRole('button', { name: 'Enable', exact: true }).click();
    await page.waitForTimeout(300);
  }
}

/** Types `commands` into the first terminal, each after the previous one finished. */
async function run(page, commands) {
  for (const command of commands) {
    // Opening a session focuses it, but not reliably in every headless Chromium, and a file
    // opened with `tw open` takes the keyboard.
    await page.locator('.xterm-helper-textarea').first().focus();
    const before = await blocks(page);
    await page.keyboard.type(`${command}\r`);
    await waitForBlocks(page, before + 1);
  }
}

/** `tw open FILE` in the first terminal; waits until the file shows and has the keyboard. */
async function twOpen(page, file) {
  await run(page, [`tw open ${file}`]);
  const name = file.split('/').pop();
  await page
    .locator('[data-doc-tab][aria-selected="true"]:visible', { hasText: name })
    .first()
    .waitFor();
  await page.waitForFunction(() => Boolean(document.activeElement?.closest('.monaco-editor')));
}

/** How many finished command blocks there are. */
function blocks(page) {
  return page.locator('[data-testid="block-card"]').count();
}

/** Waits until there are at least `count` finished command blocks. */
async function waitForBlocks(page, count) {
  await page.waitForFunction(
    (c) => document.querySelectorAll('[data-testid="block-card"]').length >= c,
    count,
    { timeout: 15_000 },
  );
}

/**
 * Waits until a terminal shows Termwire's prompt (its chips show where you type): in the
 * terminal itself, or on the block view's surface drawn over it (which hides the terminal's own).
 */
async function waitForPrompt(page) {
  await page.locator('[data-testid="prompt-chips"]:visible').first().waitFor();
}

/** Parks the pointer, waits for fonts, transitions and a repaint, and takes a screenshot. */
async function shot(page) {
  const { width, height } = page.viewportSize();
  await page.mouse.move(width - 2, height - 2);
  await page.evaluate(async () => {
    await document.fonts.ready;
    const finite = document.getAnimations().filter((a) => {
      const end = a.effect?.getComputedTiming().endTime;
      return typeof end === 'number' && Number.isFinite(end);
    });
    await Promise.all(finite.map((a) => a.finished.catch(() => undefined)));
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
  // Lets debounced UI (tooltips, toasts, xterm's renderer, git status) catch up.
  await page.waitForTimeout(600);
  return page.screenshot({ animations: 'disabled', caret: 'initial' });
}

/**
 * The README image of two phones side by side, the hosts list and a terminal session, in the
 * website's phone mockup (docs/.vitepress/theme/components/phone).
 */
async function composePhones(shots) {
  const { phoneMarkup } = await import(pathToFileURL(join(PHONE_MOCKUP, 'mockup.js')).href);
  const css = await readFile(join(PHONE_MOCKUP, 'mockup.css'), 'utf8');
  const font = (await readFile(INTER)).toString('base64');
  const phones = await Promise.all(
    shots.map(async (png) => {
      const { top, bottom } = await edgeStrips(png);
      const src = `data:image/png;base64,${png.toString('base64')}`;
      return `<div class="tw-phone" style="--top: ${top}; --bottom: ${bottom}">${phoneMarkup({ src, lazy: false })}</div>`;
    }),
  );
  const page = await browser.newPage({ ...DESKTOP_README });
  try {
    await page.setContent(`<!doctype html>
      <style>
        @font-face {
          font-family: 'Inter Variable';
          font-weight: 100 900;
          src: url(data:font/woff2;base64,${font}) format('woff2');
        }
        ${css}
        :root { --font-sans: 'Inter Variable', system-ui, sans-serif; }
        html, body { margin: 0; height: 100%; }
        /* The Basalt window frame behind two of its panes' worth of phone. */
        body {
          display: flex; align-items: center; justify-content: center; gap: 88px;
          background: #0c0e12;
        }
        .tw-phone { width: 396px; }
      </style>
      ${phones.join('')}`);
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all([...document.images].map((img) => img.decode()));
    });
    return await page.screenshot();
  } finally {
    await page.close();
  }
}

/**
 * The colours of `png`'s first and last pixel rows as CSS backgrounds (`top`, `bottom`), which
 * the phone mockup extends into its status bar and home strip: one colour where a row is even,
 * a gradient through its segments where it is not.
 */
async function edgeStrips(png) {
  const page = await browser.newPage();
  try {
    return await page.evaluate(
      async (data) => {
        const img = new Image();
        img.src = data;
        await img.decode();
        const { naturalWidth: w, naturalHeight: h } = img;
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0);
        const SEGMENTS = 16;
        const rgb = (c) => `rgb(${c.join(' ')})`;
        const close = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 2);
        const strip = (y) => {
          const row = ctx.getImageData(0, y, w, 1).data;
          const stops = [];
          for (let s = 0; s < SEGMENTS; s++) {
            const from = Math.floor((s * w) / SEGMENTS);
            const to = Math.floor(((s + 1) * w) / SEGMENTS);
            const sum = [0, 0, 0];
            for (let x = from; x < to; x++) for (let c = 0; c < 3; c++) sum[c] += row[x * 4 + c];
            const colour = sum.map((v) => Math.round(v / (to - from)));
            const at = Math.round(((from + to) / 2 / w) * 1000) / 10;
            // Keeps a stop only where the colour changes, plus the last stop of an even run.
            const prev = stops.at(-1);
            if (prev && close(prev.colour, colour)) {
              if (stops.length > 1 && close(stops.at(-2).colour, colour)) stops.pop();
            }
            stops.push({ colour, at });
          }
          if (stops.every((s) => close(s.colour, stops[0].colour))) return rgb(stops[0].colour);
          return `linear-gradient(90deg, ${stops.map((s) => `${rgb(s.colour)} ${s.at}%`).join(', ')})`;
        };
        return { top: strip(0), bottom: strip(h - 1) };
      },
      `data:image/png;base64,${png.toString('base64')}`,
    );
  } finally {
    await page.close();
  }
}

async function savePng(file, png) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, png);
  written.push(`${relative(ROOT, file)}  ${png.length} bytes`);
}

/** Encodes `png` as WebP in the browser (no image library needed) and saves it. */
async function saveWebp(name, png) {
  const page = await browser.newPage();
  try {
    let quality = WEBP_QUALITY;
    for (;;) {
      const url = await page.evaluate(
        async ([data, q]) => {
          const img = new Image();
          img.src = data;
          await img.decode();
          const canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          canvas.getContext('2d').drawImage(img, 0, 0);
          return canvas.toDataURL('image/webp', q);
        },
        [`data:image/png;base64,${png.toString('base64')}`, quality],
      );
      if (!url.startsWith('data:image/webp;')) throw new Error('this browser cannot encode WebP');
      const webp = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
      if (webp.length <= WEBP_MAX_BYTES || quality <= 0.5) {
        const file = join(DOCS, `${name}.webp`);
        await mkdir(DOCS, { recursive: true });
        await writeFile(file, webp);
        written.push(`${relative(ROOT, file)}  ${webp.length} bytes (quality ${quality})`);
        return;
      }
      quality = Math.round((quality - 0.1) * 10) / 10;
    }
  } finally {
    await page.close();
  }
}
