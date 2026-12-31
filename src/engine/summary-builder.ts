import type { Diagnostic, ExecutionStatus, RunResult, TestStats } from '../core/result.js';
import { displayCommand, formatDuration, formatNumber, plural } from '../utils/format.js';

export type Role =
  | 'success'
  | 'failure'
  | 'command'
  | 'heading'
  | 'fact'
  | 'error'
  | 'warning'
  | 'location'
  | 'text'
  | 'quote'
  | 'note'
  | 'blank';

/** One line of the summary, independent of how it is presented. */
export interface SummaryLine {
  role: Role;
  indent: number;
  text: string;
}

const MAX_WIDTH = 400;

export type SummaryInput = Omit<RunResult, 'metrics'>;

const clip = (text: string): string =>
  text.length <= MAX_WIDTH
    ? text
    : `${text.slice(0, MAX_WIDTH)} [… ${text.length - MAX_WIDTH} more characters]`;

export function describeStatus(status: ExecutionStatus): string {
  switch (status.kind) {
    case 'succeeded':
      return 'SUCCEEDED (exit 0)';
    case 'failed':
      return `FAILED (exit ${status.exitCode})`;
    case 'terminated':
      return `TERMINATED by ${status.signal}`;
    case 'interrupted':
      return `INTERRUPTED (${status.signal})`;
    case 'timed-out':
      return `TIMED OUT after ${formatDuration(status.timeoutMs)}`;
    case 'not-started':
      return 'NOT STARTED';
  }
}

export function describeTests(tests: TestStats): string {
  const parts: string[] = [];
  const add = (value: number | null, label: string, always = false): void => {
    if (value !== null && (always || value > 0)) parts.push(`${formatNumber(value)} ${label}`);
  };
  add(tests.failed, 'failed', true);
  add(tests.errors, tests.errors === 1 ? 'error' : 'errors');
  add(tests.passed, 'passed', true);
  if (tests.passed === null) parts.push('passed: not reported');
  add(tests.skipped, 'skipped');
  add(tests.todo, 'todo');
  add(tests.xfailed, 'xfailed');
  add(tests.xpassed, 'xpassed');
  add(tests.measured, 'measured');
  add(tests.filtered, 'filtered out');
  add(tests.total, 'total', true);
  let text = parts.join(', ');
  if (tests.suites) {
    const { label, failed, passed, skipped, total } = tests.suites;
    const suites = [
      failed === null ? '' : `${failed} failed`,
      passed === null ? '' : `${passed} passed`,
      skipped ? `${skipped} skipped` : '',
      total === null ? '' : `${total} total`,
    ];
    text += ` · ${label}: ${suites.filter(Boolean).join(', ')}`;
  }
  return text;
}

function describeBuild(errors: number | null, warnings: number | null): string {
  return [
    errors === null ? '' : plural(errors, 'error'),
    warnings === null ? '' : plural(warnings, 'warning'),
  ]
    .filter(Boolean)
    .join(', ');
}

export function formatLocation(entry: Diagnostic): string | null {
  const at = entry.location;
  if (!at) return null;
  const row = at.line === null ? '' : `:${at.line}`;
  return `${at.file}${row}${at.column === null ? '' : `:${at.column}`}`;
}

class SummaryWriter {
  readonly lines: SummaryLine[] = [];

  add(role: Role, text: string, indent = 0): void {
    this.lines.push({ role, indent, text: clip(text) });
  }

  gap(): void {
    if (this.lines.at(-1)?.role !== 'blank')
      this.lines.push({ role: 'blank', indent: 0, text: '' });
  }

