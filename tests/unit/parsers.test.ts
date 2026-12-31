import { describe, expect, it } from 'vitest';
import type { Diagnostic } from '../../src/core/result.js';
import { analyze, replay } from '../helpers.js';

const at = (entry: Diagnostic | undefined): string | null =>
  entry?.location
    ? [entry.location.file, entry.location.line, entry.location.column]
        .filter((part) => part !== null)
        .join(':')
        .replaceAll('\\', '/')
    : null;
const brief = (entries: Diagnostic[]) =>
  entries.map((entry) => [entry.testName ?? entry.code, at(entry), entry.message]);

const SHOP_TESTS = { total: 7, passed: 3, failed: 3, skipped: 1 };

describe('JavaScript test runners', () => {
  it('reads failing Vitest runs started by npm', async () => {
    const view = await replay('npm', 'npm/npm-test-fail');
    expect(view.parser).toEqual({
      id: 'npm',
      confidence: 'high',
      recognized: ['npm', 'vitest'],
      partial: false,
    });
    expect(view.outcome.tests).toMatchObject({
      ...SHOP_TESTS,
      suites: { label: 'files', total: 3, passed: 1, failed: 2 },
      durationMs: 494,
    });
    expect(brief(view.errors)).toEqual([
      [
        null,
        'v/broken.test.js:1:1',
        "Error: Cannot find module './nope.js' imported from C:/work/shop/v/broken.test.js",
      ],
      [
        'cart > applies discount',
        'v/cart.test.js:7:42',
        'AssertionError: expected 90 to be 100 // Object.is equality',
      ],
      [
        'cart > compares nested',
        'v/cart.test.js:9:55',
        'AssertionError: expected { a: 1, b: [ 1, 2 ] } to deeply equal { a: 1, b: [ 1, 3 ] }',
      ],
      [
        'cart > users > reads the profile',
        'src/cart.js:5:46',
        "TypeError: Cannot read properties of undefined (reading 'name')",
      ],
    ]);
  });

  it('reads passing Vitest and Jest runs', async () => {
    const vitest = await replay('generic', 'javascript/vitest-pass', 0);
    expect(vitest.parser).toMatchObject({ id: 'vitest', confidence: 'medium', partial: false });
    expect(vitest.outcome.tests).toMatchObject({ total: 2, passed: 2, failed: 0 });
    expect(vitest.errors).toEqual([]);
    expect(vitest.excerpt).toBeNull();
    const jest = await replay('generic', 'javascript/jest-pass', 0);
    expect(jest.outcome.tests).toMatchObject({ total: 2, passed: 2, failed: 0 });
  });

  it('reads Jest, without mistaking console output for failures', async () => {
    const view = await replay('generic', 'javascript/jest-fail');
    expect(view.outcome.tests).toMatchObject({
      ...SHOP_TESTS,
      suites: { label: 'suites', total: 3, passed: 1, failed: 2 },
      durationMs: 1872,
    });
    expect(brief(view.errors).map(([name, where]) => [name, where])).toEqual([
      [null, 'j/broken.test.cjs:1:1'],
      ['cart › applies discount', 'j/cart.test.cjs:6:42'],
      ['cart › compares nested', 'j/cart.test.cjs:8:55'],
      ['cart › users › reads the profile', 'j/cart.test.cjs:1:104'],
    ]);
  });

  it('counts a failure once although Jest repeats it in its recap', () => {
    const failure =
      '  ● adds\n\n    expected 1 to be 2\n\n      at Object.<anonymous> (a.test.js:3:5)\n\n';
    const view = analyze('npm', {
      stderr: `FAIL ./a.test.js\n${failure}Summary of all failing tests\nFAIL ./a.test.js\n${failure}\nTest Suites: 1 failed, 1 total\nTests:       1 failed, 1 total\n`,
    });
    expect(view.errors).toHaveLength(1);
    expect(view.errors[0]?.occurrences).toBe(1);
  });

  it('reads Mocha', async () => {
    const view = await replay('generic', 'javascript/mocha-fail');
    expect(view.parser.id).toBe('mocha');
    expect(view.outcome.tests).toMatchObject(SHOP_TESTS);
    expect(brief(view.errors).map(([name, where]) => [name, where])).toEqual([
      ['cart > applies discount', 'm/cart.test.mjs:7:12'],
      ['cart > compares nested', 'm/cart.test.mjs:9:40'],
      ['cart > users > reads the profile', 'src/cart.js:5:46'],
    ]);
  });

  it.each(['node-test-fail', 'node-test-tap'])(
    'reads the Node.js test runner: %s',
    async (name) => {
      const view = await replay('generic', `javascript/${name}`);
      expect(view.parser.id).toBe('node-test');
      expect(view.outcome.tests).toMatchObject({ ...SHOP_TESTS, todo: 0 });
      expect(view.errors.map((entry) => entry.testName)).toEqual([
        'applies discount',
        'compares nested',
        'reads the profile',
      ]);
      expect(view.errors[2]?.message).toContain(
        "Cannot read properties of undefined (reading 'name')",
      );
    },
  );
});

