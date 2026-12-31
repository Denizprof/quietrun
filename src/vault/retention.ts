import { rm } from 'node:fs/promises';
import path from 'node:path';
import { QuietRunError } from '../core/errors.js';
import { findRun, listRuns, type ListedRun } from './retrieval.js';
import { runsDirectory } from './run-store.js';

const DAY_MS = 86_400_000;

export interface RetentionPolicy {
  maxAgeMs: number | null;
  maxRuns: number | null;
}

export function startOf(runId: string): Date {
  const [, y, mo, d, h, mi, s, ms] =
    /^(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)(\d{3})/.exec(runId) ?? [];
  return new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}.${ms}Z`);
}

/** Parses `30d`, `12h`, `2w`. */
export function parseAge(text: string): number {
  const match = /^(\d{1,5})(m|h|d|w)$/.exec(text);
  if (!match) {
    throw new QuietRunError(
      'usage',
      `Invalid age: ${JSON.stringify(text)}`,
      'Use a number followed by m, h, d or w, for example 30d.',
    );
  }
  const unit = { m: 60_000, h: 3_600_000, d: DAY_MS, w: 7 * DAY_MS }[match[2] ?? ''] ?? DAY_MS;
  return Number(match[1]) * unit;
}

/** Selects the runs a policy would delete. Runs still in progress are never selected. */
export async function selectExpired(
  storageDir: string,
  policy: RetentionPolicy,
  now = Date.now(),
): Promise<ListedRun[]> {
  if (policy.maxAgeMs === null && policy.maxRuns === null) return [];
  const runs = await listRuns(storageDir);
  return runs.filter((run, index) => {
    if (run.status === 'running') return false;
    const isTooOld =
      policy.maxAgeMs !== null && now - startOf(run.runId).getTime() > policy.maxAgeMs;
    return isTooOld || (policy.maxRuns !== null && index >= policy.maxRuns);
  });
}

export async function deleteRuns(storageDir: string, runs: readonly ListedRun[]): Promise<void> {
  for (const { runId } of runs) {
    // Validates the ID again and refuses symbolic links.
    await findRun(storageDir, runId);
    await rm(path.join(runsDirectory(storageDir), runId), { recursive: true, maxRetries: 3 });
  }
}
