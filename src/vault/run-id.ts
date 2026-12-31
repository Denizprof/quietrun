import { randomBytes } from 'node:crypto';
import { QuietRunError } from '../core/errors.js';

const PATTERN = /^\d{8}-\d{9}-[0-9a-f]{8}$/;

/** UTC timestamp with milliseconds plus randomness: sortable and collision-resistant. */
export function createRunId(now: Date = new Date()): string {
  const digits = now.toISOString().replace(/\D/g, '');
  return `${digits.slice(0, 8)}-${digits.slice(8, 17)}-${randomBytes(4).toString('hex')}`;
}

export function isRunId(value: string): boolean {
  return PATTERN.test(value);
}

/** The strict format doubles as protection against path traversal. */
export function assertRunId(value: string): void {
  if (!isRunId(value)) {
    throw new QuietRunError(
      'usage',
      `Invalid run ID: ${JSON.stringify(value.slice(0, 80))}`,
      'Use an ID from `quietrun logs --list`, or `last`.',
    );
  }
}
