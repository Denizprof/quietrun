import type { Readable } from 'node:stream';
import type { FileHandle } from 'node:fs/promises';
import { errorMessage } from '../core/errors.js';
import type { StreamName } from '../core/result.js';

export interface CaptureTarget {
  name: StreamName;
  source: Readable;
  file: FileHandle;
  /** Transforms bytes before they are stored; identity unless raw logs are redacted. */
  store?: ((chunk: Buffer | null) => Buffer) | undefined;
  /** Returns a promise to apply backpressure to the child. */
  analyze: (chunk: Buffer) => Promise<void> | undefined;
}

export interface CaptureOutcome {
  problems: string[];
}

/**
 * Copies a child stream to its log file, one chunk at a time. Awaiting every write
 * pauses the pipe, so memory stays bounded however much the command prints.
 * A failing disk stops the logging, not the command.
 */
export async function captureStream(target: CaptureTarget): Promise<CaptureOutcome> {
  const problems: string[] = [];
  let writable = true;
  const write = async (bytes: Buffer): Promise<void> => {
    if (!writable || bytes.length === 0) return;
    try {
      await target.file.appendFile(bytes);
    } catch (error) {
      writable = false;
      problems.push(`${target.name}.log is incomplete, writing failed: ${errorMessage(error)}`);
    }
  };
  try {
    for await (const chunk of target.source as AsyncIterable<Buffer>) {
      await write(target.store ? target.store(chunk) : chunk);
      const pending = target.analyze(chunk);
      if (pending) await pending;
    }
  } catch (error) {
    if (!target.source.destroyed || !isPrematureClose(error)) {
      problems.push(`reading ${target.name} stopped early: ${errorMessage(error)}`);
    }
  }
  if (target.store) await write(target.store(null));
  return { problems };
}

function isPrematureClose(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ERR_STREAM_PREMATURE_CLOSE';
}