describe('npm', () => {
  it('does not treat builds as tests', async () => {
    const view = await replay('npm', 'npm/npm-build-fail');
    expect(view.outcome.tests).toBeNull();
    expect(view.outcome.build).toEqual({ errors: 4, warnings: null });
    expect(view.parser.recognized).toEqual(['npm', 'typescript']);
  });

  it('keeps workspace packages apart', async () => {
    const view = await replay('npm', 'npm/npm-workspaces');
    expect(view.outcome.groups).toMatchObject([
      { name: '@ws/a', tests: { failed: 3, passed: 1 } },
      { name: '@ws/b', tests: { failed: 0, passed: 2 } },
    ]);
    expect(view.errors.map((entry) => entry.group)).toEqual(['@ws/a', '@ws/a', '@ws/a', null]);
    // The consequence comes after the causes.
    expect(view.errors.at(-1)).toMatchObject({ kind: 'script', code: null });
  });

  it('reads registry errors', async () => {
    const view = await replay('npm', 'npm/npm-install-404');
    expect(view.errors).toHaveLength(1);
    expect(view.errors[0]).toMatchObject({ kind: 'package', code: 'E404' });
    expect(view.errors[0]?.message).toContain('404 Not Found - GET');
  });

  it('understands the prefix of older releases', () => {
    const view = analyze('npm', {
      stderr:
        'npm ERR! code ERESOLVE\nnpm ERR! ERESOLVE unable to resolve dependency tree\nnpm WARN old lockfile\n',
    });
    expect(view.errors[0]).toMatchObject({
      code: 'ERESOLVE',
      message: 'ERESOLVE unable to resolve dependency tree',
    });
    expect(view.warnings[0]?.message).toBe('old lockfile');
  });

  it('reports installs with facts and warnings', async () => {
    const view = await replay('npm', 'npm/npm-install-pass', 0);
    expect(view.outcome.facts).toEqual([
      'added 59 packages, and audited 60 packages in 6s',
      '5 vulnerabilities (3 moderate, 2 critical)',
    ]);
    expect(view.warnings).toHaveLength(5);
    expect(view.omitted.warnings).toBe(1);
  });
});

