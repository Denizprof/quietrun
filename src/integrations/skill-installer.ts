import { constants, copyFile, lstat, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { errorCode, errorMessage, QuietRunError } from '../core/errors.js';
import { writeFileAtomic } from '../utils/filesystem.js';
import { bundledSkill } from './skill-locations.js';
import { SKILL_FILE, validateSkill } from './skill-validator.js';

export interface InstallOutcome {
  action: 'created' | 'replaced' | 'unchanged';
  file: string;
  backup: string | null;
}

async function readExisting(file: string): Promise<string | null> {
  try {
    if (!(await lstat(file)).isFile()) {
      throw new QuietRunError('skill', `${file} exists but is not a regular file`);
    }
    return await readFile(file, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return null;
    throw error;
  }
}

const normalize = (text: string): string => text.replace(/\r\n/g, '\n');

export async function installSkill(
  directory: string,
  options: { dryRun: boolean; force: boolean },
  source: string = bundledSkill(),
): Promise<InstallOutcome> {
  const { problems } = await validateSkill(source);
  if (problems.length > 0) {
    throw new QuietRunError('skill', `The bundled skill is invalid: ${problems.join('; ')}`);
  }
  const content = await readFile(path.join(source, SKILL_FILE), 'utf8');
  const file = path.join(directory, SKILL_FILE);
  const existing = await readExisting(file);
  if (existing !== null && normalize(existing) === normalize(content)) {
    return { action: 'unchanged', file, backup: null };
  }
  if (existing !== null && !options.force) {
    throw new QuietRunError(
      'skill',
      `${file} already exists and differs from the bundled skill; it was not changed`,
      'Use --force to replace it. A backup of the current file will be kept.',
    );
  }
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 17);
  const backup = existing === null ? null : `${file}.${stamp}.bak`;
  if (!options.dryRun) {
    try {
      await mkdir(directory, { recursive: true });
      if (backup !== null) await copyFile(file, backup, constants.COPYFILE_EXCL);
      await writeFileAtomic(file, content);
    } catch (error) {
      throw new QuietRunError('skill', `Cannot install the skill: ${errorMessage(error)}`);
    }
    const installed = await validateSkill(directory);
    if (installed.problems.length > 0) {
      const details = installed.problems.join('; ');
      throw new QuietRunError('skill', `The installed skill is invalid: ${details}`);
    }
  }
  return { action: existing === null ? 'created' : 'replaced', file, backup };
}
