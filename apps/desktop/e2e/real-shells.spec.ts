// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Real shells (bash, zsh, fish) with Termwire's integration scripts, in place of the mock's fake
 * shell: `support/shell-bridge.py` runs one in a PTY, and what it writes goes to the terminal as
 * a session's output would, what the app sends goes to it. What the shells write is their own (the
 * order of their marks, reports and notices), which the fake shell and the played ones only
 * imitate. A shell that is not installed is skipped.
 */
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { StringDecoder } from 'node:string_decoder';

import { expect, test, type Page } from '@playwright/test';

const BRIDGE = fileURLToPath(new URL('./support/shell-bridge.py', import.meta.url));
const SCRIPTS = fileURLToPath(new URL('../../../crates/term-intel/scripts', import.meta.url));

const installed = (shell: string) =>
  process.platform !== 'win32' &&
  spawnSync('sh', ['-c', `command -v ${shell}`], { stdio: 'ignore' }).status === 0;

const text = (page: Page) =>
  page.evaluate(() => (window as unknown as { __terminalText: () => string }).__terminalText());

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.freeze(Object.prototype);
  });
});

/** What went to the shell (`>`) and what came from it (`<`), in order. */
type ShellLog = { at: number; to: boolean; data: string }[];
let shellLog: ShellLog | null = null;

// A test that failed has the shell's input and output attached, to tell what the shell did.
// Playwright reads which fixtures a hook needs from its first parameter: none here.
// eslint-disable-next-line no-empty-pattern
test.afterEach(async ({}, testInfo) => {
  const log = shellLog;
  shellLog = null;
  if (!log || testInfo.status === testInfo.expectedStatus) return;
  const body = log
    .map((e) => `${String(e.at).padStart(6)} ${e.to ? '>' : '<'} ${JSON.stringify(e.data)}`)
    .join('\n');
  await testInfo.attach('shell-io.txt', { body, contentType: 'text/plain' });
});

/**
 * Opens a local terminal and puts a real shell (through the bridge) in place of the fake one.
 * Returns once the app handled the real shell's first prompt: until then, the prompt the app
 * edits is the fake shell's, and keys typed would go to it or reach the real one while it
 * starts.
 */
