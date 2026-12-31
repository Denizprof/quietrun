import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULTS, type Configuration } from '../../src/core/configuration.js';
import { run, type RunReport } from '../../src/core/orchestrator.js';
import * as summaryBuilder from '../../src/engine/summary-builder.js';
import { ParserSession } from '../../src/parsers/session.js';
import { temporaryDirectory } from '../helpers.js';

const isWindows = process.platform === 'win32';

afterEach(() => {
  vi.restoreAllMocks();
});

interface Settings {
  cwd?: string;
  configuration?: Partial<Configuration>;
  environment?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  shell?: boolean;
}

async function start(
  command: readonly [string, ...string[]],
  settings: Settings = {},
): Promise<RunReport & { stdout: Buffer; stderr: Buffer }> {
  const { configuration, cwd = await temporaryDirectory(), ...rest } = settings;
  const storageDir = path.join(cwd, '.quietrun');
  const report = await run({
    command,
    cwd,
    configuration: { ...structuredClone(DEFAULTS), storageDir, ...configuration },
    ...rest,
  });
  const { stdout, stderr } = report.result.logs;
  return { ...report, stdout: await readFile(stdout), stderr: await readFile(stderr) };
}

/** Runs a script with the current Node.js executable. */
const node = (script: string, args: string[] = [], settings?: Settings) =>
  start([process.execPath, '-e', script, '--', ...args], settings);

describe('execution', () => {
  it('records a successful command', async () => {
    const { result, stdout, stderr } = await node('console.log("out"); console.error("err")');
    expect(result).toMatchObject({
      status: { kind: 'succeeded', exitCode: 0 },
      exitCode: 0,
      capture: { complete: true, problems: [] },
      output: { stdout: { bytes: 4, lines: 1 }, stderr: { bytes: 4, lines: 1 } },
    });
    expect(result.pid).toBeGreaterThan(0);
    expect(stdout.toString()).toBe('out\n');
    expect(stderr.toString()).toBe('err\n');
  });

  it.each([1, 3, 101, 255])('preserves exit code %i', async (code) => {
    const { result } = await node(`process.exit(${code})`);
    expect(result.status).toEqual({ kind: 'failed', exitCode: code });
    expect(result.exitCode).toBe(code);
  });

  it('reports a missing executable and still records the run', async () => {
    const { result, stdout } = await start(['quietrun-no-such-program']);
    expect(result.status).toEqual({
      kind: 'not-started',
      reason: 'not-found',
      message: 'Command not found: quietrun-no-such-program',
    });
    expect(result.exitCode).toBe(127);
    expect(stdout.length).toBe(0);
  });

  it('reports a missing working directory', async () => {
    const storage = await temporaryDirectory();
    const { result } = await start(['node', '-v'], {
      cwd: path.join(storage, 'gone'),
      configuration: { storageDir: path.join(storage, '.quietrun') },
    });
    expect(result.status).toMatchObject({ kind: 'not-started', reason: 'cwd' });
  });

  it.skipIf(isWindows)('reports files that are not executable', async () => {
    const cwd = await temporaryDirectory();
    await writeFile(path.join(cwd, 'tool'), 'x', { mode: 0o644 });
    const { result } = await start(['./tool'], { cwd });
    expect(result.status).toMatchObject({ kind: 'not-started', reason: 'permission' });
    expect(result.exitCode).toBe(126);
  });

  const difficult = [
    'a b',
    '',
    'x"y&z|w',
    "it's",
    '%PATH%',
    '$HOME',
    '*',
    'ü✓漢',
    'c:\\d\\',
    '^!',
    '(1)',
  ];

  it('passes arguments unchanged', async () => {
    const { stdout } = await node('console.log(JSON.stringify(process.argv.slice(1)))', difficult);
    expect(JSON.parse(stdout.toString())).toEqual(difficult);
  });

  it.runIf(isWindows)('passes arguments unchanged through batch files', async () => {
    const cwd = await temporaryDirectory();
    const print = 'console.log(JSON.stringify(process.argv.slice(1)))';
    await writeFile(path.join(cwd, 'echo.cmd'), `@"${process.execPath}" -e "${print}" -- %*\r\n`);
    const nasty = [...difficult, 'a"%OS%"&echo injected', '%PATH:~0,3%', '"', 'a\\"b & c'];
    const { stdout } = await start(['./echo.cmd', ...nasty], { cwd });
    expect(JSON.parse(stdout.toString())).toEqual(nasty);
  });

  it.runIf(isWindows)('does not run programs from the current directory implicitly', async () => {
    const cwd = await temporaryDirectory();
    await writeFile(path.join(cwd, 'quietrun-shadow.cmd'), '@echo hijacked\r\n');
    const { result } = await start(['quietrun-shadow'], { cwd });
    expect(result.status.kind).toBe('not-started');
  });

  it('runs in the given directory', async () => {
    const cwd = await temporaryDirectory();
    const { stdout } = await node('console.log(process.cwd())', [], { cwd });
    expect(path.basename(stdout.toString().trim())).toBe(path.basename(cwd));
  });

  it('supports a shell command line', async () => {
    const { result, stdout } = await start(['echo one&& echo two&& exit 7'], { shell: true });
    expect(stdout.toString().split(/\s+/).filter(Boolean)).toEqual(['one', 'two']);
    expect(result.exitCode).toBe(7);
  });

  it('terminates the whole process tree on timeout', async () => {
    const cwd = await temporaryDirectory();
    const child = `setInterval(() => require('fs').appendFileSync('beat', '.'), 50)`;
    const parent = `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(child)}], { stdio: 'inherit' }); console.log('started'); setInterval(() => {}, 1000)`;
    const { result, stdout } = await node(parent, [], { cwd, configuration: { timeoutMs: 1500 } });
    expect(result.status).toEqual({ kind: 'timed-out', timeoutMs: 1500 });
    expect(result.exitCode).toBe(124);
    expect(result.notes).toContain('The command did not finish, so all results are partial.');
    expect(stdout.toString()).toBe('started\n');
    const before = (await readFile(path.join(cwd, 'beat'))).length;
    expect(before).toBeGreaterThan(0);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect((await readFile(path.join(cwd, 'beat'))).length).toBe(before);
  });

  it('keeps the logs when it is aborted', async () => {
    const controller = new AbortController();
    setTimeout(() => {
      controller.abort();
    }, 1000);
    const { result, stdout } = await node('console.log("begun"); setInterval(() => {}, 1000)', [], {
      signal: controller.signal,
    });
    expect(result.status.kind).toBe('interrupted');
    expect(result.exitCode).not.toBe(0);
    expect(result.parser.partial).toBe(true);
    expect(stdout.toString()).toBe('begun\n');
  });

  it.skipIf(isWindows)('reports commands killed by a signal', async () => {
    const { result } = await node('process.kill(process.pid, "SIGKILL")');
    expect(result.status).toEqual({ kind: 'terminated', signal: 'SIGKILL' });
    expect(result.exitCode).toBe(137);
  });

  it('does not wait forever for background processes', async () => {
    const child = 'setTimeout(() => {}, 9000)';
    const { result } = await node(
      `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(child)}], { stdio: 'inherit', detached: true, cwd: require('os').homedir() }).unref(); console.log('ready')`,
    );
    expect(result.status.kind).toBe('succeeded');
    expect(result.durationMs).toBeLessThan(8000);
    expect(result.capture.problems[0]).toContain('background process');
  });
});

