/** The programmatic interface. The command line is a thin layer on top of `run`. */
export { run, type RunOptions, type RunReport } from './core/orchestrator.js';
export {
  DEFAULTS,
  loadConfiguration,
  type Configuration,
  type LoadedConfiguration,
} from './core/configuration.js';
export { QuietRunError, type ErrorCategory } from './core/errors.js';
export type * from './core/result.js';
export { summaryText, type SummaryLine } from './engine/summary-builder.js';
export { classifyCommand } from './parsers/detector.js';
