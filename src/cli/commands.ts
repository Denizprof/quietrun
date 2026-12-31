import path from 'node:path';
import { loadConfiguration, type Configuration } from '../core/configuration.js';
import { errorMessage, QuietRunError } from '../core/errors.js';
import { NESTED_VARIABLE, run, type RunReport } from '../core/orchestrator.js';
import type { ExecutionStatus } from '../core/result.js';
import { buildSummary } from '../engine/summary-builder.js';
import { installSkill } from '../integrations/skill-installer.js';
import { bundledSkill, skillDirectory } from '../integrations/skill-locations.js';
import { validateSkill, type SkillReport } from '../integrations/skill-validator.js';
import type { Line } from '../parsers/types.js';
import { exitCodeFor } from '../process/exit-code.js';
import { Terminator } from '../process/signal-handler.js';
import { spawnCommand } from '../process/spawn.js';
import { collectSecretValues } from '../security/environment-filter.js';
import { Redactor } from '../security/redactor.js';
import { sanitizeLine } from '../security/safe-display.js';
import { Progress } from '../terminal/progress.js';
import { renderFooter, renderSummary } from '../terminal/renderer.js';
import { createPainter, useColor } from '../terminal/style.js';
import { displayCommand, formatDuration, plural } from '../utils/format.js';
import { deleteRuns, parseAge, selectExpired, startOf } from '../vault/retention.js';
import { findRun, listRuns, openLog, readResult, type ListedRun } from '../vault/retrieval.js';
import { readLogLines, searchRuns } from '../vault/search.js';
import type { Invocation, LogsAction } from './arguments.js';
import { print, printJson, write } from './output.js';

type Of<K extends Invocation['kind']> = Extract<Invocation, { kind: K }>;

const terminalWidth = (stream: NodeJS.WriteStream): number | null =>
  stream.isTTY ? Math.max(40, stream.columns || 80) : null;

function currentDirectory(): string {
  try {
    return process.cwd();
  } catch (error) {
    throw new QuietRunError('storage', `The working directory is gone: ${errorMessage(error)}`);
  }
}

const makeRedactor = (configuration: Configuration): Redactor =>
  new Redactor(configuration.redaction.summaries, collectSecretValues(process.env));

export async function runCommand(invocation: Of<'run'>): Promise<number> {
  const cwd = currentDirectory();
  const { values: configuration } = await loadConfiguration(cwd, invocation.overrides);
  // An outer QuietRun already captures and summarizes this output.
  if (process.env[NESTED_VARIABLE] && !invocation.json) return passThrough(invocation, cwd);

  // JSON always carries the structured summary, whatever the configuration file says.
  const isLive = !configuration.compress && !invocation.json;
  const progress = new Progress(process.stderr, !isLive && !invocation.json);
  const printLine = ({ stream, text }: Line): Promise<void> | undefined =>
    write(process[stream], `${text}\n`);
  let report: RunReport;
  try {
    report = await run({
      command: invocation.command,
      shell: invocation.shell,
      cwd,
      configuration,
      handleSignals: true,
      onProgress: ({ lines }) => {
        progress.lines = lines;
      },
      ...(isLive ? { onLine: printLine } : {}),
    });
  } finally {
    progress.stop();
  }
  const { result, summary } = report;
  if (invocation.json) {
    await printJson(result);
    return result.exitCode;
  }
  const target = isLive ? process.stderr : process.stdout;
  const paint = createPainter(useColor(configuration.color, target.isTTY));
  const lines = isLive ? buildSummary(result, true) : summary;
  const body = renderSummary(lines, paint, terminalWidth(target));
  await write(target, `${isLive ? '\n' : ''}${body}\n\n${renderFooter(result, paint, cwd)}\n`);
  return result.exitCode;
}

