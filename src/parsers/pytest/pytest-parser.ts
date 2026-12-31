import type { Diagnostic } from '../../core/result.js';
import {
  addContext,
  BaseRecognizer,
  diagnostic,
  emptyTests,
  isForeignFile,
  location,
  parseDuration,
} from '../support.js';
import type { Line } from '../types.js';

const SECTION = /^={3,} (\S.*?) ={3,}$/;
const FAILURE_TITLE = /^_{3,} (\S.*?) _{3,}$/;
const SHORT = /^(FAILED|ERROR) (\S+(?: \S+)*?)(?: - (.*))?$/;
const TOTALS =
  /^(?:=+ )?((?:\d+ [a-z]+(?:, )?)+|no tests ran) in (\d+(?:\.\d+)?s)(?: \([\d:]+\))?(?: =+)?$/;
const FRAME = /^(\S.*?):(\d+): (.*)$/;
const CAPTURED = /^-{3,} Captured .* -{3,}$/;
const PROGRESS =
  /^(?:\S+\.py(?:::\S+)? )?[.FEsxXR]+\s*(?:\[\s*\d+%\])?$|^\S+::.* (?:PASSED|FAILED|SKIPPED|ERROR|XFAIL|XPASS)\b/;
const WARNING_AT = /^\s+(\S.*?):(\d+): (\w*Warning): (.*)$/;

type Section = 'none' | 'failures' | 'warnings' | 'summary' | 'other';

export class PytestRecognizer extends BaseRecognizer {
  readonly tool = 'pytest';
  private section: Section = 'none';
  private current: Diagnostic | null = null;
  private quiet = false;
  private collected: number | null = null;
  private readonly byTitle = new Map<string, Diagnostic>();

  accept(line: Line): boolean {
    const { text } = line;
    const totals = TOTALS.exec(text);
    if (totals) {
      this.recordTotals(totals[1] ?? '', totals[2] ?? '');
      return true;
    }
    const section = SECTION.exec(text);
    if (section) {
      this.enter(section[1] ?? '');
      return this.recognized;
    }
    if (this.section === 'failures') return this.acceptFailure(line);
    if (this.section === 'warnings') return this.acceptWarning(line);

    const short = SHORT.exec(text);
    if (short && (this.section === 'summary' || /\.py\b/.test(short[2] ?? ''))) {
      this.recordShort(line, short[2] ?? '', short[3] ?? null, short[1] === 'ERROR');
      return true;
    }
    if (this.section === 'none') return false;
    const collected = /^collected (\d+) items?|^collecting .*collected (\d+) items?/.exec(text);
    if (collected) {
      this.collected = Number(collected[1] ?? collected[2]);
      return true;
    }
    return PROGRESS.test(text) || /^!+ .* !+$/.test(text);
  }

  private enter(title: string): void {
    this.closeFailure();
    if (title === 'test session starts') this.recognized = true;
    if (title === 'FAILURES' || title === 'ERRORS') this.section = 'failures';
    else if (title.startsWith('warnings summary')) this.section = 'warnings';
    else if (title === 'short test summary info') this.section = 'summary';
    else if (this.recognized) this.section = 'other';
    if (this.section !== 'none') this.recognized = true;
  }

  private acceptFailure(line: Line): boolean {
    const { text } = line;
    const title = FAILURE_TITLE.exec(text);
    if (title) {
      this.closeFailure();
      const name = title[1] ?? '';
      this.current = diagnostic({ kind: 'test', message: '', testName: name, origin: line });
      this.quiet = false;
      return true;
    }
    if (!this.current) return true;
    if (CAPTURED.test(text)) {
      // Captured output can be huge; the raw log has it.
      this.quiet = true;
      return true;
    }
    if (this.quiet) return true;
    if (/^E(?:\s|$)/.test(text)) {
      if (this.current.message === '') this.current.message = text.slice(1).trim();
      else addContext(this.current, line);
      return true;
    }
    if (text.startsWith('>')) {
      addContext(this.current, line);
      return true;
    }
    const frame = FRAME.exec(text);
    if (frame && !/^\s/.test(text)) {
      const at = location(frame[1], frame[2]);
      // Prefer the deepest frame in the user's own code.
      if (at && (this.current.location === null || !isForeignFile(at.file))) {
        this.current.location = at;
      }
      if (this.current.message === '' && !frame[3]?.startsWith('in ')) {
        this.current.message = frame[3] ?? '';
      }
    }
    return true;
  }

  private closeFailure(): void {
    const entry = this.current;
    this.current = null;
    if (!entry) return;
    if (entry.message === '') entry.message = 'Test failed (no assertion message found)';
    const stored = this.report(entry);
    if (entry.testName !== null) this.byTitle.set(entry.testName, stored);
  }

  private recordShort(line: Line, id: string, message: string | null, isError: boolean): void {
    this.recognized = true;
    const [file = id, ...rest] = id.split('::');
    const name = rest.join('.');
    const titles = isError
      ? [`ERROR collecting ${id}`, `ERROR at setup of ${name}`, `ERROR at teardown of ${name}`]
      : [name];
    const known = titles.map((title) => this.byTitle.get(title)).find((entry) => entry);
    if (known) {
      known.testName = id;
      if (message !== null && known.message.startsWith('Test failed (')) known.message = message;
      return;
    }
    this.report(
      diagnostic({
        kind: 'test',
        message: message ?? (isError ? 'Test error' : 'Test failed'),
        testName: id,
        location: /\.py$/.test(file) ? location(file) : null,
        origin: line,
      }),
    );
  }

  private acceptWarning(line: Line): boolean {
    const match = WARNING_AT.exec(line.text);
    if (match) {
      this.report(
        diagnostic({
          severity: 'warning',
          kind: 'runtime',
          message: match[4] ?? '',
          code: match[3] ?? null,
          location: location(match[1], match[2]),
          origin: line,
        }),
      );
    }
    return true;
  }

  private recordTotals(counts: string, duration: string): void {
    this.closeFailure();
    this.recognized = true;
    this.section = 'other';
    const count = (name: string): number => {
      const match = new RegExp(`(\\d+) ${name}\\b`).exec(counts);
      return match ? Number(match[1]) : 0;
    };
    // pytest leaves categories out of this line when they are zero.
    const stats = emptyTests({
      passed: count('passed'),
      failed: count('failed'),
      skipped: count('skipped'),
      errors: count('errors?'),
      xfailed: count('xfailed'),
      xpassed: count('xpassed'),
      filtered: count('deselected'),
      total: this.collected,
      durationMs: parseDuration(duration),
    });
    this.tests = stats;
  }

  protected override complete(): void {
    this.closeFailure();
    if (this.tests === null && this.collected !== null) {
      this.tests = emptyTests({ total: this.collected });
    }
  }
}
