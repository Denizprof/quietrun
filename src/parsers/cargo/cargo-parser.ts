import type { Diagnostic } from '../../core/result.js';
import {
  addContext,
  addTests,
  BaseRecognizer,
  diagnostic,
  emptyTests,
  location,
  parseDuration,
} from '../support.js';
import type { Line } from '../types.js';

const COMPILER = /^(error|warning)(?:\[([A-Z]\d+)\])?: (.*)$/;
const ARROW = /^\s*--> (.+?):(\d+):(\d+)$/;
const RESULT =
  /^test result: (?:ok|FAILED)\. (\d+) passed; (\d+) failed; (\d+) ignored; (\d+) measured; (\d+) filtered out(?:; finished in (.*))?$/;
const TEST_LINE = /^test (.+?) \.\.\. (ok|FAILED|ignored|bench:)/;
const FAILURE_TITLE = /^---- (.+?) stdout ----$/;
const PANIC = /^thread '(.*?)'(?: \(\d+\))? panicked at (.*)$/;
const PANIC_AT = /^(.+?):(\d+):(\d+):?$/;
const LEGACY_PANIC = /^'(.*)', (.+?):(\d+):(\d+)$/;
const GENERATED = /^`([^`]+)` \(.*\) generated (\d+) warnings?/;
const STATUS =
  /^\s*(?:Compiling|Checking|Finished|Running|Doc-tests|Downloading|Downloaded|Updating|Locking|Blocking|Fresh|Building|Adding|Executable) /;
/** Cargo right-aligns its status words, which tells them apart from other tools. */
const STATUS_WIDTH = 12;
const isStatus = (text: string): boolean =>
  STATUS.test(text) && text.trimStart().indexOf(' ') + text.search(/\S/) === STATUS_WIDTH;

export class CargoRecognizer extends BaseRecognizer {
  readonly tool = 'cargo';
  private current: Diagnostic | null = null;
  private mode: 'none' | 'compiler' | 'panic' | 'names' = 'none';
  private failing: string | null = null;
  /** Failed tests that have not been explained yet. */
  private readonly unexplained = new Map<string, Line>();
  private compileErrors = 0;
  private generatedWarnings: number | null = null;

  /**
   * Many programs print `error: …`. Unless the command is known to be cargo, such lines
   * are left alone until cargo output has been seen.
   */
  private readonly isCertain: boolean;

  constructor(isCertain = false) {
    super();
    this.isCertain = isCertain;
  }

  accept(line: Line): boolean {
    const { text } = line;
    const totals = RESULT.exec(text);
    if (totals) {
      this.recognized = true;
      this.close();
      const [passed, failed, ignored, measured, filtered] = totals.slice(1, 6).map(Number);
      const counted = (passed ?? 0) + (failed ?? 0) + (ignored ?? 0) + (measured ?? 0);
      this.tests = addTests(
        this.tests,
        emptyTests({
          passed: passed ?? null,
          failed: failed ?? null,
          skipped: ignored ?? null,
          measured: measured ?? null,
          filtered: filtered ?? null,
          total: counted,
          durationMs: totals[6] === undefined ? null : parseDuration(totals[6]),
        }),
      );
      return true;
    }
    const title = FAILURE_TITLE.exec(text);
    if (title) {
      this.close();
      this.recognized = true;
      this.failing = title[1] ?? null;
      return true;
    }
    const panic = PANIC.exec(text);
    if (panic) {
      this.recordPanic(line, panic[1] ?? '', panic[2] ?? '');
      return true;
    }
    const test = TEST_LINE.exec(text);
    if (test || /^running \d+ tests?$/.test(text)) {
      this.recognized = true;
      this.close();
      if (test?.[2] === 'FAILED') this.unexplained.set(test[1] ?? '', line);
      return true;
    }
    if (text === 'failures:') {
      this.close();
      this.mode = 'names';
      return this.recognized;
    }
    if (this.mode === 'names' && (/^ {4}\S/.test(text) || text === '')) return this.recognized;
    if (this.mode === 'panic') return this.acceptPanic(line);

    if (this.failing !== null && text.startsWith('Error: ')) {
      // The test returned an Err instead of panicking.
      this.current = diagnostic({
        kind: 'test',
        message: text,
        testName: this.failing,
        origin: line,
      });
      this.close();
      return true;
    }
    const compiler = COMPILER.exec(text);
    if (compiler && (this.isCertain || this.recognized || compiler[2] !== undefined)) {
      return this.recordCompiler(line, compiler);
    }
    if (this.mode === 'compiler' && this.current) {
      if (text === '') {
        this.close();
        return true;
      }
      const arrow = ARROW.exec(text);
      if (arrow) {
        this.recognized = true;
        if (this.current.location === null) {
          this.current.location = location(arrow[1], arrow[2], arrow[3]);
          return true;
        }
      }
      if (/^\s*(?:-->|:::|\||\d+\s*\||=|\.\.\.)/.test(text)) {
        if (!/^\s*\|$/.test(text)) addContext(this.current, line);
        return true;
      }
      this.close();
    }
    if (isStatus(text)) {
      this.recognized = true;
      return true;
    }
    return false;
  }

  private recordCompiler(line: Line, match: RegExpExecArray): boolean {
    this.close();
    const [, severity, code, message = ''] = match;
    const generated = GENERATED.exec(message);
    if (generated) {
      this.recognized = true;
      this.generatedWarnings = (this.generatedWarnings ?? 0) + Number(generated[2]);
      return true;
    }
    if (/^could not compile `|^aborting due to |^build failed/.test(message)) {
      this.recognized = true;
      return true;
    }
    if (/^test failed, to rerun pass |^\d+ targets? failed/.test(message)) {
      this.recognized = true;
      return true;
    }
    this.mode = 'compiler';
    if (code !== undefined) this.recognized = true;
    this.current = diagnostic({
      severity: severity === 'error' ? 'error' : 'warning',
      kind: 'compile',
      message,
      code: code ?? null,
      origin: line,
    });
    return true;
  }

  private recordPanic(line: Line, thread: string, rest: string): void {
    const name = this.failing ?? (thread === 'main' ? null : thread);
    this.close(false);
    this.recognized = true;
    this.mode = 'panic';
    this.current = diagnostic({
      kind: name === null ? 'runtime' : 'test',
      message: '',
      testName: name,
      origin: line,
    });
    const legacy = LEGACY_PANIC.exec(rest);
    const at = PANIC_AT.exec(rest);
    if (legacy) {
      this.current.message = legacy[1] ?? '';
      this.current.location = location(legacy[2], legacy[3], legacy[4]);
    } else if (at) {
      this.current.location = location(at[1], at[2], at[3]);
    } else {
      this.current.message = rest;
    }
  }

  private acceptPanic(line: Line): boolean {
    const { text } = line;
    if (!this.current) return false;
    if (text === '' || text.startsWith('note: ') || text === 'stack backtrace:') {
      this.close();
      return true;
    }
    if (this.current.message === '') this.current.message = text.trim();
    else addContext(this.current, line);
    return true;
  }

  private close(clearFailing = true): void {
    const entry = this.current;
    this.current = null;
    this.mode = 'none';
    if (entry) {
      if (entry.message === '') entry.message = 'Panicked without a message';
      if (entry.kind === 'compile' && entry.severity === 'error') this.compileErrors += 1;
      this.failing = null;
      if (entry.testName !== null) this.unexplained.delete(entry.testName);
      this.report(entry);
    } else if (clearFailing && this.failing !== null) {
      this.failing = null;
    }
  }

  protected override complete(): void {
    this.close();
    for (const [testName, origin] of this.unexplained) {
      const message = 'Test failed without a recognized message';
      this.report(diagnostic({ kind: 'test', message, testName, origin }));
    }
    if (this.compileErrors > 0 || this.generatedWarnings !== null) {
      this.build = { errors: this.compileErrors, warnings: this.generatedWarnings };
    }
  }
}
