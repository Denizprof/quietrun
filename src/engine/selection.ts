import path from 'node:path';
import { isInside, type Verbosity } from '../core/configuration.js';
import type { Diagnostic, Excerpt } from '../core/result.js';
import { isForeignFile } from '../parsers/support.js';

export interface Limits {
  errors: number;
  warnings: number;
  context: number;
  excerpt: number;
}

export const LIMITS: Record<Verbosity, Limits> = {
  minimal: { errors: 3, warnings: 0, context: 3, excerpt: 10 },
  normal: { errors: 10, warnings: 5, context: 12, excerpt: 30 },
  verbose: { errors: 50, warnings: 50, context: 40, excerpt: 100 },
};

const REDUCED_CONTEXT = 2;
/** Heading, location and message of an entry, on top of its context. */
const ENTRY_LINES = 3;

export interface Selection {
  shown: Diagnostic[];
  omitted: number;
  linesUsed: number;
}

/**
 * Applies the limits. When the line budget gets tight, entries lose context before
 * entries are left out, and whatever is left out is counted.
 */
export function selectDiagnostics(
  entries: Diagnostic[],
  limit: number,
  contextLimit: number,
  budget: number,
  cwd: string,
): Selection {
  const shown: Diagnostic[] = [];
  let linesUsed = 0;
  for (const entry of entries) {
    if (shown.length >= limit || linesUsed + ENTRY_LINES > budget) break;
    // Leave room for the headings of the entries that follow.
    const waiting = Math.min(limit, entries.length) - shown.length - 1;
    const room = budget - linesUsed - ENTRY_LINES * (1 + waiting);
    const size = Math.max(Math.min(contextLimit, room), Math.min(REDUCED_CONTEXT, contextLimit));
    const context = entry.context.slice(0, size);
    while (context.at(-1)?.text.trim() === '') context.pop();
    shown.push({ ...entry, context, location: relativeLocation(entry, cwd) });
    linesUsed += ENTRY_LINES + context.length;
  }
  return { shown, omitted: entries.length - shown.length, linesUsed };
}

function relativeLocation(entry: Diagnostic, cwd: string): Diagnostic['location'] {
  const at = entry.location;
  if (!at || !path.isAbsolute(at.file) || isForeignFile(at.file) || !isInside(cwd, at.file))
    return at;
  return { ...at, file: path.relative(cwd, at.file) };
}

export function limitExcerpt(excerpt: Excerpt, budget: number): Excerpt {
  if (excerpt.lines.length <= budget) return excerpt;
  return { mode: 'tail', lines: excerpt.lines.slice(-Math.max(budget, 1)) };
}
