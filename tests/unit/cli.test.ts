import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseArguments } from '../../src/cli/arguments.js';
import { helpText } from '../../src/cli/help.js';
import { DEFAULTS, loadConfiguration } from '../../src/core/configuration.js';
import { installSkill } from '../../src/integrations/skill-installer.js';
import { bundledSkill } from '../../src/integrations/skill-locations.js';
import { checkSkill, validateSkill } from '../../src/integrations/skill-validator.js';
import { findDescendants } from '../../src/process/process-tree.js';
import { escapeForBatch, quoteForRuntime } from '../../src/process/windows-command.js';
import { describeReduction, wrap } from '../../src/terminal/renderer.js';
import { useColor } from '../../src/terminal/style.js';
import { displayCommand, formatBytes, formatDuration } from '../../src/utils/format.js';
import { temporaryDirectory } from '../helpers.js';

describe('parseArguments', () => {
  it('never touches the arguments of the command', () => {
    const command = ['npm', 'test', '--', '--json', '--verbose', '-h', '--timeout=1'];
    expect(parseArguments(['--minimal', '--', ...command])).toEqual({
      kind: 'run',
      json: false,
      color: null,
      shell: false,
      command,
      overrides: { verbosity: 'minimal' },
    });
  });

  it('accepts a command without the delimiter, which PowerShell may swallow', () => {
    expect(parseArguments(['--json', 'npm', 'test', '--json'])).toMatchObject({
      kind: 'run',
      json: true,
      command: ['npm', 'test', '--json'],
    });
  });

  it('runs programs named like a subcommand after the delimiter', () => {
    expect(parseArguments(['--', 'logs', '--last'])).toMatchObject({
      kind: 'run',
      command: ['logs', '--last'],
    });
    expect(parseArguments(['logs', '--last'])).toMatchObject({
      kind: 'logs',
      action: { kind: 'show', run: 'last' },
    });
  });

  it('reads options with separate and inline values', () => {
    expect(parseArguments(['--timeout', '5', '--parser=go', '--', 'x'])).toMatchObject({
      overrides: { timeoutMs: 5, parser: 'go' },
    });
    expect(parseArguments(['logs', '--stderr', '--lines', '5-9'])).toMatchObject({
      action: { kind: 'stream', stream: 'stderr', run: 'last', raw: false, range: [5, 9] },
    });
    expect(parseArguments(['logs', '--search=a=b', '--limit', '3'])).toMatchObject({
      action: { kind: 'search', query: 'a=b' },
      limit: 3,
    });
    expect(parseArguments(['clean', '--older-than', '30d', '--dry-run'])).toMatchObject({
      kind: 'clean',
      dryRun: true,
      olderThan: '30d',
    });
  });

  it.each([
    [[], 'No command given'],
    [['--'], 'No command given'],
    [['--nope', '--', 'x'], 'Unknown option --nope'],
    [['--timeout', 'soon', '--', 'x'], 'whole number'],
    [['--timeout', '0', '--', 'x'], 'whole number'],
    [['--timeout'], 'needs a value'],
    [['--json=1', '--', 'x'], 'does not take a value'],
    [['--shell', '--', 'a', 'b'], 'single argument'],
    [['--json', '--no-compress', '--', 'x'], 'cannot be combined'],
    [['--minimal', 'logs'], 'cannot be used with'],
    [['logs', '--last', '--list'], 'cannot be combined'],
    [['logs', '--raw'], 'needs --stdout or --stderr'],
    [['logs', '--status', 'odd'], 'Unknown status'],
    [['logs', '--stdout', '--lines', '9-5'], 'Invalid line range'],
    [['skill', 'remove'], 'Unknown skill command'],
    [['clean', '--all'], 'Unknown argument'],
  ])('rejects %j', (argv, message) => {
    expect(() => parseArguments(argv)).toThrow(message);
  });

  it('offers help everywhere, and every documented run option exists', () => {
    expect(parseArguments(['logs', '--help'])).toMatchObject({ kind: 'help', topic: 'logs' });
    expect(parseArguments(['help', 'clean'])).toMatchObject({ kind: 'help', topic: 'clean' });
    const values: Record<string, string> = { '--timeout': '1', '--parser': 'npm' };
    const options = [...helpText(null).matchAll(/^ {2}(--[a-z-]+)/gm)].map(([, o = '']) => o);
    expect(options).toContain('--shell');
    for (const option of options) {
      const value = values[option];
      expect(() => parseArguments([option, ...(value ? [value] : []), '--', 'x'])).not.toThrow();
    }
  });
});

describe('configuration', () => {
  const write = async (directory: string, value: unknown): Promise<void> => {
    await mkdir(path.join(directory, '.quietrun'), { recursive: true });
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    await writeFile(path.join(directory, '.quietrun', 'config.json'), text);
  };

  it('uses defaults, then user, project and command line', async () => {
    const [home, project] = [await temporaryDirectory(), await temporaryDirectory()];
    expect((await loadConfiguration(project, {}, home)).values).toEqual({
      ...DEFAULTS,
      storageDir: path.join(project, '.quietrun'),
    });
    await write(home, { verbosity: 'minimal', color: 'never', retention: { maxRuns: 5 } });
    await write(project, { verbosity: 'verbose', retention: { maxAgeDays: 3 } });
    const { values, sources } = await loadConfiguration(project, { color: 'always' }, home);
    expect(values).toMatchObject({
      verbosity: 'verbose',
      color: 'always',
      retention: { maxAgeDays: 3, maxRuns: 5 },
    });
    expect(sources.user).toContain(home);
    expect(sources.project).toContain(project);
  });

  it.each([
    ['{', 'Invalid JSON'],
    ['[]', 'must contain a JSON object'],
    [{ verbosty: 'minimal' }, 'unknown setting "verbosty"'],
    [{ __proto__: null, constructor: 1 }, 'unknown setting "constructor"'],
    [{ timeoutMs: '5' }, '"timeoutMs" must be a whole number'],
    [{ redaction: { summaries: 'no' } }, '"redaction.summaries" must be true or false'],
    [{ storageDir: '../elsewhere' }, 'must stay inside the project'],
  ])('rejects %j', async (value, message) => {
    const [home, project] = [await temporaryDirectory(), await temporaryDirectory()];
    await write(project, value);
    await expect(loadConfiguration(project, {}, home)).rejects.toThrow(message);
  });
});