  diagnostic(entry: Diagnostic): void {
    const role = entry.severity;
    const at = formatLocation(entry);
    const group = entry.group === null ? '' : `[${entry.group}] `;
    const times = entry.occurrences > 1 ? ` (×${formatNumber(entry.occurrences)})` : '';
    if (entry.testName !== null) {
      this.add(role, `${group}${entry.testName}${times}`, 1);
      if (at !== null) this.add('location', at, 2);
      this.add('text', entry.message, 2);
    } else {
      const code = entry.code === null ? '' : ` ${entry.code}`;
      const prefix = at === null ? code.trim() : `${at}${code}`;
      this.add(role, `${group}${prefix}${prefix === '' ? '' : ': '}${entry.message}${times}`, 1);
    }
    const margin = Math.min(
      ...entry.context.filter(({ text }) => text !== '').map(({ text }) => text.search(/\S/)),
    );
    let previous = '';
    for (const { text } of entry.context) {
      if (text !== '' || previous !== '') this.add('quote', text.slice(margin), 3);
      previous = text;
    }
    // Compiler and linter messages are complete; for the rest, point to the log.
    if (entry.severity === 'error' && (entry.testName !== null || at === null)) {
      this.add('location', `${entry.origin.stream}.log:${entry.origin.line}`, 2);
    }
  }

  group(title: string, entries: Diagnostic[], omitted: number): void {
    if (entries.length === 0 && omitted === 0) return;
    this.gap();
    const total = entries.length + omitted;
    this.add('heading', `${title} (${formatNumber(total)})`);
    entries.forEach((entry) => {
      this.diagnostic(entry);
    });
    if (omitted > 0) {
      const which = entries.length === 0 ? 'not shown' : 'more not shown';
      this.add('note', `${formatNumber(omitted)} ${which}; see the full log`, 1);
    }
  }
}

/**
 * Builds the summary strictly from extracted data. `brief` leaves out errors and
 * excerpts, for runs whose output has already been printed.
 */
export function buildSummary(result: SummaryInput, brief = false): SummaryLine[] {
  const writer = new SummaryWriter();
  const { status } = result;
  writer.add(
    status.kind === 'succeeded' ? 'success' : 'failure',
    `quietrun · ${describeStatus(status)} · ${formatDuration(result.durationMs)}`,
  );
  const { executable, args } = result.command;
  writer.add(
    'command',
    `$ ${result.command.shell ? executable : displayCommand(executable, args)}`,
  );

  const facts: string[] = [];
  if (status.kind === 'not-started') facts.push(status.message);
  if (result.tests) facts.push(`Tests: ${describeTests(result.tests)}`);
  if (result.build) {
    const text = describeBuild(result.build.errors, result.build.warnings);
    if (text !== '') facts.push(`Reported: ${text}`);
  }
  facts.push(...result.facts);
  if (facts.length > 0) writer.gap();
  for (const fact of facts) writer.add('fact', fact);
  for (const group of result.groups) {
    const parts = [
      group.tests ? describeTests(group.tests) : '',
      group.build ? describeBuild(group.build.errors, group.build.warnings) : '',
    ].filter(Boolean);
    if (parts.length > 0) writer.add('text', `${group.name}: ${parts.join(' · ')}`, 1);
  }

  if (!brief) {
    writer.group('Errors', result.errors, result.omitted.errors);
    writer.group('Warnings', result.warnings, result.omitted.warnings);
    if (result.excerpt && result.excerpt.lines.length > 0) {
      writer.gap();
      const isFull = result.excerpt.mode === 'full';
      writer.add('heading', isFull ? 'Output' : 'Output excerpt');
      let next = '';
      for (const { stream, line, text, repeats } of result.excerpt.lines) {
        const isGap = next !== '' && next !== `${stream}:${line}` && next.startsWith(stream);
        if (!isFull && isGap) writer.add('note', '…', 1);
        writer.add('quote', repeats > 1 ? `${text} (×${formatNumber(repeats)})` : text, 1);
        next = `${stream}:${line + 1}`;
      }
    }
  }
  if (result.notes.length > 0) {
    writer.gap();
    for (const note of result.notes) writer.add('note', `Note: ${note}`);
  }
  return writer.lines;
}

export function summaryText(lines: SummaryLine[]): string {
  return lines.map(({ indent, text }) => `${'  '.repeat(indent)}${text}`.trimEnd()).join('\n');
}
