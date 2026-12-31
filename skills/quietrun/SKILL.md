---
name: quietrun
description: Runs noisy development commands (test suites, builds, type checks, linters, dependency installs) through the QuietRun CLI, which returns a short deterministic summary and keeps the complete output on disk. Use when a command is likely to print more than about 50 lines, such as npm test, pytest, cargo test, go test, tsc or a full build, or when the user asks to use quietrun or to look at a previous run.
license: MIT
compatibility: Requires the quietrun CLI and Node.js 22.12 or newer.
---

# QuietRun

QuietRun runs a command, stores its full stdout and stderr, and prints only what matters: status, counts, errors with their source locations, and where the logs are. It uses fixed rules, not a language model.

## When to use it

Use it for commands that usually print a lot: test suites, builds, type checks, lint runs, dependency installs.

Run the command directly instead when:

- it prints little (`git status`, `ls`, `node --version`),
- you need its exact output (`cat`, `git diff`, anything you parse or pipe),
- it is interactive, or runs until stopped (dev servers, watch mode),
- it already runs QuietRun, for example an npm script that calls `quietrun`. Never wrap `quietrun` in `quietrun`.

## Run a command

```sh
quietrun -- npm test
quietrun -- pytest -q tests/api
quietrun --verbose -- cargo test
quietrun --shell -- "npm run build && npm test"
```

Everything after `--` is passed on unchanged. Pipes, `&&` and redirections need `--shell` with one quoted string. If `quietrun` is not on the PATH but is a dependency of the project, use `npx --no-install quietrun -- npm test`. If it is not installed at all, run the command directly and tell the user; do not install it unasked.

In PowerShell, use `quietrun.cmd` if running scripts is disabled.

Useful options: `--minimal`, `--verbose`, `--json`, `--timeout <ms>`.

## Read the result

1. **Status first.** The first line says SUCCEEDED, FAILED, TERMINATED, INTERRUPTED, TIMED OUT or NOT STARTED. It comes from the exit code, which QuietRun also passes through. Only SUCCEEDED means that the command succeeded. A short summary is not evidence of success.
2. **Notes.** Lines starting with `Note:` report contradictions, missing details and incomplete captures. Take them into account.
3. **Parser line.** `low confidence` or `partial interpretation` means that QuietRun did not fully understand the output. Read the log before drawing conclusions.
4. **Counts.** "not reported" means unknown, not zero.

Report only what the summary or the log states. If something is missing, look it up in the log; do not guess.

## When a command fails

1. Read every listed error and its source location. `stdout.log:812` below an error is its line number in the stored log.
2. If the cause is not clear, or errors are "not shown", read the log around that line:

   ```sh
   quietrun logs --stdout last --lines 790-850
   quietrun logs --stderr last
   quietrun logs --search "text to find"
   ```

3. Open the affected source file. Only then change code.
4. Run the same command again to confirm the fix.

- **INTERRUPTED, TERMINATED or TIMED OUT:** the results are partial. Tests that are not listed may not have run. Do not report them as passed.
- **NOT STARTED:** the command does not exist or cannot be executed. Fix the command or the environment, not the code.
- **Unrecognized output:** the summary shows an excerpt. Read the log, or run the command without QuietRun.

## Stored runs

```sh
quietrun logs --list
quietrun logs --show <run-id>
quietrun logs --stdout <run-id>
```

Logs live in `.quietrun/runs/` in the directory where the command ran. They may contain secrets that are masked in summaries, so do not use `--raw`, copy or commit them unless the user asks.
