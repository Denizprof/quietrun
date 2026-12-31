/**
 * The normalized result model. `null` always means "not available"; it is never
 * used for zero, and zero is never used for "unknown".
 */
export const SCHEMA_VERSION = 1;

export type StreamName = 'stdout' | 'stderr';

export type ToolId =
  | 'npm'
  | 'pnpm'
  | 'yarn'
  | 'vitest'
  | 'jest'
  | 'mocha'
  | 'node-test'
  | 'pytest'
  | 'go'
  | 'cargo'
  | 'typescript'
  | 'eslint'
  | 'generic';

export type Confidence = 'high' | 'medium' | 'low';

export type ExecutionStatus =
  | { kind: 'succeeded'; exitCode: 0 }
  | { kind: 'failed'; exitCode: number }
  | { kind: 'terminated'; signal: string }
  | { kind: 'interrupted'; signal: string; exitCode: number | null }
  | { kind: 'timed-out'; timeoutMs: number }
  | {
      kind: 'not-started';
      reason: 'not-found' | 'permission' | 'cwd' | 'unsupported' | 'other';
      message: string;
    };

export type StatusKind = ExecutionStatus['kind'];

export interface CommandInfo {
  executable: string;
  args: string[];
  cwd: string;
  shell: boolean;
}

export interface TestStats {
  total: number | null;
  passed: number | null;
  failed: number | null;
  skipped: number | null;
  /** Errors outside a test body, e.g. pytest collection errors. */
  errors: number | null;
  todo: number | null;
  xfailed: number | null;
  xpassed: number | null;
  measured: number | null;
  filtered: number | null;
  suites: SuiteStats | null;
  /** Duration as reported by the tool, not measured by QuietRun. */
  durationMs: number | null;
}

export interface SuiteStats {
  /** What the tool calls a suite: "files", "suites", "packages". */
  label: string;
  total: number | null;
  passed: number | null;
  failed: number | null;
  skipped: number | null;
}

/** Counts from compilers and linters. */
export interface BuildStats {
  errors: number | null;
  warnings: number | null;
}

export interface SourceLocation {
  file: string;
  line: number | null;
  column: number | null;
}

/** A line quoted from the captured output, with its 1-based position in the raw log. */
export interface QuotedLine {
  stream: StreamName;
  line: number;
  text: string;
}

/** `script`: a package manager reporting that a script failed; the cause is elsewhere. */
export type DiagnosticKind =
  'test' | 'compile' | 'lint' | 'package' | 'script' | 'runtime' | 'generic';

export interface Diagnostic {
  severity: 'error' | 'warning';
  kind: DiagnosticKind;
  message: string;
  code: string | null;
  testName: string | null;
  location: SourceLocation | null;
  /** Workspace package, Go package or crate the diagnostic belongs to. */
  group: string | null;
  context: QuotedLine[];
  /** How many identical occurrences were folded into this entry. */
  occurrences: number;
  origin: { stream: StreamName; line: number };
}

export interface GroupResult {
  name: string;
  tests: TestStats | null;
  build: BuildStats | null;
}

export interface ParserInfo {
  id: ToolId;
  confidence: Confidence;
  /** Tools whose output format was actually recognized. */
  recognized: ToolId[];
  /** True when the outcome could not be fully explained from recognized output. */
  partial: boolean;
}

export interface ExcerptLine extends QuotedLine {
  repeats: number;
}

export interface Excerpt {
  /** `full`: every line is present. `tail`: end of output plus error windows. */
  mode: 'full' | 'tail';
  lines: ExcerptLine[];
}

export interface StreamStats {
  bytes: number;
  lines: number;
  binary: boolean;
  malformedUtf8: boolean;
}

export interface CompressionMetrics {
  originalLines: number;
  retainedLines: number;
  omittedLines: number;
  originalBytes: number;
  summaryBytes: number;
  /** 1 - summaryBytes / originalBytes. Null without output; negative if the summary is larger. */
  reduction: number | null;
  /** Rough estimate at four bytes per token. Not a tokenizer count. */
  estimatedTokens: { original: number; summary: number; method: 'bytes/4' };
  noise: { blank: number; progress: number; status: number; duplicate: number };
}

export interface RedactionInfo {
  enabled: boolean;
  count: number;
  kinds: Record<string, number>;
  rawLogsRedacted: boolean;
}

export interface CaptureInfo {
  complete: boolean;
  /** Human-readable reasons why the capture or the logs are incomplete. */
  problems: string[];
}

export interface RunResult {
  schemaVersion: typeof SCHEMA_VERSION;
  runId: string;
  command: CommandInfo;
  status: ExecutionStatus;
  /** The code QuietRun itself exits with. */
  exitCode: number;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  pid: number | null;
  parser: ParserInfo;
  output: { stdout: StreamStats; stderr: StreamStats };
  tests: TestStats | null;
  build: BuildStats | null;
  groups: GroupResult[];
  errors: Diagnostic[];
  warnings: Diagnostic[];
  /** Distinct errors and warnings that were found but left out of the lists above. */
  omitted: { errors: number; warnings: number };
  /** Facts reported by the tool, e.g. "added 12 packages in 3s". */
  facts: string[];
  /** Remarks made by QuietRun itself, e.g. about contradictions or uncertainty. */
  notes: string[];
  excerpt: Excerpt | null;
  metrics: CompressionMetrics;
  redaction: RedactionInfo;
  capture: CaptureInfo;
  logs: { directory: string; stdout: string; stderr: string };
}
