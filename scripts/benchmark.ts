import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { cpus, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Measures the overhead of QuietRun: a generator writes N lines of mixed output, once
 * straight into a discarded pipe and once through QuietRun. Reports the median of five runs.
 */
const cli = fileURLToPath(new URL('../dist/cli/index.js', import.meta.url));
const directory = await mkdtemp(path.join(tmpdir(), 'quietrun-bench-'));
const generator = path.join(directory, 'generate.mjs');
await writeFile(
  generator,
  `const total = Number(process.argv[2]);
const kinds = [
  (i) => 'Compiling module ' + i + ' of the application',
  (i) => 'npm warn deprecated package-' + (i % 50) + '@1.0.0: no longer supported',
  (i) => '  at Object.<anonymous> (/srv/app/src/file' + (i % 900) + '.js:' + (i % 400) + ':13)',
  (i) => '[' + '='.repeat(i % 20) + '>] ' + (i % 100) + '%',
];
let i = 0;
(function go() {
  while (i < total) {
    let block = '';
    for (let n = 0; n < 500 && i < total; n += 1, i += 1) block += kinds[i % 4](i) + '\\n';
    if (!process.stdout.write(block)) return process.stdout.once('drain', go);
  }
})();
`,
);

function measure(args: string[]): number {
  const times = Array.from({ length: 5 }, () => {
    const start = performance.now();
    const { status } = spawnSync(process.execPath, args, {
      cwd: directory,
      stdio: ['ignore', 'pipe', 'inherit'],
      maxBuffer: 2 ** 30,
    });
    if (status !== 0) throw new Error(`Exit code ${status ?? 'none'}`);
    return performance.now() - start;
  });
  return times.sort((a, b) => a - b)[2] ?? 0;
}

try {
  console.log(
    `${process.platform}, Node.js ${process.version}, ${cpus()[0]?.model.trim() ?? 'unknown CPU'}`,
  );
  for (const lines of [100, 10_000, 1_000_000]) {
    const direct = measure([generator, String(lines)]);
    const quiet = measure([cli, '--', process.execPath, generator, String(lines)]);
    console.log(
      `${lines.toLocaleString('en-US').padStart(9)} lines: direct ${direct.toFixed(0)} ms, quietrun ${quiet.toFixed(0)} ms`,
    );
  }
} finally {
  await rm(directory, { recursive: true, force: true, maxRetries: 5 });
}
