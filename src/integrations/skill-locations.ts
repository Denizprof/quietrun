import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SKILL_NAME = 'quietrun';

/** The skill shipped with this package. */
export function bundledSkill(): string {
  return fileURLToPath(new URL(`../../skills/${SKILL_NAME}`, import.meta.url));
}

/** Where Claude Code discovers skills for a project or for all projects of a user. */
export function skillDirectory(scope: 'project' | 'user', cwd: string): string {
  return path.join(scope === 'user' ? homedir() : cwd, '.claude', 'skills', SKILL_NAME);
}
