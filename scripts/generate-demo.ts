import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Creates docs/demo.svg from an actual run: a small project with 240 tests, two of
 * which fail, is tested through the built CLI. Nothing in the picture is typed by hand.
 */
const cli = fileURLToPath(new URL('../dist/cli/index.js', import.meta.url));
const target = new URL('../docs/demo.svg', import.meta.url);

const suite = `import { describe, it } from 'node:test';
import assert from 'node:assert';
import { total } from './cart.js';

describe('cart', () => {
  it('applies a discount', () => {
    assert.strictEqual(total([50, 50], 0.1), 90);
  });
  it('rounds to cents', () => {
    assert.strictEqual(total([0.1, 0.2]), 0.3);
  });
  for (let n = 1; n <= 238; n += 1) {
    it('adds ' + n + ' items', () => assert.strictEqual(total(Array(n).fill(1)), n));
  }
});
`;

const project = await mkdtemp(path.join(tmpdir(), 'quietrun-demo-'));
let output: string;
let rawLines: string[];
try {
  const manifest = {
    name: 'shop',
    version: '1.0.0',
    type: 'module',
    scripts: { test: 'node --test' },
  };
  await writeFile(path.join(project, 'package.json'), JSON.stringify(manifest));
  await writeFile(
    path.join(project, 'cart.js'),
    'export const total = (prices, discount = 0) =>\n  prices.reduce((sum, price) => sum + price, 0) - discount;\n',
  );
  await writeFile(path.join(project, 'cart.test.js'), suite);
  const run = spawnSync(process.execPath, [cli, '--', 'npm', 'test'], {
    cwd: project,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', QUIETRUN_RUN_ID: '' },
  });
  if (run.status !== 1)
    throw new Error(`Unexpected exit code ${run.status ?? 'none'}: ${run.stderr}`);
  output = run.stdout.trimEnd();
  const logs = /Logs: +(\S+)/.exec(output)?.[1] ?? '';
  const log = await readFile(path.join(project, logs, 'stdout.log'), 'utf8');
  rawLines = log.replaceAll(project, '~/shop').trimEnd().split(/\r?\n/);
} finally {
  await rm(project, { recursive: true, force: true, maxRetries: 5 });
}

const FONT = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
const LINE = 19;
const COLOR = {
  text: '#d8dce3',
  dim: '#8b94a3',
  red: '#f2828a',
  green: '#8fce9b',
  cyan: '#7cc4d4',
  amber: '#f0b95a',
};
const escape = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

function colorOf(line: string): string {
  if (/^quietrun · FAILED/.test(line)) return COLOR.red;
  if (/^(?:\$|Output:|Parser:|Logs:|\s+quietrun logs)/.test(line)) return COLOR.dim;
  if (/^(?:Errors|Tests:)/.test(line)) return COLOR.amber;
  if (/^ {2}\S/.test(line)) return COLOR.red;
  if (/^ {4}(?:\S+:\d+:\d+|std(?:out|err)\.log:\d+)$/.test(line)) return COLOR.cyan;
  return COLOR.text;
}

const shown = output
  .split('\n')
  .map((line) => (line.length > 104 ? `${line.slice(0, 103)}…` : line));
const before = rawLines
  .slice(0, 10)
  .map((line) => (line.length > 104 ? `${line.slice(0, 103)}…` : line));
const text = (line: string, x: number, y: number, fill: string): string =>
  line === ''
    ? ''
    : `<text x="${x}" y="${y}" fill="${fill}" xml:space="preserve">${escape(line)}</text>`;

const parts: string[] = [];
let y = 66;
parts.push(text('$ npm test', 28, y, COLOR.text));
for (const line of before) parts.push(text(line, 28, (y += LINE), COLOR.dim));
parts.push(text(`… ${rawLines.length - before.length} more lines`, 28, (y += LINE), COLOR.amber));
y += 24;
parts.push(`<line x1="0" y1="${y}" x2="920" y2="${y}" stroke="#333b47"/>`);
y += 10;
parts.push(text('$ quietrun -- npm test', 28, (y += LINE), COLOR.text));
y += 6;
for (const line of shown) parts.push(text(line, 28, (y += LINE), colorOf(line)));
const height = y + 28;

await writeFile(
  target,
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 920 ${height}" width="920" height="${height}" role="img" font-family="${FONT}" font-size="13">
<title>npm test prints ${rawLines.length} lines; quietrun reduces them to the two failures, their locations and the log path</title>
<rect x="0.5" y="0.5" width="919" height="${height - 1}" rx="10" fill="#161b22" stroke="#333b47"/>
<circle cx="24" cy="22" r="5" fill="#4a5361"/><circle cx="42" cy="22" r="5" fill="#4a5361"/><circle cx="60" cy="22" r="5" fill="#4a5361"/>
${parts.filter(Boolean).join('\n')}
</svg>
`,
);
console.log(`docs/demo.svg: ${rawLines.length} lines before, ${shown.length} lines after`);
