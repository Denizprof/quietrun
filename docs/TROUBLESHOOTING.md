# Troubleshooting

**"Command not found", although the command works in my shell.**
Aliases, functions and built-ins such as `cd`, or `dir` on Windows, exist only inside a shell. Use `quietrun --shell -- "..."`. Scripts in the current directory need a path: `./build.cmd`.

**The summary says "low confidence" or "partial interpretation".**
The output did not match a known format, often because of a custom reporter. The exit code is still right. Read the log with `quietrun logs --stdout last`, or name the format with `--parser`. If the tool is listed as supported, please report the output as a bug, without secrets.

**`quietrun logs` finds nothing.**
Runs are stored in the directory in which the command was started. Change to that directory, or set `storageDir` to an absolute path in the user file.

**"Cannot create the log vault", exit code 73.**
The directory is not writable or the disk is full. The command was not run.

**The colors of the command are gone.**
Its output goes to a pipe, so most programs turn colors off. QuietRun would remove them anyway. Raw logs keep them if you force them, for example with `FORCE_COLOR=1`.

**The command seems to hang.**
It may be waiting for input, with the question in the captured output. Run it directly, or use its non-interactive option, such as `npx --yes`. `--timeout` limits the damage in automation.

**A line contains `[redacted]` that is not a secret.**
Set `"redaction": { "summaries": false }` in the project configuration, or read the original with `quietrun logs --stdout last --raw`.

**In PowerShell, `quietrun -- logs` lists runs instead of running `logs`.**
PowerShell removed the `--`. Quote it: `quietrun '--' logs`.

**PowerShell says that `quietrun.ps1` cannot be loaded because running scripts is disabled.**
The execution policy blocks npm's PowerShell launcher. Call `quietrun.cmd` instead; it does the same.

**A run is listed as "incomplete".**
QuietRun was killed before it could finish. The logs up to that point are available.