async function realShell(
  page: Page,
  shell: string,
  dir: string,
  log: ShellLog,
  {
    settings,
    platform = 'linux',
    slowLink = false,
    lateQuestions = false,
  }: {
    settings?: Record<string, unknown>;
    /** `windows`: a local terminal there, whose screen ConPTY paints (the mock's). */
    platform?: 'linux' | 'windows';
    /**
     * Keys reach the shell a few bytes at a time, a moment apart, as over a slow connection
     * (SSH): a shell reads what came so far, and the rest comes while it is busy with it.
     */
    slowLink?: boolean;
    /**
     * Where the shell asks the terminal something (where the cursor is), that comes a moment
     * late, with all after it (in order): as from a busy machine, where PowerShell starts
     * reading keys a while after its prompt is drawn, and asks then.
     */
    lateQuestions?: boolean;
  } = {},
) {
  const start = Date.now();
  await page.goto(`/?platform=${platform}&prompt=termwire`);
  await page.getByLabel('Master password').fill('password');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Hosts', level: 1 })).toBeVisible();
  if (settings) {
    await page.evaluate(
      (value) =>
        (
          window as unknown as {
            __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Promise<unknown> };
          }
        ).__TAURI_INTERNALS__.invoke('save_settings', { name: 'terminal', value, sync: false }),
      settings,
    );
  }
  await page.keyboard.press('Control+Shift+t');
  await expect.poll(() => text(page), { timeout: 10_000 }).toContain('Welcome to');
  const { nonce, cols, rows } = await page.evaluate(() => {
    const w = window as unknown as {
      __mockScriptedShell: () => { keys: string[]; write: (t: string) => void; nonce: string };
      __terminalScreen: () => { rows: string[]; cols: number };
      __real: { keys: string[]; write: (t: string) => void };
    };
    const s = w.__mockScriptedShell();
    w.__real = s;
    const screen = w.__terminalScreen();
    return { nonce: s.nonce, cols: screen.cols, rows: screen.rows.length };
  });
  const child: ChildProcessWithoutNullStreams = spawn('python3', [
    '-I',
    BRIDGE,
    SCRIPTS,
    shell,
    nonce,
    String(cols),
    String(rows),
    dir,
  ]);
  const decoder = new StringDecoder('utf8');
  let pending = '';
  // Everything the shell wrote so far, to see its first prompt in (a mark can span reads).
  let written = '';
  let prompted: () => void = () => undefined;
  // Output delivered in order, the questions late (`lateQuestions`).
  let output = Promise.resolve();
  const LATE_MS = 1000;
  const firstPrompt = new Promise<void>((resolve) => (prompted = resolve));
  child.stdout.on('data', (d: Buffer) => {
    pending += d.toString();
    const lines = pending.split('\n');
    pending = lines.pop() ?? '';
    const out = lines.map((l) => decoder.write(Buffer.from(l, 'base64'))).join('');
    if (!out) return;
    log.push({ at: Date.now() - start, to: false, data: out });
    written += out;
    // The end of the prompt (OSC 133;B, 633;B from PowerShell): the shell reads the command line
    // from here on.
    const prompt = ['\x1b]133;B\x07', '\x1b]633;B\x07'].some((mark) => written.includes(mark));
    const deliver = () =>
      page
        .evaluate(
          (t) => (window as unknown as { __real: { write: (t: string) => void } }).__real.write(t),
          out,
        )
        // Writes go in order, so once this one is in, so is the prompt.
        .then(() => prompt && prompted())
        .catch(() => undefined);
    if (!lateQuestions) {
      void deliver();
      return;
    }
    const late = out.includes('\x1b[6n');
    output = output.then(async () => {
      if (late) await new Promise((r) => setTimeout(r, LATE_MS));
      await deliver();
    });
  });
  // Over a slow link, keys go in pieces of up to this many characters, this many ms apart.
  const PIECE = 64;
  const GAP_MS = 5;
  let link = Promise.resolve();
  const write = (keys: string) => {
    // The page still answers the shell (where the cursor is) as the test stops it.
    if (child.stdin.writableEnded) return;
    log.push({ at: Date.now() - start, to: true, data: keys });
    child.stdin.write(`${JSON.stringify({ keys })}\n`);
  };
  await page.exposeFunction('__toShell', (keys: string) => {
    if (!slowLink) {
      write(keys);
      return;
    }
    // Cut between keys (before an escape), not inside one: a key comes whole, as it was sent.
    const pieces: string[] = [];
    for (const key of keys.split('\x1b').map((k, i) => (i > 0 ? `\x1b${k}` : k))) {
      if (!key) continue;
      const last = pieces.at(-1);
      if (last !== undefined && last.length + key.length <= PIECE) pieces[pieces.length - 1] += key;
      else pieces.push(key);
    }
    for (const piece of pieces) {
      link = link.then(() => {
        write(piece);
        return new Promise((r) => setTimeout(r, GAP_MS));
      });
    }
  });
  await page.evaluate(() => {
    const w = window as unknown as {
      __real: { keys: string[] };
      __toShell: (k: string) => void;
    };
    setInterval(() => {
      const k = w.__real.keys.splice(0).join('');
      if (k) w.__toShell(k);
    }, 2);
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      firstPrompt,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${shell} drew no prompt: ${JSON.stringify(written)}`)),
          10_000,
        );
      }),
    ]);
  } catch (e) {
    await stop(child);
    throw e;
  } finally {
    clearTimeout(timer);
  }
  // Handled: the app edits the real shell's prompt, not the fake one's any more.
  await page.evaluate(() =>
    (window as unknown as { __terminalHandled: () => Promise<void> }).__terminalHandled(),
  );
  return child;
}

/**
 * Ends the bridge: its input ends, and it ends the shell and what it started and waits for them
 * (else bash could still write its history into the folder as it is removed).
 */
async function stop(child: ChildProcessWithoutNullStreams) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  child.stdin.end();
  const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
  await exited;
  clearTimeout(timer);
}

/** Writes twice, then runs until the test makes a file `end` in the shell's folder. */
const JOB = `sh -c 'sleep 1; echo JO""B1; sleep 1; echo JO""B2; until [ -e end ]; do sleep 0.1; done' &`;
/** What the shells say when a job ended: bash (`[1]+  Done`), zsh (`[1]  + done`), fish. */
const NOTICE = /\[\d+\][+-]?\s+Done\b|\[\d+\]\s+[+-]?\s*done\b|has ended/;

for (const shell of ['bash', 'zsh', 'fish']) {
  for (const endedJobOutput of [false, true]) {
    test(`${shell}: a job's output stays with the job (ended output ${endedJobOutput ? 'on' : 'off'})`, async ({
      page,
      isMobile,
    }) => {
      test.skip(isMobile, 'needs a hardware keyboard');
      test.skip(!installed(shell), `${shell} is not installed`);
      const log: ShellLog = [];
      shellLog = log;
      const dir = mkdtempSync(join(tmpdir(), 'termwire-shell-'));
      let child: ChildProcessWithoutNullStreams | null = null;
      try {
        child = await realShell(
          page,
          shell,
          dir,
          log,
          endedJobOutput ? { settings: { endedJobOutput } } : {},
        );
        const cards = page.getByTestId('block-card');
        const kinds = () =>
          cards.evaluateAll((els) =>
            els.map((e) => `${e.getAttribute('data-kind') ?? ''}:${e.textContent}`),
          );
        // The real shell's prompt, its chips drawn by Termwire.
        await expect(
          page.locator('[data-testid="surface-chips"] [data-testid="prompt-chips"]').last(),
        ).toBeVisible({ timeout: 10_000 });
        await page.keyboard.type(JOB);
        await page.keyboard.press('Enter');
        await expect(cards.filter({ hasText: 'echo JO""B1' })).toHaveCount(1);
        const job = page.getByTestId('job');
        await expect(job).toHaveCount(1);
        await expect(job).toContainText(`sh -c 'sleep 1; echo JO""B1`);
        await job.getByTestId('job-toggle').click();
        await page.locator('.xterm-helper-textarea').first().focus();
        // Typed while the job writes: the line stays.
        await page.keyboard.type('echo hi');
        await expect(job.getByTestId('job-output')).toContainText('JOB1', { timeout: 5000 });
        await expect(job.getByTestId('job-output')).toContainText('JOB2', { timeout: 5000 });
        await expect.poll(() => text(page)).toMatch(/echo hi\s*$/);
        // Nothing of it between the blocks while it runs.
        expect((await kinds()).filter((k) => k.includes('JOB1'))).toEqual([]);
        await page.keyboard.press('Enter');
        await expect(cards.filter({ hasText: 'echo hi' })).toHaveCount(1);
        await expect(cards.filter({ hasText: 'echo hi' })).not.toContainText('JOB');
        // Still running: its row stays.
        await expect(job).toHaveCount(1);
        writeFileSync(join(dir, 'end'), '');
        // Ended: zsh and fish tell at once, bash at the first prompt after it ended.
        if (shell === 'bash') {
          await expect
            .poll(
              async () => {
                await page.keyboard.type('true');
                await page.keyboard.press('Enter');
                await page.waitForTimeout(300);
                return job.count();
              },
              { timeout: 10_000 },
            )
            .toBe(0);
        } else await expect(job).toHaveCount(0, { timeout: 5000 });
        await page.keyboard.type('true');
        await page.keyboard.press('Enter');
        await expect(job).toHaveCount(0, { timeout: 5000 });
        await page.waitForTimeout(800);
        await page.screenshot({
          path: `test-results/real-${shell}-ended-output-${endedJobOutput ? 'on' : 'off'}.png`,
        });
        // The job's blocks: what it wrote, or the shell's notice of its end.
        const jobs = (await kinds()).filter(
          (k) => k.startsWith('background:') && (k.includes('JOB1') || NOTICE.test(k)),
        );
        if (endedJobOutput) {
          // One block: what it wrote and the shell's notice of its end, headed with the job.
          expect(jobs).toHaveLength(1);
          expect(jobs[0]).toMatch(/^background:sh -c .*Background outputJOB1JOB2.*/);
          expect(jobs[0]).toMatch(NOTICE);
        } else {
          // Off by default: none of it, nor the notice, between the blocks.
          expect(jobs).toEqual([]);
          expect((await kinds()).filter((k) => k.includes('JOB1') || NOTICE.test(k))).toEqual([]);
        }
      } finally {
        if (child) await stop(child);
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
}

// As PowerShell's PSReadLine, which has none: the command edited at the prompt takes a paste
// whole all the same, and the shell gets it as one command when Enter runs it.
test('bash without bracketed paste: several lines pasted run as one command', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  test.skip(!installed('bash'), 'bash is not installed');
  const log: ShellLog = [];
  shellLog = log;
  const dir = mkdtempSync(join(tmpdir(), 'termwire-shell-'));
  let child: ChildProcessWithoutNullStreams | null = null;
  try {
    child = await realShell(page, 'bash', dir, log);
    const cards = page.getByTestId('block-card');
    await expect(
      page.locator('[data-testid="surface-chips"] [data-testid="prompt-chips"]').last(),
    ).toBeVisible({ timeout: 10_000 });
    await page.keyboard.type("bind 'set enable-bracketed-paste off'");
    await page.keyboard.press('Enter');
    await expect(cards.filter({ hasText: 'enable-bracketed-paste' })).toHaveCount(1);
    await page.evaluate((v) => {
      const data = new DataTransfer();
      data.setData('text/plain', v);
      document
        .querySelector('.terminal-host textarea')
        ?.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
    }, 'echo one \\\n  two\necho three');
    // Nothing to confirm, nothing run before Enter.
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect.poll(() => text(page)).toContain('echo three');
    await expect(cards.filter({ hasText: 'echo one' })).toHaveCount(0);
    await page.keyboard.press('Enter');
    // Both commands ran, the first one's continued line with it.
    await expect.poll(() => text(page)).toMatch(/\bone two\n/);
    await expect.poll(() => text(page)).toMatch(/\nthree\n/);
    expect(await text(page)).not.toContain('command not found');
  } finally {
    if (child) await stop(child);
    rmSync(dir, { recursive: true, force: true });
  }
});

