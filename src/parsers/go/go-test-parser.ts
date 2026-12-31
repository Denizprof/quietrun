import type { Diagnostic } from '../../core/result.js';
import { addContext, BaseRecognizer, diagnostic, emptyTests, location } from '../support.js';
import type { Line } from '../types.js';

const RESULT = /^(\s*)--- (PASS|FAIL|SKIP): (\S+) \((\d+(?:\.\d+)?)s\)$/;
const PACKAGE = /^(ok|FAIL|\?)\s*\t\s*(\S+)(?:\s+(.*))?$/;
const SOURCE = /^\s*((?:[A-Za-z]:)?[^\s:]+\.go):(\d+)(?::(\d+))?: (.*)$/;
const PANIC = /^(?:panic|fatal error): (.*)$/;
const STACK_FILE = /^\t((?:[A-Za-z]:)?[^:]+\.go):(\d+)(?: \+0x[0-9a-f]+)?$/;

export class GoTestRecognizer extends BaseRecognizer {
  readonly tool = 'go';
  private verbose = false;
  private passed = 0;
  private failed = 0;
  private skipped = 0;
  private sawResult = false;
  private readonly packages = { ok: 0, failed: 0, empty: 0 };
  private packageSeconds: number | null = null;
  private buildPackage: string | null = null;
  private current: Diagnostic | null = null;
  private panicking = false;
  /** Diagnostics waiting for the package line that follows them. */
  private pending: Diagnostic[] = [];
  /** With -v, log lines precede the result line of their test. */
  private logged: Line[] = [];

  accept(line: Line): boolean {
    const { text } = line;
    const packageLine = PACKAGE.exec(text);
    if (packageLine) {
      this.recordPackage(line, packageLine[1] ?? '', packageLine[2] ?? '', packageLine[3] ?? '');
      return true;
    }
    if (this.panicking) return this.acceptPanic(line);

    const result = RESULT.exec(text);
    if (result) {
      this.recordResult(line, result[2] ?? '', result[3] ?? '');
      return true;
    }
    if (/^=== (?:RUN|PAUSE|CONT|NAME)\s/.test(text)) {
      this.recognized = true;
      this.verbose = true;
      if (text.startsWith('=== RUN')) this.logged = [];
      this.current = null;
      return true;
    }
    const panic = PANIC.exec(text);
    if (panic) {
      this.panicking = true;
      const failing = this.current?.kind === 'test' ? this.current : null;
      if (failing && failing.message === '' && failing.context.length === 0) {
        // The panic is the reason why this test failed.
        failing.message = panic[0];
      } else {
        this.current = diagnostic({ kind: 'runtime', message: panic[0], origin: line });
        this.pending.push(this.current);
      }
      return true;
    }
    if (/^# \S+/.test(text)) {
      this.buildPackage = text.slice(2).split(' ')[0] ?? null;
      this.current = null;
      return true;
    }
    const source = SOURCE.exec(text);
    if (source && this.buildPackage !== null && !/^\s/.test(text)) {
      this.recognized = true;
      this.build = { errors: (this.build?.errors ?? 0) + 1, warnings: null };
      const entry = diagnostic({
        kind: 'compile',
        message: source[4] ?? '',
        location: location(source[1], source[2], source[3]),
        origin: line,
      });
      entry.group = this.buildPackage;
      this.current = this.report(entry);
      return true;
    }
    if (/^\s+\S/.test(text)) {
      if (this.current) {
        if (this.current.kind === 'test') addContext(this.current, line);
        return true;
      }
      if (this.verbose) {
        if (this.logged.length < 40) this.logged.push(line);
        return true;
      }
    }
    if (/^(?:PASS|FAIL|exit status \d+|testing: warning: no tests to run)$/.test(text)) {
      this.current = null;
      return this.recognized || this.sawResult;
    }
    if (this.current && text !== '') this.current = null;
    return false;
  }

