# Configuration

QuietRun reads two optional files:

- project: `.quietrun/config.json` in the current directory (parent directories are not searched)
- user: `~/.quietrun/config.json`

Precedence, highest first: command line, project, user, defaults. Nested objects are merged. Unknown settings and invalid values stop QuietRun with exit code 78 before the command is run.

| Setting                | Default       | Meaning                                                                                                                |
| ---------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `storageDir`           | `".quietrun"` | Where runs are stored. Relative paths start at the current directory. A project file cannot point outside the project. |
| `verbosity`            | `"normal"`    | `"minimal"`, `"normal"` or `"verbose"`                                                                                 |
| `compress`             | `true`        | `false` prints the output live, like `--no-compress`. Ignored with `--json`.                                           |
| `maxSummaryLines`      | `120`         | Approximate limit for errors, warnings and excerpt together (10 to 5000)                                               |
| `color`                | `"auto"`      | `"auto"`, `"always"` or `"never"`                                                                                      |
| `parser`               | `"auto"`      | `"npm"`, `"pnpm"`, `"yarn"`, `"pytest"`, `"go"`, `"cargo"`, `"typescript"`, `"eslint"` or `"generic"`                  |
| `timeoutMs`            | `null`        | Terminate commands after this time. `null`: never.                                                                     |
| `redaction.summaries`  | `true`        | Mask likely secrets in everything QuietRun displays, and in stored summaries and metadata                              |
| `redaction.rawLogs`    | `false`       | Also mask raw logs. They are then no longer byte-exact, and binary output is left out.                                 |
| `retention.maxAgeDays` | `null`        | Default for `quietrun clean`                                                                                           |
| `retention.maxRuns`    | `null`        | Default for `quietrun clean`                                                                                           |

`retention` never deletes anything by itself. It only defines what `quietrun clean` removes when it is called without criteria.

## Verbosity

|         | errors | context lines per error | warnings   | excerpt lines |
| ------- | ------ | ----------------------- | ---------- | ------------- |
| minimal | 3      | 3                       | count only | 10            |
| normal  | 10     | 12                      | 5          | 30            |
| verbose | 50     | 40                      | 50         | 100           |

An excerpt appears only when no parser can explain the result. For failed commands it can grow to twice this size, to include the surroundings of lines that look like failures. Output of up to 40 lines is shown completely in that case.
