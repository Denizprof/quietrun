# Architecture

<p align="center"><img src="architecture.svg" alt="Module structure"></p>

`core/orchestrator.ts` is the only module that knows all others. It creates the run in the vault, starts the command, connects its streams to the logs and to the engine, and turns the outcome into a `RunResult` (`core/result.ts`). The CLI is a thin layer on top of it; `src/index.ts` exports the same function for programs.

## Rules that shape the code

**The result of the command outranks everything else.** Parser errors, a full disk or a failing summary become notes. They never change the exit code and never delete logs. The one exception comes first: if the vault cannot be created, the command is not started at all, because its logs would be lost.

**Raw data and analysis are separate.** Each stream is written to its log as the original bytes. The analysis works on a copy: lines limited to 4,096 characters, without control sequences, with secrets masked. A mistake in the analysis cannot damage the log.

**Masking happens early.** Secrets are masked as soon as a line is complete, before parsers, excerpts or JSON see it. No later stage has to remember to do it.

**Memory is bounded.** Awaiting each write pauses the pipe of the command. Recognizers store at most 200 errors and 200 warnings each and 40 lines of context per entry; what exceeds that is counted and reported.

**Null means unknown.** `failed: 0` was reported by the tool; `failed: null` was not reported. For example, `go test` without `-v` does not say how many tests passed.

## Parsers

A _recognizer_ understands the output of one tool. It receives lines, returns whether a line is its own, and finally reports counts, diagnostics and facts. A _parser_ is an ordered list of recognizers, optionally with a _router_ that separates the output of workspace packages. The first recognizer to accept a line owns it; the generic one is last and never claims to know the tool.

Every combination of stream and package gets its own recognizers. Interleaved output, as in `pnpm -r test`, therefore cannot mix up two packages.

To add a tool:

1. Write a recognizer that extends `BaseRecognizer` in `src/parsers/<tool>/`.
2. Add it to `src/parsers/registry.ts`, and its executable to `src/parsers/detector.ts`.
3. Record real output as a fixture and test against it.

The engine, the vault and the CLI do not change.

Regular expressions run on untrusted text. Anchor them, avoid nested quantifiers, and rely on the hostile-input test in `tests/unit/engine.test.ts`.

## Confidence

| Value  | Meaning                                                              |
| ------ | -------------------------------------------------------------------- |
| high   | The command named the tool, and its format was recognized            |
| medium | Only the output identified the tool, or a known tool printed nothing |
| low    | Unknown command, or output that does not match the expected format   |

`partial` is set when the outcome is not fully explained: a failure without a recognized error, binary output, an incomplete capture, or a failed parser.

## Starting processes

Commands are started without a shell. On Windows, `npm` and most other tools are batch files, which only `cmd.exe` can run and which parse their arguments a second time. `process/windows-command.ts` finds the file through `PATH` and `PATHEXT` and escapes the arguments for both passes. The current directory is not searched implicitly, so a repository cannot replace `npm` with its own `npm.cmd`.

On Ctrl+C the terminal signals the command directly; QuietRun stays alive to finish the logs. A second Ctrl+C ends the process tree. Signals sent to QuietRun alone are forwarded.

Child processes receive `QUIETRUN_RUN_ID`. A QuietRun that finds this variable passes the command through without capturing it again, so nested use does no harm.

## Vault

```
.quietrun/
  .gitignore         excludes runs/
  config.json        optional, written by you
  runs/<id>/
    stdout.log
    stderr.log
    summary.md
    summary.json     the same object as --json
    metadata.json
```

Run IDs consist of a UTC timestamp and random digits, and sort by time. `metadata.json` is written before the command starts, so a crash leaves a run marked `incomplete`. It is replaced atomically at the end. Nothing is deleted without `quietrun clean`.
