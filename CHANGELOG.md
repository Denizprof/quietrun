# Changelog

This project follows [Semantic Versioning](https://semver.org). The JSON output carries its own `schemaVersion`.

## 0.1.0 (unreleased)

First version.

- Runs commands with separate, complete logs, and passes their exit code through.
- Summaries for npm, pnpm, Yarn, Vitest, Jest, Mocha, `node --test`, pytest, `go test`, Cargo, TypeScript and ESLint, with a generic fallback.
- Masks likely secrets and removes control sequences.
- `logs`, `config`, `clean` and `skill` commands, and JSON output.
- Claude Code skill with an installer.
