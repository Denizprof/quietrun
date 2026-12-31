/**
 * Exit codes QuietRun uses for its *own* failures. They only apply when there is
 * no child exit code to forward, and follow existing shell / sysexits conventions.
 */
export const ExitCode = {
  usage: 2,
  internal: 70,
  storage: 73,
  config: 78,
  timeout: 124,
  notExecutable: 126,
  notFound: 127,
} as const;

export type ErrorCategory = 'usage' | 'config' | 'storage' | 'not-found' | 'skill' | 'internal';

const EXIT_BY_CATEGORY: Record<ErrorCategory, number> = {
  usage: ExitCode.usage,
  config: ExitCode.config,
  storage: ExitCode.storage,
  'not-found': 1,
  skill: 1,
  internal: ExitCode.internal,
};

/** An expected failure with a message that can be shown to the user as is. */
export class QuietRunError extends Error {
  readonly category: ErrorCategory;
  readonly hint: string | null;

  constructor(category: ErrorCategory, message: string, hint: string | null = null) {
    super(message);
    this.name = 'QuietRunError';
    this.category = category;
    this.hint = hint;
  }

  get exitCode(): number {
    return EXIT_BY_CATEGORY[this.category];
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function errorCode(error: unknown): string | null {
  if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
    return error.code;
  }
  return null;
}