describe('pnpm', () => {
  it('separates interleaved packages of recursive runs', async () => {
    const view = await replay('pnpm', 'pnpm/pnpm-recursive');
    const groups = Object.fromEntries(view.outcome.groups.map((g) => [g.name, g.tests]));
    expect(groups['packages/a']).toMatchObject({ failed: 3, passed: 1, total: 5 });
    expect(groups['packages/b']).toMatchObject({ failed: 0, passed: 2, total: 2 });
    expect(view.errors.filter((e) => e.kind === 'test').map((e) => e.group)).toEqual(
      Array(3).fill('packages/a'),
    );
  });

  it('reads single packages, installs and errors', async () => {
    const test = await replay('pnpm', 'pnpm/pnpm-test-fail');
    expect(test.outcome.tests).toMatchObject({ failed: 3 });
    expect(test.outcome.groups).toEqual([]);
    const missing = await replay('pnpm', 'pnpm/pnpm-install-404');
    expect(missing.errors[0]).toMatchObject({ code: 'ERR_PNPM_FETCH_404', kind: 'package' });
    const install = await replay('pnpm', 'pnpm/pnpm-install-pass', 0);
    expect(install.outcome.facts).toEqual(['Packages: +13', 'Done in 4.1s using pnpm v10.34.11']);
    expect(install.warnings).toHaveLength(2);
  });
});

describe('Yarn', () => {
  it('reads Yarn Classic', async () => {
    const test = await replay('yarn', 'yarn/classic-test-fail');
    expect(test.outcome.tests).toMatchObject({ failed: 3, passed: 1 });
    expect(test.errors.at(-1)).toMatchObject({
      kind: 'script',
      message: 'Command failed with exit code 1.',
    });
    const missing = await replay('yarn', 'yarn/classic-install-404');
    expect(missing.errors.map((e) => e.message)).toEqual([
      'Error: https://registry.yarnpkg.com/quietrun-definitely-missing-pkg: Not found',
    ]);
  });

  it('reads modern Yarn', async () => {
    const missing = await replay('yarn', 'yarn/modern-install-404');
    expect(missing.errors).toHaveLength(1);
    expect(missing.errors[0]).toMatchObject({
      code: 'YN0035',
      message: 'quietrun-definitely-missing-pkg@npm:1.0.0: Package not found',
    });
    const workspaces = await replay('yarn', 'yarn/modern-workspaces');
    expect(workspaces.outcome.groups.map((g) => [g.name, g.tests?.failed])).toEqual([
      ['@ws/b', 0],
      ['@ws/a', 3],
    ]);
  });

  it('does not guess the severity of unlisted message codes', () => {
    const view = analyze('yarn', { stdout: '➤ YN0089: │ A tip of the day\n' }, 0);
    expect([...view.errors, ...view.warnings]).toEqual([]);
  });
});

describe('pytest', () => {
  it('reads counts, ids, locations and assertions', async () => {
    const view = await replay('pytest', 'pytest/pytest-fail');
    expect(view.outcome.tests).toMatchObject({
      total: 9,
      passed: 2,
      failed: 3,
      skipped: 1,
      errors: 1,
      xfailed: 1,
      xpassed: 1,
      durationMs: 280,
    });
    expect(brief(view.errors)).toEqual([
      ['p/test_math.py::test_setup', 'p/test_math.py:12', 'RuntimeError: no database'],
      ['p/test_math.py::test_divide', 'p/test_math.py:7', 'assert 2.0 == 3'],
      ['p/test_math.py::TestUsers::test_lookup[ada]', 'p/test_math.py:3', "KeyError: 'missing'"],
      [
        'p/test_math.py::TestUsers::test_lookup[bob smith]',
        'p/test_math.py:3',
        "KeyError: 'missing'",
      ],
    ]);
    expect(view.warnings[0]).toMatchObject({ code: 'DeprecationWarning', message: 'old api' });
  });

  it('does not invent a total in quiet mode', async () => {
    const view = await replay('pytest', 'pytest/pytest-quiet');
    expect(view.outcome.tests).toMatchObject({ failed: 3, total: null });
    const passed = await replay('pytest', 'pytest/pytest-pass', 0);
    expect(passed.outcome.tests).toMatchObject({ passed: 1, failed: 0, filtered: 8, total: null });
  });

  it('reads collection errors', async () => {
    const view = await replay('pytest', 'pytest/pytest-collection-error', 2);
    expect(brief(view.errors)).toEqual([
      [
        'p2/test_broken.py',
        'p2/test_broken.py:1',
        "ModuleNotFoundError: No module named 'nope_module'",
      ],
    ]);
  });
});

