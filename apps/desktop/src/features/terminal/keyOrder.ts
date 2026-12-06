// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Keys read against the output that came before them.
 *
 * Output of the session reaches the terminal some time after it arrives: the command edited at
 * the prompt handles it first (see `promptEditor.ts`), then xterm parses it in a later task.
 * Until then the prompt it draws is not known (its marks are not parsed yet), so a key whose
 * meaning depends on the prompt, such as Shift+Enter (a new line in the command at a prompt
 * with integration, Enter elsewhere), is decided only once that output is parsed. Keys typed
 * after it wait for it, so they still reach the shell in the order they were typed.
 */
export class KeyOrder {
  /** Pieces of output that arrived. */
  private arrived = 0;
  /** Pieces of output parsed by the terminal (they are parsed in the order they arrived). */
  private parsed = 0;
  /** What waits, in the order it came: each once `after` pieces of output are parsed. */
  private queue: { after: number; run: () => void }[] = [];
  /** A job of the queue is running: what it sends goes at once, before what waits after it. */
  private running = false;

  /** Output arrived: call what this returns once the terminal parsed it. */
  output(): () => void {
    const n = ++this.arrived;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.parsed = Math.max(this.parsed, n);
      this.flush();
    };
  }

  /** Whether output arrived that the terminal has not parsed yet. */
  behind(): boolean {
    return this.parsed < this.arrived;
  }

  /** Whether something waits (keys typed now go after it). */
  waiting(): boolean {
    return this.queue.length > 0;
  }

  /** Runs `job` once the output that arrived so far is parsed, after what waits already. */
  afterOutput(job: () => void): void {
    this.queue.push({ after: this.arrived, run: job });
    this.flush();
  }

  /** Runs `job` (keys typed) now, or after what waits. */
  inOrder(job: () => void): void {
    if (this.running || this.queue.length === 0) job();
    else this.queue.push({ after: 0, run: job });
  }

  /**
   * Output that arrived will not be parsed (the terminal is gone, or what it was written
   * through was dropped): what waits runs now, as it would have.
   */
  release(): void {
    this.parsed = this.arrived;
    this.flush();
  }

  private flush(): void {
    if (this.running) return;
    this.running = true;
    try {
      for (;;) {
        const next = this.queue[0];
        if (!next || next.after > this.parsed) break;
        this.queue.shift();
        next.run();
      }
    } finally {
      this.running = false;
    }
  }
}
