import type {
  BuildStats,
  Diagnostic,
  DiagnosticKind,
  SourceLocation,
  SuiteStats,
  TestStats,
  ToolId,
} from '../core/result.js';
import type { Line, Recognizer, RecognizerResult } from './types.js';

const MAX_PER_SEVERITY = 200;
export const MAX_CONTEXT = 40;

export function emptyTests(values: Partial<TestStats> = {}): TestStats {
  return {
    total: null,
    passed: null,
    failed: null,
    skipped: null,
    errors: null,
    todo: null,
    xfailed: null,
    xpassed: null,
    measured: null,
    filtered: null,
    suites: null,
    durationMs: null,
    ...values,
  };
}

const add = (a: number | null, b: number | null): number | null =>
  a === null ? b : b === null ? a : a + b;

function addSuites(a: SuiteStats | null, b: SuiteStats | null): SuiteStats | null {
  if (!a || !b) return a ?? b;
  return {
    label: a.label === b.label ? a.label : 'suites',
    total: add(a.total, b.total),
    passed: add(a.passed, b.passed),
    failed: add(a.failed, b.failed),
    skipped: add(a.skipped, b.skipped),
  };
}

/** Sums two results. Unknown stays unknown only if it is unknown on both sides. */
export function addTests(a: TestStats | null, b: TestStats | null): TestStats | null {
  if (!a || !b) return a ?? b;
  return {
    total: add(a.total, b.total),
    passed: add(a.passed, b.passed),
    failed: add(a.failed, b.failed),
    skipped: add(a.skipped, b.skipped),
    errors: add(a.errors, b.errors),
    todo: add(a.todo, b.todo),
    xfailed: add(a.xfailed, b.xfailed),
    xpassed: add(a.xpassed, b.xpassed),
    measured: add(a.measured, b.measured),
    filtered: add(a.filtered, b.filtered),
    suites: addSuites(a.suites, b.suites),
    durationMs: add(a.durationMs, b.durationMs),
  };
}

export function addBuild(a: BuildStats | null, b: BuildStats | null): BuildStats | null {
  if (!a || !b) return a ?? b;
  return { errors: add(a.errors, b.errors), warnings: add(a.warnings, b.warnings) };
}

const UNIT_MS: Record<string, number> = { ms: 1, s: 1000, m: 60_000, min: 60_000, h: 3_600_000 };

/** Parses durations such as `312ms`, `1.5 s`, `1m 3s`. */
export function parseDuration(text: string): number | null {
  let total: number | null = null;
  for (const match of text.matchAll(/(\d{1,12}(?:\.\d{1,9})?)\s?(ms|min|m|s|h)(?![a-z])/g)) {
    total = (total ?? 0) + Number(match[1]) * (UNIT_MS[match[2] ?? ''] ?? 0);
  }
  return total === null ? null : Math.round(total);
}

export function location(
  file: string | undefined,
  line?: string,
  column?: string,
): SourceLocation | null {
  if (!file) return null;
  return {
    file: file.replace(/^file:\/\/(?:\/(?=[a-z]:))?/i, ''),
    line: line === undefined ? null : Number(line),
    column: column === undefined ? null : Number(column),
  };
}

const FRAME = /^\s*(?:at|❯)\s+(?:.*?\()?((?:file:\/\/\/?)?(?:[a-z]:)?[^:()]+):(\d+):(\d+)\)?$/i;

/** The source position of a JavaScript stack frame. */
export function frameLocation(text: string): SourceLocation | null {
  const match = FRAME.exec(text);
  return match ? location(match[1], match[2], match[3]) : null;
}

export const isFrame = (text: string): boolean => /^\s*at\s\S/.test(text);

export function isForeignFile(file: string): boolean {
  return /(?:^|[\\/])node_modules[\\/]|^node:|site-packages|^<|[\\/]rustc[\\/]/.test(file);
}

export interface NewDiagnostic {
  severity?: 'error' | 'warning';
  kind: DiagnosticKind;
  message: string;
  origin: Line;
  code?: string | null;
  testName?: string | null;
  location?: SourceLocation | null;
}

export function diagnostic(values: NewDiagnostic): Diagnostic {
  return {
    severity: values.severity ?? 'error',
    kind: values.kind,
    message: values.message.trim(),
    code: values.code ?? null,
    testName: values.testName ?? null,
    location: values.location ?? null,
    group: null,
    context: [],
    occurrences: 1,
    origin: { stream: values.origin.stream, line: values.origin.line },
  };
}

export function addContext(target: Diagnostic, line: Line): void {
  if (target.context.length < MAX_CONTEXT) target.context.push(line);
}

export function trimContext(target: Diagnostic): void {
  const { context } = target;
  while (context.length > 0 && context[context.length - 1]?.text.trim() === '') context.pop();
  while (context.length > 0 && context[0]?.text.trim() === '') context.shift();
}

export function diagnosticKey(entry: Diagnostic): string {
  const at = entry.location;
  return JSON.stringify([
    entry.severity,
    entry.group,
    entry.testName,
    entry.code,
    entry.message,
    at?.file,
    at?.line,
    at?.column,
  ]);
}

/** Shared bookkeeping for recognizers: bounded storage and statistics. */
export abstract class BaseRecognizer implements Recognizer {
  abstract readonly tool: ToolId;
  protected recognized = false;
  protected tests: TestStats | null = null;
  protected build: BuildStats | null = null;
  protected readonly diagnostics: Diagnostic[] = [];
  protected readonly facts: string[] = [];
  private readonly seen = new Map<string, Diagnostic>();
  private readonly stored = { error: 0, warning: 0 };
  private readonly dropped = { errors: 0, warnings: 0 };

  abstract accept(line: Line): boolean;

  /** Called once after the last line, before the result is assembled. */
  protected complete(): void {
    // Most recognizers have no pending state.
  }

  finish(): RecognizerResult {
    this.complete();
    this.diagnostics.forEach(trimContext);
    return {
      recognized: this.recognized,
      tests: this.tests,
      build: this.build,
      diagnostics: this.diagnostics,
      facts: this.facts,
      dropped: this.dropped,
    };
  }

  /**
   * Stores a diagnostic. An exact repetition, location included, increases the count of
   * the first occurrence instead. Returns the stored entry.
   */
  protected report(entry: Diagnostic): Diagnostic {
    const key = diagnosticKey(entry);
    const existing = this.seen.get(key);
    if (existing) {
      existing.occurrences += 1;
      return existing;
    }
    if (this.stored[entry.severity] >= MAX_PER_SEVERITY) {
      this.dropped[entry.severity === 'error' ? 'errors' : 'warnings'] += 1;
      return entry;
    }
    this.stored[entry.severity] += 1;
    this.seen.set(key, entry);
    this.diagnostics.push(entry);
    return entry;
  }

  protected addFact(text: string): void {
    const fact = text.trim();
    if (this.facts.length < 10 && !this.facts.includes(fact)) this.facts.push(fact);
  }
}