async function passThrough({ command, shell }: Of<'run'>, cwd: string): Promise<number> {
  const outcome = await spawnCommand({
    command,
    shell,
    cwd,
    environment: process.env,
    output: 'inherit',
  });
  if (!outcome.started) {
    await write(process.stderr, `quietrun: ${outcome.status.message}\n`);
    return exitCodeFor(outcome.status);
  }
  const terminator = new Terminator(outcome.child.pid ?? -1, outcome.runsBatchFile);
  terminator.handleSignals();
  const status = await new Promise<ExecutionStatus>((resolve) => {
    outcome.child.once('exit', (code, signal) => {
      if (signal !== null) resolve({ kind: 'terminated', signal });
      else resolve(code ? { kind: 'failed', exitCode: code } : { kind: 'succeeded', exitCode: 0 });
    });
  });
  terminator.dispose();
  return exitCodeFor(status);
}

export async function logsCommand(invocation: Of<'logs'>): Promise<number> {
  const cwd = currentDirectory();
  const { values: configuration } = await loadConfiguration(cwd);
  const { action, json, limit } = invocation;
  const status = invocation.status ?? undefined;
  const { storageDir } = configuration;
  switch (action.kind) {
    case 'list': {
      const runs = await listRuns(storageDir, { limit, status });
      if (json) await printJson(runs.map(listEntry));
      else if (runs.length === 0) await print(`No matching runs in ${storageDir}`);
      else await print(runs.map(describeRun).join('\n'));
      return 0;
    }
    case 'search': {
      const runs = await listRuns(storageDir, { status });
      const found = await searchRuns(runs, action.query, limit, () => makeRedactor(configuration));
      if (json) {
        await printJson(found);
        return 0;
      }
      if (found.matches.length === 0) {
        await print(`No matches in ${plural(runs.length, 'run')}`);
        return 0;
      }
      const lines = found.matches.map(
        ({ runId, stream, line, text }) => `${runId} ${stream}:${line}: ${text.trim()}`,
      );
      if (found.truncated) {
        lines.push(`Stopped after ${plural(limit, 'match', 'matches')}; raise --limit for more.`);
      }
      await print(lines.join('\n'));
      return 0;
    }
    case 'show':
      await showRun(await findRun(storageDir, action.run), json, configuration, cwd);
      return 0;
    case 'stream':
      await printLog(await findRun(storageDir, action.run), action, configuration);
      return 0;
  }
}

function listEntry({ runId, status, directory, metadata }: ListedRun): Record<string, unknown> {
  const finished = metadata?.state === 'finished' ? metadata : null;
  return {
    runId,
    status,
    exitCode: finished?.exitCode ?? null,
    startedAt: metadata?.startedAt ?? startOf(runId).toISOString(),
    durationMs: finished?.durationMs ?? null,
    command: metadata?.command ?? null,
    directory,
  };
}

function describeRun({ runId, status, metadata }: ListedRun): string {
  const finished = metadata?.state === 'finished' ? metadata : null;
  const command = metadata
    ? sanitizeLine(displayCommand(metadata.command.executable, metadata.command.args))
    : '(metadata is missing or damaged)';
  const label = finished && status === 'failed' ? `failed (${finished.exitCode})` : status;
  const duration = finished ? formatDuration(finished.durationMs) : '-';
  return `${runId}  ${label.padEnd(13)}  ${duration.padStart(8)}  ${command}`;
}

async function showRun(
  listed: ListedRun,
  json: boolean,
  configuration: Configuration,
  cwd: string,
): Promise<void> {
  const result = await readResult(listed);
  if (json) {
    await printJson(result ?? listEntry(listed));
    return;
  }
  if (!result) {
    await print(
      [
        describeRun(listed),
        'No summary is available for this run. Its logs may still be complete:',
        `  quietrun logs --stdout ${listed.runId}`,
        `  quietrun logs --stderr ${listed.runId}`,
      ].join('\n'),
    );
    return;
  }
  const paint = createPainter(useColor(configuration.color, process.stdout.isTTY));
  const body = renderSummary(buildSummary(result), paint, terminalWidth(process.stdout));
  await print(`${body}\n\n${renderFooter(result, paint, cwd)}`);
}

