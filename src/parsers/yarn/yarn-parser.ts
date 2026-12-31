import type { Diagnostic } from '../../core/result.js';
import { addContext, BaseRecognizer, diagnostic, isFrame } from '../support.js';
import type { Line, Router } from '../types.js';

const CLASSIC_START = /^yarn [\w-]+ v1\.\d/;
const CLASSIC = /^(error|warning) (\S.*)$/;
const CLASSIC_NOISE = /^(?:info |\[\d+\/\d+\] |\$ )/;
const CLASSIC_FACT = /^(?:success |Done in \d)/;
const MODERN = /^➤ (YN\d{4}|Yarn): (?:[│┌└·]\s?)?(.*)$/;

/**
 * Modern Yarn does not print a severity without colors, so it is derived from the
 * message code. Only codes whose name or documentation leaves no doubt are listed
 * (yarnpkg.com/advanced/error-codes); all others are not interpreted.
 */
const ERROR_CODES = new Set([
  'YN0001', // EXCEPTION
  'YN0009', // BUILD_FAILED
  'YN0010', // RESOLVER_NOT_FOUND
  'YN0011', // FETCHER_NOT_FOUND
  'YN0012', // LINKER_NOT_FOUND
  'YN0015', // REMOTE_INVALID
  'YN0016', // REMOTE_NOT_FOUND
  'YN0018', // CACHE_CHECKSUM_MISMATCH
  'YN0020', // MISSING_LOCKFILE_ENTRY
  'YN0021', // WORKSPACE_NOT_FOUND
  'YN0023', // CONSTRAINTS_MISSING_DEPENDENCY
  'YN0024', // CONSTRAINTS_INCOMPATIBLE_DEPENDENCY
  'YN0025', // CONSTRAINTS_EXTRANEOUS_DEPENDENCY
  'YN0026', // CONSTRAINTS_INVALID_DEPENDENCY
  'YN0027', // CANT_SUGGEST_RESOLUTIONS
  'YN0028', // FROZEN_LOCKFILE_EXCEPTION
  'YN0033', // AUTHENTICATION_NOT_FOUND
  'YN0035', // NETWORK_ERROR
  'YN0041', // AUTHENTICATION_INVALID
  'YN0046', // AUTOMERGE_FAILED_TO_PARSE
  'YN0047', // AUTOMERGE_IMMUTABLE
  'YN0057', // INVALID_MANIFEST
  'YN0058', // PACKAGE_PREPARATION_FAILED
  'YN0082', // RESOLUTION_FAILED
  'YN0091', // INVALID_PROVENANCE_ENVIRONMENT
]);
const WARNING_CODES = new Set([
  'YN0002', // MISSING_PEER_DEPENDENCY
  'YN0003', // CYCLIC_DEPENDENCIES
  'YN0004', // DISABLED_BUILD_SCRIPTS
  'YN0014', // YARN_IMPORT_FAILED
  'YN0031', // DANGEROUS_NODE_MODULES
  'YN0059', // INVALID_RANGE_PEER_DEPENDENCY
  'YN0060', // INCOMPATIBLE_PEER_DEPENDENCY
  'YN0061', // DEPRECATED_PACKAGE
  'YN0077', // GHOST_ARCHITECTURE
]);

export class YarnRecognizer extends BaseRecognizer {
  readonly tool = 'yarn';
  private current: Diagnostic | null = null;
  private inStack = false;

  accept(line: Line): boolean {
    const { text } = line;
    if (this.inStack && isFrame(text)) return true;
    this.inStack = false;
    const modern = MODERN.exec(text);
    if (modern) {
      this.recognized = true;
      this.acceptModern(line, modern[1] ?? '', modern[2] ?? '');
      return true;
    }
    this.current = null;
    if (CLASSIC_START.test(text)) {
      this.recognized = true;
      return true;
    }
    const classic = CLASSIC.exec(text);
    if (classic) {
      this.recognized = true;
      const message = classic[2] ?? '';
      const isConsequence = /^Command failed with exit code \d+/.test(message);
      this.report(
        diagnostic({
          severity: classic[1] === 'error' ? 'error' : 'warning',
          kind: isConsequence ? 'script' : 'package',
          message,
          origin: line,
        }),
      );
      // Yarn's own stack trace says nothing about the project.
      this.inStack = classic[1] === 'error';
      return true;
    }
    if (CLASSIC_FACT.test(text)) {
      this.addFact(text);
      return true;
    }
    return CLASSIC_NOISE.test(text);
  }

  private acceptModern(line: Line, code: string, text: string): void {
    if (code === 'YN0000') {
      if (/^(?:Done|Failed) (?:in|with)\b/.test(text)) this.addFact(text);
      return;
    }
    // Details of a message repeat its code and are indented.
    if (this.current?.code === code && /^\s/.test(text)) {
      addContext(this.current, { ...line, text: text.trim() });
      return;
    }
    this.current = null;
    if (!ERROR_CODES.has(code) && !WARNING_CODES.has(code)) return;
    this.current = this.report(
      diagnostic({
        severity: ERROR_CODES.has(code) ? 'error' : 'warning',
        kind: 'package',
        message: text,
        code,
        origin: line,
      }),
    );
  }
}

/** `yarn workspaces foreach --verbose` prefixes lines with `[package]: `. */
export function yarnRouter(): Router {
  return {
    route(line) {
      const match = /^\[(@?[\w./-]+)\]: ?(.*)$/.exec(line.text);
      return match
        ? { group: match[1] ?? null, line: { ...line, text: match[2] ?? '' } }
        : { group: null, line };
    },
  };
}
