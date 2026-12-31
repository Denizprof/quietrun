import path from 'node:path';
import { isInside } from '../core/configuration.js';
import type { RunResult } from '../core/result.js';
import type { SummaryLine } from '../engine/summary-builder.js';
import { formatBytes, formatNumber, plural } from '../utils/format.js';
import type { Painter } from './style.js';

/** Wraps at spaces with a hanging indent. Used on terminals only, never for pipes. */
export function wrap(text: string, indent: number, width: number): string[] {
  const room = width - indent;
  if (room < 20 || text.length <= room) return [text];
  const lines: string[] = [];
  let rest = text;
  while (rest.length > room) {
    const space = rest.lastIndexOf(' ', room);
    const end = space > room / 3 ? space : room;
    lines.push(rest.slice(0, end));
    rest = rest.slice(end).trimStart();
  }
  if (rest !== '') lines.push(rest);
  return lines;
}

export function renderSummary(
  lines: readonly SummaryLine[],
  paint: Painter,
  width: number | null,
): string {
  const output: string[] = [];
  for (const { role, indent, text } of lines) {
    const margin = '  '.repeat(indent);
    const parts = width === null ? [text] : wrap(text, margin.length, width);
    for (const part of parts) output.push(`${margin}${paint(role, part)}`.trimEnd());
  }
  return output.join('\n');
}

export function describeReduction(result: RunResult): string {
  const { metrics } = result;
  const { originalLines, retainedLines, originalBytes, summaryBytes, reduction } = metrics;
  if (reduction === null) return 'Output: none';
  const lines = `${plural(originalLines, 'line')}, ${formatNumber(retainedLines)} quoted`;
  const bytes = `${formatBytes(originalBytes)} → ${formatBytes(summaryBytes)}`;
  if (reduction <= 0) return `Output: ${lines} · ${bytes} (no reduction, output is already short)`;
  const saved = metrics.estimatedTokens.original - metrics.estimatedTokens.summary;
  // Rounding must not claim a complete reduction.
  const percent = Math.min(99.9, Math.floor(reduction * 1000) / 10).toFixed(1);
  return `Output: ${lines} · ${bytes} (${percent}% smaller, est. ${formatNumber(saved)} fewer tokens)`;
}

/** The lines below the summary: metrics, parser and where to find the full logs. */
export function renderFooter(result: RunResult, paint: Painter, cwd: string): string {
  const { parser, runId, logs } = result;
  const inner = parser.recognized.filter((tool) => tool !== parser.id && tool !== 'generic');
  const name = [parser.id, ...inner].join(' + ');
  const partial = parser.partial ? ', partial interpretation' : '';
  const directory = isInside(cwd, logs.directory)
    ? path.relative(cwd, logs.directory)
    : logs.directory;
  return [
    describeReduction(result),
    `Parser: ${name} (${parser.confidence} confidence${partial})`,
    `Logs:   ${directory}`,
    `        quietrun logs --stdout ${runId}  (or --stderr)`,
  ]
    .map((line) => paint('note', line))
    .join('\n');
}
