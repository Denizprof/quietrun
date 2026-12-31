<p align="center"><img src="docs/logo.svg" alt="QuietRun" width="330"></p>

<p align="center"><strong>Your AI agent doesn't need the noise. Just the signal.</strong></p>

QuietRun runs a development command, keeps every byte it prints, and hands you a short summary: what happened, which errors, and where. It works with fixed rules on your machine. No model, no account, no network access.

<p align="center"><img src="docs/demo.svg" alt="npm test prints about 300 lines; quietrun prints the two failures with their locations"></p>

The picture is generated from a real run by [`scripts/generate-demo.ts`](scripts/generate-demo.ts).

## Why

Coding agents read terminal output through their context window. A test run can print thousands of lines of progress bars, passed tests and repeated warnings around the three lines that matter. Cutting the output off with `tail` loses errors; asking a model to summarize it costs tokens and can invent things.

QuietRun sits between the command and the reader:

- **The exit code decides.** It is passed through unchanged, and a failed command is never reported as a success.
- **Nothing is lost.** Full stdout and stderr are stored separately, and the summary says where.
- **Nothing is made up.** Every line of a summary is a fixed label, a count, or text taken from the output. Unknown is shown as unknown, not as zero.

## Quick start

QuietRun needs Node.js 22.12 or newer. It is not on the npm registry yet, so install it from a checkout:

```sh
npm install
npm run build
npm install --global .
```

Then, in any project:

```sh
quietrun -- npm test
```

Once it is published, `npx quietrun -- npm test`, `npm install --save-dev quietrun` and `npm install --global quietrun` will work without a checkout.

## Usage

```sh
quietrun -- npm run build
quietrun -- pnpm -r test
quietrun -- pytest -q
quietrun -- cargo test
quietrun -- go test ./...
quietrun -- npx tsc --noEmit
quietrun --shell -- "npm run build && npm test"
```

Everything after `--` belongs to the command and is passed on as separate arguments, without a shell. Use `--shell` with one quoted string if you need pipes, `&&` or variables.

> **PowerShell:** the `.ps1` launchers that npm creates may swallow the first `--`. QuietRun therefore also accepts `quietrun npm test`; the first word that is not an option starts the command. Quote the delimiter (`quietrun '--' logs`) to run a program called `logs`, `config`, `skill`, `clean` or `help`. If script execution is disabled on your system, call `quietrun.cmd`.

| Option                   | Effect                                                         |
| ------------------------ | -------------------------------------------------------------- |
| `--minimal`, `--verbose` | Shorter or more detailed summary                               |
| `--no-compress`          | Print the output live; logs are still kept                     |
| `--json`                 | Print the result as JSON on stdout, and nothing else           |
| `--timeout <ms>`         | Terminate the command and its child processes (default: never) |
| `--shell`                | Run one command string through the system shell                |
| `--parser <name>`        | Skip detection                                                 |
| `--color`, `--no-color`  | Override color detection; `NO_COLOR` is respected              |

### Logs

```sh
quietrun logs                                  # recent runs
quietrun logs --last                           # latest summary again
quietrun logs --show <id>
quietrun logs --stdout last --lines 790-850    # full log, or part of it
quietrun logs --stderr <id> --raw              # exact bytes
quietrun logs --search "authentication failed" --status failed
quietrun clean --older-than 30d --dry-run
```

### Exit codes

The code of the command, whenever there is one. Otherwise 124 (timeout), 126 (cannot be executed), 127 (not found) or 128+N (ended by signal N). QuietRun's own failures: 2 (usage), 70 (internal), 73 (vault cannot be created; the command is not run), 78 (invalid configuration).

## Supported output

| Parser                             | Understands                                                                             |
| ---------------------------------- | --------------------------------------------------------------------------------------- |
| npm                                | errors and warnings of npm itself, install results, workspaces, plus all tools below    |
| pnpm                               | the same for pnpm, including interleaved `pnpm -r` output                               |
| Yarn                               | Classic and modern releases, `workspaces foreach --verbose`                             |
| Vitest, Jest, Mocha, `node --test` | counts, failed tests, messages, source locations                                        |
| pytest                             | counts including xfailed and xpassed, test IDs, assertions, collection errors, warnings |
| `go test`                          | packages, failed tests and subtests, panics, build errors                               |
| Cargo                              | test counts, panics, compiler errors and warnings                                       |
| TypeScript                         | plain and `--pretty` diagnostics                                                        |
| ESLint                             | the default format, with rules and totals                                               |
| Generic                            | stack traces (JavaScript, Python, Java), compiler-style errors, make, shell errors      |

