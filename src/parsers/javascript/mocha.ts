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
  parseDuration,
} from '../support.js';
import type { Line } from '../types.js';

const TOTAL = /^ {2}(\d+) (passing|failing|pending)(?: \((.+)\))?$/;
const TITLE = /^ {2}(\d+)\) (\S.*)$/;

export class MochaRecognizer extends BaseRecognizer {
  readonly tool = 'mocha';
  private inFailures = false;
  private current: Diagnostic | null = null;
  private title: string[] | null = null;
  private sawFrame = false;

  accept(line: Line): boolean {
    const { text } = line;
    const total = TOTAL.exec(text);
    if (total && !this.current) {
      this.recordTotal(Number(total[1]), total[2] ?? '', total[3]);
      return true;
    }
    if (!this.inFailures) return false;
    const title = TITLE.exec(text);
    if (title) {
      this.close();
      this.current = diagnostic({ kind: 'test', message: '', origin: line });
      this.title = [title[2] ?? ''];
      this.endTitle();
      return true;
    }
    if (!this.current) return text === '';
    if (this.title) {
      this.title.push(text.trim());
      this.endTitle();
      return true;
    }
    if (this.sawFrame && text !== '' && !/^\s/.test(text)) {
      this.close();
      this.inFailures = false;
      return false;
    }
    if (isFrame(text)) {
      this.sawFrame = true;
      const at = frameLocation(text);
      if (at && !isForeignFile(at.file)) this.current.location ??= at;
    } else if (this.current.message === '') {
      this.current.message = text.trim();
    } else {
      addContext(this.current, line);
    }
    return true;
  }

  /** The title spans one line per nested suite and ends with a colon. */
  private endTitle(): void {
    if (!this.title || !this.current) return;
    if (!this.title.at(-1)?.endsWith(':') && this.title.length < 20) return;
    this.current.testName = this.title.join(' > ').replace(/:$/, '');
    this.title = null;
  }

  private recordTotal(value: number, kind: string, duration: string | undefined): void {
    this.recognized = true;
    if (kind === 'passing') {
      // Mocha prints the other two categories only when they are not zero.
      const counted = { total: value, passed: value, failed: 0, skipped: 0 };
      const durationMs = duration === undefined ? null : parseDuration(duration);
      this.tests = addTests(this.tests, emptyTests({ ...counted, durationMs }));
    } else {
      const key = kind === 'failing' ? 'failed' : 'skipped';
      this.tests = addTests(this.tests, emptyTests({ [key]: value, total: value }));
      this.inFailures = kind === 'failing';
    }
  }

  private close(): void {
    const entry = this.current;
    this.current = null;
    this.title = null;
    this.sawFrame = false;
    if (!entry) return;
    if (entry.message === '') entry.message = 'Test failed without a message';
    this.report(entry);
  }

  protected override complete(): void {
    this.close();
  }
}
