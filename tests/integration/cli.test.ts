import { spawn } from 'node:child_process';
import { mkdir, readdir, readFile, symlink, unlink, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { RunResult } from '../../src/core/result.js';
import { temporaryDirectory } from '../helpers.js';

/** These tests run the built program, exactly as users do. */
const CLI = path.join(import.meta.dirname, '../../dist/cli/index.js');
const isWindows = process.platform === 'win32';

let cwd = '';
let home = '';

beforeAll(async () => {
  await readFile(CLI).catch(() => {
    throw new Error('Run `npm run build` before the integration tests');
  });
});

interface Finished {
  code: number | null;
  stdout: string;
  stderr: string;
}

async function quietrun(args: string[], environment: NodeJS.ProcessEnv = {}): Promise<Finished> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd,
      env: { ...process.env, HOME: home, USERPROFILE: home, ...environment },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let [stdout, stderr] = ['', ''];
    child.stdout.setEncoding('utf8').on('data', (text: string) => (stdout += text));
    child.stderr.setEncoding('utf8').on('data', (text: string) => (stderr += text));
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ code, stdout, stderr });
    });
  });
}

const script = (source: string): string[] => ['--', process.execPath, '-e', source];
const json = async (...args: string[]): Promise<RunResult> =>
  JSON.parse((await quietrun(['--json', ...args])).stdout) as RunResult;

async function freshProject(): Promise<void> {
  cwd = await temporaryDirectory();
  home = await temporaryDirectory();
}

describe('running commands', () => {
  it('prints a summary to stdout and forwards the exit code', async () => {
    await freshProject();
    const { code, stdout, stderr } = await quietrun(
      script('console.error("Error: no luck"); process.exit(3)'),
    );
    expect(code).toBe(3);
    expect(stderr).toBe('');
    expect(stdout).toMatch(/^quietrun · FAILED \(exit 3\) · /);
    expect(stdout).toContain('no luck');
    expect(stdout).toMatch(/Parser: generic/);
    expect(stdout).toMatch(/Logs: {3}\.quietrun/);
    expect(stdout).not.toContain('\x1b');
  });

  it('runs npm scripts', async () => {
    await freshProject();
    const manifest = { name: 'demo', version: '1.0.0', scripts: { test: 'node --test' } };
    await writeFile(path.join(cwd, 'package.json'), JSON.stringify(manifest));
    await writeFile(
      path.join(cwd, 'sum.test.js'),
      `const { test } = require('node:test'); const assert = require('node:assert');\ntest('adds', () => assert.strictEqual(1 + 1, 3));\ntest('works', () => {});\n`,
    );
    const result = await json('--', 'npm', 'test');
    expect(result.exitCode).toBe(1);
    expect(result.parser).toMatchObject({ id: 'npm', recognized: ['npm', 'node-test'] });
    expect(result.tests).toMatchObject({ total: 2, passed: 1, failed: 1 });
    expect(result.errors[0]).toMatchObject({
      testName: 'adds',
      location: { file: 'sum.test.js', line: 2 },
    });
  });

  it('emits nothing but JSON with --json, also for errors', async () => {
    await freshProject();
    const run = await quietrun([
      '--json',
      ...script('console.log("\\u001b[31mhi"); process.exit(5)'),
    ]);
    expect(run.code).toBe(5);
    expect(run.stderr).toBe('');
    expect(JSON.parse(run.stdout)).toMatchObject({ schemaVersion: 1, exitCode: 5 });
    const missing = await quietrun(['--json', '--', 'quietrun-no-such-program']);
    expect(missing.code).toBe(127);
    expect(JSON.parse(missing.stdout)).toMatchObject({ status: { kind: 'not-started' } });
    const usage = await quietrun(['--json', '--nope', '--', 'x']);
    expect(usage.code).toBe(2);
    expect(JSON.parse(usage.stdout)).toMatchObject({ error: { category: 'usage' } });
  });

  it('prints output live with --no-compress and keeps the streams apart', async () => {
    await freshProject();
    const source =
      'console.log("one\\u001b[2J"); console.error("two"); console.log("API_KEY=abc123def456")';
    const { stdout, stderr } = await quietrun(['--no-compress', ...script(source)]);
    expect(stdout).toBe('one\nAPI_KEY=[redacted]\n');
    expect(stderr).toMatch(/^two\n/);
    expect(stderr).toContain('SUCCEEDED');
  });

  it('steps aside when it is nested', async () => {
    await freshProject();
    const inner = `require('child_process').execFileSync(process.execPath, [${JSON.stringify(CLI)}, '--', process.execPath, '-e', 'console.log("inner"); process.exit(0)'], { stdio: 'inherit' })`;
    const result = await json(...script(inner));
    expect(result.excerpt?.lines.map((line) => line.text)).toEqual(['inner']);
    expect(await readdir(path.join(cwd, '.quietrun', 'runs'))).toHaveLength(1);
  });

  it('keeps raw logs out of version control', async () => {
    await freshProject();
    await quietrun(script(''));
    expect(await readFile(path.join(cwd, '.quietrun', '.gitignore'), 'utf8')).toContain('runs/');
  });

  it.skipIf(isWindows).each(['SIGINT', 'SIGTERM'] as const)(
    'finishes its logs on %s',
    async (signal) => {
      await freshProject();
      const child = spawn(
        process.execPath,
        [CLI, ...script('console.log("begun"); setInterval(() => {}, 1000)')],
        { cwd, env: { ...process.env, HOME: home }, stdio: ['ignore', 'pipe', 'inherit'] },
      );
      setTimeout(() => child.kill(signal), 1500);
      let stdout = '';
      child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
      const code = await new Promise((resolve) => child.on('close', resolve));
      expect(code).toBe(signal === 'SIGINT' ? 130 : 143);
      expect(stdout).toContain(`INTERRUPTED (${signal})`);
      expect((await quietrun(['logs', '--stdout'])).stdout).toBe('begun\n');
    },
  );

  it('explains configuration errors', async () => {
    await freshProject();
    await mkdir(path.join(cwd, '.quietrun'));
    await writeFile(path.join(cwd, '.quietrun', 'config.json'), '{"colour": true}');
    const { code, stderr } = await quietrun(script(''));
    expect(code).toBe(78);
    expect(stderr).toContain('unknown setting "colour"');
  });
});

