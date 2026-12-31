import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { errorCode, errorMessage, QuietRunError } from './errors.js';
import type { ToolId } from './result.js';

export const VAULT_DIRECTORY = '.quietrun';

export type Verbosity = 'minimal' | 'normal' | 'verbose';
export type ColorMode = 'auto' | 'always' | 'never';

export const PARSER_CHOICES = [
  'npm',
  'pnpm',
  'yarn',
  'pytest',
  'go',
  'cargo',
  'typescript',
  'eslint',
  'generic',
] as const satisfies readonly ToolId[];
export type ParserChoice = (typeof PARSER_CHOICES)[number];

export interface Configuration {
  storageDir: string;
  verbosity: Verbosity;
  compress: boolean;
  maxSummaryLines: number;
  color: ColorMode;
  parser: ParserChoice | 'auto';
  timeoutMs: number | null;
  redaction: { summaries: boolean; rawLogs: boolean };
  retention: { maxAgeDays: number | null; maxRuns: number | null };
}

export interface LoadedConfiguration {
  values: Configuration;
  sources: { user: string | null; project: string | null };
}

export const DEFAULTS: Configuration = {
  storageDir: VAULT_DIRECTORY,
  verbosity: 'normal',
  compress: true,
  maxSummaryLines: 120,
  color: 'auto',
  parser: 'auto',
  timeoutMs: null,
  redaction: { summaries: true, rawLogs: false },
  retention: { maxAgeDays: null, maxRuns: null },
};

type Partialized = Partial<Omit<Configuration, 'redaction' | 'retention'>> & {
  redaction?: Partial<Configuration['redaction']>;
  retention?: Partial<Configuration['retention']>;
};

type Check = (value: unknown) => string | null;

const oneOf =
  (...choices: string[]): Check =>
  (value) =>
    typeof value === 'string' && choices.includes(value)
      ? null
      : `must be one of ${choices.map((c) => `"${c}"`).join(', ')}`;
const bool: Check = (value) => (typeof value === 'boolean' ? null : 'must be true or false');
const integer =
  (min: number, max: number): Check =>
  (value) =>
    typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
      ? null
      : `must be a whole number from ${min} to ${max}`;
const nullable =
  (check: Check): Check =>
  (value) => {
    if (value === null) return null;
    const problem = check(value);
    return problem === null ? null : `${problem}, or null`;
  };
const directory: Check = (value) =>
  typeof value === 'string' && value.trim() !== '' && !value.includes('\0')
    ? null
    : 'must be a non-empty path';

/** setTimeout overflows above this value and would fire immediately. */
export const MAX_TIMEOUT_MS = 2_147_483_647;

const SCHEMA: Record<string, Check | Record<string, Check>> = {
  storageDir: directory,
  verbosity: oneOf('minimal', 'normal', 'verbose'),
  compress: bool,
  maxSummaryLines: integer(10, 5000),
  color: oneOf('auto', 'always', 'never'),
  parser: oneOf('auto', ...PARSER_CHOICES),
  timeoutMs: nullable(integer(1, MAX_TIMEOUT_MS)),
  redaction: { summaries: bool, rawLogs: bool },
  retention: {
    maxAgeDays: nullable(integer(1, 36500)),
    maxRuns: nullable(integer(1, 1_000_000)),
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function collectProblems(
  value: unknown,
  schema: Record<string, Check | Record<string, Check>>,
  prefix: string,
): string[] {
  if (!isRecord(value)) return [`${prefix || 'the file'} must contain a JSON object`];
  const problems: string[] = [];
  for (const [key, entry] of Object.entries(value)) {
    const name = prefix ? `${prefix}.${key}` : key;
    const rule = Object.hasOwn(schema, key) ? schema[key] : undefined;
    if (rule === undefined) {
      problems.push(`unknown setting "${name}" (known: ${Object.keys(schema).join(', ')})`);
    } else if (typeof rule === 'function') {
      const problem = rule(entry);
      if (problem !== null) problems.push(`"${name}" ${problem}`);
    } else {
      problems.push(...collectProblems(entry, rule, name));
    }
  }
  return problems;
}

async function readLayer(file: string): Promise<Partialized | null> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR') return null;
    throw new QuietRunError('config', `Cannot read ${file}: ${errorMessage(error)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new QuietRunError('config', `Invalid JSON in ${file}: ${errorMessage(error)}`);
  }
  const problems = collectProblems(parsed, SCHEMA, '');
  if (problems.length > 0) {
    throw new QuietRunError(
      'config',
      `Invalid configuration in ${file}:\n${problems.map((p) => `  - ${p}`).join('\n')}`,
      'Fix or remove the settings above. See docs/CONFIGURATION.md.',
    );
  }
  return parsed as Partialized;
}

function merge(base: Configuration, layer: Partialized): Configuration {
  return {
    ...base,
    ...layer,
    redaction: { ...base.redaction, ...layer.redaction },
    retention: { ...base.retention, ...layer.retention },
  };
}

export function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/**
 * Precedence, lowest to highest: defaults, user file, project file, CLI overrides.
 * The returned `storageDir` is always absolute.
 */
export async function loadConfiguration(
  cwd: string,
  overrides: Partial<Configuration> = {},
  home: string = homedir(),
): Promise<LoadedConfiguration> {
  const userFile = path.join(home, VAULT_DIRECTORY, 'config.json');
  const projectFile = path.join(cwd, VAULT_DIRECTORY, 'config.json');
  const user = await readLayer(userFile);
  const project = projectFile === userFile ? null : await readLayer(projectFile);

  // A cloned repository must not be able to redirect logs elsewhere on the machine.
  if (project?.storageDir !== undefined && !isInside(cwd, path.resolve(cwd, project.storageDir))) {
    throw new QuietRunError(
      'config',
      `Invalid configuration in ${projectFile}:\n  - "storageDir" must stay inside the project directory`,
      `Set an external location in ${userFile} instead.`,
    );
  }

  let values = merge(structuredClone(DEFAULTS), user ?? {});
  values = merge(values, project ?? {});
  values = merge(values, overrides);
  values.storageDir = path.resolve(cwd, values.storageDir);
  return {
    values,
    sources: { user: user ? userFile : null, project: project ? projectFile : null },
  };
}
