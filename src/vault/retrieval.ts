import { createReadStream } from 'node:fs';
import { lstat, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { errorCode, QuietRunError } from '../core/errors.js';
import type { RunResult, StatusKind, StreamName } from '../core/result.js';
import { assertRunId, isRunId } from './run-id.js';
import { METADATA_VERSION, RUN_FILES, runsDirectory, type RunMetadata } from './run-store.js';

/**
 * `incomplete`: QuietRun never finished the run. `unreadable`: the metadata is missing
 * or corrupted. The logs of such runs can still be opened.
 */
export type ListedStatus = StatusKind | 'running' | 'incomplete' | 'unreadable';

export interface ListedRun {
  runId: string;
  directory: string;
  status: ListedStatus;
  metadata: RunMetadata | null;
}

function isRunMetadata(value: unknown): value is RunMetadata {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Partial<Record<string, unknown>>;
  if (record['schemaVersion'] !== METADATA_VERSION || typeof record['runId'] !== 'string')
    return false;
  const command = record['command'] as { executable?: unknown; args?: unknown } | null | undefined;
  if (typeof command?.executable !== 'string' || !Array.isArray(command.args)) return false;
  if (record['state'] === 'running') return typeof record['quietrunPid'] === 'number';
  const status = record['status'] as { kind?: unknown } | null | undefined;
  return (
    record['state'] === 'finished' &&
    typeof status?.kind === 'string' &&
    typeof record['durationMs'] === 'number' &&
    typeof record['exitCode'] === 'number'
  );
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === 'EPERM';
  }
}

async function readMetadata(directory: string): Promise<RunMetadata | null> {
  try {
    const parsed: unknown = JSON.parse(
      await readFile(path.join(directory, RUN_FILES.metadata), 'utf8'),
    );
    return isRunMetadata(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function statusOf(metadata: RunMetadata | null): ListedStatus {
  if (metadata === null) return 'unreadable';
  if (metadata.state === 'finished') return metadata.status.kind;
  return isAlive(metadata.quietrunPid) ? 'running' : 'incomplete';
}

async function describe(storageDir: string, runId: string): Promise<ListedRun> {
  const directory = path.join(runsDirectory(storageDir), runId);
  const metadata = await readMetadata(directory);
  return { runId, directory, metadata, status: statusOf(metadata) };
}

/** All run IDs, newest first. Anything that is not a real run directory is ignored. */
export async function listRunIds(storageDir: string): Promise<string[]> {
  try {
    const entries = await readdir(runsDirectory(storageDir), { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && isRunId(entry.name))
      .map((entry) => entry.name)
      .sort()
      .reverse();
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return [];
    throw error;
  }
}

export async function listRuns(
  storageDir: string,
  options: { limit?: number; status?: ListedStatus | undefined } = {},
): Promise<ListedRun[]> {
  const { limit = Number.POSITIVE_INFINITY, status } = options;
  const runs: ListedRun[] = [];
  for (const runId of await listRunIds(storageDir)) {
    if (runs.length >= limit) break;
    const run = await describe(storageDir, runId);
    if (status === undefined || run.status === status) runs.push(run);
  }
  return runs;
}

/** Finds a run by its exact ID or the word `last`. */
export async function findRun(storageDir: string, reference: string): Promise<ListedRun> {
  if (reference === 'last') {
    const [latest] = await listRunIds(storageDir);
    if (latest === undefined) {
      throw new QuietRunError('not-found', `No runs are stored in ${storageDir}`);
    }
    return describe(storageDir, latest);
  }
  assertRunId(reference);
  const directory = path.join(runsDirectory(storageDir), reference);
  try {
    // lstat: a symbolic link must not lead out of the vault.
    if ((await lstat(directory)).isDirectory()) return await describe(storageDir, reference);
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
  }
  throw new QuietRunError(
    'not-found',
    `Run ${reference} does not exist in ${storageDir}`,
    'List stored runs with `quietrun logs --list`.',
  );
}

export async function readResult(run: ListedRun): Promise<RunResult | null> {
  try {
    const text = await readFile(await vaultFile(run, 'result'), 'utf8');
    const parsed = JSON.parse(text) as RunResult;
    return Array.isArray(parsed.errors) && typeof parsed.status.kind === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

/** Resolves a file of a run and refuses anything but a regular file. */
export async function vaultFile(run: ListedRun, name: keyof typeof RUN_FILES): Promise<string> {
  const file = path.join(run.directory, RUN_FILES[name]);
  try {
    if ((await lstat(file)).isFile()) return file;
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
  }
  throw new QuietRunError('not-found', `Run ${run.runId} has no ${RUN_FILES[name]}`);
}

export async function openLog(run: ListedRun, stream: StreamName): Promise<AsyncIterable<Buffer>> {
  return createReadStream(await vaultFile(run, stream)) as AsyncIterable<Buffer>;
}
