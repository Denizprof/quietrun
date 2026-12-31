import type { Diagnostic } from '../../core/result.js';
import { addContext, BaseRecognizer, diagnostic } from '../support.js';
import type { Line, Router } from '../types.js';

/** npm 10 and later print `npm error`, older releases `npm ERR!`. */
const ERROR = /^npm (?:error|ERR!)(?: (.*))?$/;
const WARNING = /^npm (?:warn|WARN) (?:(deprecated|[A-Z][A-Z0-9]{3,}|[a-z]+-scripts) )?(.*)$/;
const HEADER = /^> (@?[^\s@]+)@(\S+) (\S+)(?: .*)?$/;
const FACT =
  /^(?:added|removed|changed|up to date)\b.*\bin \d|^\d+ vulnerabilit(?:y|ies)\b|^found 0 vulnerabilities$/;
const BOILERPLATE =
  /^\d+ packages? (?:are|is) looking for funding|^\s+run `npm fund`|^Run `npm audit`|^To address (?:all )?issues|^\s+npm audit fix/;
const REDUNDANT = /^(?:A complete log of this run|E?\d{3}\s*$|(?:command|path|location) )/;

export class NpmRecognizer extends BaseRecognizer {
  readonly tool = 'npm';
  private current: Diagnostic | null = null;

  accept(line: Line): boolean {
    const { text } = line;
    const error = ERROR.exec(text);
    if (error) {
      this.recognized = true;
      this.recordError(line, error[1] ?? '');
      return true;
    }
    if (this.current && text !== '') this.close();
    const warning = WARNING.exec(text);
    if (warning) {
      this.recognized = true;
      this.report(
        diagnostic({
          severity: 'warning',
          kind: 'package',
          message: warning[2] ?? '',
          code: warning[1] ?? null,
          origin: line,
        }),
      );
      return true;
    }
    if (HEADER.test(text)) {
      this.recognized = true;
      return true;
    }
    if (FACT.test(text)) {
      this.recognized = true;
      this.addFact(text);
      return true;
    }
    return BOILERPLATE.test(text);
  }

  private recordError(line: Line, text: string): void {
    const code = /^code (\S+)$/.exec(text)?.[1];
    if (this.current === null) {
      this.current = diagnostic({ kind: 'package', message: '', origin: line });
    }
    if (code !== undefined) {
      // Failed scripts report their exit code here, which is not an error code.
      if (!/^\d+$/.test(code)) this.current.code ??= code;
      if (code === 'ELIFECYCLE') this.current.kind = 'script';
      return;
    }
    if (text.trim() === '' || REDUNDANT.test(text)) return;
    if (/^(?:Lifecycle script|Test failed)/.test(text)) this.current.kind = 'script';
    if (this.current.message === '') this.current.message = text;
    else addContext(this.current, { ...line, text });
  }

  private close(): void {
    if (!this.current) return;
    if (this.current.message === '') this.current.message = 'npm reported an error';
    this.report(this.current);
    this.current = null;
  }

  protected override complete(): void {
    this.close();
  }
}

/** With --workspaces, npm runs packages one after another, each under its own header. */
export function npmRouter(): Router {
  let group: string | null = null;
  return {
    route(line) {
      group = HEADER.exec(line.text)?.[1] ?? group;
      return { group, line };
    },
  };
}
