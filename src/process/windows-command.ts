import { stat } from 'node:fs/promises';
import path from 'node:path';

export interface SpawnPlan {
  file: string;
  args: string[];
  windowsVerbatimArguments: boolean;
}

export class UnsupportedArgumentError extends Error {}

/** `npm.cmd` and friends forward their arguments with `%*`, so cmd.exe parses them twice. */
const META = /[()\][%!^"`<>&|;, *?]/g;
const CMD_LINE_LIMIT = 8191;

function lookup(environment: NodeJS.ProcessEnv, name: string): string | undefined {
  const key = Object.keys(environment).find((k) => k.toUpperCase() === name);
  return key === undefined ? undefined : environment[key];
}

async function isFile(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

/**
 * Resolves a command like cmd.exe does, using PATH and PATHEXT, with one deliberate
 * difference: the current directory is not searched implicitly, because a cloned
 * repository could otherwise shadow `npm` with its own `npm.cmd`.
 */
export async function resolveWindowsExecutable(
  command: string,
  cwd: string,
  environment: NodeJS.ProcessEnv,
): Promise<string | null> {
  const extensions = (lookup(environment, 'PATHEXT') ?? '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .map((extension) => extension.trim())
    .filter(Boolean);
  const hasKnownExtension = extensions.some((extension) =>
    command.toLowerCase().endsWith(extension.toLowerCase()),
  );
  const names = [
    ...(hasKnownExtension ? [command] : []),
    ...extensions.map((extension) => command + extension.toLowerCase()),
  ];
  const isPath = /[\\/]/.test(command) || path.win32.isAbsolute(command);
  const directories = isPath
    ? [cwd]
    : (lookup(environment, 'PATH') ?? '')
        .split(';')
        .map((entry) => entry.trim().replace(/^"|"$/g, ''))
        .filter(Boolean);
  for (const directory of directories) {
    for (const name of names) {
      const candidate = path.resolve(cwd, directory, name);
      if (await isFile(candidate)) return candidate;
    }
  }
  return null;
}

/** Quotes one argument following the MSVCRT rules used by nearly all Windows programs. */
export function quoteForRuntime(argument: string): string {
  return `"${argument.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
}

const caretMeta = (text: string): string => text.replace(META, '^$&');
/** With a caret inside the name, `%PATH%` no longer names an existing variable. */
const caretAll = (text: string): string => text.replace(/[^]/g, '^$&');

export function escapeForBatch(argument: string): string {
  if (/[\r\n\0]/.test(argument)) {
    throw new UnsupportedArgumentError(
      'cmd.exe cannot pass arguments that contain line breaks to a .cmd or .bat file',
    );
  }
  let escaped = quoteForRuntime(argument);
  // An embedded quote ends the quoted region when the batch file expands %*,
  // so everything after it needs a second layer of escaping.
  if (argument.includes('"')) escaped = caretMeta(escaped);
  return argument.includes('%') ? caretAll(escaped) : caretMeta(escaped);
}

export function planWindowsSpawn(
  executable: string,
  args: readonly string[],
  environment: NodeJS.ProcessEnv,
): SpawnPlan {
  if (!/\.(?:cmd|bat)$/i.test(executable)) {
    return { file: executable, args: [...args], windowsVerbatimArguments: false };
  }
  const command = executable.includes('%') ? caretAll(executable) : caretMeta(executable);
  const line = [command, ...args.map(escapeForBatch)].join(' ');
  if (line.length > CMD_LINE_LIMIT) {
    throw new UnsupportedArgumentError(
      `the command line is ${line.length} characters long, but cmd.exe accepts at most ${CMD_LINE_LIMIT}`,
    );
  }
  return {
    file: lookup(environment, 'COMSPEC') ?? 'cmd.exe',
    args: ['/d', '/s', '/c', `"${line}"`],
    windowsVerbatimArguments: true,
  };
}