  /**
   * Go does not tell t.Log and t.Error apart. With one line the cause is clear; with
   * several, naming any of them as the cause would be a guess.
   */
  private explain(entry: Diagnostic): void {
    const [first] = entry.context;
    if (entry.message !== '' || !first) return;
    if (entry.context.length > 1) {
      entry.message = 'Test failed; output of the test:';
      return;
    }
    const source = SOURCE.exec(first.text);
    entry.message = source?.[4] ?? first.text;
    if (source) entry.location = location(source[1], source[2], source[3]);
    entry.message = entry.message.trim();
    entry.context.length = 0;
  }

  private recordResult(line: Line, outcome: string, name: string): void {
    this.recognized = true;
    this.sawResult = true;
    this.current = null;
    const logged = this.logged;
    this.logged = [];
    if (outcome === 'PASS') this.passed += 1;
    else if (outcome === 'SKIP') this.skipped += 1;
    else {
      this.failed += 1;
      this.current = diagnostic({ kind: 'test', message: '', testName: name, origin: line });
      for (const entry of logged) addContext(this.current, entry);
      this.pending.push(this.current);
    }
  }

  private acceptPanic(line: Line): boolean {
    const { text } = line;
    if (!this.current) return true;
    const file = STACK_FILE.exec(text);
    if (file) {
      const inRuntime =
        /[\\/](?:go|golang)[^\\/]*[\\/](?:.*[\\/])?src[\\/]|[\\/]libexec[\\/]src[\\/]/i.test(
          file[1] ?? '',
        );
      if (!inRuntime && this.current.location === null) {
        this.current.location = location(file[1], file[2]);
      }
    } else if (
      /^\s*(?:panic: |\[signal )/.test(text) &&
      !this.current.message.startsWith(text.trim())
    ) {
      addContext(this.current, line);
    }
    return true;
  }

  private recordPackage(line: Line, outcome: string, name: string, detail: string): void {
    this.recognized = true;
    this.panicking = false;
    this.current = null;
    this.buildPackage = null;
    const seconds = /(\d+(?:\.\d+)?)s\b/.exec(detail);
    if (seconds) this.packageSeconds = (this.packageSeconds ?? 0) + Number(seconds[1]);
    if (outcome === 'ok') this.packages.ok += 1;
    else if (outcome === '?') this.packages.empty += 1;
    else {
      this.packages.failed += 1;
      const reason = /^\[(.*)\]$/.exec(detail)?.[1];
      if (reason !== undefined || this.pending.length === 0) {
        const message = `Package failed${reason === undefined ? '' : `: ${reason}`}`;
        this.pending.push(diagnostic({ kind: 'test', message, origin: line }));
      }
    }
    this.flush(name);
  }

  private flush(packageName: string | null): void {
    const entries = this.pending;
    this.pending = [];
    for (const entry of entries) {
      if (entry.kind === 'test') this.explain(entry);
      // A parent test only repeats the failure of its subtests.
      const hasFailedChild = entries.some((other) =>
        other.testName?.startsWith(`${entry.testName ?? '\0'}/`),
      );
      if (entry.message === '' && hasFailedChild) continue;
      if (entry.message === '') entry.message = 'Test failed without a message';
      entry.group = packageName;
      this.report(entry);
    }
  }

  protected override complete(): void {
    this.flush(null);
    const { ok, failed, empty } = this.packages;
    const packages = ok + failed + empty;
    if (!this.sawResult && packages === 0) return;
    this.tests = emptyTests({
      // Without -v, go only names failing tests, so the number of passed tests is unknown.
      passed: this.verbose ? this.passed : null,
      skipped: this.verbose ? this.skipped : null,
      failed: this.failed,
      total: this.verbose ? this.passed + this.failed + this.skipped : null,
      suites:
        packages === 0
          ? null
          : { label: 'packages', total: packages, passed: ok, failed, skipped: empty },
      durationMs: this.packageSeconds === null ? null : Math.round(this.packageSeconds * 1000),
    });
  }
}
