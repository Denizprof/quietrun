import type { Diagnostic } from '../../core/result.js';
import { addContext, BaseRecognizer, diagnostic, location } from '../support.js';
import type { Line } from '../types.js';

const PLAIN = /^(\S.*?)\((\d+),(\d+)\): (error|warning|message) (TS\d+): (.*)$/;
const PRETTY = /^(\S.*?):(\d+):(\d+) - (error|warning|message) (TS\d+): (.*)$/;
const GLOBAL = /^(error|warning) (TS\d+): (.*)$/;
const FOUND = /^Found (\d+) errors?(?: in |\.|, | )/;
const TABLE = /^(?:Errors\s+Files|\s+\d+\s{1,2}\S.*:\d+)$/;

/** `tsc` diagnostics, both the plain format used for pipes and `--pretty`. */
export class TypeScriptRecognizer extends BaseRecognizer {
  readonly tool = 'typescript';
  private current: Diagnostic | null = null;
  private pretty = false;

  accept(line: Line): boolean {
    const { text } = line;
    const at = PLAIN.exec(text) ?? PRETTY.exec(text);
    if (at) {
      const [, file, row, column, category, code = null, message = ''] = at;
      this.pretty = PRETTY.test(text);
      this.begin(line, category, code, message);
      if (this.current) this.current.location = location(file, row, column);
      this.store();
      return true;
    }
    const global = GLOBAL.exec(text);
    if (global) {
      this.pretty = false;
      this.begin(line, global[1], global[2] ?? null, global[3] ?? '');
      this.store();
      return true;
    }
    const found = FOUND.exec(text);
    if (found) {
      this.recognized = true;
      this.current = null;
      this.build = { errors: Number(found[1]), warnings: this.build?.warnings ?? null };
      return true;
    }
    if (this.build !== null && TABLE.test(text)) return true;
    if (this.current && this.continues(text)) {
      addContext(this.current, line);
      return true;
    }
    this.current = null;
    return false;
  }

  private continues(text: string): boolean {
    // Plain output indents elaborations; pretty output adds a code frame with line numbers.
    return /^\s+\S/.test(text) || (this.pretty && (text === '' || /^\d+(?:\s|$)/.test(text)));
  }

  private begin(line: Line, category: string | undefined, code: string | null, message: string) {
    this.recognized = true;
    this.current = diagnostic({
      severity: category === 'error' ? 'error' : 'warning',
      kind: 'compile',
      message,
      code,
      origin: line,
    });
    this.build ??= { errors: 0, warnings: null };
    if (category === 'error') this.build.errors = (this.build.errors ?? 0) + 1;
  }

  private store(): void {
    if (this.current) this.current = this.report(this.current);
  }
}
