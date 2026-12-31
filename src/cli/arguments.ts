import {
  MAX_TIMEOUT_MS,
  PARSER_CHOICES,
  type ColorMode,
  type Configuration,
  type ParserChoice,
} from '../core/configuration.js';
import { QuietRunError } from '../core/errors.js';
import type { ListedStatus } from '../vault/retrieval.js';

export const SUBCOMMANDS = ['logs', 'config', 'skill', 'clean', 'help'] as const;
export type Subcommand = (typeof SUBCOMMANDS)[number];

export interface Common {
  json: boolean;
  color: ColorMode | null;
}

export type LogsAction =
  | { kind: 'list' }
  | { kind: 'show'; run: string }
  | { kind: 'search'; query: string }
  | {
      kind: 'stream';
      stream: 'stdout' | 'stderr';
      run: string;
      raw: boolean;
      range: [number, number] | null;
    };

export type Invocation = Common &
  (
    | { kind: 'help'; topic: Subcommand | null }
    | { kind: 'version' }
    | {
        kind: 'run';
        command: [string, ...string[]];
        shell: boolean;
        overrides: Partial<Configuration>;
      }
    | { kind: 'logs'; action: LogsAction; limit: number; status: ListedStatus | null }
    | { kind: 'config' }
    | { kind: 'skill-install'; scope: 'project' | 'user'; dryRun: boolean; force: boolean }
    | { kind: 'skill-validate'; path: string | null }
    | { kind: 'clean'; dryRun: boolean; olderThan: string | null; keep: number | null }
  );

const usage = (message: string, hint: string | null = null): QuietRunError =>
  new QuietRunError('usage', message, hint);

/** Walks over arguments, supporting both `--name value` and `--name=value`. */
class Cursor {
  private readonly args: readonly string[];
  private index = 0;
  private inline: string | null = null;

  constructor(args: readonly string[]) {
    this.args = args;
  }

  next(): string | null {
    const argument = this.args[this.index];
    if (argument === undefined) return null;
    this.index += 1;
    const equals = argument.indexOf('=');
    if (argument.startsWith('--') && equals !== -1) {
      this.inline = argument.slice(equals + 1);
      return argument.slice(0, equals);
    }
    return argument;
  }

  value(option: string): string {
    if (this.inline !== null) {
      const value = this.inline;
      this.inline = null;
      return value;
    }
    const value = this.args[this.index];
    if (value === undefined) throw usage(`${option} needs a value`);
    this.index += 1;
    return value;
  }

  /** An optional value: the next argument unless it is another option. */
  optional(): string | null {
    if (this.inline !== null) return this.value('');
    const value = this.args[this.index];
    if (value === undefined || value.startsWith('-')) return null;
    this.index += 1;
    return value;
  }

  rest(): string[] {
    return this.args.slice(this.index);
  }

  end(option: string): void {
    if (this.inline !== null) throw usage(`${option} does not take a value`);
  }
}

function wholeNumber(text: string, option: string, max = Number.MAX_SAFE_INTEGER): number {
  const value = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  if (!(value >= 1 && value <= max)) {
    throw usage(`${option} must be a whole number from 1 to ${max}, not ${JSON.stringify(text)}`);
  }
  return value;
}

function parserChoice(text: string): ParserChoice | 'auto' {
  const choice = (['auto', ...PARSER_CHOICES] as const).find((entry) => entry === text);
  if (!choice) {
    throw usage(
      `Unknown parser ${JSON.stringify(text)}`,
      `Choose auto, ${PARSER_CHOICES.join(', ')}.`,
    );
  }
  return choice;
}

function readCommon(option: string, common: Common): boolean {
  if (option === '--json') common.json = true;
  else if (option === '--color') common.color = 'always';
  else if (option === '--no-color') common.color = 'never';
  else return false;
  return true;
}

