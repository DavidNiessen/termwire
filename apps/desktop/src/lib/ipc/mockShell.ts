// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A tiny fake shell used by the browser mock backend so terminal UI can be developed, tested
 * and screenshotted without a real server. It is never part of the Tauri runtime path.
 */
import type { SessionEvent } from './index';
import { ConPtyScreen } from './mockConpty';
import { mockCopyContent, mockCreateFile, mockIsDir, mockList, mockRemoveTree } from './mockFs';
import { MockTmux } from './mockTmux';

interface MockChannel {
  onmessage: (msg: SessionEvent) => void;
}

interface FakeSession {
  channel: MockChannel;
  line: string;
  host: string;
  user: string;
  cwd: string;
  /** The mock file system the shell's commands see. */
  files: { type: 'local' } | { type: 'session'; sessionId: string };
  /** Inside an escape sequence sent by the terminal. */
  escape: boolean;
  /** The escape sequence being read (after ESC). */
  seq: string;
  /** Shell integration nonce, appended to reported command lines. */
  nonce: string;
  /** A `sudo` command waiting for its password (typed without echo). */
  sudo: string | null;
  /** `tmux -CC` in control mode: what is typed are tmux commands. */
  tmux: MockTmux | null;
  /** `tail -f` printing a line now and then until Ctrl+C. */
  follow: ReturnType<typeof setInterval> | null;
  /**
   * Whether the shell emits integration marks. [`PLAIN_SHELLS`] start without them until the
   * loader is typed: its start line, then script lines up to a lone `.`.
   */
  marks: boolean;
  loading: 'script' | null;
  /** Termwire draws the prompt: the scripts' empty line, and what its chips show. */
  chips: boolean;
  /**
   * A local shell on Windows: it runs through ConPTY, whose view of the screen this is (it
   * paints the screen again on a resize), and answers as PowerShell does.
   */
  screen: ConPtyScreen | null;
  /** The shell waits at its prompt (it draws the line typed on again on a resize). */
  prompted: boolean;
  /**
   * The command just run ends this many ms after its output (its end mark and the next prompt
   * in a frame of their own, as through ConPTY); 0: right away.
   */
  late: number;
}

/** The password `sudo` accepts in the mock (the one saved for every mock host). */
export const MOCK_SUDO_PASSWORD = 'hunter22';

const sessions = new Map<string, FakeSession>();
const enc = new TextEncoder();

function b64(s: string): string {
  const bytes = enc.encode(s);
  let bin = '';
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin);
}

/** What the shell writes (through ConPTY's buffer on Windows). */
function out(s: FakeSession, text: string) {
  s.screen?.write(text);
  send(s, text);
}

function send(s: FakeSession, text: string) {
  s.channel.onmessage({ type: 'output', data: b64(text) });
}

/** Shell integration marks, as Termwire's bash/zsh scripts emit them. */
const OSC = (body: string) => `\x1b]${body}\x07`;

const promptText = (s: FakeSession) =>
  `\x1b[1;32m${s.user}@${s.host}\x1b[0m:\x1b[1;34m${s.cwd}\x1b[0m$ ${OSC('133;B')}`;

