import { BaseRecognizer, diagnostic, location } from '../support.js';
import type { Line } from '../types.js';

const PROBLEM = /^\s+(\d+):(\d+)\s+(error|warning)\s+(\S.*)$/;
const TOTALS = /^✖ \d+ problems? \((\d+) errors?, (\d+) warnings?\)/;
const FIXABLE = /^\s+\d+ errors? and \d+ warnings? potentially fixable/;
const TOO_MANY = /^ESLint found too many warnings \(maximum: \d+\)\.$/;

/** ESLint's default "stylish" format. */
export class EslintRecognizer extends BaseRecognizer {
  readonly tool = 'eslint';
  private file: string | null = null;

  accept(line: Line): boolean {
    const { text } = line;
    const problem = PROBLEM.exec(text);
    if (problem && this.file !== null) {
      const [, row, column, severity, rest = ''] = problem;
      // The rule id is separated by at least two spaces; fatal parse errors have none.
      const split = /^(.*\S)\s{2,}(\S+)$/.exec(rest);
      this.recognized = true;
      this.report(
        diagnostic({
          severity: severity === 'error' ? 'error' : 'warning',
          kind: 'lint',
          message: split?.[1] ?? rest,
          code: split?.[2] ?? null,
          location: location(this.file, row, column),
          origin: line,
        }),
      );
      return true;
    }
    const totals = TOTALS.exec(text);
    if (totals) {
      this.recognized = true;
      this.build = {
        errors: (this.build?.errors ?? 0) + Number(totals[1]),
        warnings: (this.build?.warnings ?? 0) + Number(totals[2]),
      };
      return true;
    }
    if (TOO_MANY.test(text)) {
      this.recognized = true;
      this.report(diagnostic({ kind: 'lint', message: text, origin: line }));
      return true;
    }
    if (FIXABLE.test(text)) return true;
    // Problems are listed below a line that holds nothing but the file name.
    this.file = /^(?:[/\\.\w]|[A-Z]:).*\.\w+$/.test(text) ? text : text === '' ? this.file : null;
    return false;
  }
}
