import type { Diagnostic } from '../../core/result.js';
import {
  addContext,
  addTests,
  BaseRecognizer,
  diagnostic,
  emptyTests,
  frameLocation,
  isForeignFile,
  isFrame,
  location,
  parseDuration,
} from '../support.js';
import type { Line } from '../types.js';

const FILE = /^(PASS|FAIL) (?! )(?:\S+ )?(\S+\.\w+)(?: \([\d.]+ m?s\))?$/;
const BULLET = /^ {2}● (\S.*)$/;
const TOTALS = /^(Test Suites|Tests):\s+(\d.*total)$/;

function counts(text: string): {
  total: number | null;
  passed: number;
  failed: number;
  skipped: number;
} {
  const count = (name: string): number => Number(new RegExp(`(\\d+) ${name}`).exec(text)?.[1] ?? 0);
  return {
    total: count('total'),
    passed: count('passed'),
    failed: count('failed'),
    skipped: count('skipped'),
  };
}

export class JestRecognizer extends BaseRecognizer {
  readonly tool = 'jest';
  private file: string | null = null;
  private current: Diagnostic | null = null;
  private inConsole = false;
  private inRecap = false;

  accept(line: Line): boolean {
    const { text } = line;
    const totals = TOTALS.exec(text);
    if (totals) {
      this.close();
      this.inRecap = false;
      this.recognized = true;
      const values = counts(totals[2] ?? '');
      const todo = Number(/(\d+) todo/.exec(text)?.[1] ?? 0);
      this.tests = addTests(
        this.tests,
        totals[1] === 'Tests'
          ? emptyTests({ ...values, todo })
          : emptyTests({ suites: { label: 'suites', ...values } }),
      );
      return true;
    }
    if (text === 'Summary of all failing tests') {
      // Jest repeats every failure below this line when there are many suites.
      this.close();
      this.inRecap = true;
      return true;
    }
    if (this.inRecap) return true;

    const file = FILE.exec(text);
    if (file) {
      this.close();
      this.recognized = true;
      this.file = file[2] ?? null;
      return true;
    }
    if (this.file === null && !this.recognized) return false;
    const bullet = BULLET.exec(text);
    if (bullet) {
      this.close();
      const title = bullet[1] ?? '';
      this.inConsole = title === 'Console';
      if (!this.inConsole) {
        this.current = diagnostic({
          kind: 'test',
          message: '',
          testName: title === 'Test suite failed to run' ? null : title,
          location: location(this.file ?? undefined),
          origin: line,
        });
      }
      return true;
    }
    if (this.current) {
      if (text !== '' && !/^\s/.test(text)) {
        this.close();
        return false;
      }
      this.describe(this.current, line);
      return true;
    }
    if (this.inConsole && (text === '' || /^\s/.test(text))) return true;
    const time = /^Time:\s+(\S+ m?s)\b/.exec(text);
    if (time) {
      this.tests = addTests(this.tests, emptyTests({ durationMs: parseDuration(time[1] ?? '') }));
      return true;
    }
    return /^(?:Snapshots:\s|Ran all test suites|\s+[✓✕○✎] )/.test(text);
  }

  private describe(entry: Diagnostic, line: Line): void {
    const { text } = line;
    if (isFrame(text)) {
      const at = frameLocation(text);
      if (at && !isForeignFile(at.file) && entry.location?.line == null) entry.location = at;
      return;
    }
    if (entry.message === '') entry.message = text.trim();
    else addContext(entry, line);
  }

  private close(): void {
    const entry = this.current;
    this.current = null;
    this.inConsole = false;
    if (!entry) return;
    if (entry.message === '') entry.message = 'Test failed without a message';
    this.report(entry);
  }

  protected override complete(): void {
    this.close();
  }
}