/** `argv` excludes the Node executable and the script. */
export function parseArguments(argv: readonly string[]): Invocation {
  const common: Common = { json: false, color: null };
  const overrides: Partial<Configuration> = {};
  const cursor = new Cursor(argv);
  let runOption: string | null = null;
  let shell = false;

  for (let argument = cursor.next(); argument !== null; argument = cursor.next()) {
    if (argument === '--') return toRun(cursor.rest(), common, shell, overrides);
    if (!argument.startsWith('-') || argument === '-') {
      const subcommand = SUBCOMMANDS.find((name) => name === argument);
      if (subcommand) {
        if (runOption !== null) throw usage(`${runOption} cannot be used with "${subcommand}"`);
        return parseSubcommand(subcommand, cursor, common);
      }
      // PowerShell removes the first `--` when it calls npm's .ps1 launchers, so a
      // command must be accepted without the delimiter as well.
      return toRun([argument, ...cursor.rest()], common, shell, overrides);
    }
    if (!readCommon(argument, common)) {
      switch (argument) {
        case '-h':
        case '--help':
          return { ...common, kind: 'help', topic: null };
        case '-V':
        case '--version':
          return { ...common, kind: 'version' };
        case '--minimal':
          overrides.verbosity = 'minimal';
          break;
        case '--verbose':
          overrides.verbosity = 'verbose';
          break;
        case '--no-compress':
          overrides.compress = false;
          break;
        case '--shell':
          shell = true;
          break;
        case '--timeout':
          overrides.timeoutMs = wholeNumber(cursor.value(argument), argument, MAX_TIMEOUT_MS);
          break;
        case '--parser':
          overrides.parser = parserChoice(cursor.value(argument));
          break;
        default:
          throw usage(
            `Unknown option ${argument}`,
            'Options of the command itself go after `--`, e.g. quietrun -- npm test --silent',
          );
      }
      runOption = argument;
    }
    cursor.end(argument);
  }
  throw usage('No command given', 'Usage: quietrun [options] -- <command> [args...]');
}

function toRun(
  command: string[],
  common: Common,
  shell: boolean,
  overrides: Partial<Configuration>,
): Invocation {
  const [executable, ...args] = command;
  if (executable === undefined || executable === '') {
    throw usage('No command given after `--`', 'Example: quietrun -- npm test');
  }
  if (shell && args.length > 0) {
    throw usage(
      '--shell takes the whole command line as a single argument',
      'Example: quietrun --shell -- "npm run build && npm test"',
    );
  }
  if (common.json && overrides.compress === false) {
    throw usage('--json and --no-compress cannot be combined');
  }
  if (common.color !== null) overrides.color = common.color;
  return { ...common, kind: 'run', command: [executable, ...args], shell, overrides };
}

type Handler = (option: string) => void;

function readOptions(
  cursor: Cursor,
  common: Common,
  subcommand: Subcommand,
  handlers: Record<string, Handler>,
  positional?: (value: string) => void,
): 'help' | 'done' {
  for (let argument = cursor.next(); argument !== null; argument = cursor.next()) {
    if (argument === '-h' || argument === '--help') return 'help';
    const handler = Object.hasOwn(handlers, argument) ? handlers[argument] : undefined;
    if (handler) handler(argument);
    else if (!argument.startsWith('-') && positional) positional(argument);
    else if (!readCommon(argument, common)) {
      throw usage(
        `Unknown argument ${JSON.stringify(argument)} for "quietrun ${subcommand}"`,
        `See quietrun ${subcommand} --help. To run a program named "${subcommand}", use quietrun -- ${subcommand}`,
      );
    }
    cursor.end(argument);
  }
  return 'done';
}

function parseSubcommand(name: Subcommand, cursor: Cursor, common: Common): Invocation {
  const help: Invocation = { ...common, kind: 'help', topic: name };
  switch (name) {
    case 'help': {
      const word = cursor.next();
      const topic = SUBCOMMANDS.find((entry) => entry === word) ?? null;
      return { ...common, kind: 'help', topic };
    }
    case 'logs':
      return parseLogs(cursor, common) ?? help;
    case 'config':
      if (readOptions(cursor, common, name, { '--show': () => undefined }) === 'help') return help;
      return { ...common, kind: 'config' };
    case 'skill':
      return parseSkill(cursor, common) ?? help;
    case 'clean': {
      let dryRun = false;
      let olderThan: string | null = null;
      let keep: number | null = null;
      const outcome = readOptions(cursor, common, name, {
        '--dry-run': () => (dryRun = true),
        '--older-than': (option) => (olderThan = cursor.value(option)),
        '--keep': (option) => (keep = wholeNumber(cursor.value(option), option)),
      });
      return outcome === 'help' ? help : { ...common, kind: 'clean', dryRun, olderThan, keep };
    }
  }
}

