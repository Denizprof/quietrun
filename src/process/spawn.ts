import { spawn, type ChildProcess } from 'node:child_process';
import { access, constants, stat } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import { errorCode, errorMessage } from '../core/errors.js';
import type { ExecutionStatus } from '../core/result.js';
import {
  planWindowsSpawn,
  resolveWindowsExecutable,
  UnsupportedArgumentError,
  type SpawnPlan,
} from './windows-command.js';

export interface SpawnRequest {
  /** Executable followed by its arguments, or a single command string in shell mode. */
  command: readonly [string, ...string[]];
  shell: boolean;
  /** `inherit` connects the command directly to the terminal, without any capture. */
  output?: 'pipe' | 'inherit';
  cwd: string;
  environment: NodeJS.ProcessEnv;
}

export type NotStarted = Extract<ExecutionStatus, { kind: 'not-started' }>;

export type PipedChild = ChildProcess & { stdout: Readable; stderr: Readable };

export type SpawnOutcome =
  | { started: true; child: PipedChild; runsBatchFile: boolean }
  | { started: false; status: NotStarted };

const refuse = (reason: NotStarted['reason'], message: string): SpawnOutcome => ({
  started: false,
  status: { kind: 'not-started', reason, message },
});

function start(plan: SpawnPlan, request: SpawnRequest): Promise<PipedChild> {
  const { output = 'pipe' } = request;
  return new Promise((resolve, reject) => {
    const child = spawn(plan.file, plan.args, {
      cwd: request.cwd,
      env: request.environment,
      shell: request.shell,
      stdio: ['inherit', output, output],
      windowsVerbatimArguments: plan.windowsVerbatimArguments,
      windowsHide: false,
    }) as PipedChild;
    child.once('error', reject);
    child.once('spawn', () => {
      child.off('error', reject);
      // Later errors (e.g. a failed kill) are reflected in the exit status.
      child.on('error', () => undefined);
      resolve(child);
    });
  });
}

export async function spawnCommand(request: SpawnRequest): Promise<SpawnOutcome> {
  const [command, ...args] = request.command;
  try {
    if (!(await stat(request.cwd)).isDirectory()) throw new Error('not a directory');
    await access(request.cwd, constants.X_OK);
  } catch (error) {
    return refuse('cwd', `Cannot use working directory ${request.cwd}: ${errorMessage(error)}`);
  }

  try {
    let plan: SpawnPlan = { file: command, args, windowsVerbatimArguments: false };
    if (process.platform === 'win32' && !request.shell) {
      const executable = await resolveWindowsExecutable(command, request.cwd, request.environment);
      if (executable === null) return refuse('not-found', `Command not found: ${command}`);
      plan = planWindowsSpawn(executable, args, request.environment);
    }
    const child = await start(plan, request);
    return { started: true, child, runsBatchFile: plan.windowsVerbatimArguments };
  } catch (error) {
    if (error instanceof UnsupportedArgumentError)
      return refuse('unsupported', `${error.message}.`);
    switch (errorCode(error)) {
      case 'ENOENT':
        return refuse('not-found', `Command not found: ${command}`);
      case 'EACCES':
      case 'EPERM':
        return refuse('permission', `Permission denied: ${command} is not executable`);
      default:
        return refuse('other', `Could not start ${command}: ${errorMessage(error)}`);
    }
  }
}
