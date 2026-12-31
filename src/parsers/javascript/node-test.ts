import type { Diagnostic, TestStats } from '../../core/result.js';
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
} from '../support.js';
import type { Line } from '../types.js';

const TOTAL =
  /^(?:ℹ|#) (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) (\d+(?:\.\d+)?)$/;
const ROW = /^\s*[✔✖▶﹣⚠] /;
const FAILED = /^✖ (.+?)(?: \([\d.]+ms\))?(?: # .*)?$/;
const LOCATION = /^test at (.+):(\d+):(\d+)$/;
const TAP_RESULT = /^(\s*)(not )?ok \d+ - (.*)$/;
const TAP_FIELD = /^\s+(location|failureType|error|code): (.*)$/;

/** Node's built-in test runner: the spec reporter and TAP. */
export class NodeTestRecognizer extends BaseRecognizer {
  readonly tool = 'node-test';
  private mode: 'none' | 'failures' | 'tap' = 'none';
  private at: Diagnostic['location'] = null;
  private current: Diagnostic | null = null;
  private sawFrame = false;
  private sawOwnFrame = false;
  private indent = '';
  private tapMessage = false;
  private skip = false;

  accept(line: Line): boolean {
    const { text } = line;
    if (/^TAP version \d+$/.test(text)) {
      this.mode = 'tap';
      return true;
    }
    const total = TOTAL.exec(text);
    if (total) {
      this.close();
      this.recordTotal(total[1] ?? '', Number(total[2]));
      return true;
    }
    if (text === '✖ failing tests:') {
      this.recognized = true;
      this.mode = 'failures';
      return true;
    }
    if (this.mode === 'tap') return this.acceptTap(line);
    if (this.mode === 'failures') return this.acceptFailure(line);
    return ROW.test(text);
  }

  private acceptFailure(line: Line): boolean {
    const { text } = line;
    const at = LOCATION.exec(text);
    if (at) {
      this.close();
      this.at = location(at[1], at[2], at[3]);
      return true;
    }
    const failed = FAILED.exec(text);
    if (failed) {
      this.close();
      this.current = diagnostic({
        kind: 'test',
        message: '',
        testName: failed[1] ?? '',
        location: this.at,
        origin: line,
      });
      this.at = null;
      return true;
    }
    if (text !== '' && !/^\s/.test(text)) {
      this.close();
      this.mode = 'none';
      return false;
    }
    if (this.current) this.describe(this.current, line);
    return true;
  }

  private describe(entry: Diagnostic, line: Line): void {
    if (isFrame(line.text)) {
      this.sawFrame = true;
      // The reported position is the test; the first own frame is the failing line.
      const at = this.sawOwnFrame ? null : frameLocation(line.text);
      if (at && !isForeignFile(at.file)) {
        this.sawOwnFrame = true;
        entry.location = at;
      }
    } else if (entry.message === '') {
      entry.message = line.text.trim();
    } else if (!this.sawFrame) {
      addContext(entry, line);
    }
  }

  private acceptTap(line: Line): boolean {
    const { text } = line;
    const result = TAP_RESULT.exec(text);
    if (result) {
      this.close();
      this.recognized = true;
      this.skip = false;
      this.tapMessage = false;
      const isExpected = /# (?:TODO|SKIP)\b/i.test(result[3] ?? '');
      if (result[2] !== undefined && !isExpected) {
        this.indent = result[1] ?? '';
        this.current = diagnostic({
          kind: 'test',
          message: '',
          testName: result[3] ?? '',
          origin: line,
        });
      }
      return true;
    }
    if (!this.current) return /^\s*(?:#|---|\.\.\.|1\.\.\d+|\w+: )/.test(text);
    if (text === `${this.indent}  ...`) {
      this.close();
      return true;
    }
    const field = TAP_FIELD.exec(text);
    if (field) {
      this.tapMessage = false;
      const value = (field[2] ?? '').replace(/^(['"])(.*)\1$/, '$2').replaceAll('\\\\', '\\');
      if (field[1] === 'location') {
        const at = /^(.+):(\d+):(\d+)$/.exec(value);
        if (at) this.current.location = location(at[1], at[2], at[3]);
      } else if (field[1] === 'failureType') {
        this.skip = value === 'subtestsFailed';
      } else if (field[1] === 'error') {
        this.tapMessage = value.startsWith('|');
        if (!this.tapMessage) this.current.message = value;
      } else {
        this.current.code = value;
      }
      return true;
    }
    if (this.tapMessage) {
      if (this.current.message === '') this.current.message = text.trim();
      else addContext(this.current, line);
    }
    return true;
  }

  private close(): void {
    const entry = this.current;
    this.current = null;
    this.sawFrame = false;
    this.sawOwnFrame = false;
    if (!entry || this.skip) return;
    if (entry.message === '') entry.message = 'Test failed without a message';
    this.report(entry);
  }

  private recordTotal(name: string, value: number): void {
    this.recognized = true;
    const field: Partial<Record<string, Partial<TestStats>>> = {
      tests: { total: value },
      pass: { passed: value },
      fail: { failed: value },
      cancelled: { errors: value },
      skipped: { skipped: value },
      todo: { todo: value },
      duration_ms: { durationMs: Math.round(value) },
    };
    const values = field[name];
    if (values) this.tests = addTests(this.tests, emptyTests(values));
  }

  protected override complete(): void {
    this.close();
  }
}
