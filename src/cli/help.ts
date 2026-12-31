import type { Subcommand } from './arguments.js';

const MAIN = `QuietRun runs a command, keeps its complete output, and prints a short summary.

Usage:
  quietrun [options] -- <command> [args...]
  quietrun logs | config | skill | clean [options]

Options:
  --minimal          Shorter summary
  --verbose          More errors, warnings and context
  --no-compress      Print the output live instead of summarizing it; logs are still kept
  --json             Print the result as JSON on stdout
  --timeout <ms>     Terminate the command after this many milliseconds (default: never)
  --shell            Run a single command string through the system shell
  --parser <name>    Skip detection: npm, pnpm, yarn, pytest, go, cargo, typescript,
                     eslint, generic
  --color, --no-color
  -V, --version
  -h, --help

Commands:
  logs               List, inspect and search stored runs
  config             Show the effective configuration
  skill              Install or validate the Claude Code skill
  clean              Delete old runs

Exit codes:
  The exit code of the command is passed through. Without one, QuietRun uses
  124 (timeout), 126 (cannot be executed), 127 (not found) and 128+N (signal N);
  its own failures are 2 (usage), 70 (internal), 73 (log storage), 78 (configuration).

Examples:
  quietrun -- npm test
  quietrun --json -- pytest -q
  quietrun --shell -- "npm run build && npm test"
`;

const TOPICS: Record<Subcommand, string> = {
  help: MAIN,
  logs: `Usage: quietrun logs [action] [options]

Actions:
  --list                List recent runs (default)
  --last                Show the summary of the latest run
  --show <id>           Show the summary of a run
  --stdout [id]         Print the full stdout log (default: latest run)
  --stderr [id]         Print the full stderr log (default: latest run)
  --search <text>       Search all logs, ignoring case

Options:
  --lines <from-to>     With --stdout/--stderr: print only these lines
  --raw                 With --stdout/--stderr: exact bytes, without masking secrets or
                        removing control characters
  --status <status>     Only runs with this status, e.g. failed (list, search)
  --limit <n>           Maximum number of runs or matches (default: 20)
  --json                Machine-readable output (not for --stdout/--stderr)

<id> is a run ID from the list, or the word "last".
`,
  config: `Usage: quietrun config [--show] [--json]

Shows the effective configuration and the files it comes from.
Precedence: command line, project (.quietrun/config.json), user (~/.quietrun/config.json),
defaults.
`,
  skill: `Usage:
  quietrun skill install [--project | --user] [--dry-run] [--force]
  quietrun skill validate [path]

install   Copies the skill to .claude/skills/quietrun (--project, default) or
          ~/.claude/skills/quietrun (--user). An existing, different skill is only
          replaced with --force, and a backup is kept.
validate  Checks a skill directory or SKILL.md; by default the bundled and installed ones.
`,
  clean: `Usage: quietrun clean [--older-than <age>] [--keep <n>] [--dry-run]

Deletes stored runs. Runs are never deleted automatically.

  --older-than <age>    Runs older than this, e.g. 30d, 12h, 2w
  --keep <n>            All but the newest n runs
  --dry-run             Only list what would be deleted

Without criteria, the "retention" settings of the configuration apply.
`,
};

export function helpText(topic: Subcommand | null): string {
  return topic === null ? MAIN : TOPICS[topic];
}
