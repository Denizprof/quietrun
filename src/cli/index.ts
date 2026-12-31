#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { errorMessage, ExitCode, QuietRunError } from '../core/errors.js';
import { Redactor } from '../security/redactor.js';
import { parseArguments, type Invocation } from './arguments.js';
import {
  cleanCommand,
  configCommand,
  logsCommand,
  runCommand,
  skillInstallCommand,
  skillValidateCommand,
} from './commands.js';
import { helpText } from './help.js';
import { ignoreClosedPipes, print, printJson, write } from './output.js';

async function version(): Promise<string> {
  const manifest = await readFile(new URL('../../package.json', import.meta.url), 'utf8');
  return (JSON.parse(manifest) as { version: string }).version;
}

async function dispatch(invocation: Invocation): Promise<number> {
  switch (invocation.kind) {
    case 'help':
      await print(helpText(invocation.topic));
      return 0;
    case 'version':
      await print(await version());
      return 0;
    case 'run':
      return runCommand(invocation);
    case 'logs':
      return logsCommand(invocation);
    case 'config':
      return configCommand(invocation);
    case 'skill-install':
      return skillInstallCommand(invocation);
    case 'skill-validate':
      return skillValidateCommand(invocation);
    case 'clean':
      return cleanCommand(invocation);
  }
}

/** Whether the caller asked for JSON, even if the arguments could not be parsed. */
function wantsJson(argv: readonly string[]): boolean {
  const end = argv.indexOf('--');
  return argv.slice(0, end === -1 ? undefined : end).includes('--json');
}

async function main(argv: readonly string[]): Promise<number> {
  ignoreClosedPipes();
  try {
    return await dispatch(parseArguments(argv));
  } catch (error) {
    const known = error instanceof QuietRunError ? error : null;
    const message = new Redactor(true).redact(errorMessage(error));
    if (wantsJson(argv)) {
      const category = known?.category ?? 'internal';
      await printJson({ schemaVersion: 1, error: { category, message } });
    }
    const hint = known?.hint ? `\n${known.hint}` : '';
    const prefix = known ? 'quietrun: ' : 'quietrun: internal error: ';
    await write(process.stderr, `${prefix}${message}${hint}\n`);
    return known?.exitCode ?? ExitCode.internal;
  }
}

process.exitCode = await main(process.argv.slice(2));
