import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { errorCode, errorMessage } from '../core/errors.js';

export const SKILL_FILE = 'SKILL.md';

/** Fields defined by the Agent Skills specification (agentskills.io/specification). */
const FIELDS = ['name', 'description', 'license', 'compatibility', 'metadata', 'allowed-tools'];
const MAX_LINES = 500;

export interface SkillReport {
  file: string;
  exists: boolean;
  problems: string[];
}

type FrontMatter = Map<string, string | Map<string, string>>;

const unquote = (text: string): string => text.trim().replace(/^(["'])(.*)\1$/, '$2');

/** Parses the small part of YAML that skill front matter needs. Throws on anything else. */
export function parseFrontMatter(text: string): { fields: FrontMatter; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n([\s\S]*))?$/.exec(text);
  if (!match) throw new Error('must start with YAML front matter between "---" lines');
  const fields: FrontMatter = new Map();
  const lines = (match[1] ?? '').split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    const entry = /^([A-Za-z][\w-]*):(?:\s+(.*))?$/.exec(line);
    if (!entry) throw new Error(`front matter line ${index + 1} is not "key: value"`);
    const [, key = '', inline = ''] = entry;
    if (fields.has(key)) throw new Error(`front matter repeats "${key}"`);
    const block: string[] = [];
    while (/^\s+\S/.test(lines[index + 1] ?? '')) block.push((lines[++index] ?? '').trim());
    if (/^[>|][+-]?$/.test(inline.trim())) {
      fields.set(key, block.join(inline.startsWith('|') ? '\n' : ' '));
    } else if (inline === '' && block.length > 0) {
      const nested = new Map<string, string>();
      for (const item of block) {
        const pair = /^([\w.-]+):\s+(.+)$/.exec(item);
        if (!pair) throw new Error(`"${key}" must be a map of strings`);
        nested.set(pair[1] ?? '', unquote(pair[2] ?? ''));
      }
      fields.set(key, nested);
    } else {
      if (/^[^"'].*: /.test(inline)) throw new Error(`"${key}" contains ": " and must be quoted`);
      fields.set(key, unquote([inline, ...block].join(' ')));
    }
  }
  return { fields, body: match[2] ?? '' };
}

function checkText(fields: FrontMatter, key: string, max: number, required: boolean): string[] {
  const value = fields.get(key);
  if (value === undefined) return required ? [`"${key}" is required`] : [];
  if (typeof value !== 'string' || value === '') return [`"${key}" must be a non-empty string`];
  return value.length > max ? [`"${key}" has ${value.length} characters, the limit is ${max}`] : [];
}

export function checkSkill(text: string, directoryName: string): string[] {
  let parsed: ReturnType<typeof parseFrontMatter>;
  try {
    parsed = parseFrontMatter(text);
  } catch (error) {
    return [errorMessage(error)];
  }
  const { fields, body } = parsed;
  const problems = [
    ...checkText(fields, 'name', 64, true),
    ...checkText(fields, 'description', 1024, true),
    ...checkText(fields, 'compatibility', 500, false),
  ];
  for (const key of fields.keys()) {
    if (!FIELDS.includes(key)) problems.push(`"${key}" is not a field of the specification`);
  }
  const name = fields.get('name');
  if (typeof name === 'string') {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
      problems.push('"name" may only contain a-z, 0-9 and single hyphens between them');
    }
    if (name !== directoryName) {
      problems.push(`"name" is "${name}" but the directory is called "${directoryName}"`);
    }
  }
  if (fields.has('metadata') && !(fields.get('metadata') instanceof Map)) {
    problems.push('"metadata" must be a map of strings');
  }
  if (body.trim() === '') problems.push('the instructions are empty');
  const lines = text.split('\n').length;
  if (lines > MAX_LINES) problems.push(`has ${lines} lines, keep it below ${MAX_LINES}`);
  return problems;
}

/** Accepts a skill directory or the path of its SKILL.md. */
export async function validateSkill(target: string): Promise<SkillReport> {
  let file = target;
  try {
    if ((await stat(target)).isDirectory()) file = path.join(target, SKILL_FILE);
    const text = await readFile(file, 'utf8');
    return { file, exists: true, problems: checkSkill(text, path.basename(path.dirname(file))) };
  } catch (error) {
    const isMissing = errorCode(error) === 'ENOENT';
    const problem = isMissing ? 'file not found' : `cannot be read: ${errorMessage(error)}`;
    return { file, exists: !isMissing, problems: [problem] };
  }
}
