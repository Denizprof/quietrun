import { SECRET_NAME } from './secret-patterns.js';

const MINIMUM_LENGTH = 8;

/**
 * Collects values of secret-looking environment variables so they can be masked if a
 * command prints them. The values stay in memory and are never written anywhere.
 */
export function collectSecretValues(environment: NodeJS.ProcessEnv): string[] {
  const values = new Set<string>();
  for (const [name, value] of Object.entries(environment)) {
    if (value === undefined || value.length < MINIMUM_LENGTH || value.length > 8192) continue;
    if (!SECRET_NAME.test(name) || looksHarmless(value)) continue;
    values.add(value);
  }
  // Longest first, so a secret containing another one is masked as a whole.
  return [...values].sort((a, b) => b.length - a.length);
}

/** Paths, words and plain numbers would mask ordinary output rather than a secret. */
function looksHarmless(value: string): boolean {
  return (
    /^(?:[a-z]:[\\/]|[~./\\])/i.test(value) ||
    /^(?:\d+|[a-z]+)$/i.test(value) ||
    /[\r\n]/.test(value)
  );
}
