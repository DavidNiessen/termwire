// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A tmux control mode client: keeps the windows and panes of the attached session in step
 * with tmux's notifications, routes each pane's output to its view and sends commands.
 *
 * Replies come back in the order commands were sent, so a queue matches them up. tmux replies
 * to the command that started control mode first: commands are only sent after that reply
 * (or a short wait), so the two are not mixed up.
 */
import { lineText, parseLayout, parseLine, sendKeysCommands, type LayoutPane } from './protocol';

export interface TmuxWindow {
  id: string;
  name: string;
  panes: LayoutPane[];
  activePane: string | null;
}

export interface TmuxState {
  windows: TmuxWindow[];
  active: string | null;
}

type Reply = (lines: string[], error: boolean) => void;

/** Lines of history loaded into a pane when it is first shown. */
const HISTORY_LINES = 2000;
/**
 * How long to wait for tmux's reply to the command that started control mode before sending
 * commands anyway (it always comes; this only guards against a tmux that never sends it).
 */
const START_WAIT_MS = 2000;

export class TmuxClient {
  state: TmuxState = { windows: [], active: null };
  private queue: (Reply | null)[] = [];
  /** The reply being read (between `%begin` and `%end`). */
  private reply: string[] | null = null;
  private started = false;
  private startTimer: ReturnType<typeof setTimeout> | null = null;
  private size: { cols: number; rows: number } | null = null;
  private listeners = new Set<() => void>();
  /** Where each pane's output goes once its view has loaded the history. */
  private sinks = new Map<string, (data: Uint8Array) => void>();
  private disposed = false;

  constructor(private readonly write: (text: string) => void) {
    this.startTimer = setTimeout(() => this.start(), START_WAIT_MS);
  }

  /** Called on every change of windows, panes or the active window. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit() {
    this.state = { ...this.state, windows: [...this.state.windows] };
    for (const l of this.listeners) l();
  }

  /** Sends a command; `onReply` gets the lines of its reply. */
  command(cmd: string, onReply?: Reply): void {
    if (this.disposed) return;
    this.queue.push(onReply ?? null);
    this.write(`${cmd}\n`);
  }

  private start() {
    if (this.started || this.disposed) return;
    this.started = true;
    if (this.startTimer) clearTimeout(this.startTimer);
    if (this.size)
      this.command(`refresh-client -C ${String(this.size.cols)}x${String(this.size.rows)}`);
    this.refreshWindows();
  }

  /** The size of the area the panes are drawn in, in cells. */
  resize(cols: number, rows: number): void {
    if (cols < 2 || rows < 2) return;
    if (this.size?.cols === cols && this.size.rows === rows) return;
    this.size = { cols, rows };
    if (this.started) this.command(`refresh-client -C ${String(cols)}x${String(rows)}`);
  }

  refreshWindows(): void {
    this.command(
      "list-windows -F '#{window_id}\t#{window_active}\t#{pane_id}\t#{window_layout}\t#{window_name}'",
      (lines, error) => {
        if (error) return;
        const windows: TmuxWindow[] = [];
        let active: string | null = null;
        for (const l of lines) {
          const [id = '', isActive, pane = '', layout = '', ...name] = l.split('\t');
          if (!id.startsWith('@')) continue;
          windows.push({
            id,
            name: name.join('\t'),
            panes: parseLayout(layout),
            activePane: pane || null,
          });
          if (isActive === '1') active = id;
        }
        this.state = { windows, active: active ?? windows[0]?.id ?? null };
        this.emit();
      },
    );
  }

  /** Handles one control line. */
  handleLine(line: Uint8Array): void {
    const n = parseLine(line);
    if (this.reply && n.kind !== 'end') {
      this.reply.push(lineText(line));
      return;
    }
    switch (n.kind) {
      case 'begin':
        this.reply = [];
        break;
      case 'end': {
        const lines = this.reply ?? [];
        this.reply = null;
        if (!this.started) {
          // The reply to the command that started control mode.
          this.start();
          break;
        }
        const cb = this.queue.shift();
        cb?.(lines, n.error);
        break;
      }
      case 'output':
        this.sinks.get(n.pane)?.(n.data);
        break;
      case 'layoutChange': {
        const w = this.state.windows.find((x) => x.id === n.window);
        if (w) {
          w.panes = parseLayout(n.layout);
          this.emit();
        } else this.refreshWindows();
        break;
      }
      case 'windowAdd':
        this.refreshWindows();
        break;
      case 'windowClose':
        this.state.windows = this.state.windows.filter((x) => x.id !== n.window);
        if (this.state.active === n.window) this.state.active = this.state.windows[0]?.id ?? null;
        this.emit();
        break;
      case 'windowRenamed': {
        const w = this.state.windows.find((x) => x.id === n.window);
        if (w) {
          w.name = n.name;
          this.emit();
        }
        break;
      }
      case 'windowPaneChanged': {
        const w = this.state.windows.find((x) => x.id === n.window);
        if (w) {
          w.activePane = n.pane;
          this.emit();
        }
        break;
      }
      case 'sessionWindowChanged':
        this.state.active = n.window;
        this.emit();
        break;
      case 'sessionChanged':
        this.refreshWindows();
        break;
      default:
        break;
    }
  }

  /**
   * Connects a pane's view: its history and cursor are loaded first, then its live output
   * goes to `sink`. Returns the function that disconnects it.
   */
  attachPane(pane: string, sink: (data: Uint8Array) => void): () => void {
    let live = false;
    const enc = new TextEncoder();
    this.command(`capture-pane -p -e -t ${pane} -S -${String(HISTORY_LINES)}`, (lines, error) => {
      if (error) return;
      // The capture ends with the screen's empty rows: they are not history.
      while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
      sink(enc.encode(lines.join('\r\n')));
    });
    this.command(`display-message -p -t ${pane} '#{cursor_x} #{cursor_y}'`, (lines) => {
      const [x = 0, y = 0] = (lines[0] ?? '').split(' ').map(Number);
      sink(enc.encode(`\x1b[${String(y + 1)};${String(x + 1)}H`));
      live = true;
    });
    // Output before the capture is in it already; only later output is written.
    this.sinks.set(pane, (data) => {
      if (live) sink(data);
    });
    return () => {
      if (this.sinks.get(pane)) this.sinks.delete(pane);
    };
  }

  sendKeys(pane: string, data: string): void {
    for (const cmd of sendKeysCommands(pane, data)) this.command(cmd);
  }

  selectWindow(id: string): void {
    this.state.active = id;
    this.emit();
    this.command(`select-window -t ${id}`);
  }

  selectPane(pane: string): void {
    const w = this.state.windows.find((x) => x.panes.some((p) => p.pane === pane));
    if (w && w.activePane !== pane) {
      w.activePane = pane;
      this.emit();
    }
    this.command(`select-pane -t ${pane}`);
  }

  newWindow(): void {
    this.command('new-window');
  }

  split(pane: string, direction: 'right' | 'down'): void {
    this.command(`split-window ${direction === 'right' ? '-h' : '-v'} -t ${pane}`);
  }

  killPane(pane: string): void {
    this.command(`kill-pane -t ${pane}`);
  }

  killWindow(id: string): void {
    this.command(`kill-window -t ${id}`);
  }

  /** Leaves tmux running on the server; it answers with `%exit`. */
  detach(): void {
    this.command('detach-client');
  }

  dispose(): void {
    this.disposed = true;
    if (this.startTimer) clearTimeout(this.startTimer);
    this.listeners.clear();
    this.sinks.clear();
  }
}
