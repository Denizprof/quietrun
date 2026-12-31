import { describe, expect, it } from 'vitest';
import type { Diagnostic } from '../../src/core/result.js';
import { ExcerptCollector } from '../../src/engine/excerpt.js';
import { classifyLine, looksLikeFailure } from '../../src/engine/line-classifier.js';
import { computeMetrics } from '../../src/engine/metrics.js';
import { selectDiagnostics } from '../../src/engine/selection.js';
import { buildSummary, summaryText } from '../../src/engine/summary-builder.js';
import { classifyCommand } from '../../src/parsers/detector.js';
import { getParser, listParsers } from '../../src/parsers/registry.js';
import { LineReader, MAX_LINE_LENGTH, type RawLine } from '../../src/utils/line-reader.js';
import { analyze } from '../helpers.js';

function readLines(...chunks: (string | Buffer)[]): { lines: RawLine[]; reader: LineReader } {
  const lines: RawLine[] = [];
  const reader = new LineReader((line) => lines.push(line));
  for (const chunk of chunks) reader.push(Buffer.from(chunk));
  reader.end();
  return { lines, reader };
}

describe('LineReader', () => {
  it('joins lines and multi-byte characters across chunks', () => {
    const bytes = Buffer.from('grün ✓\nzwei\n');
    const single = [...bytes].map((byte) => Buffer.from([byte]));
    const { lines, reader } = readLines(...single);
    expect(lines).toEqual([
      { number: 1, text: 'grün ✓' },
      { number: 2, text: 'zwei' },
    ]);
    expect(reader).toMatchObject({ bytes: bytes.length, lines: 2, malformedUtf8: false });
  });

  it('handles Windows line endings and a missing final line break', () => {
    expect(readLines('a\r', '\nb\r\r\nc').lines.map((l) => l.text)).toEqual(['a', 'b', 'c']);
  });

  it('keeps only the final state of rewritten lines, but never drops errors', () => {
    const { lines, reader } = readLines('10%\r50%\rError: disk\r100%\ndone\n');
    expect(lines).toEqual([
      { number: 1, text: 'Error: disk' },
      { number: 1, text: '100%' },
      { number: 2, text: 'done' },
    ]);
    expect(reader.lines).toBe(2);
  });

  it('bounds huge lines and says so', () => {
    const { lines } = readLines(`${'word '.repeat(100_000)}\nnext\n`);
    expect(lines[0]?.text.length).toBeLessThan(MAX_LINE_LENGTH + 50);
    expect(lines[0]?.text).toMatch(/\[… \d+ more characters\]$/);
    expect(lines[1]).toEqual({ number: 2, text: 'next' });
  });

  it('flags malformed and binary data', () => {
    expect(readLines(Buffer.from([0x61, 0xff, 0x0a])).reader.malformedUtf8).toBe(true);
    const { reader, lines } = readLines(Buffer.from([1, 0, 10, 2]));
    expect(reader).toMatchObject({ binary: true, lines: 2 });
    expect(lines).toEqual([]);
  });
});

describe('line classification', () => {
  it.each([
    ['  ', 'blank'],
    ['Downloading foo-1.2.tar.gz (12 MB)', 'progress'],
    ['[=====>     ] 45% 12/30', 'progress'],
    ['⠋ installing', 'progress'],
    ['   Compiling serde v1.0', 'status'],
    ['[ 45%] Building CXX object foo.o', 'status'],
    ['Downloading foo failed: timeout', 'content'],
    ['Coverage: 45%', 'content'],
    ['hello', 'content'],
  ])('%j is %s', (text, kind) => {
    expect(classifyLine(text)).toBe(kind);
  });

  it('does not take "0 errors" for a failure', () => {
    expect(looksLikeFailure('0 errors, 0 warnings')).toBe(false);
    expect(looksLikeFailure('build FAILED')).toBe(true);
  });
});

