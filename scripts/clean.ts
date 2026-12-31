import { rm } from 'node:fs/promises';

// Without this, files of deleted modules would stay in the published package.
await rm(new URL('../dist', import.meta.url), { recursive: true, force: true, maxRetries: 5 });
