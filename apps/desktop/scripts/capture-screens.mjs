// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Regenerates the product screenshots: docs/public/screens/*.webp for the website and
 * .github/screenshots/*.png for the README. Every scene runs against the in-browser mock
 * backend with a fixed clock, so each run shows the same hosts, output and dates.
 *
 * Start the mock UI first, then run the script from anywhere:
 *
 *   cd apps/desktop && VITE_MOCK_IPC=1 pnpm exec vite --port 1420 --strictPort
 *   node apps/desktop/scripts/capture-screens.mjs
 *
 * `TERMWIRE_URL` points it at another server (default http://localhost:1420), and
 * `PW_CHROMIUM_PATH` at a Chromium to use instead of Playwright's own (as in the e2e config).
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from '@playwright/test';

const BASE = (process.env.TERMWIRE_URL ?? 'http://localhost:1420').replace(/\/$/, '');
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const DOCS = join(ROOT, 'docs/public/screens');
/** Where the hero's floating interface parts are described (see `heroScene`). */
const HERO_LIFTS = join(ROOT, 'docs/.vitepress/theme/components/home/heroLifts.json');
const README = join(ROOT, '.github/screenshots');

/** The mock shell prints dates (e.g. "Last login"); a fixed clock keeps them the same. */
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

const WORKSPACE_HOSTS = ['router', 'nas', 'raspberry-pi', 'web-staging'];

/*
 * The hero lifts parts of each screen off the window. For each part: a CSS selector, its height
 * above the window (px at full size) and how much that height varies between repeated matches.
 */
const TERMINAL_LIFTS = [
  { sel: 'header.drag-region', z: 16 },
  { sel: '.vp-block-badge', z: 34, step: 6 },
  { sel: '[data-testid="autocomplete"]', z: 64 },
  { sel: '[data-testid="context-bar"]', z: 20 },
];
const HOSTS_LIFTS = [
  { sel: 'header.drag-region', z: 16 },
  { sel: 'nav.bg-sidebar', z: 22 },
  { sel: 'main header.flex-wrap > div:last-child', z: 34 },
  // The omnibox with its search icon and Connect button, a pill like the field inside it.
  { sel: 'form:has(> input[aria-label^="Find a host"])', z: 48, round: true },
  { sel: 'main button[class*="rounded-[var(--radius-card)]"]', z: 26, step: 9 },
];
const SFTP_LIFTS = [
  { sel: 'header.drag-region', z: 16 },
  { sel: 'section[data-drop-side] > header', z: 30 },
  { sel: 'section[data-drop-side] [role="option"]', z: 22, step: 7 },
];

const written = [];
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
  await desktopScenes(DESKTOP_DOCS, (name, png) => saveWebp(name, png));
  // Website only: the hero's three screens, each with a clean plate and its floating parts.
  const lifts = {};
  for (const [name, scene, specs] of [
    ['terminal-pro', terminalProScene, TERMINAL_LIFTS],
    ['hosts', async (page) => page, HOSTS_LIFTS],
    ['sftp', sftpScene, SFTP_LIFTS],
  ]) {
    const hero = await capture(DESKTOP_DOCS, async (page) => heroScene(await scene(page), specs));
    await saveWebp(name, hero.full);
    await saveWebp(`${name}-base`, hero.base);
    lifts[name] = hero.lifts;
  }
  await writeFile(HERO_LIFTS, `${JSON.stringify(lifts, null, 2)}\n`);
  written.push(relative(ROOT, HERO_LIFTS));
});

