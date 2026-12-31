import type { ColorMode } from '../core/configuration.js';
import type { Role } from '../engine/summary-builder.js';

const CODES: Partial<Record<Role, string>> = {
  success: '1;32',
  failure: '1;31',
  command: '2',
  heading: '1',
  error: '31',
  warning: '33',
  location: '36',
  note: '2',
};

export type Painter = (role: Role, text: string) => string;

export function useColor(
  mode: ColorMode,
  isTerminal: boolean,
  environment: NodeJS.ProcessEnv = process.env,
): boolean {
  if (mode !== 'auto') return mode === 'always';
  // https://no-color.org: any non-empty value disables color.
  if (environment['NO_COLOR']) return false;
  return isTerminal && environment['TERM'] !== 'dumb';
}

export function createPainter(enabled: boolean): Painter {
  if (!enabled) return (_role, text) => text;
  return (role, text) => {
    const code = CODES[role];
    return code === undefined || text === '' ? text : `\x1b[${code}m${text}\x1b[0m`;
  };
}
