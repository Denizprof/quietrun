import type { WriteStream } from 'node:tty';
import { formatDuration, plural } from '../utils/format.js';

const INTERVAL_MS = 1000;

/** A single status line on an interactive stderr. Silent everywhere else. */
export class Progress {
  lines = 0;
  private readonly stream: WriteStream;
  private readonly timer: NodeJS.Timeout | null;
  private isVisible = false;

  constructor(stream: WriteStream, enabled: boolean) {
    this.stream = stream;
    if (!enabled || !stream.isTTY) {
      this.timer = null;
      return;
    }
    const start = Date.now();
    this.timer = setInterval(() => {
      const elapsed = formatDuration(Math.round((Date.now() - start) / 1000) * 1000);
      const text = `quietrun · running ${elapsed} · ${plural(this.lines, 'line')} captured`;
      this.stream.write(`\r\x1b[2K${text.slice(0, Math.max(0, this.stream.columns - 1))}`);
      this.isVisible = true;
    }, INTERVAL_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.isVisible) this.stream.write('\r\x1b[2K');
    this.isVisible = false;
  }
}
