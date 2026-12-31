import { mkdir, open, writeFile, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { errorCode, errorMessage, QuietRunError } from '../core/errors.js';
import type {
  CommandInfo,
  ExecutionStatus,
  ParserInfo,
  RunResult,
  StreamName,
  StreamStats,
} from '../core/result.js';
import {
  ensurePrivateDirectory,
  PRIVATE_DIRECTORY,
  PRIVATE_FILE,
  writeFileAtomic,
} from '../utils/filesystem.js';
import { createRunId } from './run-id.js';

export const METADATA_VERSION = 1;

interface MetadataBase {
  schemaVersion: typeof METADATA_VERSION;
  runId: string;
  command: CommandInfo;
  startedAt: string;
}

/** Written before the command starts, so even a crash leaves a traceable run. */
export interface RunningMetadata extends MetadataBase {
  state: 'running';
  quietrunPid: number;
}

export interface FinishedMetadata extends MetadataBase {
  state: 'finished';
  endedAt: string;
  durationMs: number;
  pid: number | null;
  status: ExecutionStatus;
  exitCode: number;
  parser: ParserInfo;
  output: Record<StreamName, StreamStats>;
  captureComplete: boolean;
  summaryError: string | null;
}

export type RunMetadata = RunningMetadata | FinishedMetadata;

export interface RunRecord {
  runId: string;
  directory: string;
  files: Record<StreamName, FileHandle>;
}

export const RUN_FILES = {
  stdout: 'stdout.log',
  stderr: 'stderr.log',
  summary: 'summary.md',
  result: 'summary.json',
  metadata: 'metadata.json',
} as const;

export const runsDirectory = (storageDir: string): string => path.join(storageDir, 'runs');

const GITIGNORE = `# Created by QuietRun. Raw logs can contain secrets and do not belong in version control.\nruns/\n`;

async function writeOnce(file: string, content: string): Promise<void> {
  try {
    await writeFile(file, content, { flag: 'wx' });
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') throw error;
  }
}

/** Creates the directory and log files of a new run. Never touches an existing run. */
export async function createRun(storageDir: string): Promise<RunRecord> {
  try {
    const runs = runsDirectory(storageDir);
    await ensurePrivateDirectory(runs);
    await writeOnce(path.join(storageDir, '.gitignore'), GITIGNORE);
    for (let attempt = 0; ; attempt += 1) {
      const runId = createRunId();
      const directory = path.join(runs, runId);
      try {
        await mkdir(directory, { mode: PRIVATE_DIRECTORY });
      } catch (error) {
        if (errorCode(error) === 'EEXIST' && attempt < 5) continue;
        throw error;
      }
      const stdout = await open(path.join(directory, RUN_FILES.stdout), 'ax', PRIVATE_FILE);
      const stderr = await open(path.join(directory, RUN_FILES.stderr), 'ax', PRIVATE_FILE);
      return { runId, directory, files: { stdout, stderr } };
    }
  } catch (error) {
    throw new QuietRunError(
      'storage',
      `Cannot create the log vault in ${storageDir}: ${errorMessage(error)}`,
      'The command was not run. Check permissions and free space, or set "storageDir".',
    );
  }
}

export async function writeMetadata(directory: string, metadata: RunMetadata): Promise<void> {
  await writeFileAtomic(
    path.join(directory, RUN_FILES.metadata),
    `${JSON.stringify(metadata, null, 2)}\n`,
  );
}

export async function writeSummary(
  directory: string,
  result: RunResult,
  text: string,
): Promise<void> {
  // The fence must be longer than any run of backticks in the quoted output.
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map(([run]) => run.length));
  const fence = '`'.repeat(longest + 1);
  const markdown = `# QuietRun ${result.runId}\n\n${fence}text\n${text}\n${fence}\n`;
  await writeFileAtomic(path.join(directory, RUN_FILES.summary), markdown);
  await writeFileAtomic(
    path.join(directory, RUN_FILES.result),
    `${JSON.stringify(result, null, 2)}\n`,
  );
}