describe('go', () => {
  it('reads packages, subtests and build errors', async () => {
    const view = await replay('go', 'go/go-test-fail');
    expect(view.outcome.tests).toMatchObject({
      failed: 3,
      passed: null,
      total: null,
      suites: { label: 'packages', total: 5, passed: 2, failed: 2, skipped: 1 },
    });
    expect(view.outcome.build).toEqual({ errors: 2, warnings: null });
    expect(view.errors.map((e) => [e.group, e.testName, at(e), e.message])).toEqual([
      ['example.com/shop/calc', 'TestDivide', 'math_test.go:14', 'Divide(4, 2) = 3; want 2'],
      ['example.com/shop/calc', 'TestParse/empty_input', null, 'Test failed; output of the test:'],
      ['example.com/shop/tax', null, null, 'Package failed: build failed'],
      ['example.com/shop/tax', null, 'tax/rate.go:12:9', 'undefined: Rate'],
      [
        'example.com/shop/tax',
        null,
        'tax/rate.go:18:15',
        'cannot use "7" (untyped string constant) as float64 value in assignment',
      ],
    ]);
  });

  it('counts passed tests only when -v lists them', async () => {
    const view = await replay('go', 'go/go-test-verbose');
    expect(view.outcome.tests).toMatchObject({ passed: 1, failed: 1, skipped: 1, total: 3 });
    expect(view.errors[0]?.context.map((line) => line.text.trim())).toEqual([
      'math_test.go:12: dividing 4 by 2',
      'math_test.go:14: Divide(4, 2) = 3; want 2',
    ]);
  });

  it('explains a failed test with its panic', async () => {
    const view = await replay('go', 'go/go-test-panic', 2);
    expect(brief(view.errors)).toEqual([
      [
        'TestIndex',
        '/home/dev/shop/cart/cart.go:22',
        'panic: runtime error: index out of range [5] with length 3 [recovered]',
      ],
    ]);
  });
});

describe('cargo', () => {
  it('reads failed tests, panics and returned errors', async () => {
    const view = await replay('cargo', 'cargo/cargo-test-fail', 101);
    expect(view.outcome.tests).toMatchObject({
      passed: 1,
      failed: 2,
      skipped: 1,
      measured: 0,
      filtered: 0,
    });
    expect(brief(view.errors)).toEqual([
      ['cart::tests::applies_discount', 'src/cart.rs:42:9', 'assertion `left == right` failed'],
      ['cart::tests::parses', null, 'Error: ParseIntError { kind: InvalidDigit }'],
    ]);
    expect(brief(view.warnings)).toEqual([[null, 'src/tax.rs:7:9', 'unused variable: `rate`']]);
  });

  it('reads compiler errors', async () => {
    const view = await replay('cargo', 'cargo/cargo-build-fail', 101);
    expect(brief(view.errors)).toEqual([
      ['E0308', 'src/cart.rs:18:5', 'mismatched types'],
      ['E0425', 'src/tax.rs:9:13', 'cannot find value `rate` in this scope'],
    ]);
    expect(view.outcome.build).toEqual({ errors: 2, warnings: null });
  });

  it('adds up several test binaries', async () => {
    const view = await replay('cargo', 'cargo/cargo-test-pass', 0);
    expect(view.outcome.tests).toMatchObject({ passed: 3, failed: 0, total: 3 });
  });

  it('reports failed tests that printed nothing, and the older panic format', () => {
    const view = analyze('cargo', {
      stdout: `running 2 tests\ntest a ... FAILED\ntest b ... FAILED\n\nfailures:\n\n---- a stdout ----\nthread 'a' panicked at 'boom', src/lib.rs:3:5\n\nfailures:\n    a\n    b\n\ntest result: FAILED. 0 passed; 2 failed; 0 ignored; 0 measured; 0 filtered out\n`,
    });
    expect(brief(view.errors)).toEqual([
      ['b', null, 'Test failed without a recognized message'],
      ['a', 'src/lib.rs:3:5', 'boom'],
    ]);
  });
});

