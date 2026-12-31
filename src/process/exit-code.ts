import { constants } from 'node:os';
import { ExitCode } from '../core/errors.js';
import type { ExecutionStatus } from '../core/result.js';

export function signalExitCode(signal: string): number {
  const number = (constants.signals as Record<string, number | undefined>)[signal];
  return 128 + (number ?? 15);
}

/** The code QuietRun exits with: the child's own code whenever there is one. */
export function exitCodeFor(status: ExecutionStatus): number {
  switch (status.kind) {
    case 'succeeded':
    case 'failed':
      return status.exitCode;
    case 'terminated':
      return signalExitCode(status.signal);
    case 'interrupted':
      return status.exitCode ?? signalExitCode(status.signal);
    case 'timed-out':
      return ExitCode.timeout;
    case 'not-started':
      return status.reason === 'not-found' ? ExitCode.notFound : ExitCode.notExecutable;
  }
}
