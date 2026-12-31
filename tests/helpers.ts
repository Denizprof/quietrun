import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach } from 'vitest';
import { DEFAULTS, type Configuration, type ParserChoice } from '../src/core/configuration.js';
import type { ExecutionStatus } from '../src/core/result.js';
import { interpret, type Interpretation } from '../src/engine/interpret.js';
import { OutputPipeline, type Analysis } from '../src/engine/pipeline.js';
import { getParser } from '../src/parsers/registry.js';
import { Redactor } from '../src/security/redactor.js';

const FIXTURES = path.join(import.meta.dirname, 'fixtures');
const temporary: string[] = [];

afterEach(async () => {
  for (const directory of temporary.splice(0)) {
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

export async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'quietrun test ü '));
  temporary.push(directory);
  return directory;
}

export async function readFixture(name: string, stream: 'stdout' | 'stderr'): Promise<Buffer> {
  try {
    return await readFile(path.join(FIXTURES, `${name}.${stream}.log`));
  } catch {
    return Buffer.alloc(0);
  }
}

export interface Replayed extends Interpretation {
  analysis: Analysis;
}

export function analyze(
  parser: ParserChoice,
  output: { stdout?: Buffer | string; stderr?: Buffer | string },
  exitCode = 1,
  overrides: Partial<Configuration> = {},
): Replayed {
  const pipeline = new OutputPipeline({
    parser: getParser(parser),
    redactor: new Redactor(true),
    fullLimit: 40,
    tailLimit: 30,
  });
  for (const stream of ['stdout', 'stderr'] as const) {
    const bytes = Buffer.from(output[stream] ?? '');
    // An odd chunk size splits lines and multi-byte characters.
    for (let at = 0; at < bytes.length; at += 997) {
      pipeline.push(stream, bytes.subarray(at, at + 997));
    }
  }
  const analysis = pipeline.finish();
  const status: ExecutionStatus =
    exitCode === 0 ? { kind: 'succeeded', exitCode: 0 } : { kind: 'failed', exitCode };
  const configuration = { ...structuredClone(DEFAULTS), ...overrides };
  const confidence = parser === 'generic' ? 'low' : 'high';
  const view = interpret({ parser, confidence }, analysis, status, configuration, 'C:\\work\\shop');
  return { ...view, analysis };
}

/** Replays a recorded output through the real pipeline. */
export async function replay(
  parser: ParserChoice,
  fixture: string,
  exitCode = 1,
  overrides: Partial<Configuration> = {},
): Promise<Replayed> {
  const stdout = await readFixture(fixture, 'stdout');
  const stderr = await readFixture(fixture, 'stderr');
  if (stdout.length + stderr.length === 0) throw new Error(`Fixture ${fixture} does not exist`);
  return analyze(parser, { stdout, stderr }, exitCode, overrides);
}
