import type { ParserChoice } from '../core/configuration.js';
import type { Classification } from './types.js';

/** Executables by their full name. Substrings never match: `my-npm-tool` is not npm. */
const TOOLS = new Map<string, ParserChoice>([
  ['npm', 'npm'],
  ['pnpm', 'pnpm'],
  ['yarn', 'yarn'],
  ['yarnpkg', 'yarn'],
  ['pytest', 'pytest'],
  ['py.test', 'pytest'],
  ['go', 'go'],
  ['cargo', 'cargo'],
  ['tsc', 'typescript'],
  ['eslint', 'eslint'],
]);

/** Launchers whose first positional argument is the program that really runs. */
const LAUNCHERS = new Map<string, { subcommands?: string[]; valueOptions?: string[] }>([
  ['npx', { valueOptions: ['-p', '--package'] }],
  ['pnpx', { valueOptions: ['-p', '--package'] }],
  ['bunx', {}],
  ['npm', { subcommands: ['exec', 'x'], valueOptions: ['-p', '--package', '-w', '--workspace'] }],
  ['pnpm', { subcommands: ['exec', 'dlx'], valueOptions: ['-C', '--dir', '--filter', '-F'] }],
  ['yarn', { subcommands: ['exec', 'dlx'], valueOptions: ['-p', '--package'] }],
  [
    'uv',
    { subcommands: ['run'], valueOptions: ['--with', '--python', '-p', '--extra', '--group'] },
  ],
  ['poetry', { subcommands: ['run'] }],
  ['pipenv', { subcommands: ['run'] }],
  ['hatch', { subcommands: ['run'] }],
]);

const GO_COMMANDS = new Set(['test', 'build', 'vet', 'install', 'run']);

export function programName(command: string): string {
  const base = command.split(/[\\/]/).at(-1) ?? command;
  return base.toLowerCase().replace(/\.(?:exe|cmd|bat|com|ps1|cjs|mjs|js)$/, '');
}

function skipOptions(args: readonly string[], valueOptions: readonly string[] = []): string[] {
  let index = 0;
  while (index < args.length) {
    const argument = args[index] ?? '';
    if (argument === '--') return args.slice(index + 1);
    if (!argument.startsWith('-')) break;
    index += valueOptions.includes(argument) ? 2 : 1;
  }
  return args.slice(index);
}

function unwrap(command: readonly string[]): readonly string[] | null {
  const [executable = '', ...args] = command;
  const name = programName(executable);
  const launcher = LAUNCHERS.get(name);
  if (launcher) {
    let rest = skipOptions(args, launcher.valueOptions);
    if (launcher.subcommands) {
      if (!launcher.subcommands.includes(rest[0] ?? '')) return null;
      rest = skipOptions(rest.slice(1), launcher.valueOptions);
    }
    return rest.length > 0 ? rest : null;
  }
  if (/^(?:python|py)(?:\d+(?:\.\d+)*)?$/.test(name)) {
    const module = args.indexOf('-m');
    const isInterpreterOption = args.slice(0, Math.max(module, 0)).every((a) => a.startsWith('-'));
    return module !== -1 && isInterpreterOption ? args.slice(module + 1) : null;
  }
  if (name === 'node') {
    const script = skipOptions(args);
    // `node path/to/node_modules/typescript/bin/tsc`, but not any script called tsc.js.
    return /[\\/]node_modules[\\/]/.test(script[0] ?? '') ? script : null;
  }
  return null;
}

/** Chooses a parser from the command line alone. */
export function classifyCommand(command: readonly string[]): Classification {
  let current = command;
  for (let depth = 0; depth < 4; depth += 1) {
    const inner = unwrap(current);
    if (inner === null) break;
    current = inner;
  }
  // `npx typescript@5 …` and similar: ignore a version suffix.
  const name = programName((current[0] ?? '').replace(/(?<=.)@[^@/\\]*$/, ''));
  const parser = TOOLS.get(name);
  if (parser === undefined) return { parser: 'generic', confidence: 'low' };
  if (parser === 'go' && !GO_COMMANDS.has(skipOptions(current.slice(1))[0] ?? '')) {
    return { parser: 'generic', confidence: 'low' };
  }
  return { parser, confidence: 'high' };
}
