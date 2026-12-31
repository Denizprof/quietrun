import type { Diagnostic, GroupResult, StreamName, ToolId } from '../core/result.js';
import { addBuild, addTests, diagnosticKey } from './support.js';
import type { Line, ParseOutcome, ParserDefinition, Recognizer, Router } from './types.js';

/** Beyond this, lines of further packages share the recognizers of the command itself. */
const MAX_GROUPS = 200;

interface Lane {
  group: string | null;
  recognizers: Recognizer[];
}

/**
 * Runs one parser over a whole command. Every combination of stream and workspace
 * package gets its own recognizers, so interleaved output cannot be mixed up.
 */
export class ParserSession {
  private readonly definition: ParserDefinition;
  private readonly routers = new Map<StreamName, Router>();
  private readonly lanes = new Map<string, Lane>();

  constructor(definition: ParserDefinition) {
    this.definition = definition;
    if (definition.router) {
      this.routers.set('stdout', definition.router());
      this.routers.set('stderr', definition.router());
    }
  }

  accept(line: Line): void {
    const routed = this.routers.get(line.stream)?.route(line) ?? { group: null, line };
    const lane = this.lane(line.stream, routed.group);
    lane.recognizers.some((recognizer) => recognizer.accept(routed.line));
  }

  finish(): ParseOutcome {
    const outcome: ParseOutcome = {
      recognized: [],
      tests: null,
      build: null,
      groups: [],
      diagnostics: [],
      facts: [],
      dropped: { errors: 0, warnings: 0 },
    };
    const recognized = new Set<ToolId>();
    const groups = new Map<string, GroupResult>();
    const merged = new Map<string, Diagnostic>();
    for (const lane of this.lanes.values()) {
      for (const recognizer of lane.recognizers) {
        const result = recognizer.finish();
        if (result.recognized) recognized.add(recognizer.tool);
        outcome.tests = addTests(outcome.tests, result.tests);
        outcome.build = addBuild(outcome.build, result.build);
        outcome.dropped.errors += result.dropped.errors;
        outcome.dropped.warnings += result.dropped.warnings;
        for (const fact of result.facts)
          if (!outcome.facts.includes(fact)) outcome.facts.push(fact);
        if (lane.group !== null) {
          const group = groups.get(lane.group) ?? { name: lane.group, tests: null, build: null };
          group.tests = addTests(group.tests, result.tests);
          group.build = addBuild(group.build, result.build);
          groups.set(lane.group, group);
        }
        for (const entry of result.diagnostics) {
          entry.group ??= lane.group;
          if (!result.recognized && entry.kind === 'compile' && recognizer.tool !== 'generic') {
            entry.kind = 'generic';
          }
          const key = diagnosticKey(entry);
          const known = merged.get(key);
          if (known) known.occurrences += entry.occurrences;
          else merged.set(key, entry);
        }
      }
    }
    outcome.recognized = [...recognized];
    outcome.diagnostics = [...merged.values()].sort(compare);
    // A single package is just the project itself.
    if (groups.size > 1) outcome.groups = [...groups.values()];
    else
      for (const entry of outcome.diagnostics)
        if (groups.has(entry.group ?? '')) entry.group = null;
    return outcome;
  }

  private lane(stream: StreamName, group: string | null): Lane {
    const key = `${stream}\0${group ?? ''}`;
    const existing = this.lanes.get(key);
    if (existing) return existing;
    if (group !== null && this.lanes.size >= MAX_GROUPS) return this.lane(stream, null);
    const lane = { group, recognizers: this.definition.recognizers() };
    this.lanes.set(key, lane);
    return lane;
  }
}

export const isConsequence = (entry: Diagnostic): boolean => entry.kind === 'script';

/**
 * Order of appearance, which is only known within a stream. "Script failed" messages of
 * package managers go last, because they are a consequence of the other errors.
 */
function compare(a: Diagnostic, b: Diagnostic): number {
  return (
    Number(isConsequence(a)) - Number(isConsequence(b)) ||
    Number(a.origin.stream === 'stderr') - Number(b.origin.stream === 'stderr') ||
    a.origin.line - b.origin.line
  );
}
