// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Windows' ConPTY, as far as the mock shell needs it (see `mockShell.ts`): a local shell on
 * Windows writes into a console buffer of its own, and ConPTY passes on what it draws. Its
 * buffer is only as tall as the screen: rows that scroll out of it are gone (the terminal's
 * scrollback keeps them). On a resize ConPTY rewraps that buffer to the new width (as builds
 * from 21376 on do) and paints the whole screen again from it, row by row at absolute
 * positions, earlier output included, then puts the cursor back where its buffer has it.
 *
 * That need not be where the terminal's own reflow put things: with nothing to pull back from
 * a scrollback, the buffer's rows move down when they wrap onto more rows (the terminal pushes
 * the top ones into its scrollback instead, once it has one), and up when they unwrap.
 */

interface Row {
  cells: string[];
  /** The row goes on from the one above (the line was longer than the screen is wide). */
  wrapped: boolean;
}

export class ConPtyScreen {
  private rows: Row[] = [];
  private x = 0;
  private y = 0;

  constructor(
    private cols: number,
    private height: number,
  ) {
    for (let i = 0; i < height; i++) this.rows.push(this.blank());
  }

  private blank(): Row {
    return { cells: Array.from({ length: this.cols }, () => ' '), wrapped: false };
  }

  private row(y: number): Row {
    const r = this.rows[y];
    if (r) return r;
    const b = this.blank();
    this.rows[y] = b;
    return b;
  }

  private lineFeed() {
    this.y++;
    if (this.y >= this.height) {
      this.rows.shift();
      this.rows.push(this.blank());
      this.y = this.height - 1;
    }
  }

  private csi(params: string, final: string) {
    if (params.startsWith('?') || params.startsWith('>')) return;
    const nums = params.split(';').map((p) => Number.parseInt(p, 10));
    const n = (i: number, d: number) => {
      const v = nums[i];
      return v === undefined || Number.isNaN(v) || v === 0 ? d : v;
    };
    switch (final) {
      case 'H':
      case 'f':
        this.y = Math.min(this.height - 1, n(0, 1) - 1);
        this.x = Math.min(this.cols - 1, n(1, 1) - 1);
        break;
      case 'A':
        this.y = Math.max(0, this.y - n(0, 1));
        break;
      case 'B':
        this.y = Math.min(this.height - 1, this.y + n(0, 1));
        break;
      case 'C':
        this.x = Math.min(this.cols - 1, this.x + n(0, 1));
        break;
      case 'D':
        this.x = Math.max(0, Math.min(this.x, this.cols - 1) - n(0, 1));
        break;
      case 'K': {
        const r = this.row(this.y);
        const from = (nums[0] ?? 0) === 0 ? Math.min(this.x, this.cols) : 0;
        for (let i = from; i < this.cols; i++) r.cells[i] = ' ';
        break;
      }
      case 'J':
        if (nums[0] === 2) {
          this.rows = this.rows.map(() => this.blank());
        }
        break;
    }
  }

  /** What the shell writes. */
  write(data: string) {
    let i = 0;
    while (i < data.length) {
      const ch = data[i] ?? '';
      if (ch === '\x1b') {
        const next = data[i + 1];
        if (next === ']') {
          // OSC: up to BEL or ST.
          let j = i + 2;
          while (
            j < data.length &&
            data[j] !== '\x07' &&
            !(data[j] === '\x1b' && data[j + 1] === '\\')
          )
            j++;
          i = data[j] === '\x07' ? j + 1 : j + 2;
        } else if (next === '[') {
          let j = i + 2;
          while (j < data.length && !/[@-~]/.test(data[j] ?? '')) j++;
          this.csi(data.slice(i + 2, j), data[j] ?? '');
          i = j + 1;
        } else {
          i += 2;
        }
        continue;
      }
      i++;
      if (ch === '\r') this.x = 0;
      else if (ch === '\n') this.lineFeed();
      else if (ch === '\b') this.x = Math.max(0, Math.min(this.x, this.cols) - 1);
      else if (ch === '\t') this.x = Math.min(this.cols - 1, (Math.floor(this.x / 8) + 1) * 8);
      else if (ch >= ' ') {
        if (this.x >= this.cols) {
          this.lineFeed();
          this.x = 0;
          this.row(this.y).wrapped = true;
        }
        this.row(this.y).cells[this.x] = ch;
        this.x++;
      }
    }
  }

  /** The screen as plain text, one string per row (for tests). */
  text(): string[] {
    return this.rows.map((r) => r.cells.join('').trimEnd());
  }

  cursor(): { x: number; y: number } {
    return { x: Math.min(this.x, this.cols - 1), y: this.y };
  }

  /** Resizes the buffer, rewrapping its lines to the new width. */
  resize(cols: number, height: number) {
    // The lines in use: up to the cursor, or something below it.
    let last = this.y;
    for (let y = this.height - 1; y > this.y; y--) {
      if (this.row(y).cells.join('').trim()) {
        last = y;
        break;
      }
    }
    const lines: { text: string; cursor: number | null }[] = [];
    for (let y = 0; y <= last; y++) {
      const r = this.row(y);
      const text = r.cells.join('');
      const cursor = y === this.y ? this.x : null;
      const prev = lines[lines.length - 1];
      if (r.wrapped && prev) {
        const offset = prev.text.length;
        prev.text += text;
        if (cursor !== null) prev.cursor = offset + cursor;
      } else lines.push({ text, cursor });
    }
    const rows: Row[] = [];
    let cy = 0;
    let cx = 0;
    for (const line of lines) {
      const text = line.text.trimEnd();
      let count = Math.max(1, Math.ceil(text.length / cols));
      if (line.cursor !== null) {
        count = Math.max(count, Math.floor(line.cursor / cols) + 1);
        cy = rows.length + Math.floor(line.cursor / cols);
        cx = line.cursor % cols;
      }
      for (let i = 0; i < count; i++) {
        const part = text.slice(i * cols, (i + 1) * cols).padEnd(cols, ' ');
        rows.push({ cells: Array.from(part), wrapped: i > 0 });
      }
    }
    // Rows that do not fit scroll out of the top: ConPTY has nothing above its screen.
    const drop = Math.max(0, rows.length - height);
    rows.splice(0, drop);
    cy -= drop;
    this.cols = cols;
    this.height = height;
    while (rows.length < height) rows.push(this.blank());
    this.rows = rows;
    this.x = cx;
    this.y = cy;
  }

  /**
   * The screen painted again, as ConPTY does after a resize: the cursor hidden, every row at
   * its position (cleared after its text), the cursor back where it was.
   */
  paint(): string {
    let out = '\x1b[?25l';
    this.rows.forEach((r, i) => {
      const text = r.cells.join('').trimEnd();
      out += `\x1b[${String(i + 1)};1H${text}${text.length < this.cols ? '\x1b[K' : ''}`;
    });
    const { x, y } = this.cursor();
    return `${out}\x1b[${String(y + 1)};${String(x + 1)}H\x1b[?25h`;
  }
}