const STATUSES: readonly ListedStatus[] = [
  'succeeded',
  'failed',
  'terminated',
  'interrupted',
  'timed-out',
  'not-started',
  'running',
  'incomplete',
  'unreadable',
];

function parseLogs(cursor: Cursor, common: Common): Invocation | null {
  const state: {
    action: LogsAction | null;
    option: string;
    raw: boolean;
    range: [number, number] | null;
    status: ListedStatus | null;
    limit: number;
  } = { action: null, option: '', raw: false, range: null, status: null, limit: 20 };
  const choose = (option: string, action: LogsAction): void => {
    if (state.action) throw usage(`${state.option} and ${option} cannot be combined`);
    state.action = action;
    state.option = option;
  };
  const stream =
    (name: 'stdout' | 'stderr'): Handler =>
    (option) => {
      const run = cursor.optional() ?? 'last';
      choose(option, { kind: 'stream', stream: name, run, raw: false, range: null });
    };
  const outcome = readOptions(cursor, common, 'logs', {
    '--list': (option) => {
      choose(option, { kind: 'list' });
    },
    '--last': (option) => {
      choose(option, { kind: 'show', run: 'last' });
    },
    '--show': (option) => {
      choose(option, { kind: 'show', run: cursor.value(option) });
    },
    '--search': (option) => {
      const query = cursor.value(option);
      if (query === '') throw usage('--search needs a non-empty text');
      choose(option, { kind: 'search', query });
    },
    '--stdout': stream('stdout'),
    '--stderr': stream('stderr'),
    '--raw': () => (state.raw = true),
    '--lines': (option) => (state.range = parseRange(cursor.value(option))),
    '--limit': (option) => (state.limit = wholeNumber(cursor.value(option), option)),
    '--status': (option) => {
      const value = cursor.value(option);
      state.status = STATUSES.find((entry) => entry === value) ?? null;
      if (!state.status) {
        throw usage(`Unknown status ${JSON.stringify(value)}`, `Choose ${STATUSES.join(', ')}.`);
      }
    },
  });
  if (outcome === 'help') return null;
  const { raw, range, status, limit, option } = state;
  let action: LogsAction = state.action ?? { kind: 'list' };
  if (action.kind === 'stream') {
    if (raw && range) throw usage('--raw and --lines cannot be combined');
    if (common.json) throw usage(`--json cannot be combined with ${option}`);
    action = { ...action, raw, range };
  } else if (raw || range) {
    throw usage(`${raw ? '--raw' : '--lines'} needs --stdout or --stderr`);
  }
  if (status !== null && action.kind !== 'list' && action.kind !== 'search') {
    throw usage(`--status cannot be combined with ${option}`);
  }
  return { ...common, kind: 'logs', action, limit, status };
}

function parseRange(text: string): [number, number] {
  const match = /^(\d{1,12})(?:-(\d{1,12}))?$/.exec(text);
  const from = Number(match?.[1]);
  const to = Number(match?.[2] ?? match?.[1]);
  if (!match || from < 1 || to < from) {
    throw usage(`Invalid line range ${JSON.stringify(text)}`, 'Example: --lines 120-180');
  }
  return [from, to];
}

function parseSkill(cursor: Cursor, common: Common): Invocation | null {
  const action = cursor.next();
  if (action === null || action === '-h' || action === '--help') return null;
  if (action === 'install') {
    const scopes = new Set<'project' | 'user'>();
    let dryRun = false;
    let force = false;
    const outcome = readOptions(cursor, common, 'skill', {
      '--project': () => scopes.add('project'),
      '--user': () => scopes.add('user'),
      '--dry-run': () => (dryRun = true),
      '--force': () => (force = true),
    });
    if (outcome === 'help') return null;
    if (scopes.size > 1) throw usage('--project and --user cannot be combined');
    const scope = scopes.has('user') ? 'user' : 'project';
    return { ...common, kind: 'skill-install', scope, dryRun, force };
  }
  if (action === 'validate') {
    const paths: string[] = [];
    const outcome = readOptions(cursor, common, 'skill', {}, (value) => paths.push(value));
    if (outcome === 'help') return null;
    if (paths.length > 1) throw usage('Only one path can be validated at a time');
    return { ...common, kind: 'skill-validate', path: paths[0] ?? null };
  }
  throw usage(`Unknown skill command ${JSON.stringify(action)}`, 'Use install or validate.');
}