async function printLog(
  listed: ListedRun,
  { stream, raw, range }: Extract<LogsAction, { kind: 'stream' }>,
  configuration: Configuration,
): Promise<void> {
  if (raw) {
    for await (const chunk of await openLog(listed, stream)) await write(process.stdout, chunk);
    return;
  }
  let batch = '';
  for await (const { line, text } of readLogLines(listed, stream, makeRedactor(configuration))) {
    if (range && line < range[0]) continue;
    if (range && line > range[1]) break;
    batch += `${text}\n`;
    if (batch.length > 64 * 1024) {
      await write(process.stdout, batch);
      batch = '';
    }
  }
  await write(process.stdout, batch);
}

export async function configCommand({ json }: Of<'config'>): Promise<number> {
  const { values, sources } = await loadConfiguration(currentDirectory());
  if (json) {
    await printJson({ configuration: values, sources });
    return 0;
  }
  await print(
    [
      `User file:    ${sources.user ?? '(none)'}`,
      `Project file: ${sources.project ?? '(none)'}`,
      '',
      JSON.stringify(values, null, 2),
    ].join('\n'),
  );
  return 0;
}

export async function skillInstallCommand(invocation: Of<'skill-install'>): Promise<number> {
  const { dryRun, scope, json } = invocation;
  const outcome = await installSkill(skillDirectory(scope, currentDirectory()), invocation);
  if (json) {
    await printJson({ ...outcome, dryRun });
    return 0;
  }
  const verb = {
    created: dryRun ? 'Would install' : 'Installed',
    replaced: dryRun ? 'Would replace' : 'Replaced',
    unchanged: 'Already up to date:',
  }[outcome.action];
  const backup = outcome.backup === null ? '' : `\nBackup of the previous file: ${outcome.backup}`;
  await print(`${verb} ${outcome.file}${backup}`);
  return 0;
}

export async function skillValidateCommand(invocation: Of<'skill-validate'>): Promise<number> {
  const cwd = currentDirectory();
  const reports: SkillReport[] = [];
  if (invocation.path !== null) {
    reports.push(await validateSkill(path.resolve(cwd, invocation.path)));
  } else {
    reports.push(await validateSkill(bundledSkill()));
    for (const scope of ['project', 'user'] as const) {
      const report = await validateSkill(skillDirectory(scope, cwd));
      if (report.exists) reports.push(report);
    }
  }
  if (invocation.json) {
    await printJson(reports);
  } else {
    const lines = reports.flatMap(({ file, problems }) => [
      `${problems.length === 0 ? 'valid  ' : 'INVALID'}  ${file}`,
      ...problems.map((problem) => `         - ${problem}`),
    ]);
    await print(lines.join('\n'));
  }
  return reports.every(({ problems }) => problems.length === 0) ? 0 : 1;
}

export async function cleanCommand(invocation: Of<'clean'>): Promise<number> {
  const { values } = await loadConfiguration(currentDirectory());
  const { dryRun, olderThan, keep, json } = invocation;
  const isExplicit = olderThan !== null || keep !== null;
  const { maxAgeDays, maxRuns } = values.retention;
  const policy = isExplicit
    ? { maxAgeMs: olderThan === null ? null : parseAge(olderThan), maxRuns: keep }
    : { maxAgeMs: maxAgeDays === null ? null : maxAgeDays * 86_400_000, maxRuns };
  const expired = await selectExpired(values.storageDir, policy);

  if (!json) {
    if (policy.maxAgeMs === null && policy.maxRuns === null) {
      await print(
        'Nothing to do: no retention is configured. Use --older-than 30d or --keep 50 to select runs.',
      );
      return 0;
    }
    if (expired.length === 0) {
      await print('No runs match; nothing was deleted.');
      return 0;
    }
    const verb = dryRun ? 'Would delete' : 'Deleting';
    const heading = `${verb} ${plural(expired.length, 'run')} from ${values.storageDir}:`;
    await print([heading, ...expired.map((entry) => `  ${describeRun(entry)}`)].join('\n'));
  }
  if (!dryRun) await deleteRuns(values.storageDir, expired);
  if (json) await printJson({ dryRun, deleted: !dryRun, runs: expired.map(listEntry) });
  else if (!dryRun) await print('Done.');
  return 0;
}