describe('capture', () => {
  it('stores large, simultaneous streams completely and separately', async () => {
    const lines = 200_000;
    const script = `const w = (s, t) => { let i = 0; const go = () => { while (i < ${lines}) if (!s.write(t + ' ' + i++ + '\\n')) return s.once('drain', go); }; go(); }; w(process.stdout, 'out'); w(process.stderr, 'err');`;
    const { result, stdout, stderr } = await node(script);
    for (const [name, bytes] of Object.entries({ out: stdout, err: stderr })) {
      const text = bytes.toString().split('\n');
      expect(text).toHaveLength(lines + 1);
      expect(text[0]).toBe(`${name} 0`);
      expect(text[lines - 1]).toBe(`${name} ${lines - 1}`);
      expect(text.slice(0, -1).every((line) => line.startsWith(name))).toBe(true);
    }
    expect(result.metrics.originalLines).toBe(2 * lines);
    expect(result.metrics.originalBytes).toBe(stdout.length + stderr.length);
    expect(result.metrics.reduction).toBeGreaterThan(0.99);
  });

  it('keeps Unicode, malformed and binary bytes exactly', async () => {
    const text = await node('process.stdout.write("grün 漢字 🎉")');
    expect(text.stdout.toString()).toBe('grün 漢字 🎉');
    expect(text.result.excerpt?.lines[0]?.text).toBe('grün 漢字 🎉');
    const malformed = await node('process.stdout.write(Buffer.from([97, 255, 10]))');
    expect([...malformed.stdout]).toEqual([97, 255, 10]);
    expect(malformed.result.notes[0]).toContain('not valid UTF-8');
    const binary = await node('process.stdout.write(Buffer.from([0, 1, 2, 255]))');
    expect([...binary.stdout]).toEqual([0, 1, 2, 255]);
    expect(binary.result.output.stdout.binary).toBe(true);
    expect(binary.result.notes[0]).toContain('contains binary data');
  });

  it('survives a stream that is closed early', async () => {
    // Node.js on macOS aborts at exit if a script has closed its own stdout, so POSIX
    // systems use a shell for this.
    const script =
      'console.log("x"); require("fs").closeSync(1); setTimeout(() => { console.error("later"); process.exit(4) }, 100)';
    const { result, stderr } = isWindows
      ? await node(script)
      : await start(['sh', '-c', 'echo x; exec 1>&-; sleep 0.1; echo later >&2; exit 4']);
    expect(result.exitCode).toBe(4);
    expect(stderr.toString()).toBe('later\n');
  });
});

