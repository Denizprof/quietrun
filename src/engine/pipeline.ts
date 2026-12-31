import { errorMessage } from '../core/errors.js';
import type { StreamName, StreamStats } from '../core/result.js';
import { ParserSession } from '../parsers/session.js';
import type { Line, ParseOutcome, ParserDefinition } from '../parsers/types.js';
import { LineReader } from '../utils/line-reader.js';
import type { LineRedactor, Redactor } from '../security/redactor.js';
import { sanitizeLine } from '../security/safe-display.js';
import { ExcerptCollector } from './excerpt.js';

export interface PipelineOptions {
  parser: ParserDefinition;
  redactor: Redactor;
  fullLimit: number;
  tailLimit: number;
  onLine?: ((line: Line) => void) | undefined;
}

export interface Analysis {
  outcome: ParseOutcome | null;
  parserError: string | null;
  excerpt: ExcerptCollector;
  streams: Record<StreamName, StreamStats>;
}

interface Channel {
  reader: LineReader;
  redactor: LineRedactor;
}

/**
 * bytes → lines → control characters removed → secrets masked → parser + excerpt.
 *
 * Masking happens before anything is retained, so no later stage can leak a secret.
 * All state is bounded; the output itself is never held in memory.
 */
export class OutputPipeline {
  private readonly excerpt: ExcerptCollector;
  private readonly channels: Record<StreamName, Channel>;
  private session: ParserSession | null;
  private parserError: string | null = null;
  private readonly onLine: ((line: Line) => void) | undefined;

  constructor(options: PipelineOptions) {
    this.session = new ParserSession(options.parser);
    this.excerpt = new ExcerptCollector(options.fullLimit, options.tailLimit);
    this.onLine = options.onLine;
    const channel = (stream: StreamName): Channel => ({
      reader: new LineReader(({ number, text }) => {
        this.process(stream, number, text);
      }),
      redactor: options.redactor.forStream(),
    });
    this.channels = { stdout: channel('stdout'), stderr: channel('stderr') };
  }

  push(stream: StreamName, chunk: Buffer): void {
    this.channels[stream].reader.push(chunk);
  }

  get lineCount(): number {
    return this.channels.stdout.reader.lines + this.channels.stderr.reader.lines;
  }

  finish(): Analysis {
    this.channels.stdout.reader.end();
    this.channels.stderr.reader.end();
    let outcome: ParseOutcome | null = null;
    try {
      outcome = this.session?.finish() ?? null;
    } catch (error) {
      this.parserError = errorMessage(error);
    }
    return {
      outcome,
      parserError: this.parserError,
      excerpt: this.excerpt,
      streams: { stdout: this.stats('stdout'), stderr: this.stats('stderr') },
    };
  }

  private process(stream: StreamName, number: number, raw: string): void {
    const text = this.channels[stream].redactor.redact(sanitizeLine(raw).trimEnd());
    const line: Line = { stream, line: number, text };
    this.excerpt.add(line);
    this.onLine?.(line);
    if (!this.session) return;
    try {
      this.session.accept(line);
    } catch (error) {
      // A broken parser must cost the interpretation, never the run or its logs.
      this.parserError = errorMessage(error);
      this.session = null;
    }
  }

  private stats(stream: StreamName): StreamStats {
    const { bytes, lines, binary, malformedUtf8 } = this.channels[stream].reader;
    return { bytes, lines, binary, malformedUtf8 };
  }
}