The parser is chosen from the command (`npx tsc`, `python -m pytest` and `uv run pytest` are understood). For unknown commands, such as `make test`, the output itself is checked for these formats, with reduced confidence. If nothing fits, QuietRun shows the end of the output and the surroundings of lines that look like failures, and says that it did not recognize the cause.

## How it works

<p align="center"><img src="docs/pipeline.svg" alt="Processing sequence"></p>

Output is processed while it streams, with bounded memory. Errors are kept with their source location and context; identical ones are counted, but errors in different places are never merged. Details are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

### What the numbers mean

```
Output: 306 lines, 8 quoted · 9.4 KB → 467 B (95.1% smaller, est. 2,286 fewer tokens)
```

- `quoted`: distinct lines of the output that appear in the summary.
- `reduction = 1 − summary bytes / output bytes`. Both are UTF-8 bytes; the summary counts without the footer that shows these numbers.
- The token figure is an estimate, bytes ÷ 4. QuietRun contains no tokenizer, and real counts depend on the model.

The line above is from the run in the picture. For short output the summary can be larger than the original, and QuietRun says so.

### Overhead

Median of five runs with `npm run bench` on Windows 11, Node.js 26.13, Intel Core i5-10300H:

| Output          | Direct | Through QuietRun |
| --------------- | ------ | ---------------- |
| 100 lines       | 48 ms  | 268 ms           |
| 10,000 lines    | 53 ms  | 315 ms           |
| 1,000,000 lines | 237 ms | 4,284 ms         |

## Claude Code

The package contains a [skill](skills/quietrun/SKILL.md) that tells Claude Code when to use QuietRun, how to read its result, and to look at the log before changing code.

```sh
quietrun skill install            # this project: .claude/skills/quietrun
quietrun skill install --user     # all projects: ~/.claude/skills/quietrun
quietrun skill install --dry-run
quietrun skill validate
```

An existing skill that differs is never overwritten unless you pass `--force`, which keeps a backup. The skill does not pre-approve any commands, so Claude Code's permission rules keep applying. No MCP server is involved. QuietRun itself does not depend on Claude Code.

## Configuration

`.quietrun/config.json` in the project, `~/.quietrun/config.json` for all projects. The command line wins over the project, the project over the user file, and that over the defaults. Unknown or invalid settings are errors.

```json
{
  "verbosity": "normal",
  "maxSummaryLines": 120,
  "retention": { "maxAgeDays": 30 }
}
```

`quietrun config` shows what is in effect. All settings: [docs/CONFIGURATION.md](docs/CONFIGURATION.md).

## Security and privacy

- QuietRun makes no network requests and has no telemetry, background service or runtime dependency.
- API keys, tokens, passwords, credentials in URLs, private keys, and values of secret-looking environment variables are masked in summaries, JSON and metadata. This is pattern matching: it reduces accidents, it is not a guarantee.
- **Raw logs contain the original output, secrets included.** They are readable only by you (on systems with POSIX permissions) and ignored by Git. Do not share them unchecked. `"redaction": { "rawLogs": true }` masks them as well, at the price of byte-exactness.
- The environment is never stored.
- Command output is untrusted: control sequences are removed before display, patterns run in bounded time, and logs are never executed.

More in [SECURITY.md](SECURITY.md).

## Limitations

- Programs see a pipe instead of a terminal. Most then disable colors and progress bars; interactive programs and watch modes should be run directly.
- The order of lines _between_ stdout and stderr cannot be reconstructed.
- `go test -json`, custom reporters, and ESLint formats other than the default are treated as generic output.
- The Go and Cargo test fixtures were written from the documented formats. All others are recordings of the real tools.
- On Windows, a timeout ends the process tree without giving it a chance to clean up.
- If a background process keeps the output open after the command has exited, QuietRun stops listening after five seconds without output and says so.

Problems? See [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md).

## Development

```sh
npm install
npm test              # build, unit and integration tests
npm run check         # everything CI checks
npm run bench
```

Planned, not promised: `go test -json`, more test runners such as Playwright and RSpec, and Gradle and Maven. Contributions are welcome, see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
