import { StringDecoder } from 'node:string_decoder';
import { Redactor } from './redactor.js';

/** Text without a line break is processed in pieces of this size to bound memory. */
const MAX_PENDING = 64 * 1024;
const BINARY_MARKER = '[binary output omitted because raw log redaction is enabled]\n';

/**
 * Masks secrets before raw logs reach the disk. Such logs are no longer byte-exact:
 * invalid UTF-8 is replaced and binary output, which cannot be checked, is left out.
 */
export function rawLogRedactor(literals: readonly string[]): (chunk: Buffer | null) => Buffer {
  const redactor = new Redactor(true, literals).forStream();
  const decoder = new StringDecoder('utf8');
  let pending = '';
  let isBinary = false;
  return (chunk) => {
    if (isBinary) return Buffer.alloc(0);
    if (chunk?.includes(0)) {
      isBinary = true;
      return Buffer.from(BINARY_MARKER);
    }
    pending += chunk === null ? decoder.end() : decoder.write(chunk);
    const lines = pending.split('\n');
    pending = lines.pop() ?? '';
    let output = lines.map((line) => `${redactor.redact(line)}\n`).join('');
    if (pending !== '' && (chunk === null || pending.length > MAX_PENDING)) {
      // Prefer to split at a space, so that a secret is not cut in half.
      const space = chunk === null ? -1 : pending.lastIndexOf(' ');
      const end = space === -1 ? pending.length : space + 1;
      output += redactor.redact(pending.slice(0, end));
      pending = pending.slice(end);
    }
    return Buffer.from(output);
  };
}
