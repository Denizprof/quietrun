import type { Diagnostic } from '../../core/result.js';
import {
  addContext,
  addTests,
  BaseRecognizer,
  diagnostic,
  emptyTests,
  isForeignFile,
  location,
  parseDuration,
} from '../support.js';
import type { Line } from '../types.js';

const RULE = /^[\s⎯]*⎯{5,}/;
const FAIL = /^ FAIL {2}(\S.*)$/;
const STACK = /^ ❯ (?:.* )?(\S+):(\d+):(\d+)$/;
const FILE_ROW = /^ [✓❯×↓] .*\(\d+ tests?\b.*\)/;
const TEST_ROW = /^ {3,}[✓❯×↓→] /;
const TOTALS = /^\s+(Test Files|Tests|Errors) {2}(.*)$/;

function count(text: string, name: string): number {
  const match = new RegExp(`(\\d+) ${name}\\b`).exec(text);
  return match ? Number(match[1]) : 0;
}

export class VitestRecognizer extends BaseRecognizer {
  readonly tool = 'vitest';
  private current: Diagnostic | null = null;

  accept(line: Line): boolean {
    const { text } = line;
    const fail = FAIL.exec(text);
    if (fail) {
      this.close();
      this.recognized = true;
      const [file = '', ...names] = (fail[1] ?? '').split(' > ');
      const path = file.replace(/ \[ .* \]$/, '').replace(/^\|[^|]*\| /, '');
      this.current = diagnostic({
        kind: 'test',
        message: '',
        testName: names.length > 0 ? names.join(' > ') : null,
        location: location(path),
        origin: line,
      });
      return true;
    }
    if (RULE.test(text)) {
      this.close();
      this.recognized = true;
      return true;
    }
    if (this.current) {
      this.describe(this.current, line);
      return true;
    }
    const totals = TOTALS.exec(text);
    if (totals && /\d/.test(totals[2] ?? '')) {
      this.recordTotals(totals[1] ?? '', totals[2] ?? '');
      return true;
    }
    if (/^ (?:RUN|DEV) {2}v\d/.test(text)) {
      this.recognized = true;
      return true;
    }
    if (!this.recognized) return false;
    const duration = /^ {3}Duration {2}(\S+)/.exec(text);
    if (duration) {
      this.tests = addTests(
        this.tests,
        emptyTests({ durationMs: parseDuration(duration[1] ?? '') }),
      );
      return true;
    }
    return /^ {3}Start at {2}/.test(text) || FILE_ROW.test(text) || TEST_ROW.test(text);
  }

  private describe(entry: Diagnostic, line: Line): void {
    const { text } = line;
    const stack = STACK.exec(text);
    if (stack) {
      const file = stack[1] ?? '';
      const inTestFile = entry.location !== null && file.endsWith(entry.location.file);
      // Until a frame is seen, the location is just the test file from the header.
      const unset = entry.location === null || entry.location.line === null;
      if (!isForeignFile(file) && (unset || (inTestFile && entry.testName === null))) {
        entry.location = location(file, stack[2], stack[3]);
      }
      if (!isForeignFile(file)) addContext(entry, line);
      return;
    }
    if (entry.message === '') {
      entry.message = text.trim();
      return;
    }
    addContext(entry, line);
  }

  private close(): void {
    const entry = this.current;
    this.current = null;
    if (!entry) return;
    if (entry.message === '') entry.message = 'Failed (see the next failure for the shared error)';
    this.report(entry);
  }

  private recordTotals(kind: string, text: string): void {
    this.recognized = true;
    const total = /\((\d+)\)$/.exec(text);
    if (kind === 'Errors') {
      this.tests = addTests(this.tests, emptyTests({ errors: Number(/\d+/.exec(text)?.[0]) }));
      return;
    }
    const counts = {
      total: total ? Number(total[1]) : null,
      passed: count(text, 'passed'),
      failed: count(text, 'failed'),
      skipped: count(text, 'skipped'),
    };
    this.tests = addTests(
      this.tests,
      kind === 'Tests'
        ? emptyTests({ ...counts, todo: count(text, 'todo') })
        : emptyTests({ suites: { label: 'files', ...counts } }),
    );
  }

  protected override complete(): void {
    this.close();
  }
}
