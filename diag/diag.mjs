// Replays multi-line editing in Windows PowerShell 5.1 (PSReadLine 2.0) under ConPTY.
import path from 'node:path';

import xh from '@xterm/headless';
import pty from 'node-pty';

const { Terminal } = xh;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const script = path.resolve('diag/integ.ps1');
const LEFT = '\x1b[D';
const AE = '\x1b\r';

function screen(t, label, raw) {
  const b = t.buffer.active;
  const rows = [];
  for (let y = 0; y < t.rows; y++)
    rows.push(String(y).padStart(2) + '|' + (b.getLine(b.viewportY + y)?.translateToString(true) ?? ''));
  console.log(`=== ${label}`);
  console.log(rows.join('\n'));
  console.log(`cursor (x,y) = ${b.cursorX},${b.baseY + b.cursorY - b.viewportY}`);
  if (raw !== undefined) console.log('raw: ' + JSON.stringify(raw));
}

async function run(name, fill, steps, extra = '') {
  console.log(`\n########## ${name}`);
  const t = new Terminal({ cols: 80, rows: 24, allowProposedApi: true });
  const p = pty.spawn(
    'powershell.exe',
    ['-NoLogo', '-NoProfile', '-NoExit', '-Command', `. '${script}'; ${extra}`],
    { cols: 80, rows: 24, useConpty: true, env: { ...process.env } },
  );
  let raw = '';
  p.onData((d) => {
    raw += d;
    t.write(d);
  });
  t.onData((d) => p.write(d));
  await sleep(12000);
  if (fill) {
    p.write('1..30\r');
    await sleep(3000);
  }
  for (const s of steps) {
    if (s.startsWith('#')) {
      await sleep(800);
      screen(t, s, raw);
      raw = '';
    } else {
      p.write(s);
      await sleep(500);
    }
  }
  p.kill();
  t.dispose();
}

const text = 'dddddd\n\nffff\nffff\n\neeee';
const typeAll = ['dddddd', AE, AE, 'ffff', AE, 'ffff', AE, AE, 'eeee', '#typed'];
const toLine2 = LEFT.repeat(text.length - 7);
const steps = [...typeAll, toLine2, '#at-line-2', 's', '#s', 'd', '#d', 'xyz', '#xyz'];

await run('version', false, [
  '$PSVersionTable.PSVersion.ToString(); (Get-Module PSReadLine).Version.ToString(); (Get-PSReadLineOption).ContinuationPrompt.Length\r',
  '#v',
]);
// Focus out (what xterm sends when the terminal loses focus) while editing several lines.
await run('focus', false, [
  'aaa', AE, AE, 'bbb', AE, AE, '#before',
  '\x1b[O', '#after-focus-out',
  '\x1b[I', '#after-focus-in',
  '\x1b', '#after-plain-escape',
]);

// When the end mark, the next prompt and the chips come after a failing command.
{
  console.log('\n########## timing');
  const t = new Terminal({ cols: 80, rows: 24, allowProposedApi: true });
  const p = pty.spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NoExit', '-Command', `. '${script}'`], {
    cols: 80, rows: 24, useConpty: true, env: { ...process.env }, cwd: process.env.GITHUB_WORKSPACE,
  });
  let t0 = 0;
  const seen = [];
  p.onData((d) => {
    t.write(d);
    if (!t0) return;
    const at = Date.now() - t0;
    for (const [name, re] of [['error', /not recognized/], ['C', /633;C/], ['D', /633;D/], ['A', /633;A/], ['B', /633;B/], ['User', /633;P;User=/], ['Git', /633;P;Git=/]])
      if (re.test(d)) seen.push(`${name}@${at}`);
  });
  t.onData((d) => p.write(d));
  await sleep(12000);
  for (let i = 0; i < 3; i++) {
    seen.length = 0;
    t0 = Date.now();
    p.write('e\r');
    await sleep(4000);
    console.log(seen.join(' '));
  }
  screen(t, 'end');
  p.kill();
}
process.exit(0);
