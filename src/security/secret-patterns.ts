/**
 * Every quantifier is bounded or anchored to a distinctive prefix, so matching cost
 * stays linear in the line length even for hostile input.
 */
export interface SecretPattern {
  kind: string;
  pattern: RegExp;
  /** Receives the match groups and returns the replacement, or null to leave the text alone. */
  replace: (groups: string[]) => string | null;
}

export const MASK = '[redacted]';

const SECRET_WORD =
  '(?:password|passwd|passphrase|pwd|secret|token|credentials?|api[_-]?key|apikey|access[_-]?key|account[_-]?key|private[_-]?key|encryption[_-]?key|signing[_-]?key|signature|client[_-]?secret|connection[_-]?string|webhook[_-]?url)';

const PASSWORD_NAME = /passw|passphrase|pwd/i;
const NOT_A_VALUE =
  /^(?:null|undefined|none|nil|true|false|string|number|boolean|any|unknown|\*+|process\.env\b.*|os\.environ\b.*|\[redacted\].*|[$%<{(].*)$/i;

/** Distinguishes `token: abc123def456` from prose such as `Unexpected token: punctuation`. */
function looksOpaque(value: string): boolean {
  return value.length >= 8 && /\d/.test(value) && /[a-z]/i.test(value) && !/[()]/.test(value);
}

function redactAssignment(groups: string[]): string | null {
  const [name = '', separator = '', quote = '', value = ''] = groups;
  if (value === '' || NOT_A_VALUE.test(value)) return null;
  const isEnvironmentStyle = /^[A-Z][A-Z0-9_]*$/.test(name);
  const isJsonKey = separator.startsWith('"') || separator.startsWith("'");
  const strong =
    PASSWORD_NAME.test(name) && (quote !== '' || separator.includes('=') || /[\d\W]/.test(value));
  if (!strong && !(isEnvironmentStyle && separator.trim() === '=')) {
    if (isJsonKey ? value.length < 6 : !looksOpaque(value)) return null;
  }
  return `${name}${separator}${quote}${MASK}${quote}`;
}

export const SECRET_PATTERNS: readonly SecretPattern[] = [
  {
    kind: 'url-credentials',
    pattern: /\b([a-z][a-z0-9+.-]{1,20}:\/\/)([^\s:/@"'<>]{0,200}):([^\s/@"'<>]{1,500})@/gi,
    replace: ([scheme, user]) => `${scheme}${user}:${MASK}@`,
  },
  {
    kind: 'url-credentials',
    pattern: /\b(https?:\/\/)([^\s:/@"'<>]{16,500})@/gi,
    replace: ([scheme]) => `${scheme}${MASK}@`,
  },
  {
    kind: 'authorization',
    pattern:
      /\b((?:proxy-)?authorization["']?\s{0,4}[:=]\s{0,4}["']?(?:(?:bearer|basic|token|digest|negotiate)\s{1,4})?)([^\s"',;]{4,8192})/gi,
    replace: ([prefix, value = '']) => (value.startsWith('[redacted') ? null : `${prefix}${MASK}`),
  },
  {
    kind: 'bearer-token',
    pattern: /\b(bearer\s{1,4})([a-z0-9._~+/=-]{16,8192})/gi,
    replace: ([prefix]) => `${prefix}${MASK}`,
  },
  {
    kind: 'cookie',
    pattern: /\b((?:set-)?cookie["']?\s{0,4}:\s{0,4}["']?)([^\s=]{1,100}=[^"'\r\n]{8,4096})/gi,
    replace: ([prefix]) => `${prefix}${MASK}`,
  },
  {
    kind: 'jwt',
    pattern: /\beyJ[\w-]{8,4096}\.eyJ[\w-]{8,8192}\.[\w-]{0,4096}/g,
    replace: () => MASK,
  },
  {
    kind: 'provider-token',
    pattern:
      /\b(?:gh[opusr]_[A-Za-z0-9]{30,255}|github_pat_\w{30,255}|glpat-[\w-]{20,100}|npm_[A-Za-z0-9]{30,100}|pypi-[\w-]{40,300}|sk-(?:ant-|proj-)?[\w-]{20,300}|[srp]k_(?:live|test)_[A-Za-z0-9]{10,200}|whsec_[A-Za-z0-9]{16,200}|xox[abeoprs]-[\w-]{10,300}|hf_[A-Za-z0-9]{30,100}|SG\.[\w-]{16,64}\.[\w-]{16,100}|AIza[\w-]{35}|dop_v1_[a-f0-9]{64})/g,
    replace: () => MASK,
  },
  {
    kind: 'aws-access-key-id',
    pattern: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
    replace: () => MASK,
  },
  {
    kind: 'cli-flag',
    pattern: new RegExp(
      `(^|\\s)(--?(?:[a-z0-9]{1,20}-){0,3}${SECRET_WORD})(\\s{1,4}|=)(["']?)([^\\s"']{1,4096})\\4`,
      'gi',
    ),
    replace: ([lead, flag, separator, quote, value = '']) =>
      value.startsWith('-') || NOT_A_VALUE.test(value)
        ? null
        : `${lead}${flag}${separator}${quote}${MASK}${quote}`,
  },
  {
    kind: 'assignment',
    pattern: new RegExp(
      `(?<![\\w.-])([\\w.-]{0,64}?${SECRET_WORD}[\\w-]{0,32})(["']?\\s{0,4}(?::=|[:=])(?![=>:])\\s{0,4})(?:(["'])([^"']{1,4096})\\3|([^\\s"',;&]{1,4096}))`,
      'gi',
    ),
    replace: ([name = '', separator = '', quote = '', quoted = '', bare = '']) =>
      redactAssignment([name, separator, quote, quoted || bare]),
  },
];

/** Cheap gate: a line that does not match this cannot match any pattern above. */
export const SECRET_HINT =
  /:\/\/|pass|pwd|secret|token|credential|key|signature|connection|webhook|authorization|bearer|cookie|eyJ|gh[opusr]_|github_pat|glpat|npm_|pypi-|sk-|k_(?:live|test)_|whsec|xox|hf_|SG\.|AIza|dop_v1|AKIA|ASIA/i;

export const PRIVATE_KEY_BEGIN = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/;
export const PRIVATE_KEY_END = /-----END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/;

/** A flag whose value is passed as the next argument, e.g. `--token abc`. */
export const SECRET_FLAG = new RegExp(`^--?(?:[a-z0-9]{1,20}-){0,3}${SECRET_WORD}$`, 'i');
export const SECRET_NAME = new RegExp(`${SECRET_WORD}|(?:^|_)(?:key|auth|pat)$`, 'i');