describe('stored runs', () => {
  it('lists, shows, prints and searches them', async () => {
    await freshProject();
    const numbers =
      'for (let i = 1; i <= 100; i++) console.log("row " + i); console.error("DB_PASSWORD=hunter2 \\u001b[31mfailed"); process.exit(1)';
    const failed = await json(...script(numbers));
    const passed = await json(...script('console.log("Authentication Failed softly")'));

    const list = await quietrun(['logs', '--list']);
    expect(list.stdout.split('\n')[0]).toContain(passed.runId);
    expect(list.stdout.split('\n')[1]).toMatch(new RegExp(`${failed.runId} {2}failed \\(1\\)`));
    const filtered = JSON.parse(
      (await quietrun(['logs', '--status', 'failed', '--json'])).stdout,
    ) as RunResult[];
    expect(filtered.map((run) => run.runId)).toEqual([failed.runId]);

    expect((await quietrun(['logs', '--last'])).stdout).toContain('Authentication Failed softly');
    expect((await quietrun(['logs', '--show', failed.runId])).stdout).toContain('FAILED (exit 1)');
    expect(JSON.parse((await quietrun(['logs', '--show', failed.runId, '--json'])).stdout)).toEqual(
      failed,
    );

    const range = await quietrun(['logs', '--stdout', failed.runId, '--lines', '41-43']);
    expect(range.stdout).toBe('row 41\nrow 42\nrow 43\n');
    const safe = await quietrun(['logs', '--stderr', failed.runId]);
    expect(safe.stdout).toBe('DB_PASSWORD=[redacted] failed\n');
    const raw = await quietrun(['logs', '--stderr', failed.runId, '--raw']);
    expect(raw.stdout).toBe('DB_PASSWORD=hunter2 \x1b[31mfailed\n');

    const search = await quietrun(['logs', '--search', 'authentication failed']);
    expect(search.stdout).toBe(`${passed.runId} stdout:1: Authentication Failed softly\n`);
    expect((await quietrun(['logs', '--search', 'row', '--limit', '2'])).stdout).toContain(
      'raise --limit',
    );
  });

  it('refuses paths and links that leave the vault', async () => {
    await freshProject();
    await quietrun(script(''));
    for (const id of ['../../secret', '..', 'C:\\Windows', '20250101-000000000-zzzzzzzz']) {
      const { code, stderr } = await quietrun(['logs', '--stdout', id]);
      expect(code).toBe(2);
      expect(stderr).toContain('Invalid run ID');
    }
    const outside = await temporaryDirectory();
    await writeFile(path.join(outside, 'stdout.log'), 'outside');
    const id = '20250101-000000000-0123abcd';
    await symlink(outside, path.join(cwd, '.quietrun', 'runs', id), 'junction');
    const linked = await quietrun(['logs', '--stdout', id]);
    expect(linked.code).toBe(1);
    expect(linked.stdout).toBe('');
    expect((await quietrun(['clean', '--older-than', '1d'])).stdout).toContain('No runs match');
    expect(await readFile(path.join(outside, 'stdout.log'), 'utf8')).toBe('outside');
  });

  it('copes with damaged and missing files', async () => {
    await freshProject();
    expect((await quietrun(['logs'])).stdout).toContain('No matching runs');
    expect((await quietrun(['logs', '--last'])).code).toBe(1);
    const { runId, logs } = await json(...script('console.log("still here")'));
    await writeFile(path.join(logs.directory, 'metadata.json'), '{"schemaVersion": 1, "ru');
    await unlink(path.join(logs.directory, 'summary.json'));
    expect((await quietrun(['logs'])).stdout).toContain('unreadable');
    const shown = await quietrun(['logs', '--show', runId]);
    expect(shown.code).toBe(0);
    expect(shown.stdout).toContain('No summary is available');
    expect((await quietrun(['logs', '--stdout', runId])).stdout).toBe('still here\n');
  });

  it('marks runs of a crashed QuietRun as incomplete', async () => {
    await freshProject();
    const { logs, command, runId } = await json(...script(''));
    const metadata = {
      schemaVersion: 1,
      runId,
      command,
      startedAt: '',
      state: 'running',
      quietrunPid: 4194999,
    };
    await writeFile(path.join(logs.directory, 'metadata.json'), JSON.stringify(metadata));
    expect((await quietrun(['logs'])).stdout).toContain('incomplete');
  });

  it('deletes only what was announced', async () => {
    await freshProject();
    const kept: string[] = [];
    for (let i = 0; i < 3; i += 1) kept.push((await json(...script(''))).runId);
    const runs = path.join(cwd, '.quietrun', 'runs');
    const old = '20200101-000000000-0123abcd';
    await mkdir(path.join(runs, old));
    await mkdir(path.join(runs, 'my-notes'));
    await utimes(path.join(runs, 'my-notes'), 0, 0);

    expect((await quietrun(['clean'])).stdout).toContain('no retention is configured');
    const dry = await quietrun(['clean', '--older-than', '30d', '--dry-run']);
    expect(dry.stdout).toContain(`Would delete 1 run`);
    expect(dry.stdout).toContain(old);
    expect(await readdir(runs)).toHaveLength(5);

    await quietrun(['clean', '--older-than', '30d']);
    expect((await readdir(runs)).sort()).toEqual([...kept, 'my-notes'].sort());
    await quietrun(['clean', '--keep', '1']);
    expect((await readdir(runs)).sort()).toEqual([kept[2], 'my-notes'].sort());
    expect((await quietrun(['clean', '--older-than', 'soon'])).code).toBe(2);
  });
});

