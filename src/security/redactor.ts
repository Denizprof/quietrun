import {
  MASK,
  PRIVATE_KEY_BEGIN,
  PRIVATE_KEY_END,
  SECRET_FLAG,
  SECRET_HINT,
  SECRET_PATTERNS,
} from './secret-patterns.js';

/** A begin marker without an end must not hide the rest of the output. */
const MAX_KEY_LINES = 200;
const KEY_BODY =
  /^\s*(?:\d+\s*[|:]\s*)?["']?(?:(?:Proc-Type|DEK-Info|Version|Comment): .*|[A-Za-z0-9+/=]*)(?:\\n)?["',+\s\\]*$/;

export interface LineRedactor {
  redact(line: string): string;
}

export class Redactor {
  readonly enabled: boolean;
  readonly kinds: Record<string, number> = {};
  count = 0;
  private readonly literals: readonly string[];

  constructor(enabled: boolean, literals: readonly string[] = []) {
    this.enabled = enabled;
    this.literals = literals;
  }

  redact(text: string): string {
    if (!this.enabled) return text;
    let result = text;
    for (const literal of this.literals) {
      if (!result.includes(literal)) continue;
      const parts = result.split(literal);
      this.record('environment-value', parts.length - 1);
      result = parts.join(MASK);
    }
    if (!SECRET_HINT.test(result)) return result;
    for (const { kind, pattern, replace } of SECRET_PATTERNS) {
      result = result.replace(pattern, (match: string, ...rest: unknown[]) => {
        const end = rest.findIndex((entry) => typeof entry === 'number');
        const groups = rest.slice(0, end).map((entry) => (typeof entry === 'string' ? entry : ''));
        const replacement = replace(groups);
        if (replacement === null) return match;
        this.record(kind);
        return replacement;
      });
    }
    return result;
  }

  redactArguments(args: readonly string[]): string[] {
    if (!this.enabled) return [...args];
    return args.map((argument, index) => {
      const previous = args[index - 1];
      if (previous !== undefined && SECRET_FLAG.test(previous) && !argument.startsWith('-')) {
        this.record('cli-flag');
        return MASK;
      }
      return this.redact(argument);
    });
  }

  /** Redaction for consecutive lines of one stream; also masks multi-line private keys. */
  forStream(): LineRedactor {
    let remaining = 0;
    return {
      redact: (line) => {
        if (!this.enabled) return line;
        if (remaining > 0) {
          remaining -= 1;
          if (PRIVATE_KEY_END.test(line)) {
            remaining = 0;
            return MASK;
          }
          if (KEY_BODY.test(line)) return line.trim() === '' ? line : MASK;
          remaining = 0;
        }
        const begin = PRIVATE_KEY_BEGIN.exec(line);
        if (begin) {
          this.record('private-key');
          const end = PRIVATE_KEY_END.exec(line);
          remaining = end ? 0 : MAX_KEY_LINES;
          const tail = end ? line.slice(end.index + end[0].length) : '';
          return `${this.redact(line.slice(0, begin.index))}${MASK}${this.redact(tail)}`;
        }
        return this.redact(line);
      },
    };
  }

  private record(kind: string, times = 1): void {
    this.count += times;
    this.kinds[kind] = (this.kinds[kind] ?? 0) + times;
  }
}
