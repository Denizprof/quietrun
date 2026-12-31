import type {
  BuildStats,
  Confidence,
  Diagnostic,
  GroupResult,
  QuotedLine,
  TestStats,
  ToolId,
} from '../core/result.js';
import type { ParserChoice } from '../core/configuration.js';

export type Line = QuotedLine;

export interface RecognizerResult {
  /** True once output that is specific to this tool has been seen. */
  recognized: boolean;
  tests: TestStats | null;
  build: BuildStats | null;
  diagnostics: Diagnostic[];
  facts: string[];
  /** Diagnostics that were seen but not stored because of the memory limit. */
  dropped: { errors: number; warnings: number };
}

/**
 * Understands the output of one tool. Instances see the lines of a single stream (and
 * a single workspace package), so stdout and stderr can never corrupt each other.
 */
export interface Recognizer {
  readonly tool: ToolId;
  /** Returns true when the line belongs to this tool and needs no further attention. */
  accept(line: Line): boolean;
  finish(): RecognizerResult;
}

export interface Routed {
  /** Workspace package, or null for output of the command itself. */
  group: string | null;
  line: Line;
}

/** Separates interleaved output of several packages. */
export interface Router {
  route(line: Line): Routed;
}

/** Adding support for a tool means adding one definition to the registry. */
export interface ParserDefinition {
  id: ParserChoice;
  recognizers: () => Recognizer[];
  router?: () => Router;
}

export interface Classification {
  parser: ParserChoice;
  confidence: Confidence;
}

export interface ParseOutcome {
  recognized: ToolId[];
  tests: TestStats | null;
  build: BuildStats | null;
  groups: GroupResult[];
  diagnostics: Diagnostic[];
  facts: string[];
  dropped: { errors: number; warnings: number };
}
