import { errorCode } from '../core/errors.js';

/** The reader may close the pipe early, as in `quietrun logs | head`. */
export function ignoreClosedPipes(): void {
  for (const stream of [process.stdout, process.stderr]) {
    stream.on('error', (error) => {
      if (errorCode(error) !== 'EPIPE' && errorCode(error) !== 'EOF') throw error;
    });
  }
}

/** Returns a promise only if the caller should wait before writing more. */
export function write(
  stream: NodeJS.WriteStream,
  data: string | Buffer,
): Promise<void> | undefined {
  if (stream.destroyed || stream.writableEnded) return undefined;
  if (stream.write(data)) return undefined;
  return new Promise((resolve) => {
    const done = (): void => {
      stream.off('drain', done);
      stream.off('close', done);
      stream.off('error', done);
      resolve();
    };
    stream.on('drain', done);
    stream.on('close', done);
    stream.on('error', done);
  });
}

export async function print(text: string): Promise<void> {
  await write(process.stdout, text.endsWith('\n') ? text : `${text}\n`);
}

export async function printJson(value: unknown): Promise<void> {
  await print(JSON.stringify(value, null, 2));
}
