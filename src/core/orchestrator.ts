import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { interpret } from '../engine/interpret.js';
import { computeMetrics, countRetainedLines } from '../engine/metrics.js';
import { OutputPipeline } from '../engine/pipeline.js';
import { LIMITS } from '../engine/selection.js';
import {
  buildSummary,
  summaryText,
  type SummaryInput,
  type SummaryLine,
} from '../engine/summary-builder.js';
import { classifyCommand } from '../parsers/detector.js';
import { getParser } from '../parsers/registry.js';
import type { Classification, Line } from '../parsers/types.js';
import { captureStream } from '../process/capture.js';
import { exitCodeFor } from '../process/exit-code.js';
import { Terminator } from '../process/signal-handler.js';
import { spawnCommand, type PipedChild } from '../process/spawn.js';
import { collectSecretValues } from '../security/environment-filter.js';
import { rawLogRedactor } from '../security/raw-log-redactor.js';
import { Redactor } from '../security/redactor.js';
import {
  createRun,
  RUN_FILES,
  writeMetadata,
  writeSummary,
  METADATA_VERSION,
} from '../vault/run-store.js';
import type { Configuration } from './configuration.js';
import { errorMessage } from './errors.js';
import {
  SCHEMA_VERSION,
  type CommandInfo,
  type ExecutionStatus,
  type RunResult,
} from './result.js';

/** Set for child processes, so a nested QuietRun can step aside. */
export const NESTED_VARIABLE = 'QUIETRUN_RUN_ID';

/**
 * After the command has exited, a background process may keep its output open forever.
 * QuietRun waits this long for further output before it stops listening.
 */
const LINGER_MS = 5000;
const SMALL_OUTPUT_LINES = 40;

export interface RunOptions {
  /** Executable and arguments, or one command string when `shell` is set. */
  command: readonly [string, ...string[]];
  configuration: Configuration;
  shell?: boolean;
  cwd?: string;
  environment?: NodeJS.ProcessEnv;
  /** Terminates the command when aborted. */
  signal?: AbortSignal;
  /** Intercept SIGINT and friends so that logs survive an interruption. */
  handleSignals?: boolean;
  onProgress?: (progress: { lines: number }) => void;
  /** Receives every sanitized, redacted line. A returned promise pauses the command. */
  onLine?: (line: Line) => Promise<void> | undefined;
}

export interface RunReport {
  result: RunResult;
  summary: SummaryLine[];
}

interface Execution {
  status: ExecutionStatus;
  pid: number | null;
  problems: string[];
}

export async function run(options: RunOptions): Promise<RunReport> {
  const { configuration, shell = false, environment = process.env } = options;
  const cwd = options.cwd ?? process.cwd();
  const [executable, ...args] = options.command;

  const redactor = new Redactor(
    configuration.redaction.summaries,
    configuration.redaction.summaries ? collectSecretValues(environment) : [],
  );
  const command: CommandInfo = {
    executable: redactor.redact(executable),
    args: redactor.redactArguments(args),
    cwd,
    shell,
  };
  const classification: Classification =
    configuration.parser !== 'auto'
      ? { parser: configuration.parser, confidence: 'high' }
      : shell
        ? { parser: 'generic', confidence: 'low' }
        : classifyCommand(options.command);

  const record = await createRun(configuration.storageDir);
  const started = new Date();
  const base = { schemaVersion: METADATA_VERSION, runId: record.runId, command } as const;
  const startedAt = started.toISOString();
  const problems: string[] = [];
  const attempt = async (what: string, action: () => Promise<void>): Promise<void> => {
    try {
      await action();
    } catch (error) {
      problems.push(`${what} could not be written: ${errorMessage(error)}`);
    }
  };
  await attempt(RUN_FILES.metadata, () =>
    writeMetadata(record.directory, {
      ...base,
      startedAt,
      state: 'running',
      quietrunPid: process.pid,
    }),
  );

  const waiting: Promise<void>[] = [];
  const pipeline = new OutputPipeline({
    parser: getParser(classification.parser),
    redactor,
    fullLimit: Math.min(SMALL_OUTPUT_LINES, configuration.maxSummaryLines),
    tailLimit: LIMITS[configuration.verbosity].excerpt,
    onLine: (line) => {
      const pending = options.onLine?.(line);
      if (pending) waiting.push(pending);
    },
  });

  const clock = performance.now();
  const execution = await execute(options, cwd, record.runId, record.files, pipeline, waiting);
  const durationMs = Math.round(performance.now() - clock);
  problems.push(...execution.problems);
  for (const file of Object.values(record.files)) {
    await attempt('A log file', () => file.close());
  }

  const { status } = execution;
  const analysis = pipeline.finish();
  await Promise.all(waiting);
  const partialResult = {
    schemaVersion: SCHEMA_VERSION,
    runId: record.runId,
    command,
    status,
    exitCode: exitCodeFor(status),
    startedAt,
    endedAt: new Date(started.getTime() + durationMs).toISOString(),
    durationMs,
    pid: execution.pid,
    output: analysis.streams,
    logs: {
      directory: record.directory,
      stdout: path.join(record.directory, RUN_FILES.stdout),
      stderr: path.join(record.directory, RUN_FILES.stderr),
    },
  } as const;

  let result: RunResult;
  let summary: SummaryLine[];
  let summaryError: string | null = null;
  const complete = (input: SummaryInput, lines: SummaryLine[]): RunResult => ({
    ...input,
    metrics: computeMetrics(
      analysis.streams,
      countRetainedLines([...input.errors, ...input.warnings], input.excerpt),
      Buffer.byteLength(summaryText(lines)),
      analysis.excerpt.noise,
    ),
  });
  const redaction = {
    enabled: redactor.enabled,
    count: redactor.count,
    kinds: redactor.kinds,
    rawLogsRedacted: configuration.redaction.rawLogs,
  };
  try {
    const view = interpret(classification, analysis, status, configuration, cwd);
    const notes = [...view.notes, ...problems];
    if (redactor.count > 0 && !configuration.redaction.rawLogs) {
      notes.push(
        `Masked ${redactor.count === 1 ? 'a likely secret' : `${redactor.count} likely secrets`}. The raw logs are unredacted; do not share them unchecked.`,
      );
    }
    const input: SummaryInput = {
      ...partialResult,
      parser: { ...view.parser, partial: view.parser.partial || problems.length > 0 },
      tests: view.outcome.tests,
      build: view.outcome.build,
      groups: view.outcome.groups,
      errors: view.errors,
      warnings: view.warnings,
      omitted: view.omitted,
      facts: view.outcome.facts,
      notes,
      excerpt: view.excerpt,
      redaction,
      capture: { complete: problems.length === 0, problems },
    };
    summary = buildSummary(input);
    result = complete(input, summary);
  } catch (error) {
    // The outcome of the command and its logs matter more than the summary.
    summaryError = errorMessage(error);
    const notes = [
      `The summary could not be generated: ${summaryError}. The full logs are available.`,
    ];
    result = complete(
      {
        ...partialResult,
        parser: { id: classification.parser, confidence: 'low', recognized: [], partial: true },
        tests: null,
        build: null,
        groups: [],
        errors: [],
        warnings: [],
        omitted: { errors: 0, warnings: 0 },
        facts: [],
        notes,
        excerpt: null,
        redaction,
        capture: { complete: problems.length === 0, problems },
      },
      [],
    );
    summary = notes.map((text) => ({ role: 'note', indent: 0, text }));
  }

  const before = problems.length;
  await attempt('The summary', () => writeSummary(record.directory, result, summaryText(summary)));
  await attempt(RUN_FILES.metadata, () =>
    writeMetadata(record.directory, {
      ...base,
      startedAt,
      state: 'finished',
      endedAt: result.endedAt,
      durationMs,
      pid: result.pid,
      status,
      exitCode: result.exitCode,
      parser: result.parser,
      output: result.output,
      captureComplete: result.capture.complete,
      summaryError,
    }),
  );
  for (const problem of problems.slice(before)) {
    result.notes.push(problem);
    summary.push({ role: 'note', indent: 0, text: `Note: ${problem}` });
  }
  return { result, summary };
}

