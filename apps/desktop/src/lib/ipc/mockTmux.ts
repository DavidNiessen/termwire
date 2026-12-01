// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A small stand-in for `tmux -CC` in the browser mock: it speaks control mode (replies in
 * `%begin`/`%end`, `%output`, `%layout-change`, `%window-add`, `%exit`), so the native tmux
 * view can be developed and tested without a server. Each pane runs a tiny echo shell.
 */

/** How the mock sends control mode text to the terminal. */
type Out = (text: string) => void;

interface Pane {
  id: number;
  /** What the pane shows (lines), for capture-pane. */
  screen: string[];
  line: string;
}

interface Window {
  id: number;
  name: string;
  panes: Pane[];
  dir: 'h' | 'v';
  active: number;
}

/** tmux escapes control characters and backslashes in `%output` as `\ooo`. */
function escapeOutput(s: string): string {
  // eslint-disable-next-line no-control-regex -- control characters are what is escaped
  return s.replace(/[\x00-\x1f\\]/g, (c) => `\\${c.charCodeAt(0).toString(8).padStart(3, '0')}`);
}

export class MockTmux {
  private windows: Window[] = [];
  private activeWindow = 0;
  private nextWindow = 1;
  private nextPane = 1;
  private cols = 80;
  private rows = 24;
  private cmdNo = 1;
  private pending = '';

  constructor(
    private readonly out: Out,
    private readonly user: string,
  ) {
    this.addWindow();
  }

  /** Enters control mode; the command that started it gets its reply. */
  start(): void {
    this.out('\x1bP1000p');
    this.reply([]);
  }

  private prompt(): string {
    return `${this.user}@tmux:~$ `;
  }

  private addWindow(): Window {
    const pane: Pane = { id: this.nextPane++, screen: [this.prompt()], line: '' };
    const w: Window = {
      id: this.nextWindow++,
      name: 'bash',
      panes: [pane],
      dir: 'h',
      active: pane.id,
    };
    this.windows.push(w);
    this.activeWindow = w.id;
    return w;
  }

  private reply(lines: string[], error = false) {
    const n = this.cmdNo++;
    const t = Math.floor(Date.now() / 1000);
    this.out(
      `%begin ${String(t)} ${String(n)} 1\r\n${lines.map((l) => `${l}\r\n`).join('')}%${error ? 'error' : 'end'} ${String(t)} ${String(n)} 1\r\n`,
    );
  }

  /** The window's layout string (panes side by side or stacked, one cell between them). */
  private layout(w: Window): string {
    const { cols, rows } = this;
    const n = w.panes.length;
    if (n === 1) return `0000,${String(cols)}x${String(rows)},0,0,${String(w.panes[0]?.id ?? 0)}`;
    const total = w.dir === 'h' ? cols : rows;
    const size = Math.floor((total - (n - 1)) / n);
    let at = 0;
    const parts = w.panes.map((p, i) => {
      const len = i === n - 1 ? total - at : size;
      const cell =
        w.dir === 'h'
          ? `${String(len)}x${String(rows)},${String(at)},0,${String(p.id)}`
          : `${String(cols)}x${String(len)},0,${String(at)},${String(p.id)}`;
      at += len + 1;
      return cell;
    });
    const [open, close] = w.dir === 'h' ? ['{', '}'] : ['[', ']'];
    return `0000,${String(cols)}x${String(rows)},0,0${open}${parts.join(',')}${close}`;
  }

  private layoutChanged(w: Window) {
    const l = this.layout(w);
    this.out(`%layout-change @${String(w.id)} ${l} ${l} *\r\n`);
  }

  private pane(id: string): { w: Window; p: Pane } | null {
    const n = Number(id.replace('%', ''));
    for (const w of this.windows) {
      const p = w.panes.find((x) => x.id === n);
      if (p) return { w, p };
    }
    return null;
  }

  private paneOutput(p: Pane, text: string) {
    const lines = text.split('\r\n');
    const last = p.screen.length - 1;
    p.screen[last] = (p.screen[last] ?? '') + (lines[0] ?? '');
    p.screen.push(...lines.slice(1));
    this.out(`%output %${String(p.id)} ${escapeOutput(text)}\r\n`);
  }

