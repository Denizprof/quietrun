import type { CompressionMetrics, Diagnostic, Excerpt, StreamStats } from '../core/result.js';
import type { NoiseCounts } from './excerpt.js';

const BYTES_PER_TOKEN = 4;

/** Distinct lines of the original output that are quoted in the summary. */
export function countRetainedLines(diagnostics: Diagnostic[], excerpt: Excerpt | null): number {
  const lines = new Set<string>();
  for (const entry of diagnostics) {
    lines.add(`${entry.origin.stream}:${entry.origin.line}`);
    for (const quoted of entry.context) lines.add(`${quoted.stream}:${quoted.line}`);
  }
  for (const quoted of excerpt?.lines ?? []) lines.add(`${quoted.stream}:${quoted.line}`);
  return lines.size;
}

export function computeMetrics(
  streams: { stdout: StreamStats; stderr: StreamStats },
  retainedLines: number,
  summaryBytes: number,
  noise: NoiseCounts,
): CompressionMetrics {
  const originalLines = streams.stdout.lines + streams.stderr.lines;
  const originalBytes = streams.stdout.bytes + streams.stderr.bytes;
  return {
    originalLines,
    retainedLines,
    omittedLines: Math.max(0, originalLines - retainedLines),
    originalBytes,
    summaryBytes,
    reduction: originalBytes === 0 ? null : 1 - summaryBytes / originalBytes,
    estimatedTokens: {
      original: Math.ceil(originalBytes / BYTES_PER_TOKEN),
      summary: Math.ceil(summaryBytes / BYTES_PER_TOKEN),
      method: 'bytes/4',
    },
    noise: { ...noise },
  };
}