describe('skill', () => {
  it('ships a valid skill', async () => {
    expect((await validateSkill(bundledSkill())).problems).toEqual([]);
  });

  it.each([
    ['no front matter', 'must start with YAML front matter'],
    ['---\nname: other\ndescription: d\n---\nx', 'the directory is called "quietrun"'],
    ['---\nname: Quiet_Run\ndescription: d\n---\nx', 'may only contain a-z'],
    ['---\nname: quietrun\n---\nx', '"description" is required'],
    [`---\nname: quietrun\ndescription: ${'d'.repeat(1025)}\n---\nx`, 'the limit is 1024'],
    ['---\nname: quietrun\ndescription: d\nmagic: 1\n---\nx', '"magic" is not a field'],
    ['---\nname: quietrun\ndescription: a: b\n---\nx', 'must be quoted'],
    ['---\nname: quietrun\ndescription: d\n---\n', 'the instructions are empty'],
  ])('rejects %j', (text, problem) => {
    expect(checkSkill(text, 'quietrun').join()).toContain(problem);
  });

  it('installs, repeats safely, never overwrites silently, and keeps backups', async () => {
    const directory = path.join(await temporaryDirectory(), '.claude', 'skills', 'quietrun');
    const options = { dryRun: false, force: false };
    expect(await installSkill(directory, { ...options, dryRun: true })).toMatchObject({
      action: 'created',
    });
    await expect(readdir(directory)).rejects.toThrow('ENOENT');

    expect(await installSkill(directory, options)).toMatchObject({ action: 'created' });
    expect(await installSkill(directory, options)).toMatchObject({ action: 'unchanged' });

    const file = path.join(directory, 'SKILL.md');
    await writeFile(file, 'my own version');
    await expect(installSkill(directory, options)).rejects.toThrow('already exists and differs');
    expect(await readFile(file, 'utf8')).toBe('my own version');

    const forced = await installSkill(directory, { dryRun: false, force: true });
    expect(forced.action).toBe('replaced');
    expect(await readFile(forced.backup ?? '', 'utf8')).toBe('my own version');
    expect((await validateSkill(directory)).problems).toEqual([]);
  });
});

describe('Windows quoting', () => {
  it('follows the runtime rules for quotes and backslashes', () => {
    expect(quoteForRuntime('a b')).toBe('"a b"');
    expect(quoteForRuntime('a"b')).toBe('"a\\"b"');
    expect(quoteForRuntime('c:\\d\\')).toBe('"c:\\d\\\\"');
  });

  it('rejects what cmd.exe cannot represent', () => {
    expect(() => escapeForBatch('a\nb')).toThrow('line breaks');
  });
});

describe('small helpers', () => {
  it('finds descendants deepest first and survives cycles', () => {
    expect(findDescendants(1, '1 0\n2 1\n3 2\n4 1\n9 8\n1 3\n')).toEqual([3, 2, 4]);
  });

  it('decides about color', () => {
    expect(useColor('auto', true, {})).toBe(true);
    expect(useColor('auto', true, { NO_COLOR: '1' })).toBe(false);
    expect(useColor('auto', false, {})).toBe(false);
    expect(useColor('auto', true, { TERM: 'dumb' })).toBe(false);
    expect(useColor('always', false, { NO_COLOR: '1' })).toBe(true);
  });

  it('formats values', () => {
    expect([formatDuration(59_990), formatDuration(3_720_000)]).toEqual(['1m 0s', '1h 2m']);
    expect([formatBytes(1023), formatBytes(1536), formatBytes(1024 ** 2)]).toEqual([
      '1023 B',
      '1.5 KB',
      '1.0 MB',
    ]);
    expect(displayCommand('a', ['b c', '', 'd'])).toBe('a "b c" "" d');
  });

  it('wraps without losing text', () => {
    const text = `${'word '.repeat(30)}${'x'.repeat(100)}`;
    const lines = wrap(text, 4, 40);
    expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(36);
    expect(lines.join('').replaceAll(' ', '')).toBe(text.replaceAll(' ', ''));
  });

  it('never rounds a reduction up to 100%', () => {
    const metrics = {
      originalLines: 1e6,
      retainedLines: 1,
      omittedLines: 1,
      originalBytes: 1e9,
      summaryBytes: 100,
      reduction: 1 - 1e-7,
      estimatedTokens: { original: 25e7, summary: 25, method: 'bytes/4' as const },
      noise: { blank: 0, progress: 0, status: 0, duplicate: 0 },
    };
    expect(describeReduction({ metrics } as Parameters<typeof describeReduction>[0])).toContain(
      '99.9%',
    );
  });
});
