import type { ParserChoice } from '../core/configuration.js';
import { CargoRecognizer } from './cargo/cargo-parser.js';
import { EslintRecognizer } from './eslint/eslint-parser.js';
import { GenericRecognizer } from './generic/generic-parser.js';
import { GoTestRecognizer } from './go/go-test-parser.js';
import { JestRecognizer } from './javascript/jest.js';
import { MochaRecognizer } from './javascript/mocha.js';
import { NodeTestRecognizer } from './javascript/node-test.js';
import { VitestRecognizer } from './javascript/vitest.js';
import { NpmRecognizer, npmRouter } from './npm/npm-parser.js';
import { PnpmRecognizer, pnpmRouter } from './pnpm/pnpm-parser.js';
import { PytestRecognizer } from './pytest/pytest-parser.js';
import type { ParserDefinition, Recognizer } from './types.js';
import { TypeScriptRecognizer } from './typescript/typescript-parser.js';
import { YarnRecognizer, yarnRouter } from './yarn/yarn-parser.js';

/** Tools that package scripts and unknown wrappers commonly run. */
const commonTools = (): Recognizer[] => [
  new VitestRecognizer(),
  new JestRecognizer(),
  new MochaRecognizer(),
  new NodeTestRecognizer(),
  new TypeScriptRecognizer(),
  new EslintRecognizer(),
  new PytestRecognizer(),
  new GoTestRecognizer(),
  new CargoRecognizer(),
];

/**
 * The order of recognizers matters: the first one to accept a line owns it. The
 * generic recognizer is always last and sees only what nobody else understood.
 */
const DEFINITIONS: readonly ParserDefinition[] = [
  {
    id: 'npm',
    recognizers: () => [new NpmRecognizer(), ...commonTools(), new GenericRecognizer()],
    router: npmRouter,
  },
  {
    id: 'pnpm',
    recognizers: () => [
      ...commonTools(),
      new PnpmRecognizer(),
      new NpmRecognizer(),
      new GenericRecognizer(),
    ],
    router: pnpmRouter,
  },
  {
    id: 'yarn',
    recognizers: () => [
      ...commonTools(),
      new YarnRecognizer(),
      new NpmRecognizer(),
      new GenericRecognizer(),
    ],
    router: yarnRouter,
  },
  { id: 'pytest', recognizers: () => [new PytestRecognizer(), new GenericRecognizer()] },
  { id: 'go', recognizers: () => [new GoTestRecognizer(), new GenericRecognizer()] },
  { id: 'cargo', recognizers: () => [new CargoRecognizer(true), new GenericRecognizer()] },
  { id: 'typescript', recognizers: () => [new TypeScriptRecognizer(), new GenericRecognizer()] },
  { id: 'eslint', recognizers: () => [new EslintRecognizer(), new GenericRecognizer()] },
  {
    id: 'generic',
    recognizers: () => [...commonTools(), new NpmRecognizer(), new GenericRecognizer()],
  },
];

const BY_ID = new Map<ParserChoice, ParserDefinition>(
  DEFINITIONS.map((entry) => [entry.id, entry]),
);

export function getParser(id: ParserChoice): ParserDefinition {
  const definition = BY_ID.get(id);
  if (!definition) throw new Error(`No parser is registered for "${id}"`);
  return definition;
}

export function listParsers(): ParserChoice[] {
  return [...BY_ID.keys()];
}
