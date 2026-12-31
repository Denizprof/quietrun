import type { Diagnostic } from '../../core/result.js';
import {
  addContext,
  BaseRecognizer,
  diagnostic,
  frameLocation,
  isForeignFile,
  isFrame,
  location,
} from '../support.js';
import type { Line } from '../types.js';

const TRACEBACK = /^\s*Traceback \(most recent call last\):$/;
const PYTHON_FILE = /^\s+File "(.+)", line (\d+)/;
const EXCEPTION =
  /^\s*(?:Uncaught |Unhandled \w+: |Exception in thread "[^"]*" )?((?:[\w$]+\.)*[A-Z][\w$]*(?:Error|Exception|Panic|Failure))(?: \[(\w+)\])?(?:: (.*)|$)/;
const COMPILER =
  /^((?:[A-Za-z]:)?[^\s:(][^:(]*)(?::(\d+)(?::(\d+))?|\((\d+)(?:,(\d+))?\))\s?: (?:fatal )?(error|warning)(?: ([A-Z]+\d+))?: (.*)$/;
const TAGGED =
  /^\s*(?:\[?\d{4}-\d\d-\d\d[T ][\d:.,Z+-]+\]?\s+|\[?\d\d:\d\d:\d\d(?:[.,]\d+)?\]?\s+)?(?:\[(ERROR|FATAL|CRITICAL|WARN|WARNING)\]:?|(ERROR|FATAL ERROR|FATAL|CRITICAL|WARN|WARNING)(?:: |\s-\s|\s{1,2})|(error|fatal|Error|Fatal|fatal error|warning|Warning)(?:\[[\w-]+\])?: )\s*(\S.*)$/;
const MAKE = /^(?:\S*[\\/])?(?:g|mingw32-)?make(?:\[\d+\])?: \*\*\* (.*)$/;
const SHELL =
  /(?:: command not found|: not found|is not recognized as an internal or external command,|Segmentation fault|: Permission denied|: No such file or directory|^Killed$|^Aborted\b)/;
const NODE_WARNING = /^\(node:\d+\) (?:\[(\w+)\] )?(\w*Warning): (.*)$/;
const SOURCE_POSITION = /^((?:file:\/\/|[A-Za-z]:[\\/]|\/).+):(\d+)$/;
const NOTHING_WRONG = /^(?:0|no) (?:errors?|warnings?|failures?)\b/i;

/**
 * Recognizes failure formats shared by many programs. It never claims to know the
 * tool, so `recognized` stays false.
 */
export class GenericRecognizer extends BaseRecognizer {
  readonly tool = 'generic';
  private current: Diagnostic | null = null;
  private mode: 'none' | 'python' | 'stack' = 'none';
  private position: Diagnostic['location'] = null;

  accept(line: Line): boolean {
    const { text } = line;
    if (this.mode === 'python') return this.acceptPython(line);
    if (this.mode === 'stack') {
      if (this.acceptStack(line)) return true;
      this.close();
    }
    if (TRACEBACK.test(text)) {
      this.mode = 'python';
      this.current = diagnostic({ kind: 'runtime', message: '', origin: line });
      return true;
    }
    const position = SOURCE_POSITION.exec(text);
    if (position) {
      // Node prints the position of an uncaught error above the source line.
      this.position = location(position[1], position[2]);
      return false;
    }
    const exception = EXCEPTION.exec(text);
    if (exception) {
      this.mode = 'stack';
      this.current = diagnostic({
        kind: 'runtime',
        message: text,
        code: exception[2] ?? null,
        location: this.position,
        origin: line,
      });
      this.position = null;
      return true;
    }
    return this.acceptSingle(line);
  }

  private acceptSingle(line: Line): boolean {
    const { text } = line;
    const compiler = COMPILER.exec(text);
    if (compiler) {
      const [, file, row, column, row2, column2, severity, code = null, message = ''] = compiler;
      this.report(
        diagnostic({
          severity: severity === 'error' ? 'error' : 'warning',
          kind: 'compile',
          message,
          code,
          location: location(file, row ?? row2, column ?? column2),
          origin: line,
        }),
      );
      return true;
    }
    const warning = NODE_WARNING.exec(text);
    if (warning) {
      this.add(line, 'warning', warning[3] ?? '', warning[1] ?? warning[2] ?? null);
      return true;
    }
    const tagged = TAGGED.exec(text);
    if (tagged) {
      const tag = tagged[1] ?? tagged[2] ?? tagged[3] ?? '';
      const message = tagged[4] ?? '';
      if (NOTHING_WRONG.test(message)) return false;
      this.add(line, /^warn/i.test(tag) ? 'warning' : 'error', message, null);
      return true;
    }
    const make = MAKE.exec(text);
    if (make || SHELL.test(text)) {
      this.add(line, 'error', make ? `make: ${make[1] ?? ''}` : text, null);
      return true;
    }
    return false;
  }

  private add(
    line: Line,
    severity: 'error' | 'warning',
    message: string,
    code: string | null,
  ): void {
    this.report(diagnostic({ severity, kind: 'generic', message, code, origin: line }));
  }

  private acceptPython(line: Line): boolean {
    const entry = this.current;
    if (!entry) return false;
    const { text } = line;
    const file = PYTHON_FILE.exec(text);
    if (file) {
      const at = location(file[1], file[2]);
      if (at && (entry.location === null || !isForeignFile(at.file))) {
        entry.location = at;
        entry.context.length = 0;
        addContext(entry, line);
      }
      return true;
    }
    if (/^\s/.test(text) || text === '') {
      if (entry.context.length > 0 && entry.context.length < 4) addContext(entry, line);
      return true;
    }
    entry.message = text;
    this.close();
    return true;
  }

  private acceptStack(line: Line): boolean {
    const entry = this.current;
    if (!entry) return false;
    const { text } = line;
    if (isFrame(text)) {
      const at = frameLocation(text) ?? javaLocation(text);
      if (at && !isForeignFile(at.file) && !entry.context.some((quoted) => isFrame(quoted.text))) {
        entry.location ??= at;
        addContext(entry, line);
      }
      return true;
    }
    if (/^Caused by: /.test(text)) {
      addContext(entry, line);
      return true;
    }
    return /^\s+\.\.\. \d+ (?:more|common frames)/.test(text);
  }

  private close(): void {
    const entry = this.current;
    this.current = null;
    this.mode = 'none';
    if (!entry) return;
    if (entry.message === '') entry.message = 'Traceback without a final message';
    this.report(entry);
  }

  protected override complete(): void {
    this.close();
  }
}

function javaLocation(text: string): Diagnostic['location'] {
  const match = /\(([\w$]+\.(?:java|kt|scala|groovy)):(\d+)\)$/.exec(text);
  return match ? location(match[1], match[2]) : null;
}