describe('ExcerptCollector', () => {
  const collect = (texts: string[], full = 5, tail = 10): ExcerptCollector => {
    const collector = new ExcerptCollector(full, tail);
    texts.forEach((text, index) => {
      collector.add({ stream: 'stdout', line: index + 1, text });
    });
    return collector;
  };

  it('keeps short output verbatim', () => {
    const excerpt = collect(['a', '', 'a']).complete();
    expect(excerpt?.mode).toBe('full');
    expect(excerpt?.lines.map((l) => l.text)).toEqual(['a', '', 'a']);
  });

  it('folds repetitions, drops noise and keeps the end', () => {
    const texts = ['Downloading a', ...Array<string>(50).fill('still waiting'), 'FINAL STATE'];
    const collector = collect(texts);
    expect(collector.complete()).toBeNull();
    expect(collector.selection(10, true).lines).toMatchObject([
      { text: 'still waiting', repeats: 50, line: 2 },
      { text: 'FINAL STATE', repeats: 1, line: 52 },
    ]);
    expect(collector.noise).toEqual({ blank: 0, progress: 1, status: 0, duplicate: 49 });
  });

  it('quotes the surroundings of a failure in the middle, in order', () => {
    const texts = Array.from({ length: 500 }, (_, i) => `step ${i}`);
    texts[200] = 'something failed here';
    const lines = collect(texts)
      .selection(20, true)
      .lines.map((l) => l.text);
    expect(lines).toContain('something failed here');
    expect(lines).toContain('step 199');
    expect(lines).toContain('step 201');
    expect(lines.at(-1)).toBe('step 499');
    expect(lines.indexOf('something failed here')).toBeLessThan(lines.indexOf('step 499'));
  });
});

describe('command classification', () => {
  it.each([
    [['npm', 'test'], 'npm'],
    [['C:\\Program Files\\nodejs\\npm.cmd', 'run', 'x'], 'npm'],
    [['npx', 'tsc', '--noEmit'], 'typescript'],
    [['npx', '--yes', '-p', 'typescript', 'tsc'], 'typescript'],
    [['npx', 'eslint@9', 'src'], 'eslint'],
    [['npm', 'exec', '--', 'eslint', '.'], 'eslint'],
    [['pnpm', 'exec', 'tsc'], 'typescript'],
    [['pnpm', '-r', 'test'], 'pnpm'],
    [['yarn', 'test'], 'yarn'],
    [['python3', '-m', 'pytest', '-q'], 'pytest'],
    [['uv', 'run', 'pytest'], 'pytest'],
    [['poetry', 'run', 'python', '-m', 'pytest'], 'pytest'],
    [['go', 'test', './...'], 'go'],
    [['go', 'env'], 'generic'],
    [['cargo', 'test'], 'cargo'],
    [['node', './node_modules/typescript/bin/tsc'], 'typescript'],
    [['node', 'tools/eslint.js'], 'generic'],
    [['./my-npm-tool'], 'generic'],
    [['python', 'pytest_runner.py'], 'generic'],
    [['cat', 'npm'], 'generic'],
  ])('%j → %s', (command, parser) => {
    expect(classifyCommand(command).parser).toBe(parser);
  });

  it('has a definition for every parser', () => {
    for (const id of listParsers()) expect(getParser(id).recognizers().length).toBeGreaterThan(0);
  });
});

describe('interpretation', () => {
  it('distinguishes zero from unknown', () => {
    const view = analyze('go', { stdout: 'ok  \texample.com/a\t0.1s\n' }, 0);
    expect(view.outcome.tests).toMatchObject({ failed: 0, passed: null });
    expect(analyze('npm', { stdout: 'hello\n' }, 0).outcome.tests).toBeNull();
  });

  it('points out contradictions between exit code and output', () => {
    const vitest = '\n RUN  v3.0.0 /x\n\n Test Files  1 failed (1)\n      Tests  2 failed (2)\n';
    expect(analyze('npm', { stdout: vitest }, 0).notes).toEqual([
      'The command exited with 0 although the output reports 2 failed tests.',
    ]);
    expect(analyze('npm', { stdout: vitest }, 1).notes).toContain(
      '2 tests failed, but details were found for 0.',
    );
  });

  it('admits when the output of a known tool is not understood', () => {
    const odd = Array.from({ length: 60 }, (_, i) => `line ${i}`).join('\n');
    const view = analyze('pytest', { stdout: odd }, 1);
    expect(view.parser).toMatchObject({ confidence: 'low', partial: true });
    expect(view.notes[0]).toContain('does not match any known pytest format');
    expect(view.excerpt?.lines.at(-1)?.text).toBe('line 59');
  });

  it('says when a failed command printed nothing', () => {
    expect(analyze('generic', {}, 1).notes).toEqual([
      'The command printed nothing, so there is no hint about the cause.',
    ]);
  });

  it('counts what the limits leave out', () => {
    const output = Array.from({ length: 300 }, (_, i) => `a${i}.ts(1,1): error TS1: bad`).join(
      '\n',
    );
    const view = analyze('typescript', { stdout: output }, 2, { verbosity: 'minimal' });
    expect(view.errors).toHaveLength(3);
    expect(view.omitted.errors).toBe(297);
    expect(view.outcome.build?.errors).toBe(300);
  });

  it('respects maxSummaryLines', () => {
    const output = Array.from(
      { length: 50 },
      (_, i) => `a${i}.ts(1,1): error TS1: bad\n${'  detail\n'.repeat(20)}`,
    ).join('');
    const view = analyze('typescript', { stdout: output }, 2, {
      verbosity: 'verbose',
      maxSummaryLines: 40,
    });
    const used = view.errors.reduce((sum, e) => sum + 3 + e.context.length, 0);
    expect(used).toBeLessThanOrEqual(42);
    expect(view.errors.length + view.omitted.errors).toBe(50);
  });

  it('survives hostile input in reasonable time', () => {
    const hostile = [
      'a-'.repeat(50_000),
      `password${' '.repeat(50_000)}`,
      `${'('.repeat(20_000)}:1:1`,
      `at ${'a.b('.repeat(10_000)}`,
      `=== ${'= '.repeat(20_000)}`,
      `FAILED ${'x '.repeat(20_000)}`,
      `error: ${'://'.repeat(20_000)}`,
      '\x1b['.repeat(20_000),
    ].join('\n');
    const start = performance.now();
    for (const parser of listParsers()) analyze(parser, { stdout: hostile, stderr: hostile });
    expect(performance.now() - start).toBeLessThan(5000);
  });
});

