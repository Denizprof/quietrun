import { signalTree } from './process-tree.js';

const FORWARDED = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const;
const KILL_GRACE_MS = 5000;

export interface Interruption {
  signal: string;
}

/**
 * Ends the child on interruption or timeout while QuietRun stays alive to finish the
 * logs. A repeated interrupt escalates, so a child that ignores Ctrl+C can be stopped.
 */
export class Terminator {
  interruption: Interruption | null = null;
  timedOut = false;
  private readonly pid: number;
  /** After Ctrl+C cmd.exe asks "Terminate batch job (Y/N)?", which nobody would see. */
  private readonly runsBatchFile: boolean;
  private hasExited = false;
  private readonly listeners = new Map<string, () => void>();
  private timeout: NodeJS.Timeout | null = null;
  private escalation: NodeJS.Timeout | null = null;
  private abort: { signal: AbortSignal; listener: () => void } | null = null;

  constructor(pid: number, runsBatchFile: boolean) {
    this.pid = pid;
    this.runsBatchFile = runsBatchFile;
  }

  handleSignals(): void {
    for (const signal of FORWARDED) {
      const listener = (): void => {
        this.interrupt(signal);
      };
      this.listeners.set(signal, listener);
      process.on(signal, listener);
    }
  }

  startTimeout(milliseconds: number): void {
    this.timeout = setTimeout(() => {
      this.timedOut = true;
      this.terminate('SIGTERM');
    }, milliseconds);
  }

  listenTo(signal: AbortSignal): void {
    const listener = (): void => {
      this.interruption ??= { signal: 'SIGTERM' };
      if (this.hasExited) return;
      this.terminate('SIGTERM');
    };
    if (signal.aborted) listener();
    else signal.addEventListener('abort', listener, { once: true });
    this.abort = { signal, listener };
  }

  /** The child is gone: nothing may be killed anymore, its process ID could be reused. */
  childExited(): void {
    this.hasExited = true;
    if (this.timeout) clearTimeout(this.timeout);
    if (this.escalation) clearTimeout(this.escalation);
  }

  dispose(): void {
    this.childExited();
    for (const [signal, listener] of this.listeners) process.off(signal, listener);
    this.abort?.signal.removeEventListener('abort', this.abort.listener);
  }

  private interrupt(signal: (typeof FORWARDED)[number]): void {
    const isRepeat = this.interruption !== null;
    this.interruption ??= { signal };
    if (this.hasExited) return;
    if (isRepeat) {
      this.terminate('SIGTERM');
      return;
    }
    // On Ctrl+C the terminal already signals the whole foreground group, child included.
    const isFromTerminal =
      signal === 'SIGBREAK' ||
      (signal === 'SIGINT' && (process.platform === 'win32' || process.stdin.isTTY));
    if (!isFromTerminal) void signalTree(this.pid, signal);
    else if (this.runsBatchFile) this.escalate();
  }

  private terminate(signal: NodeJS.Signals): void {
    void signalTree(this.pid, signal);
    this.escalate();
  }

  private escalate(): void {
    this.escalation ??= setTimeout(() => {
      void signalTree(this.pid, 'SIGKILL');
    }, KILL_GRACE_MS);
  }
}