// PowerShell's PSReadLine has no bracketed paste, and the app hands it a command as data keys:
// a long command of many lines pasted goes in whole, and Enter runs it as one, its continued
// lines with it, in good time. Also where the keys come a few at a time (SSH): .NET on Linux and
// macOS asks the terminal where the cursor is as PSReadLine draws the line, and takes the first
// keys that come for the answer.
for (const [how, link] of [
  ['', {}],
  [' over a slow link', { slowLink: true }],
  [' as PowerShell starts reading late', { lateQuestions: true }],
] as const) {
  test(`pwsh: a long command of continued lines pasted runs as one command${how}`, async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'needs a hardware keyboard');
    test.skip(!installed('pwsh'), 'pwsh is not installed');
    const log: ShellLog = [];
    shellLog = log;
    const dir = mkdtempSync(join(tmpdir(), 'termwire-shell-'));
    let child: ChildProcessWithoutNullStreams | null = null;
    try {
      child = await realShell(page, 'pwsh', dir, log, link);
      const cards = page.getByTestId('block-card');
      await expect(
        page.locator('[data-testid="surface-chips"] [data-testid="prompt-chips"]').last(),
      ).toBeVisible({ timeout: 20_000 });
      const names = Array.from({ length: 20 }, (_, i) => `topic-${String(i + 1)}`);
      const items = names.map((n, i) => `  '${n}'${i < names.length - 1 ? ',' : ''} \``);
      const command = `Write-Output (@( \`\n${items.join('\n')}\n) -join ',')`;
      await page.evaluate((v) => {
        const data = new DataTransfer();
        data.setData('text/plain', v);
        document
          .querySelector('.terminal-host textarea')
          ?.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
      }, command);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect.poll(() => text(page)).toContain("'topic-20'");
      const card = cards.filter({ hasText: 'Write-Output' });
      await expect(card).toHaveCount(0);
      const start = Date.now();
      await page.keyboard.press('Enter');
      await expect(card).toHaveCount(1, { timeout: 20_000 });
      await expect(card).toContainText(names.join(','), { timeout: 20_000 });
      expect(Date.now() - start).toBeLessThan(10_000);
    } finally {
      if (child) await stop(child);
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

// A command typed while another runs goes to PowerShell's own line; Enter there has the app run
// it (PSReadLine reports the line, and the app sends it back as data keys): it runs once, whole,
// also where the shell's questions come late.
test('pwsh: a command typed ahead while another runs runs after it', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a hardware keyboard');
  test.skip(!installed('pwsh'), 'pwsh is not installed');
  const log: ShellLog = [];
  shellLog = log;
  const dir = mkdtempSync(join(tmpdir(), 'termwire-shell-'));
  let child: ChildProcessWithoutNullStreams | null = null;
  try {
    child = await realShell(page, 'pwsh', dir, log, { lateQuestions: true });
    const cards = page.getByTestId('block-card');
    await expect(
      page.locator('[data-testid="surface-chips"] [data-testid="prompt-chips"]').last(),
    ).toBeVisible({ timeout: 20_000 });
    await page.keyboard.type('Start-Sleep 2; "SL" + "EPT"');
    await page.keyboard.press('Enter');
    // Once it runs (no prompt to edit at), typed into PowerShell's own line.
    await expect(page.getByTestId('prompt-surface')).toHaveCount(0);
    await page.waitForTimeout(300);
    await page.keyboard.type('"AHE" + "AD"');
    await page.keyboard.press('Enter');
    await expect(cards.filter({ hasText: 'SLEPT' })).toHaveCount(1, { timeout: 20_000 });
    const ahead = cards.filter({ hasText: '"AHE" + "AD"' });
    await expect(ahead).toHaveCount(1, { timeout: 20_000 });
    await expect(ahead).toContainText('AHEAD', { timeout: 20_000 });
    await expect(page.getByText('Oops, something went wrong')).toHaveCount(0);
  } finally {
    if (child) await stop(child);
    rmSync(dir, { recursive: true, force: true });
  }
});

/** The key the scripts of bash, zsh and fish 3 bind to draw the prompt again. */
const REDRAW_KEY = '\x1b[2431~';

for (const shell of ['bash', 'zsh', 'fish']) {
  test(`${shell} through ConPTY: a job's output goes above the prompt, not into the line`, async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'needs a hardware keyboard');
    test.skip(!installed(shell), `${shell} is not installed`);
    const log: ShellLog = [];
    shellLog = log;
    const dir = mkdtempSync(join(tmpdir(), 'termwire-shell-'));
    let child: ChildProcessWithoutNullStreams | null = null;
    try {
      child = await realShell(page, shell, dir, log, { platform: 'windows' });
      const cards = page.getByTestId('block-card');
      const kinds = () =>
        cards.evaluateAll((els) =>
          els.map((e) => `${e.getAttribute('data-kind') ?? ''}:${e.textContent}`),
        );
      const surface = page.getByTestId('prompt-surface');
      await expect(surface.getByTestId('prompt-chips')).toBeVisible({ timeout: 10_000 });
      await page.keyboard.type(JOB);
      await page.keyboard.press('Enter');
      await expect(cards.filter({ hasText: 'echo JO""B1' })).toHaveCount(1);
      const job = page.getByTestId('job');
      await expect(job).toHaveCount(1);
      await job.getByTestId('job-toggle').click();
      await page.locator('.xterm-helper-textarea').first().focus();
      // Typed while the job writes: the line stays, drawn by Termwire over the terminal.
      await page.keyboard.type('echo hi');
      await expect(job.getByTestId('job-output')).toContainText('JOB2', { timeout: 5000 });
      // The shell drew its prompt again under it, asked to (ConPTY paints the screen: Termwire
      // cannot move the prompt itself).
      await expect
        .poll(() => log.filter((e) => e.to && e.data.includes(REDRAW_KEY)).length)
        .toBeGreaterThan(0);
      await expect(surface).toContainText('echo hi');
      await expect(page.locator('.terminal-host.vp-under-surface')).toHaveCount(1);
      await page.screenshot({ path: `test-results/real-${shell}-conpty-job.png` });
      // Nothing of it between the blocks while it runs: it is the job's.
      expect((await kinds()).filter((k) => k.includes('JOB1'))).toEqual([]);
      await page.keyboard.press('Enter');
      await expect(cards.filter({ hasText: 'echo hi' })).toHaveCount(1);
      await expect(cards.filter({ hasText: 'echo hi' })).not.toContainText('JOB');
      // Its output under it, the job's lines in neither.
      await expect(cards.filter({ hasText: 'echo hi' })).toContainText(/echo hi.*hi/);
      expect((await kinds()).filter((k) => k.includes('JOB'))).toEqual([]);
    } finally {
      writeFileSync(join(dir, 'end'), '');
      if (child) await stop(child);
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

/**
 * Started, then writes once it was interrupted and the prompt is back: a process the command
 * started that outlives it (cargo's report that the program it ran was ended, after `cmd.exe`
 * asked whether to end the batch job).
 */
const LATE = `sh -c 'echo STA""RTED; (trap "" INT; sleep 1.5; echo LA""TE error: process did not exit) & sleep 30'`;

for (const shell of ['bash', 'zsh', 'fish', 'pwsh']) {
  for (const platform of ['linux', 'windows'] as const) {
    test(`${shell}${platform === 'windows' ? ' through ConPTY' : ''}: output after Ctrl+C goes above the prompt`, async ({
      page,
      isMobile,
    }) => {
      test.skip(isMobile, 'needs a hardware keyboard');
      // PowerShell on Linux keeps where it thinks the cursor is, past output it did not write,
      // and draws its prompt again there; through ConPTY on Windows the console tells it.
      test.skip(platform === 'windows' && shell === 'pwsh', 'ConPTY is played by a Linux PTY');
      test.skip(!installed(shell), `${shell} is not installed`);
      const log: ShellLog = [];
      shellLog = log;
      const dir = mkdtempSync(join(tmpdir(), 'termwire-shell-'));
      let child: ChildProcessWithoutNullStreams | null = null;
      try {
        child = await realShell(page, shell, dir, log, { platform });
        const cards = page.getByTestId('block-card');
        const surface = page.getByTestId('prompt-surface');
        await expect(surface.getByTestId('prompt-chips')).toBeVisible({ timeout: 20_000 });
        await page.keyboard.type(LATE);
        await page.keyboard.press('Enter');
        await expect.poll(() => text(page), { timeout: 10_000 }).toContain('STARTED');
        await page.keyboard.press('Control+c');
        await expect(cards.filter({ hasText: 'STARTED' })).toHaveCount(1, { timeout: 10_000 });
        await expect(surface.getByTestId('prompt-chips')).toBeVisible();
        // A block of its own between the commands, not hidden under the prompt.
        const late = page.locator('[data-testid="block-card"][data-kind="background"]', {
          hasText: 'LATE error',
        });
        await expect(late).toHaveCount(1, { timeout: 10_000 });
        await expect(late).toBeVisible();
        await expect(surface).not.toContainText('LATE');
        await expect(cards.filter({ hasText: 'STARTED' })).not.toContainText('LATE');
        await page.screenshot({ path: `test-results/real-${shell}-${platform}-late.png` });
        // The next command runs at the prompt under it, its block without it.
        await page.keyboard.type('echo hi');
        await page.keyboard.press('Enter');
        const next = cards.filter({ hasText: 'echo hi' });
        await expect(next).toHaveCount(1, { timeout: 10_000 });
        await expect(next).toContainText(/echo hi.*hi/);
        await expect(next).not.toContainText('LATE');
        await expect(late).toHaveCount(1);
      } finally {
        if (child) await stop(child);
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
}