describe('TypeScript and ESLint', () => {
  it.each(['tsc-plain', 'tsc-pretty'])('reads compiler diagnostics: %s', async (name) => {
    const view = await replay('typescript', `typescript/${name}`, 2);
    expect(brief(view.errors).map(([code, where]) => [code, where])).toEqual([
      ['TS2322', 'src/bad.ts:2:29'],
      ['TS2339', 'src/bad.ts:3:42'],
      ['TS2322', 'src/bad.ts:4:7'],
      ['TS2304', 'src/bad.ts:5:19'],
    ]);
    expect(view.outcome.build?.errors).toBe(4);
    expect(view.errors[2]?.context.map(({ text }) => text.trim())).toContain(
      "Type 'number' is not assignable to type 'string'.",
    );
  });

  it('reads ESLint problems with their rules', async () => {
    const view = await replay('eslint', 'eslint/eslint-fail');
    expect(view.outcome.build).toEqual({ errors: 4, warnings: 2 });
    expect(brief(view.errors)).toEqual([
      ['eqeqeq', 'src/lint.js:3:9', "Expected '===' and instead saw '=='"],
      ['no-undef', 'src/lint.js:3:17', "'console' is not defined"],
      ['no-undef', 'src/lint.js:4:3', "'undefinedCall' is not defined"],
      [null, 'src/parse.js:1:14', 'Parsing error: Unexpected token ='],
    ]);
    expect(view.warnings).toHaveLength(2);
  });
});

describe('generic', () => {
  it('finds the origin of uncaught errors', async () => {
    const node = await replay('generic', 'generic/node-uncaught');
    expect(node.errors).toHaveLength(1);
    expect(at(node.errors[0])).toBe('src/cart.js:5');
    const python = await replay('generic', 'generic/python-traceback');
    expect(brief(python.errors)).toEqual([[null, 'boom.py:3', "KeyError: 'users'"]]);
    expect(python.parser).toMatchObject({ id: 'generic', confidence: 'low', recognized: [] });
  });

  it('recognizes compiler, make and shell errors', () => {
    const view = analyze('generic', {
      stderr:
        "main.c:4:12: error: expected ';' before 'return'\nProgram.cs(7,9): error CS1002: ; expected\nmake: *** [Makefile:3: all] Error 1\nsh: 1: foo: not found\n[ERROR] build failed badly\n2025-01-01T10:00:00Z ERROR db down\n",
    });
    expect(brief(view.errors)).toEqual([
      [null, 'main.c:4:12', "expected ';' before 'return'"],
      ['CS1002', 'Program.cs:7:9', '; expected'],
      [null, null, 'make: [Makefile:3: all] Error 1'],
      [null, null, 'sh: 1: foo: not found'],
      [null, null, 'build failed badly'],
      [null, null, 'db down'],
    ]);
  });

  it('does not attribute messages of other programs to cargo', () => {
    const view = analyze('generic', {
      stderr: 'error: remote hung up\nRunning 5 checks\nerror[E0308]: mismatched types\n',
    });
    expect(view.errors.map((e) => [e.kind, e.code])).toEqual([
      ['generic', null],
      ['compile', 'E0308'],
    ]);
  });

  it('does not read reports of zero errors as errors', () => {
    const view = analyze('generic', { stdout: 'error: 0 errors found\n' }, 0);
    expect(view.errors).toEqual([]);
  });

  it('folds exact repetitions but keeps different files apart', () => {
    const warning = (file: string) => `${file}:1:1: warning: unused variable 'x'\n`;
    const view = analyze('generic', { stderr: warning('a.c').repeat(3) + warning('b.c') });
    expect(view.outcome.diagnostics.map((e) => [e.location?.file, e.occurrences])).toEqual([
      ['a.c', 3],
      ['b.c', 1],
    ]);
  });
});
