import type { Excerpt, ExcerptLine } from '../core/result.js';
import type { Line } from '../parsers/types.js';
import { classifyLine, looksLikeFailure } from './line-classifier.js';

const BEFORE = 3;
const AFTER = 8;
const MAX_WINDOW_LINES = 160;

interface Entry extends ExcerptLine {
  order: number;
}

export interface NoiseCounts {
  blank: number;
  progress: number;
  status: number;
  duplicate: number;
}

/**
 * Keeps a bounded selection of the output for runs that no parser can explain: every
 * line while the output is short, otherwise the end plus the surroundings of lines
 * that look like failures. Repetitions within the selection are folded and counted.
 */
export class ExcerptCollector {
  readonly noise: NoiseCounts = { blank: 0, progress: 0, status: 0, duplicate: 0 };
  private readonly fullLimit: number;
  private readonly tailLimit: number;
  private full: Entry[] | null = [];
  private readonly tail: Entry[] = [];
  private readonly tailByText = new Map<string, Entry>();
  private readonly windows = new Set<Entry>();
  private after = 0;
  private order = 0;

  constructor(fullLimit: number, tailLimit: number) {
    this.fullLimit = fullLimit;
    this.tailLimit = tailLimit;
  }

  add(line: Line): void {
    this.order += 1;
    if (this.full) {
      if (this.full.length < this.fullLimit) this.full.push(this.entry(line));
      else this.full = null;
    }
    const kind = classifyLine(line.text);
    if (kind !== 'content') {
      this.noise[kind] += 1;
      return;
    }
    const key = `${line.stream}\0${line.text}`;
    const known = this.tailByText.get(key);
    if (known) {
      known.repeats += 1;
      this.noise.duplicate += 1;
      return;
    }
    const entry = this.entry(line);
    if (this.windows.size < MAX_WINDOW_LINES) this.collectWindow(entry);
    this.tail.push(entry);
    this.tailByText.set(key, entry);
    if (this.tail.length > Math.max(this.tailLimit, BEFORE)) {
      const removed = this.tail.shift();
      if (removed) this.tailByText.delete(`${removed.stream}\0${removed.text}`);
    }
  }

  /** The complete output, or null if it was longer than the limit. */
  complete(): Excerpt | null {
    return this.full ? { mode: 'full', lines: this.full.map(publicLine) } : null;
  }

  selection(limit: number, withWindows: boolean): Excerpt {
    const tail = this.tail.slice(-limit);
    const chosen = new Set(tail);
    if (withWindows) {
      // The end of the output usually holds the verdict, so windows get what is left.
      let room = limit;
      for (const entry of this.windows) {
        if (room === 0) break;
        if (chosen.has(entry)) continue;
        chosen.add(entry);
        room -= 1;
      }
    }
    const lines = [...chosen].sort((a, b) => a.order - b.order);
    return { mode: 'tail', lines: lines.map(publicLine) };
  }

  private collectWindow(entry: Entry): void {
    if (looksLikeFailure(entry.text)) {
      for (const previous of this.tail.slice(-BEFORE)) this.windows.add(previous);
      this.windows.add(entry);
      this.after = AFTER;
    } else if (this.after > 0) {
      this.after -= 1;
      this.windows.add(entry);
    }
  }

  private entry(line: Line): Entry {
    return { ...line, repeats: 1, order: this.order };
  }
}

function publicLine({ stream, line, text, repeats }: Entry): ExcerptLine {
  return { stream, line, text, repeats };
}