describe('paths', () => {
  const entry: Diagnostic = {
    severity: 'error',
    kind: 'compile',
    message: 'bad',
    code: null,
    testName: null,
    location: null,
    group: null,
    context: [],
    occurrences: 1,
    origin: { stream: 'stdout', line: 1 },
  };
  const shorten = (file: string, cwd: string): string | undefined =>
    selectDiagnostics(
      [{ ...entry, location: { file, line: 1, column: 1 } }],
      1,
      0,
      10,
      cwd,
    ).shown[0]?.location?.file.replaceAll('\\', '/');

  it.each([
    ['/home/dev/shop/src/a.ts', '/home/dev/shop', 'src/a.ts'],
    ['/home/dev/other/a.ts', '/home/dev/shop', '/home/dev/other/a.ts'],
    ['C:/work/shop/src/a.ts', 'C:\\work\\shop', 'src/a.ts'],
    ['D:/lib/a.ts', 'C:\\work\\shop', 'D:/lib/a.ts'],
  ])('shows %s from %s as %s on every host', (file, cwd, expected) => {
    expect(shorten(file, cwd)).toBe(expected);
  });
});

describe('metrics', () => {
  const stream = (bytes: number, lines: number) => ({
    bytes,
    lines,
    binary: false,
    malformedUtf8: false,
  });
  const noise = { blank: 0, progress: 0, status: 0, duplicate: 0 };

  it('follows the documented formula', () => {
    const metrics = computeMetrics(
      { stdout: stream(900, 90), stderr: stream(100, 10) },
      5,
      200,
      noise,
    );
    expect(metrics).toMatchObject({
      originalLines: 100,
      retainedLines: 5,
      omittedLines: 95,
      originalBytes: 1000,
      reduction: 0.8,
      estimatedTokens: { original: 250, summary: 50, method: 'bytes/4' },
    });
  });

  it('has no ratio without output and a negative one for longer summaries', () => {
    const empty = { stdout: stream(0, 0), stderr: stream(0, 0) };
    expect(computeMetrics(empty, 0, 50, noise).reduction).toBeNull();
    const small = { stdout: stream(10, 1), stderr: stream(0, 0) };
    expect(computeMetrics(small, 1, 20, noise).reduction).toBe(-1);
  });
});

describe('summary', () => {
  it('only contains text from the output or fixed labels', () => {
    const view = analyze('typescript', { stdout: 'a.ts(1,2): error TS7: odd message\n' }, 2);
    const text = summaryText(
      buildSummary({
        ...view.outcome,
        ...view,
        schemaVersion: 1,
        runId: 'x',
        command: { executable: 'tsc', args: ['-p', 'a b'], cwd: '/', shell: false },
        status: { kind: 'failed', exitCode: 2 },
        exitCode: 2,
        startedAt: '',
        endedAt: '',
        durationMs: 1500,
        pid: 1,
        output: view.analysis.streams,
        redaction: { enabled: true, count: 0, kinds: {}, rawLogsRedacted: false },
        capture: { complete: true, problems: [] },
        logs: { directory: '', stdout: '', stderr: '' },
      }),
    );
    expect(text).toBe(
      [
        'quietrun · FAILED (exit 2) · 1.5s',
        '$ tsc -p "a b"',
        '',
        'Reported: 1 error',
        '',
        'Errors (1)',
        '  a.ts:1:2 TS7: odd message',
      ].join('\n'),
    );
  });
});
