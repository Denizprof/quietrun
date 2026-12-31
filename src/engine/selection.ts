import path from 'node:path';
import { type Verbosity } from '../core/configuration.js';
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

/**
 * Shortens paths inside the project. The path style follows the project directory, not
 * the host, so that output recorded on Windows reads the same everywhere.
 */
function relativeLocation(entry: Diagnostic, cwd: string): Diagnostic['location'] {
  const at = entry.location;
  const style = /^[a-z]:[\\/]/i.test(cwd) ? path.win32 : path.posix;
  if (!at || !style.isAbsolute(at.file) || isForeignFile(at.file)) return at;
  const file = style.relative(cwd, at.file);
  const isOutside = file === '..' || file.startsWith(`..${style.sep}`) || style.isAbsolute(file);
  return isOutside ? at : { ...at, file };
}

export function limitExcerpt(excerpt: Excerpt, budget: number): Excerpt {
  if (excerpt.lines.length <= budget) return excerpt;
  return { mode: 'tail', lines: excerpt.lines.slice(-Math.max(budget, 1)) };
}