await withScale(2, async () => {
  await desktopScenes(DESKTOP_README, (name, png) =>
    savePng(join(README, `${name === 'agent' ? 'agent-approval' : name}.png`), png),
  );
  const phone = { ...PHONE, deviceScaleFactor: 2 };
  await saveWebp('phone-hosts', await capture(phone, hostsScene));
  await saveWebp('phone-terminal', await capture(phone, phoneTerminalScene));
  await saveWebp('phone-sftp', await capture(phone, phoneSftpScene));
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

/** The hosts, terminal, agent and workspace images at the size of `options`. */
async function desktopScenes(options, save) {
  await save('hosts', await capture(options, hostsScene));
  const [terminal, agent] = await capture(options, terminalAndAgentScene);
  await save('terminal', terminal);
  await save('agent', agent);
  await save('workspace', await capture(options, workspaceScene));
}

// Scenes. Each gets an unlocked app and returns one or more PNG buffers.

async function hostsScene(page) {
  return shot(page);
}

async function terminalAndAgentScene(page) {
  await openHost(page, 'router');
  await run(page, 'router', ['uname -a', 'systemctl status nginx', 'df -h', 'ls']);
  await page.getByRole('button', { name: 'Side panel', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Side panel' });
  await panel.getByRole('heading', { name: 'Snippets' }).waitFor();
  await panel.getByText('Disk usage').first().waitFor();
  const terminal = await shot(page);

  await page.evaluate(() => window.__mockAgentRequest('systemctl restart nginx'));
  await page.getByRole('dialog').getByText('systemctl restart nginx').waitFor();
  return [terminal, await shot(page)];
}

async function workspaceScene(page) {
  await page.keyboard.press('Meta+Shift+N');
  const dialog = page.getByRole('dialog', { name: 'New tab' });
  for (const host of WORKSPACE_HOSTS) {
    await dialog.getByRole('checkbox', { name: `Select ${host}`, exact: true }).check();
  }
  await dialog.getByRole('button', { name: /^Create workspace/ }).click();
  await dialog.waitFor({ state: 'hidden' });
  for (const host of WORKSPACE_HOSTS) await waitForCount(page, `deploy@${host}:~$`, 1);
  await page.waitForTimeout(SHELL_READY_MS);

  // Broadcast types each command into all four panes at once.
  await page.getByRole('button', { name: 'Broadcast input', exact: true }).click();
  await page.locator('.xterm-helper-textarea').first().focus();
  for (const command of ['uptime', 'df -h']) {
    const before = await promptCounts(page, WORKSPACE_HOSTS);
    await page.keyboard.type(`${command}\r`);
    for (const [i, host] of WORKSPACE_HOSTS.entries()) {
      await waitForCount(page, `deploy@${host}:~$`, before[i] + 1);
    }
  }
  return shot(page);
}

/**
 * The terminal at work: command blocks with their status (one failed), the context bar, syntax
 * highlighting, and the autocomplete popup open on a half-typed git command.
 */
async function terminalProScene(page) {
  await openHost(page, 'router');
  await run(page, 'router', ['uname -a', 'systemctl status nginx', 'false', 'df -h', 'ls']);
  await page.keyboard.type('git ch');
  await page
    .getByTestId('autocomplete')
    .getByRole('option', { name: /checkout/ })
    .waitFor();
  return page;
}

/** SFTP with this device on the left and a server on the right. */
async function sftpScene(page) {
  await page.getByRole('tab', { name: 'SFTP' }).click();
  await page.getByLabel('Choose a location').selectOption({ index: 2 });
  await page
    .locator('section[data-drop-side="right"]')
    .getByRole('listbox', { name: 'Files' })
    .getByRole('option', { name: /^logs/ })
    .waitFor();
  return page;
}

/**
 * The scene as it is (`full`), the same scene with the parts in `specs` hidden so the window's
 * own background shows where they were (`base`), and where each part is, in image pixels.
 */
async function heroScene(page, specs) {
  const scale = DESKTOP_DOCS.deviceScaleFactor;
  const lifts = await page.evaluate(
    ([list, k]) =>
      list.flatMap(({ sel, z, step = 0, round = false }) =>
        [...document.querySelectorAll(sel)].map((el, i) => {
          const r = el.getBoundingClientRect();
          const own = parseFloat(getComputedStyle(el).borderRadius) || 0;
          const radius = round ? r.height / 2 : Math.min(own, r.height / 2);
          return {
            x: Math.round(r.x * k),
            y: Math.round(r.y * k),
            w: Math.round(r.width * k),
            h: Math.round(r.height * k),
            r: Math.round(radius * k),
            z: z + (i % 3) * step,
          };
        }),
      ),
    [specs, scale],
  );
  const full = await shot(page);
  await page.evaluate(
    (sels) =>
      sels.forEach((sel) =>
        document.querySelectorAll(sel).forEach((el) => (el.style.visibility = 'hidden')),
      ),
    specs.map((s) => s.sel),
  );
  const base = await shot(page);
  return { full, base, lifts };
}

async function phoneTerminalScene(page) {
  await page
    .getByRole('button', { name: /router/ })
    .first()
    .tap();
  await waitForCount(page, 'Welcome to router', 1);
  await run(page, 'router', ['uptime', 'ls']);
  return shot(page);
}

/** SFTP on a phone: a server's files, one pane at a time. */
async function phoneSftpScene(page) {
  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('button', { name: /SFTP/ })
    .tap();
  await page.getByLabel('Choose a location').selectOption({ index: 2 });
  await page
    .getByRole('listbox', { name: 'Files' })
    .getByRole('option', { name: /^logs/ })
    .waitFor();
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
    await context.clock.setFixedTime(NOW);
    const page = await context.newPage();
    // `platform=macos` shows ⌘ shortcuts and no Windows or Linux window buttons.
    await page.goto(`${BASE}/?platform=macos`);
    await page.getByLabel('Master password').fill('password');
    await page.getByRole('button', { name: 'Unlock', exact: true }).click();
    await page
      .getByRole('button', { name: /api-prod-eu-1/ })
      .first()
      .waitFor();
    return await scene(page);
  } finally {
    await context.close();
  }
}

/** Opens a session to `host` from its card in the hosts grid. */
async function openHost(page, host) {
  await page
    .getByRole('button', { name: new RegExp(host) })
    .first()
    .dblclick();
  await waitForCount(page, 'Welcome to ' + host, 1);
}

/** Types `commands` into the focused terminal, each after the previous one finished. */
async function run(page, host, commands) {
  const prompt = `deploy@${host}:~$`;
  await waitForCount(page, prompt, 1);
  await page.waitForTimeout(SHELL_READY_MS);
  // Opening a session focuses it, but not reliably in every headless Chromium.
  await page.locator('.xterm-helper-textarea').first().focus();
  for (const command of commands) {
    const [before] = await promptCounts(page, [host]);
    await page.keyboard.type(`${command}\r`);
    await waitForCount(page, prompt, before + 1);
  }
}

/** How often each host's prompt appears in the terminal buffers. */
function promptCounts(page, hosts) {
  return page.evaluate(
    (prompts) => {
      const text = window.__terminalText();
      return prompts.map((p) => text.split(p).length - 1);
    },
    hosts.map((h) => `deploy@${h}:~$`),
  );
}

/** Waits until `needle` appears at least `count` times in the terminal buffers. */
async function waitForCount(page, needle, count) {
  await page.waitForFunction(
    ([n, c]) => (window.__terminalText?.() ?? '').split(n).length - 1 >= c,
    [needle, count],
    { timeout: 15_000 },
  );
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
  // Lets debounced UI (tooltips, toasts, xterm's renderer) catch up.
  await page.waitForTimeout(600);
  return page.screenshot({ animations: 'disabled', caret: 'initial' });
}

/** The README image of two phones side by side: the hosts list and a terminal session. */
async function composePhones([hosts, terminal]) {
  const src = (png) => `data:image/png;base64,${png.toString('base64')}`;
  const page = await browser.newPage({ ...DESKTOP_README });
  try {
    await page.setContent(`<!doctype html>
      <style>
        html, body { margin: 0; height: 100%; }
        body {
          display: flex; align-items: center; justify-content: center; gap: 69px;
          background:
            radial-gradient(60% 55% at 30% 0%, #3a2c7c 0%, rgb(58 44 124 / 0) 100%),
            radial-gradient(45% 50% at 95% 100%, #24366c 0%, rgb(36 54 108 / 0) 100%),
            #0d0c12;
        }
        .phone {
          width: 432px; height: 834px; overflow: hidden; border-radius: 50px;
          border: 2px solid #46425a;
          box-shadow: 0 40px 90px rgb(0 0 0 / 0.55), 0 0 0 1px rgb(0 0 0 / 0.4);
        }
        .phone img { display: block; width: 100%; height: 100%; }
      </style>
      <div class="phone"><img src="${src(hosts)}" alt=""></div>
      <div class="phone"><img src="${src(terminal)}" alt=""></div>`);
    await page.evaluate(() => Promise.all([...document.images].map((img) => img.decode())));
    return await page.screenshot();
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
