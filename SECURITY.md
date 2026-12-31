# Security

## Reporting a vulnerability

Please use "Report a vulnerability" in the Security tab of the repository, not a public issue. Describe the version, the operating system and how to reproduce the problem. Do not include real secrets.

Fixes are made for the latest release.

## Model

QuietRun runs the command you give it, with your permissions. It does not sandbox it. What it does protect against:

| Threat                                               | Measure                                                                                                                                                                                                                                            |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Secrets in summaries that reach an agent or a CI log | Lines are masked before anything else processes them. Known token formats, assignments to secret-looking names, authorization headers, cookies, credentials in URLs, private keys, and values of secret-looking environment variables are covered. |
| Secrets in stored metadata                           | Arguments are masked. The environment is never stored.                                                                                                                                                                                             |
| Output that manipulates the terminal                 | Escape sequences, control characters and bidirectional overrides are removed, unless `--raw` is used.                                                                                                                                              |
| Output designed to exhaust memory or time            | Lines, contexts and collections are bounded, and so are regular expressions.                                                                                                                                                                       |
| Command injection                                    | Commands start without a shell. Arguments for Windows batch files are escaped for both passes of `cmd.exe`; what cannot be represented is refused.                                                                                                 |
| A repository that shadows tools or redirects logs    | On Windows the current directory is not searched for programs. A project configuration cannot store logs outside the project.                                                                                                                      |
| Run IDs that point elsewhere                         | IDs must match a strict format, and symbolic links are refused.                                                                                                                                                                                    |

## What it does not do

- **Raw logs are not masked by default.** They hold the exact output and may contain secrets. A masked summary does not make them safe to share. Directories are created with mode 0700 and files with 0600; on Windows they inherit the permissions of the parent directory. `redaction.rawLogs` masks them too.
- Masking relies on patterns. A secret without a recognizable form or name is not detected.
- A command can print text that looks like test results. QuietRun reports what it finds; only the exit code is authoritative.

QuietRun opens no network connections and has no runtime dependencies.
