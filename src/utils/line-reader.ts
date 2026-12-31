import { StringDecoder } from 'node:string_decoder';

/** Analysis never needs more of a line than this; the raw log keeps all of it. */
export const MAX_LINE_LENGTH = 4096;
const WORTH_KEEPING = /\b(?:error|fail|fatal|panic|warn)/i;

export interface RawLine {
  /** 1-based, counting line feeds, so it matches editors and `sed -n`. */
  number: number;
  text: string;
}

/**
 * Splits a byte stream into lines with bounded memory. Handles multi-byte characters
 * across chunks, oversized lines, and progress output that rewrites a line using
 * carriage returns.
 */
export class LineReader {
  bytes = 0;
  lines = 0;
  binary = false;
  malformedUtf8 = false;
  private readonly decoder = new StringDecoder('utf8');
  private readonly emit: (line: RawLine) => void;
  private buffer = '';
  private overflow = 0;
  private pendingReturn = false;
  private open = false;

  constructor(emit: (line: RawLine) => void) {
    this.emit = emit;
  }

  push(chunk: Buffer): void {
    this.bytes += chunk.length;
    if (!this.binary && chunk.includes(0)) {
      this.binary = true;
      this.buffer = '';
    }
    if (this.binary) {
      for (let at = chunk.indexOf(10); at !== -1; at = chunk.indexOf(10, at + 1)) this.lines += 1;
      this.open = chunk.length > 0 ? chunk[chunk.length - 1] !== 10 : this.open;
      return;
    }
    this.consume(this.decoder.write(chunk));
  }

  end(): void {
    if (!this.binary) this.consume(this.decoder.end());
    if (this.binary) {
      if (this.open) this.lines += 1;
    } else if (this.open) {
      this.finishLine();
    }
  }

  private consume(text: string): void {
    if (text === '') return;
    if (!this.malformedUtf8 && text.includes('\uFFFD')) this.malformedUtf8 = true;
    let start = 0;
    while (start < text.length) {
      const feed = text.indexOf('\n', start);
      const end = feed === -1 ? text.length : feed;
      this.append(text.slice(start, end));
      if (feed === -1) {
        this.open = true;
        return;
      }
      this.finishLine();
      start = feed + 1;
    }
  }

  private append(text: string): void {
    if (text === '') return;
    let rest = text;
    if (this.pendingReturn) {
      this.pendingReturn = false;
      this.rewind();
    }
    if (rest.endsWith('\r')) {
      this.pendingReturn = true;
      rest = rest.replace(/\r+$/, '');
    }
    let start = 0;
    for (let at = rest.indexOf('\r'); at !== -1; at = rest.indexOf('\r', start)) {
      this.store(rest.slice(start, at));
      this.rewind();
      start = at + 1;
    }
    this.store(rest.slice(start));
  }

  private store(text: string): void {
    const room = MAX_LINE_LENGTH - this.buffer.length;
    if (text.length <= room) {
      this.buffer += text;
    } else {
      this.buffer += text.slice(0, Math.max(0, room));
      this.overflow += text.length - Math.max(0, room);
    }
  }

  /** A carriage return makes the terminal overwrite the line; keep it only if it matters. */
  private rewind(): void {
    if (WORTH_KEEPING.test(this.buffer))
      this.emit({ number: this.lines + 1, text: this.current() });
    this.buffer = '';
    this.overflow = 0;
  }

  private finishLine(): void {
    this.pendingReturn = false;
    this.lines += 1;
    this.emit({ number: this.lines, text: this.current() });
    this.buffer = '';
    this.overflow = 0;
    this.open = false;
  }

  private current(): string {
    if (this.overflow === 0) return this.buffer;
    // Cut at a space so that a token is never shown in part, which could defeat redaction.
    const space = this.buffer.lastIndexOf(' ');
    const kept =
      space > MAX_LINE_LENGTH / 2 ? this.buffer.slice(0, space) : this.buffer.slice(0, 200);
    const dropped = this.buffer.length - kept.length + this.overflow;
    return `${kept} [… ${dropped} more characters]`;
  }
}