  private type(p: Pane, bytes: number[]) {
    for (const b of bytes) {
      const ch = String.fromCharCode(b);
      if (ch === '\r') {
        const cmd = p.line.trim();
        p.line = '';
        const result =
          cmd === ''
            ? ''
            : cmd === 'whoami'
              ? `${this.user}\r\n`
              : cmd.startsWith('echo ')
                ? `${cmd.slice(5)}\r\n`
                : `${cmd.split(' ')[0] ?? ''}: command not found\r\n`;
        this.paneOutput(p, `\r\n${result}${this.prompt()}`);
      } else if (b >= 0x20) {
        p.line += ch;
        this.paneOutput(p, ch);
      }
    }
  }

  /** Handles what the client typed; returns `true` once tmux has exited. */
  input(data: string): boolean {
    this.pending += data;
    let nl: number;
    while ((nl = this.pending.indexOf('\n')) >= 0) {
      const cmd = this.pending.slice(0, nl).trim();
      this.pending = this.pending.slice(nl + 1);
      if (this.command(cmd)) return true;
    }
    return false;
  }

  private command(cmd: string): boolean {
    const [name = '', ...args] = cmd.split(' ');
    const target = args[args.indexOf('-t') + 1] ?? '';
    switch (name) {
      case 'refresh-client': {
        const [c, r] = (args[1] ?? '').split('x').map(Number);
        if (c && r) {
          this.cols = c;
          this.rows = r;
        }
        this.reply([]);
        for (const w of this.windows) this.layoutChanged(w);
        break;
      }
      case 'list-windows':
        this.reply(
          this.windows.map((w) =>
            [
              `@${String(w.id)}`,
              w.id === this.activeWindow ? '1' : '0',
              `%${String(w.active)}`,
              this.layout(w),
              w.name,
            ].join('\t'),
          ),
        );
        break;
      case 'capture-pane':
        this.reply(this.pane(target)?.p.screen ?? [], !this.pane(target));
        break;
      case 'display-message': {
        const p = this.pane(target)?.p;
        const lastLine = p?.screen[p.screen.length - 1] ?? '';
        this.reply([`${String(lastLine.length)} ${String((p?.screen.length ?? 1) - 1)}`]);
        break;
      }
      case 'send-keys': {
        const hex = args.slice(args.indexOf('-H') + 1).map((h) => parseInt(h, 16));
        this.reply([]);
        const p = this.pane(target)?.p;
        if (p) this.type(p, hex);
        break;
      }
      case 'new-window': {
        const w = this.addWindow();
        this.reply([]);
        this.out(`%window-add @${String(w.id)}\r\n%session-window-changed $1 @${String(w.id)}\r\n`);
        break;
      }
      case 'split-window': {
        const found = this.pane(target);
        if (!found) {
          this.reply([], true);
          break;
        }
        const { w } = found;
        if (w.panes.length === 1) w.dir = args.includes('-v') ? 'v' : 'h';
        const pane: Pane = { id: this.nextPane++, screen: [this.prompt()], line: '' };
        w.panes.push(pane);
        w.active = pane.id;
        this.reply([]);
        this.layoutChanged(w);
        this.out(`%window-pane-changed @${String(w.id)} %${String(pane.id)}\r\n`);
        break;
      }
      case 'select-window':
        this.activeWindow = Number(target.replace('@', ''));
        this.reply([]);
        this.out(`%session-window-changed $1 ${target}\r\n`);
        break;
      case 'select-pane': {
        const found = this.pane(target);
        if (found) found.w.active = found.p.id;
        this.reply([]);
        break;
      }
      case 'kill-window': {
        this.windows = this.windows.filter((w) => `@${String(w.id)}` !== target);
        this.reply([]);
        this.out(`%window-close ${target}\r\n`);
        if (this.windows.length === 0) return this.exit('');
        break;
      }
      case 'detach-client':
        this.reply([]);
        return this.exit('detached');
      default:
        this.reply([`unknown command: ${name}`], true);
    }
    return false;
  }

  private exit(reason: string): true {
    this.out(`%exit${reason ? ` ${reason}` : ''}\r\n\x1b\\`);
    return true;
  }
}
