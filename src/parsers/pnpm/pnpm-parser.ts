import type { Diagnostic } from '../../core/result.js';
import { addContext, BaseRecognizer, diagnostic } from '../support.js';
import type { Line, Router } from '../types.js';

const TAGGED = /^\s?\[?(ERR_PNPM_\w+|ELIFECYCLE|ERROR|WARN)\]?(?:\s{1,2})(\S.*)$/;
const HEADER = /^> (@?[^\s@]+)@(\S+) (\S+) \S+/;
const FACT = /^(?:Packages: [+-]\d|Already up to date|Lockfile is up to date|Done in \d)/;
const SCOPE = /^Scope: (?:all )?\d+/;
const PROGRESS = /^(?:Progress: resolved \d+|[+-]+$)/;
const ONLY_CONSEQUENCE = /^(?:ELIFECYCLE|ERR_PNPM_RECURSIVE_\w+)$/;
const MAX_DETAILS = 12;

export class PnpmRecognizer extends BaseRecognizer {
  readonly tool = 'pnpm';
  private current: Diagnostic | null = null;

  accept(line: Line): boolean {
    const { text } = line;
    const tagged = TAGGED.exec(text);
    if (tagged) {
      this.recognized = true;
      const [, tag = '', message = ''] = tagged;
      const entry = diagnostic({
        severity: tag === 'WARN' ? 'warning' : 'error',
        kind: ONLY_CONSEQUENCE.test(tag) ? 'script' : 'package',
        message,
        code: tag === 'WARN' || tag === 'ERROR' ? null : tag,
        origin: line,
      });
      const stored = this.report(entry);
      this.current = tag.startsWith('ERR_PNPM_') ? stored : null;
      return true;
    }
    if (HEADER.test(text) || SCOPE.test(text)) {
      this.recognized = true;
      return true;
    }
    if (FACT.test(text)) {
      this.recognized = true;
      this.current = null;
      this.addFact(text);
      return true;
    }
    if (PROGRESS.test(text)) return true;
    // An ERR_PNPM_ message is followed by an explanation in plain paragraphs.
    if (this.current && this.current.context.length < MAX_DETAILS) {
      if (text !== '') addContext(this.current, line);
      return true;
    }
    return false;
  }
}

/** `pnpm -r` prefixes every line with the package directory and the script name. */
export function pnpmRouter(): Router {
  const known = new Set<string>();
  return {
    route(line) {
      const start = /^(\S+) ([\w:.@-]+)\$ /.exec(line.text);
      if (start) {
        const directory = start[1] ?? '';
        known.add(`${directory} ${start[2] ?? ''}`);
        return { group: directory, line: { ...line, text: line.text.slice(directory.length + 1) } };
      }
      const prefixed = /^(\S+) ([\w:.@-]+): ?(.*)$/.exec(line.text);
      if (prefixed && known.has(`${prefixed[1] ?? ''} ${prefixed[2] ?? ''}`)) {
        return { group: prefixed[1] ?? null, line: { ...line, text: prefixed[3] ?? '' } };
      }
      return { group: null, line };
    },
  };
}
