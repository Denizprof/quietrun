import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/** Checks what `npm pack` would publish. */
const root = new URL('..', import.meta.url);
const npm = process.env['npm_execpath'];
if (!npm) throw new Error('Run this script through npm: npm run validate:package');

const report = JSON.parse(
  execFileSync(process.execPath, [npm, 'pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }),
) as unknown;
// npm 10 prints an array; later versions may print an object keyed by package name.
const [entry] = Object.values(
  report as Record<string, { files: { path: string }[]; size: number }>,
);
if (!entry) throw new Error('npm pack reported no package');
const files = entry.files.map((file) => file.path);

const problems: string[] = [];
const required = [
  'dist/cli/index.js',
  'dist/index.js',
  'dist/index.d.ts',
  'skills/quietrun/SKILL.md',
  'README.md',
  'LICENSE',
  'CHANGELOG.md',
];
for (const file of required) if (!files.includes(file)) problems.push(`${file} is missing`);
const allowed =
  /^(?:dist\/.+\.(?:js|d\.ts)|skills\/quietrun\/SKILL\.md|README\.md|LICENSE|CHANGELOG\.md|package\.json)$/;
for (const file of files) if (!allowed.test(file)) problems.push(`${file} should not be published`);

if (!readFileSync(new URL('dist/cli/index.js', root), 'utf8').startsWith('#!/usr/bin/env node\n')) {
  problems.push('the executable has no shebang');
}
const manifest = JSON.parse(readFileSync(new URL('package.json', root), 'utf8')) as Record<
  string,
  unknown
>;
for (const key of [
  'name',
  'version',
  'description',
  'license',
  'bin',
  'exports',
  'types',
  'engines',
]) {
  if (!manifest[key]) problems.push(`package.json has no "${key}"`);
}
if (manifest['dependencies']) problems.push('runtime dependencies are not expected');

console.log(`${files.length} files, ${(entry.size / 1024).toFixed(1)} KB packed`);
for (const problem of problems) console.log(`- ${problem}`);
if (problems.length > 0) process.exitCode = 1;