describe('robustness', () => {
  it('keeps exit code and logs when the summary fails', async () => {
    vi.spyOn(summaryBuilder, 'buildSummary').mockImplementation(() => {
      throw new Error('broken builder');
    });
    const { result, summary, stdout } = await node('console.log("kept"); process.exit(9)');
    expect(result.exitCode).toBe(9);
    expect(stdout.toString()).toBe('kept\n');
    expect(summary[0]?.text).toContain('broken builder');
    const metadata = JSON.parse(
      await readFile(path.join(result.logs.directory, 'metadata.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(metadata).toMatchObject({ exitCode: 9, summaryError: 'broken builder' });
  });

  it.each(['accept', 'finish'] as const)('falls back when a parser fails in %s', async (method) => {
    vi.spyOn(ParserSession.prototype, method).mockImplementation(() => {
      throw new Error('broken parser');
    });
    const { result } = await node('console.log("visible"); process.exit(2)');
    expect(result.exitCode).toBe(2);
    expect(result.parser).toMatchObject({ confidence: 'low', partial: true });
    expect(result.notes[0]).toContain('broken parser');
    expect(result.excerpt?.lines[0]?.text).toBe('visible');
  });

  it('does not start the command if the vault cannot be created', async () => {
    const cwd = await temporaryDirectory();
    await writeFile(path.join(cwd, 'file'), '');
    const attempt = node('require("fs").writeFileSync("ran", "")', [], {
      cwd,
      configuration: { storageDir: path.join(cwd, 'file', 'vault') },
    });
    await expect(attempt).rejects.toThrow('Cannot create the log vault');
    expect(await readdir(cwd)).toEqual(['file']);
  });

  it('keeps running when a log can no longer be written', async () => {
    // A disk that fills up looks like this to the capture: every append is rejected.
    const { captureStream } = await import('../../src/process/capture.js');
    const { Readable } = await import('node:stream');
    const seen: string[] = [];
    const outcome = await captureStream({
      name: 'stdout',
      source: Readable.from([Buffer.from('a'), Buffer.from('b')]),
      file: { appendFile: () => Promise.reject(new Error('ENOSPC')) } as never,
      analyze: (chunk) => {
        seen.push(chunk.toString());
        return undefined;
      },
    });
    expect(seen).toEqual(['a', 'b']);
    expect(outcome.problems).toEqual(['stdout.log is incomplete, writing failed: ENOSPC']);
  });
});

describe('secrets', () => {
  const secret = 'hunter2-hunter2';
  const everything = async (directory: string, names: string[]): Promise<string> =>
    (await Promise.all(names.map((name) => readFile(path.join(directory, name), 'utf8')))).join(
      '\n',
    );

  it('masks them everywhere except in the raw logs', async () => {
    const script = `console.log("DB_PASSWORD=${secret}"); console.error("value: " + process.env.MY_API_KEY); process.exit(1)`;
    const { result, summary, stdout } = await node(script, ['--token', secret], {
      environment: { ...process.env, MY_API_KEY: 'env-secret-123' },
    });
    const files = await everything(result.logs.directory, [
      'metadata.json',
      'summary.json',
      'summary.md',
    ]);
    const visible = files + JSON.stringify(result) + JSON.stringify(summary);
    expect(visible).not.toContain(secret);
    expect(visible).not.toContain('env-secret-123');
    expect(visible).toContain('DB_PASSWORD=[redacted]');
    expect(result.redaction.count).toBeGreaterThan(0);
    expect(result.notes.join()).toContain('raw logs are unredacted');
    expect(stdout.toString()).toBe(`DB_PASSWORD=${secret}\n`);
  });

  it('can mask raw logs, too', async () => {
    const { result, stdout } = await node(`console.log("DB_PASSWORD=${secret}")`, [], {
      configuration: { redaction: { summaries: true, rawLogs: true } },
    });
    expect(stdout.toString()).toBe('DB_PASSWORD=[redacted]\n');
    expect(result.redaction.rawLogsRedacted).toBe(true);
  });

  it('never stores the environment', async () => {
    const { result } = await node('', [], {
      environment: { ...process.env, HARMLESS_MARKER: 'marker-value' },
    });
    const files = await everything(result.logs.directory, ['metadata.json', 'summary.json']);
    expect(files).not.toContain('marker');
  });

  it.skipIf(isWindows)('restricts access to the vault', async () => {
    const { stat } = await import('node:fs/promises');
    const { result } = await node('');
    expect((await stat(result.logs.directory)).mode & 0o777).toBe(0o700);
    expect((await stat(result.logs.stdout)).mode & 0o777).toBe(0o600);
  });
});

it('creates distinct runs in parallel', async () => {
  const cwd = await temporaryDirectory();
  await mkdir(path.join(cwd, '.quietrun'));
  const reports = await Promise.all(Array.from({ length: 5 }, () => node('', [], { cwd })));
  expect(new Set(reports.map(({ result }) => result.runId)).size).toBe(5);
  expect(await readdir(path.join(cwd, '.quietrun', 'runs'))).toHaveLength(5);
});