async function execute(
  options: RunOptions,
  cwd: string,
  runId: string,
  files: { stdout: FileHandle; stderr: FileHandle },
  pipeline: OutputPipeline,
  waiting: Promise<void>[],
): Promise<Execution> {
  const { configuration, environment = process.env } = options;
  const outcome = await spawnCommand({
    command: options.command,
    shell: options.shell ?? false,
    cwd,
    environment: { ...environment, [NESTED_VARIABLE]: runId },
  });
  if (!outcome.started) return { status: outcome.status, pid: null, problems: [] };

  const { child } = outcome;
  const pid = child.pid ?? null;
  const exited = waitForExit(child);
  const terminator = new Terminator(child.pid ?? -1, outcome.runsBatchFile);
  if (options.handleSignals) terminator.handleSignals();
  if (options.signal) terminator.listenTo(options.signal);
  if (configuration.timeoutMs !== null) terminator.startTimeout(configuration.timeoutMs);

  let lastOutput: number;
  const capture = (name: 'stdout' | 'stderr') =>
    captureStream({
      name,
      source: child[name],
      file: files[name],
      store: configuration.redaction.rawLogs
        ? rawLogRedactor(collectSecretValues(environment))
        : undefined,
      analyze: (chunk) => {
        lastOutput = Date.now();
        pipeline.push(name, chunk);
        options.onProgress?.({ lines: pipeline.lineCount });
        if (waiting.length === 0) return undefined;
        return Promise.all(waiting.splice(0)).then(() => undefined);
      },
    });
  const captured = Promise.all([capture('stdout'), capture('stderr')]);
  const drained = captured.then(() => true);

  const { code, signal } = await exited;
  terminator.childExited();
  const status = describeExit(code, signal, terminator, configuration.timeoutMs);
  const wasInterrupted = terminator.interruption !== null;
  const problems: string[] = [];
  lastOutput = Date.now();
  while (!(await Promise.race([drained, sleep(50, false)]))) {
    const isImpatient = !wasInterrupted && terminator.interruption !== null;
    if (isImpatient || Date.now() - lastOutput > LINGER_MS) {
      child.stdout.destroy();
      child.stderr.destroy();
      problems.push(
        'A background process kept the output open after the command exited; later output was not captured.',
      );
      break;
    }
  }
  for (const part of await captured) problems.push(...part.problems);
  terminator.dispose();
  return { status, pid, problems };
}

function waitForExit(
  child: PipedChild,
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  return new Promise((resolve) => {
    child.once('exit', (code, signal) => {
      resolve({ code, signal });
    });
  });
}

function describeExit(
  code: number | null,
  signal: NodeJS.Signals | null,
  terminator: Terminator,
  timeoutMs: number | null,
): ExecutionStatus {
  if (terminator.timedOut) return { kind: 'timed-out', timeoutMs: timeoutMs ?? 0 };
  if (terminator.interruption) {
    return { kind: 'interrupted', signal: terminator.interruption.signal, exitCode: code };
  }
  if (signal !== null) return { kind: 'terminated', signal };
  if (code === 0) return { kind: 'succeeded', exitCode: 0 };
  return { kind: 'failed', exitCode: code ?? 1 };
}
