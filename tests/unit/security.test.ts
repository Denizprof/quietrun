import { describe, expect, it } from 'vitest';
import { collectSecretValues } from '../../src/security/environment-filter.js';
import { rawLogRedactor } from '../../src/security/raw-log-redactor.js';
import { Redactor } from '../../src/security/redactor.js';
import { sanitizeLine } from '../../src/security/safe-display.js';

const redact = (text: string): string => new Redactor(true).redact(text);
/** Assembled at run time so that secret scanners do not flag this repository. */
const fake = (prefix: string, length: number): string =>
  prefix + 'a1B2c3D4'.repeat(20).slice(0, length);

describe('redaction', () => {
  it.each([
    ['GitHub', fake('ghp' + '_', 36)],
    ['GitHub fine-grained', fake('github' + '_pat_', 60)],
    ['npm', fake('npm' + '_', 36)],
    ['Anthropic', fake('sk-' + 'ant-api03-', 40)],
    ['Stripe', fake('sk' + '_live_', 24)],
    ['Slack', fake('xox' + 'b-', 30)],
    ['Google', fake('AIza', 35)],
    ['AWS', 'AKIA' + 'ABCDEFGHIJKLMNOP'],
    ['JWT', `${fake('eyJ', 20)}.${fake('eyJ', 30)}.${fake('', 30)}`],
  ])('masks %s tokens anywhere in a line', (_name, token) => {
    expect(redact(`using ${token} now`)).toBe('using [redacted] now');
  });

  it.each([
    ['Authorization: Bearer abc.def-123', 'Authorization: Bearer [redacted]'],
    ['authorization: Basic dXNlcjpwYXNz', 'authorization: Basic [redacted]'],
    ['curl -H "Authorization: token s3cr3tvalue"', 'curl -H "Authorization: token [redacted]"'],
    ['postgres://admin:hunter2@db:5432/app', 'postgres://admin:[redacted]@db:5432/app'],
    ['DB_PASSWORD=hunter2', 'DB_PASSWORD=[redacted]'],
    ['AWS_SECRET_ACCESS_KEY=abc/def+ghi', 'AWS_SECRET_ACCESS_KEY=[redacted]'],
    ['{"password": "correct horse"}', '{"password": "[redacted]"}'],
    ['{"apiKey":"0123456789abcdef"}', '{"apiKey":"[redacted]"}'],
    ['password: hunter2!', 'password: [redacted]'],
    ['login --password hunter2 --user bob', 'login --password [redacted] --user bob'],
    [
      'https://x.io/cb?access_token=abc123def456&x=1',
      'https://x.io/cb?access_token=[redacted]&x=1',
    ],
    ['Set-Cookie: sid=0123456789abcdef; Path=/', 'Set-Cookie: [redacted]'],
  ])('%s', (input, expected) => {
    expect(redact(input)).toBe(expected);
  });

  it.each([
    'SyntaxError: Unexpected token: punctuation',
    "Property 'token' does not exist on type 'User'.",
    'const token = process.env.TOKEN;',
    'if (token === null) {',
    'tokens: 1234',
    'password: string;',
    'FAIL src/password.test.ts > resets the password',
    'src/token.ts:12:3: error: bad',
    '3 | const secret = undefined',
    'https://example.com/path@2x.png',
  ])('leaves ordinary output alone: %s', (text) => {
    expect(redact(text)).toBe(text);
  });

  it('masks private keys across lines and resumes afterwards', () => {
    const redactor = new Redactor(true);
    const stream = redactor.forStream();
    const label = 'RSA PRIVATE' + ' KEY';
    const lines = [
      `-----BEGIN ${label}-----`,
      'MIIEow==',
      'abc/+',
      `-----END ${label}-----`,
      'done',
    ];
    expect(lines.map((line) => stream.redact(line))).toEqual([
      '[redacted]',
      '[redacted]',
      '[redacted]',
      '[redacted]',
      'done',
    ]);
    expect(redactor.kinds).toEqual({ 'private-key': 1 });
  });

  it('does not hide output after an unterminated key marker', () => {
    const stream = new Redactor(true).forStream();
    stream.redact('-----BEGIN ' + 'PRIVATE KEY-----');
    expect(stream.redact('Error: could not parse key')).toBe('Error: could not parse key');
  });

  it('masks values of secret environment variables, but not paths or words', () => {
    const values = collectSecretValues({
      MY_API_KEY: 'zx-81-spectrum',
      SSH_KEY: '/home/me/.ssh/id_rsa',
      TOKEN: 'development',
      HOME: '/home/me-1234',
      API_SECRET: 'short',
    });
    expect(values).toEqual(['zx-81-spectrum']);
    const redactor = new Redactor(true, values);
    expect(redactor.redact('key is zx-81-spectrum.')).toBe('key is [redacted].');
    expect(redactor.kinds).toEqual({ 'environment-value': 1 });
  });

  it('masks separate values of secret command-line options', () => {
    expect(new Redactor(true).redactArguments(['push', '--token', 'abc', '--x', 'y'])).toEqual([
      'push',
      '--token',
      '[redacted]',
      '--x',
      'y',
    ]);
  });

  it('can be disabled', () => {
    expect(new Redactor(false).redact('DB_PASSWORD=hunter2')).toBe('DB_PASSWORD=hunter2');
  });
});

describe('raw log redaction', () => {
  it('masks secrets split across chunks and leaves the rest intact', () => {
    const store = rawLogRedactor([]);
    const parts = ['a\r\nDB_PASS', 'WORD=hunter2\nü', 'end'].map((t) => store(Buffer.from(t)));
    expect(Buffer.concat([...parts, store(null)]).toString()).toBe(
      'a\r\nDB_PASSWORD=[redacted]\nüend',
    );
  });

  it('leaves out binary data, which cannot be checked', () => {
    const store = rawLogRedactor([]);
    expect(store(Buffer.from([0, 1])).toString()).toContain('binary output omitted');
    expect(store(Buffer.from('more')).length).toBe(0);
  });
});

describe('sanitizeLine', () => {
  it.each([
    ['\x1b[31mred\x1b[0m', 'red'],
    ['\x1b]0;evil title\x07text', 'text'],
    ['\x1b]8;;http://x\x1b\\link\x1b]8;;\x1b\\', 'link'],
    ['\x1b[2J\x1b[Hgone?', 'gone?'],
    ['a\x08b\x07c\x9b31md', 'abcd'],
    ['tab\tstays', 'tab\tstays'],
    ['user\u202egnp.exe', 'usergnp.exe'],
    // An unterminated sequence must not swallow the text behind it.
    ['\x1b]0;Error: real problem', '0;Error: real problem'],
  ])('%j → %j', (input, expected) => {
    expect(sanitizeLine(input)).toBe(expected);
  });
});
