import type { Configuration, ParserChoice } from '../core/configuration.js';
import type {
  Confidence,
  Diagnostic,
  Excerpt,
  ExecutionStatus,
  ParserInfo,
  ToolId,
} from '../core/result.js';
import { isConsequence } from '../parsers/session.js';
import type { Classification, ParseOutcome } from '../parsers/types.js';
import { plural } from '../utils/format.js';
import type { Analysis } from './pipeline.js';
import { LIMITS, limitExcerpt, selectDiagnostics } from './selection.js';

const MANAGERS = new Set<ToolId>(['npm', 'pnpm', 'yarn']);

export interface Interpretation {
  parser: ParserInfo;
  outcome: ParseOutcome;
  errors: Diagnostic[];
  warnings: Diagnostic[];
  omitted: { errors: number; warnings: number };
  excerpt: Excerpt | null;
  notes: string[];
}

const EMPTY: ParseOutcome = {
  recognized: [],
  tests: null,
  build: null,
  groups: [],
  diagnostics: [],
  facts: [],
  dropped: { errors: 0, warnings: 0 },
};

function identify(
  classification: Classification,
  recognized: ToolId[],
  hasOutput: boolean,
): { id: ToolId; confidence: Confidence } {
  const { parser, confidence } = classification;
  if (parser === 'generic') {
    // The command says nothing, but the output may carry an unmistakable signature.
    const tools = recognized.filter((tool) => !MANAGERS.has(tool));
    const only = tools[0] ?? recognized[0];
    return only !== undefined && tools.length <= 1
      ? { id: only, confidence: 'medium' }
      : { id: 'generic', confidence: 'low' };
  }
  if (recognized.length > 0) return { id: parser, confidence };
  return { id: parser, confidence: hasOutput ? 'low' : 'medium' };
}

function collectNotes(
  status: ExecutionStatus,
  parser: ParserChoice,
  analysis: Analysis,
  outcome: ParseOutcome,
  realErrors: number,
  hasOutput: boolean,
  isShownInFull: boolean,
): string[] {
  const notes: string[] = [];
  const { streams, parserError } = analysis;
  if (parserError !== null) {
    notes.push(`The ${parser} parser failed (${parserError}); the output is shown uninterpreted.`);
  }
  for (const [name, stats] of Object.entries(streams)) {
    if (stats.binary) {
      notes.push(
        `${name} contains binary data and was not interpreted; ${name}.log has the original bytes.`,
      );
    } else if (stats.malformedUtf8) {
      notes.push(`${name} contains bytes that are not valid UTF-8; they are shown as \uFFFD.`);
    }
  }
  if (status.kind === 'not-started') return notes;
  if (!hasOutput) {
    notes.push(
      status.kind === 'succeeded'
        ? 'The command printed nothing.'
        : 'The command printed nothing, so there is no hint about the cause.',
    );
    return notes;
  }
  const isUnknown = parser !== 'generic' && outcome.recognized.length === 0;
  if (isUnknown && parserError === null && !isShownInFull) {
    notes.push(
      `The output does not match any known ${parser} format; treat this summary as incomplete.`,
    );
  }
  const failed = (outcome.tests?.failed ?? 0) + (outcome.tests?.errors ?? 0);
  if (status.kind === 'succeeded') {
    if (failed > 0) {
      notes.push(
        `The command exited with 0 although the output reports ${plural(failed, 'failed test')}.`,
      );
    }
    return notes;
  }
  if (
    status.kind === 'interrupted' ||
    status.kind === 'timed-out' ||
    status.kind === 'terminated'
  ) {
    notes.push('The command did not finish, so all results are partial.');
  } else if (realErrors === 0) {
    notes.push(
      isShownInFull
        ? 'The command failed, but no specific error was recognized. Its complete output is shown.'
        : 'The command failed, but no specific error was recognized. Check the full log.',
    );
  }
  const described = outcome.diagnostics.filter(
    (entry) => entry.kind === 'test' && entry.severity === 'error',
  ).length;
  const testFailures = outcome.tests?.failed ?? 0;
  if (testFailures > described + outcome.dropped.errors) {
    notes.push(`${plural(testFailures, 'test')} failed, but details were found for ${described}.`);
  }
  return notes;
}

/** Turns parser results into the final, size-limited interpretation of a run. */
export function interpret(
  classification: Classification,
  analysis: Analysis,
  status: ExecutionStatus,
  configuration: Configuration,
  cwd: string,
): Interpretation {
  const outcome = analysis.outcome ?? EMPTY;
  const { streams, excerpt: collected } = analysis;
  const hasOutput = streams.stdout.bytes + streams.stderr.bytes > 0;
  const succeeded = status.kind === 'succeeded';
  const all = {
    errors: outcome.diagnostics.filter((entry) => entry.severity === 'error'),
    warnings: outcome.diagnostics.filter((entry) => entry.severity === 'warning'),
  };
  const realErrors = all.errors.filter((entry) => !isConsequence(entry)).length;
  const identity = identify(classification, outcome.recognized, hasOutput);
  const limits = LIMITS[configuration.verbosity];
  let budget = configuration.maxSummaryLines;

  const errors = selectDiagnostics(all.errors, limits.errors, limits.context, budget, cwd);
  budget -= errors.linesUsed;

  const hasStructure =
    outcome.tests !== null ||
    outcome.build !== null ||
    outcome.facts.length > 0 ||
    outcome.recognized.some((tool) => !MANAGERS.has(tool));
  const explained = succeeded ? hasStructure : realErrors > 0;
  let excerpt: Excerpt | null = null;
  if (hasOutput && !explained && budget > 0) {
    const chosen = collected.complete() ?? collected.selection(limits.excerpt, !succeeded);
    excerpt = limitExcerpt(chosen, budget);
    budget -= excerpt.lines.length;
  }
  // A complete excerpt already contains every warning.
  const showWarnings = excerpt?.mode !== 'full';
  const warnings = selectDiagnostics(
    all.warnings,
    showWarnings ? limits.warnings : 0,
    Math.min(limits.context, configuration.verbosity === 'verbose' ? 10 : 2),
    budget,
    cwd,
  );

  const parserFailed = analysis.parserError !== null;
  const unread = streams.stdout.binary || streams.stderr.binary;
  const unmatched =
    hasOutput &&
    excerpt?.mode !== 'full' &&
    classification.parser !== 'generic' &&
    outcome.recognized.length === 0;
  return {
    parser: {
      ...identity,
      confidence: parserFailed ? 'low' : identity.confidence,
      recognized: outcome.recognized,
      partial: parserFailed || unread || unmatched || (!succeeded && realErrors === 0),
    },
    outcome,
    errors: errors.shown,
    warnings: warnings.shown,
    omitted: {
      errors: errors.omitted + outcome.dropped.errors,
      warnings: showWarnings ? warnings.omitted + outcome.dropped.warnings : 0,
    },
    excerpt,
    notes: collectNotes(
      status,
      classification.parser,
      analysis,
      outcome,
      realErrors,
      hasOutput,
      excerpt?.mode === 'full',
    ),
  };
}
