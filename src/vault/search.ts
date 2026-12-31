import type { StreamName } from '../core/result.js';
import { LineReader } from '../utils/line-reader.js';
import type { Redactor } from '../security/redactor.js';
import { sanitizeLine } from '../security/safe-display.js';
import { openLog, type ListedRun } from './retrieval.js';

export interface SearchMatch {
  runId: string;
  stream: StreamName;
  line: number;
  text: string;
}

export interface LogLine {
  line: number;
  text: string;
}

/** Streams a log as sanitized, redacted lines. */
export async function* readLogLines(
  run: ListedRun,
  stream: StreamName,
  redactor: Redactor,
): AsyncGenerator<LogLine> {
  let ready: LogLine[] = [];
  const lineRedactor = redactor.forStream();
  const reader = new LineReader(({ number, text }) => {
    ready.push({ line: number, text: lineRedactor.redact(sanitizeLine(text)) });
  });
  for await (const chunk of await openLog(run, stream)) {
    reader.push(chunk);
    yield* ready;
    ready = [];
  }
  reader.end();
  yield* ready;
}

/** Case-insensitive search for literal text, newest run first. */
export async function searchRuns(
  runs: readonly ListedRun[],
  query: string,
  limit: number,
  redactor: () => Redactor,
): Promise<{ matches: SearchMatch[]; truncated: boolean }> {
  const needle = query.toLowerCase();
  const matches: SearchMatch[] = [];
  for (const run of runs) {
    for (const stream of ['stdout', 'stderr'] as const) {
      try {
        for await (const { line, text } of readLogLines(run, stream, redactor())) {
          if (!text.toLowerCase().includes(needle)) continue;
          if (matches.length >= limit) return { matches, truncated: true };
          matches.push({ runId: run.runId, stream, line, text });
        }
      } catch {
        // A damaged run must not prevent searching the others.
      }
    }
  }
  return { matches, truncated: false };
}