/** `p` as an absolute path: `~` is the user's home, relative paths start at the cwd. */
function absolute(s: FakeSession, p: string): string {
  const home = `/home/${s.user}`;
  const cwd = s.cwd === '~' ? home : s.cwd.startsWith('~/') ? `${home}${s.cwd.slice(1)}` : s.cwd;
  if (p === '~') return home;
  if (p.startsWith('~/')) return `${home}${p.slice(1)}`;
  const raw = p.startsWith('/') ? p : `${cwd}/${p}`;
  const out: string[] = [];
  for (const part of raw.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return `/${out.join('/')}`;
}

function prompt(s: FakeSession) {
  s.prompted = true;
  const path = absolute(s, '.');
  if (!s.marks) {
    out(s, `${s.user}@${s.host}:${s.cwd}$ `);
    return;
  }
  if (s.chips) {
    // As the scripts with TERMWIRE_PROMPT: what the chips show, an empty line for them.
    const shell = s.screen ? 'powershell' : 'bash';
    const props = { User: s.user, Host: s.host, Shell: shell, Git: 'main', GitChanges: '2' };
    const report = Object.entries(props)
      .map(([k, v]) => OSC(`633;P;${k}=${v}`))
      .join('');
    // `?conpty=1`: the prompt mark after the empty line, as Windows' ConPTY can pass it on.
    const conpty = new URLSearchParams(window.location.search).get('conpty') === '1';
    // PowerShell's script binds no key to drawing the line again.
    const marks = `${OSC('133;A')}${s.screen ? '' : OSC('633;P;Redraw=line')}`;
    out(
      s,
      `${OSC(`7;file://${s.host}${path}`)}${report}${conpty ? `\r\n\r\n${marks}` : `${marks}\r\n\r\n`}${OSC('133;B')}`,
    );
    return;
  }
  // As bash's script: its line can be drawn again (readline's redraw-current-line).
  out(
    s,
    `${OSC(`7;file://${s.host}${path}`)}${OSC('133;A')}${OSC('633;P;Redraw=line')}${promptText(s)}`,
  );
}

/** Hosts whose shell has no integration of its own (a quick connection and a saved host). */
const PLAIN_SHELLS = ['gateway', 'raspberry-pi'];

const MOTD = (host: string) =>
  [
    '',
    `\x1b[1mWelcome to ${host}\x1b[0m (GNU/Linux 6.8.0-49-generic x86_64)`,
    '',
    ' * System load:  0.08              Processes:             142',
    ' * Usage of /:   37.4% of 78.15GB  Users logged in:       1',
    ' * Memory usage: 23%               IPv4 address for eth0: 10.20.1.11',
    '',
    '\x1b[33m3 updates can be applied immediately.\x1b[0m',
    '',
  ].join('\r\n');

/** Most of bash's `help` (two columns, wider than half a screen, taller than one). */
const BASH_HELP = [
  'GNU bash, version 5.2.21(1)-release (x86_64-pc-linux-gnu)',
  "These shell commands are defined internally.  Type `help' to see this list.",
  "Type `help name' to find out more about the function `name'.",
  "Use `info bash' to find out more about the shell in general.",
  "Use `man -k' or `info' to find out more about commands not in this list.",
  '',
  'A star (*) next to a name means that the command is disabled.',
  '',
  // Two columns; bash cuts the first with `>` where it goes on.
  ...[
    ['job_spec [&]', 'history [-c] [-d offset] [n] or history -anr>'],
    ['(( expression ))', 'if COMMANDS; then COMMANDS; [ elif COMMANDS;>'],
    ['. filename [arguments]', 'jobs [-lnprs] [jobspec ...] or jobs -x comma>'],
    [':', 'kill [-s sigspec | -n signum | -sigspec] pid>'],
    ['[ arg... ]', 'let arg [arg ...]'],
    ['[[ expression ]]', 'local [option] name[=value] ...'],
    ['alias [-p] [name[=value] ... ]', 'logout [n]'],
    ['bg [job_spec ...]', 'mapfile [-d delim] [-n count] [-O origin] [->'],
    ['bind [-lpsvPSVX] [-m keymap] [-f filename] [->', 'popd [-n] [+N | -N]'],
    ['break [n]', 'printf [-v var] format [arguments]'],
    ['builtin [shell-builtin [arg ...]]', 'pushd [-n] [+N | -N | dir]'],
    ['caller [expr]', 'pwd [-LP]'],
    [
      'case WORD in [PATTERN [| PATTERN]...) COMMAND>',
      'read [-ers] [-a array] [-d delim] [-i text] >',
    ],
    ['cd [-L|[-P [-e]] [-@]] [dir]', 'readarray [-d delim] [-n count] [-O origin] >'],
    ['command [-pVv] command [arg ...]', 'readonly [-aAf] [name[=value] ...] or readon>'],
    ['compgen [-abcdefgjksuv] [-o option] [-A ac>', 'return [n]'],
    [
      'complete [-abcdefgjksuv] [-pr] [-DEI] [-o o>',
      'select NAME [in WORDS ... ;] do COMMANDS; do>',
    ],
    ['compopt [-o|+o option] [-DEI] [name ...]', 'set [-abefhkmnptuvxBCEHPT] [-o option-name] >'],
    ['continue [n]', 'shift [n]'],
    ['coproc [NAME] command [redirections]', 'shopt [-pqsu] [-o] [optname ...]'],
    ['declare [-aAfFgiIlnrtux] [name[=value] ...] >', 'source filename [arguments]'],
    ['dirs [-clpv] [+N] [-N]', 'suspend [-f]'],
    ['disown [-h] [-ar] [jobspec ... | pid ...]', 'test [expr]'],
    ['echo [-neE] [arg ...]', 'time [-p] pipeline'],
    ['enable [-a] [-dnps] [-f filename] [name ...]', 'times'],
    ['exec [-cl] [-a name] [command [argument ...]>', 'true'],
    ['exit [n]', 'type [-afptP] name [name ...]'],
    ['export [-fn] [name[=value] ...] or export -p', 'typeset [-aAfFgiIlnrtux] name[=value] ...'],
    ['false', 'ulimit [-SHabcdefiklmnpqrstuvxPRT] [limit]'],
    ['fc [-e ename] [-lnr] [first] [last] or fc ->', 'umask [-p] [-S] [mode]'],
    ['fg [job_spec]', 'unalias [-a] name [name ...]'],
    ['for NAME [in WORDS ... ] ; do COMMANDS; don>', 'unset [-f] [-v] [-n] [name ...]'],
    ['for (( exp1; exp2; exp3 )); do COMMANDS; do>', 'until COMMANDS; do COMMANDS-2; done'],
    [
      'function name { COMMANDS ; } or name () { C>',
      'variables - Names and meanings of some shell>',
    ],
    ['getopts optstring name [arg ...]', 'wait [-fn] [-p var] [id ...]'],
    ['hash [-lr] [-p pathname] [-dt] [name ...]', 'while COMMANDS; do COMMANDS-2; done'],
    ['help [-dms] [pattern ...]', '{ COMMANDS ; }'],
    ['eval [arg ...]', 'trap [-lp] [[arg] signal_spec ...]'],
  ].map(([a = '', b = '']) => ` ${(a.length > 43 ? `${a.slice(0, 42)}>` : a).padEnd(44)}${b}`),
];

/** Runs a command line; returns whether the session is still open and the exit status. */
function run(s: FakeSession, cmd: string, user = s.user): { alive: boolean; exit: number } {
  const bg = /^(.*?)\s*&$/.exec(cmd.trim());
  if (bg) {
    // A job in the background: its output comes later, at the prompt.
    out(s, '[1] 4242\r\n');
    // `(sleep 1; echo done) &`: the commands after the sleep.
    const parts = (bg[1] ?? '')
      .replace(/^\(|\)$/g, '')
      .split(';')
      .map((p) => p.trim())
      .filter((p) => p && !p.startsWith('sleep'));
    setTimeout(() => {
      if (![...sessions.values()].includes(s)) return;
      for (const p of parts) run(s, p, user);
    }, 1500);
    return { alive: true, exit: 0 };
  }
  const c = cmd.trim();
  const [name, ...args] = c.split(/\s+/);
  let exit = 0;
  switch (name) {
    case '':
      break;
    case 'help':
      out(s, `${BASH_HELP.join('\r\n')}\r\n`);
      break;
    case 'ls': {
      const dir = absolute(s, args.find((a) => !a.startsWith('-')) ?? '.');
      const names = mockList(s.files, dir);
      if (!names) {
        out(s, `ls: cannot access '${args[0] ?? '.'}': No such file or directory\r\n`);
        exit = 2;
        break;
      }
      out(s, `${names.map((n) => (n.dir ? `\x1b[1;34m${n.name}\x1b[0m` : n.name)).join('  ')}\r\n`);
      break;
    }
    case 'tw':
    case 'termwire-open': {
      // As the shell integration's `tw`: a nonce-tagged report the app acts on.
      const [sub = 'open', ...rest] = args;
      let cmd = ['open', 'files', 'diff', 'folder', 'log'].includes(sub) ? sub : 'open';
      let paths = cmd === sub ? rest : args;
      // `tw --wait FILE`: a marker the real shell would wait on (the mock does not block).
      if (cmd === 'open' && (paths[0] === '--wait' || paths[0] === '-w')) {
        const marker = `/tmp/termwire-wait-${Math.random().toString(36).slice(2, 12).padEnd(10, '0')}`;
        mockCreateFile(s.files, marker);
        cmd = 'wait';
        paths = [marker, ...paths.slice(1)];
      }
      const esc = (v: string) => v.replace(/\\/g, '\\\\').replace(/;/g, '\\x3b');
      const fields = [cmd, absolute(s, '.'), ...paths].map(esc).join(';');
      out(s, OSC(`633;P;TermwireOpen=${s.nonce};${fields}`));
      break;
    }
    case 'tee': {
      // As "Save with sudo" runs it: `tee -- FILE < TMP > /dev/null; rm -rf -- DIR`.
      const unq = (v: string | undefined) => (v ?? '').replace(/^'(.*)'$/, '$1');
      const m = /^tee -- (\S+) < (\S+) > \/dev\/null(?:; rm -rf -- (\S+))?$/.exec(c);
      if (!m || user !== 'root') {
        out(s, 'tee: Permission denied\r\n');
        exit = 1;
        break;
      }
      if (!mockCopyContent(s.files, unq(m[2]), unq(m[1]))) {
        out(s, `tee: ${unq(m[1])}: No such file or directory\r\n`);
        exit = 1;
      }
      if (m[3]) mockRemoveTree(s.files, unq(m[3]));
      break;
    }
    case 'whoami':
      out(s, `${user}\r\n`);
      break;
    case 'sudo':
      if (args.length === 0) {
        out(s, 'usage: sudo command\r\n');
        exit = 1;
        break;
      }
      out(s, `[sudo] password for ${s.user}: `);
      s.sudo = args.join(' ');
      break;
    case 'tail': {
      // `tail -f`: a line every 100 ms until Ctrl+C (the command keeps running).
      if (!args.includes('-f')) break;
      let n = 0;
      s.follow = setInterval(() => {
        n += 1;
        out(s, `log line ${String(n)}\r\n`);
      }, 100);
      break;
    }
    case 'uname':
      out(
        s,
        args.includes('-a')
          ? `Linux ${s.host} 6.8.0-49-generic #49-Ubuntu SMP x86_64 GNU/Linux\r\n`
          : 'Linux\r\n',
      );
      break;
    case 'uptime':
      out(s, ' 14:02:11 up 41 days,  3:12,  1 user,  load average: 0.08, 0.11, 0.09\r\n');
      break;
    case 'date':
      out(s, `${new Date().toString()}\r\n`);
      break;
    case 'df':
      out(
        s,
        'Filesystem      Size  Used Avail Use% Mounted on\r\n/dev/vda1        79G   30G   46G  40% /\r\ntmpfs           3.9G     0  3.9G   0% /dev/shm\r\n',
      );
      break;
    case 'systemctl':
      out(
        s,
        '\x1b[32m●\x1b[0m nginx.service - A high performance web server\r\n     Loaded: loaded (/lib/systemd/system/nginx.service; enabled)\r\n     Active: \x1b[1;32mactive (running)\x1b[0m since Mon 2026-10-16 10:49:58 UTC; 1 month ago\r\n   Main PID: 812 (nginx)\r\n',
      );
      break;
    case 'clear':
      // As ncurses' clear does for xterm: the screen and the scrollback.
      out(s, '\x1b[H\x1b[2J\x1b[3J');
      break;
    case 'pwd':
      out(s, `${absolute(s, '.')}\r\n`);
      break;
    case 'cd': {
      const dir = absolute(s, args[0] ?? '~');
      if (!mockIsDir(s.files, dir)) {
        out(s, `cd: ${args[0] ?? ''}: No such file or directory\r\n`);
        exit = 1;
        break;
      }
      const home = `/home/${s.user}`;
      s.cwd = dir === home ? '~' : dir.startsWith(`${home}/`) ? `~${dir.slice(home.length)}` : dir;
      break;
    }
    case 'false':
      exit = 1;
      break;
    case 'sleep':
      break;
    case 'echo':
      out(s, `${args.join(' ')}\r\n`);
      break;
    case 'printf': {
      // Enough of printf for escape sequences: `printf '\e]9;Build done\a'`.
      const fmt = c
        .slice('printf'.length)
        .trim()
        .replace(/^(['"])(.*)\1$/, '$2');
      out(s, fmt.replace(/\\e/g, '\x1b').replace(/\\a/g, '\x07').replace(/\\n/g, '\r\n'));
      break;
    }
    case 'exit':
    case 'logout':
      out(s, 'logout\r\n');
      return { alive: false, exit: 0 };
    default:
      // `docker` is not installed: it fails right away, the next prompt a frame later.
      if (name === 'docker') s.late = 40;
      if (s.screen) {
        // As Windows PowerShell reports it (its first line wraps on a narrow screen).
        const n = name ?? '';
        const lines = [
          `${n} : The term '${n}' is not recognized as the name of a cmdlet, function, script file, or operable program. Check the spelling of the name, or if a path was included, verify that the path is correct and try again.`,
          'At line:1 char:1',
          `+ ${c}`,
          `+ ${'~'.repeat(n.length)}`,
          `    + CategoryInfo          : ObjectNotFound: (${n}:String) [], CommandNotFoundException`,
          '    + FullyQualifiedErrorId : CommandNotFoundException',
          ' ',
        ];
        out(s, `\x1b[91m${lines.join('\r\n')}\r\n\x1b[0m`);
        exit = 1;
        break;
      }
      out(s, `${name ?? ''}: command not found\r\n`);
      exit = 127;
  }
  return { alive: true, exit };
}

export function mockSessionOpen(
  args: Record<string, unknown>,
  hostLabel: (id: string) => string | undefined = () => undefined,
  /** The saved host's shell integration setting (unset: Ask). */
  integration: (id: string) => 'ask' | 'on' | 'off' | null | undefined = () => undefined,
  termwirePrompt: () => boolean = () => false,
  /** The mock runs on Windows: a local shell there runs through ConPTY. */
  windows: () => boolean = () => false,
): string {
  const id = crypto.randomUUID();
  const channel = args.events as MockChannel;
  const req = args.request as {
    cols?: number;
    rows?: number;
    target: {
      type: string;
      hostId?: string;
      host?: string;
      username?: string | null;
      cwd?: string | null;
    };
  };
  const host =
    req.target.type === 'local'
      ? 'localhost'
      : (req.target.host ?? hostLabel(req.target.hostId ?? '') ?? 'server');
  const local = req.target.type === 'local';
  const s: FakeSession = {
    channel,
    line: '',
    host,
    // This device's mock home is /home/you; hosts' is /home/deploy (see mockFs).
    user: req.target.username ?? (local ? 'you' : 'deploy'),
    // A local shell starts in its requested directory (as the real one does, if it exists).
    cwd:
      local && req.target.cwd && mockIsDir({ type: 'local' }, req.target.cwd)
        ? req.target.cwd.replace(/^\/home\/you(?=\/|$)/, '~')
        : '~',
    files: local ? { type: 'local' } : { type: 'session', sessionId: id },
    escape: false,
    seq: '',
    nonce: crypto.randomUUID().replace(/-/g, ''),
    sudo: null,
    tmux: null,
    follow: null,
    marks: !PLAIN_SHELLS.includes(host),
    loading: null,
    chips: termwirePrompt(),
    screen: local && windows() ? new ConPtyScreen(req.cols ?? 80, req.rows ?? 24) : null,
    prompted: false,
    late: 0,
  };
  sessions.set(id, s);
  channel.onmessage({ type: 'shellNonce', nonce: s.nonce });
  setTimeout(() => {
    channel.onmessage({ type: 'status', status: 'connected' });
    // SSH sessions follow the host's setting (Ask by default): the mock shells have integration
    // already, except behind `gateway`.
    if (req.target.type !== 'local') {
      const mode = integration(req.target.hostId ?? '') ?? 'ask';
      channel.onmessage({ type: 'shellIntegration', mode });
    }
    out(s, MOTD(host));
    out(s, `Last login: ${new Date(Date.now() - 86_400_000).toUTCString()} from 192.168.1.20\r\n`);
    prompt(s);
  }, 350);
  return id;
}

export function mockSessionWrite(args: Record<string, unknown>): null {
  const s = sessions.get(args.id as string);
  if (!s) return null;
  if (s.tmux) {
    if (s.tmux.input(args.data as string)) {
      s.tmux = null;
      out(s, '[detached (from session 0)]\r\n');
      prompt(s);
    }
    return null;
  }
  for (const ch of args.data as string) {
    if (s.loading === 'script') {
      // The loader's script lines, up to a lone `.`: then the shell has integration.
      if (ch !== '\n') s.line += ch;
      else if (s.line === '.') {
        s.line = '';
        s.loading = null;
        s.marks = true;
        prompt(s);
      } else s.line = '';
      continue;
    }
    if (ch === '\r' && !s.marks && s.line.trim() === 'true') {
      // The loader's start line: the shell answers which one it is.
      s.line = '';
      out(s, `\r\n${OSC('633;P;TermwireReady=bash')}`);
      s.loading = 'script';
      continue;
    }
    if (ch === '\r' && s.sudo !== null) {
      // The password line of `sudo`: checked, then the command runs (or not).
      out(s, '\r\n');
      const command = s.sudo;
      const ok = s.line === MOCK_SUDO_PASSWORD;
      s.sudo = null;
      s.line = '';
      const exit = ok ? run(s, command, 'root').exit : 1;
      if (!ok) out(s, 'Sorry, try again.\r\nsudo: 1 incorrect password attempt\r\n');
      out(s, OSC(`133;D;${String(exit)}`));
      prompt(s);
    } else if (ch === '\r' && s.follow) {
      // Typed while `tail -f` runs: it reads nothing.
      out(s, '\r\n');
      s.line = '';
    } else if (ch === '\r') {
      s.prompted = false;
      out(s, '\r\n');
      const line = s.line;
      // PowerShell's integration marks every Enter as a command, an empty line too (bash's
      // only marks lines with a command).
      const marked = s.marks && (line.trim() !== '' || Boolean(s.screen));
      if (marked)
        out(s, `${OSC(`633;E;${line.replace(/;/g, '\\x3b')};${s.nonce}`)}${OSC('133;C')}`);
      if (/^tmux\s+-CC\b/.test(line.trim())) {
        // Control mode: the rest of the input goes to the mock tmux.
        s.line = '';
        out(s, OSC('133;D;0'));
        // Set before it speaks: the client answers right away.
        s.tmux = new MockTmux((text) => out(s, text), s.user);
        s.tmux.start();
        return null;
      }
      const { alive, exit } = run(s, line);
      s.line = '';
      // `sudo` waits for its password, `tail -f` runs: the command is still running.
      if (s.sudo !== null || s.follow) continue;
      if (s.late) {
        const ms = s.late;
        s.late = 0;
        setTimeout(() => {
          if (![...sessions.values()].includes(s)) return;
          if (marked) out(s, OSC(`133;D;${String(exit)}`));
          prompt(s);
        }, ms);
        continue;
      }
      if (marked) out(s, OSC(`133;D;${String(exit)}`));
      if (!alive) {
        sessions.delete(args.id as string);
        s.channel.onmessage({ type: 'closed', reason: null, error: false });
        return null;
      }
      prompt(s);
    } else if (s.escape) {
      // Skip the rest of an escape sequence (arrow keys, Delete, …).
      s.seq += ch;
      if (/[A-Za-z~]/.test(ch) && ch !== '[') {
        s.escape = false;
        // The key the integration binds to drawing the line again.
        if (s.seq === '[2425~' && s.marks)
          out(s, `\r\x1b[K\r${s.chips ? OSC('133;B') : promptText(s)}${s.line}`);
      }
    } else if (ch === '\x1b') {
      s.escape = true;
      s.seq = '';
    } else if (ch === '\x15') {
      out(s, '\b \b'.repeat(s.line.length));
      s.line = '';
    } else if (ch === '\x7f') {
      if (s.line.length > 0) {
        s.line = s.line.slice(0, -1);
        out(s, '\b \b');
      } else out(s, '\x07'); // Nothing to delete: readline rings the bell.
    } else if (ch === '\x03' && s.follow) {
      clearInterval(s.follow);
      s.follow = null;
      out(s, `^C\r\n${OSC('133;D;130')}`);
      prompt(s);
    } else if (ch === '\x03') {
      out(s, '^C\r\n');
      s.line = '';
      prompt(s);
    } else if (ch >= ' ') {
      s.line += ch;
      // Passwords are not echoed.
      if (s.sudo === null) out(s, ch);
    }
  }
  return null;
}

let conptyPaints = 0;

/** How often ConPTY painted a screen again (`window.__mockConptyPaints()` in tests). */
export function mockConptyPaints(): number {
  return conptyPaints;
}

/**
 * The terminal was resized. Through ConPTY (Windows), the screen is painted again from its
 * buffer; bash (readline) draws the line typed on again, as on SIGWINCH.
 */
export function mockSessionResize(args: Record<string, unknown>): null {
  const id = args.id as string;
  const s = sessions.get(id);
  if (!s) return null;
  const alive = () => sessions.get(id) === s;
  if (s.screen) {
    s.screen.resize(args.cols as number, args.rows as number);
    // A moment later, as ConPTY's renderer paints on a timer.
    setTimeout(() => {
      if (!alive() || !s.screen) return;
      send(s, s.screen.paint());
      conptyPaints++;
    }, 30);
    return null;
  }
  setTimeout(() => {
    if (!alive() || !s.prompted || !s.marks || s.tmux || s.follow || s.sudo !== null) return;
    out(s, `\r\x1b[K${s.chips ? OSC('133;B') : promptText(s)}${s.line}`);
  }, 30);
  return null;
}

/** Types the saved password at a `sudo` prompt, as `session_fill_password` does. */
export function mockFillPassword(args: Record<string, unknown>): null {
  const s = sessions.get(args.id as string);
  if (s?.sudo === null || s?.sudo === undefined)
    throw { code: 'invalid', message: 'the terminal is not asking for a password' };
  return mockSessionWrite({ id: args.id, data: `${MOCK_SUDO_PASSWORD}\r` });
}

export function mockSessionClose(args: Record<string, unknown>): null {
  const s = sessions.get(args.id as string);
  if (s?.follow) clearInterval(s.follow);
  sessions.delete(args.id as string);
  return null;
}

const MOCK_COMMANDS = [
  'df',
  'docker',
  'docker-compose',
  'docker-proxy',
  'dockerd',
  'git',
  'kubectl',
  'ls',
  'systemctl',
  'uname',
  'uptime',
];
/** Commands "installed" on the mock machine (for syntax highlighting). */
export const MOCK_COMMAND_NAMES = [
  ...MOCK_COMMANDS,
  'cd',
  'clear',
  'date',
  'echo',
  'exit',
  'false',
  'help',
  'sleep',
  'sudo',
  'tail',
  'whoami',
];
const MOCK_GIT = ['checkout', 'cherry-pick', 'clone', 'commit', 'pull', 'push', 'status'];

/** Commands in the mock history (also offered as inline suggestions). */
export const MOCK_HISTORY = [
  'systemctl status nginx',
  'docker compose up -d',
  'git push origin main',
  'tail -f /var/log/nginx/error.log',
];

/** A small stand-in for the term-intel completer: history, commands, `git` subcommands. */
export function mockTermComplete(args: Record<string, unknown>) {
  const req = args.req as { line: string; cursor: number };
  const before = req.line.slice(0, req.cursor);
  const words = before.split(/\s+/);
  const current = words[words.length - 1] ?? '';
  const pool =
    words.length === 1 ? MOCK_COMMANDS : words.length === 2 && words[0] === 'git' ? MOCK_GIT : [];
  const kind = words.length === 1 ? 'command' : 'subcommand';
  const history = MOCK_HISTORY.filter((h) => h.startsWith(before) && h !== before).map((h) => ({
    text: h,
    label: h,
    description: null,
    kind: 'history',
    deleteBefore: before.length,
    deleteAfter: 0,
  }));
  return {
    items: [
      ...pool
        .filter((w) => w.startsWith(current) && w !== current)
        .map((w) => ({
          text: w,
          label: w,
          description: null,
          kind,
          deleteBefore: current.length,
          deleteAfter: 0,
        })),
      ...history,
    ],
  };
}