describe('other commands', () => {
  it('shows version, help and configuration', async () => {
    await freshProject();
    expect((await quietrun(['--version'])).stdout).toMatch(/^\d+\.\d+\.\d+\n$/);
    expect((await quietrun(['--help'])).stdout).toContain('Usage:');
    expect((await quietrun(['config'])).stdout).toContain('"verbosity": "normal"');
    const shown = JSON.parse((await quietrun(['config', '--show', '--json'])).stdout) as object;
    expect(shown).toHaveProperty('configuration.maxSummaryLines', 120);
    expect((await quietrun([])).code).toBe(2);
  });

  it('installs and validates the skill', async () => {
    await freshProject();
    const dry = await quietrun(['skill', 'install', '--dry-run']);
    expect(dry.stdout).toContain('Would install');
    expect(await readdir(cwd)).toEqual([]);
    expect((await quietrun(['skill', 'install'])).code).toBe(0);
    expect((await quietrun(['skill', 'install', '--user'])).code).toBe(0);
    const installed = path.join('.claude', 'skills', 'quietrun', 'SKILL.md');
    const { code, stdout } = await quietrun(['skill', 'validate']);
    expect(code).toBe(0);
    expect(stdout).toContain(path.join(home, installed));
    await writeFile(path.join(cwd, installed), 'changed');
    expect((await quietrun(['skill', 'install'])).code).toBe(1);
    expect((await quietrun(['skill', 'validate'])).code).toBe(1);
  });
});
