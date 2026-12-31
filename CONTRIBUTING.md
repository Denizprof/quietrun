# Contributing

You need Node.js 22.18, 24 or newer; the development scripts are TypeScript files that Node.js runs directly. The published package supports 22.12 and newer.

```sh
npm install
npm run check
```

`npm run check` does what CI does: types, lint, formatting, tests, and validation of the skill, the images and the package. `npm run format` fixes the formatting. `npm run demo` recreates the picture in the README from a real run.

## Parsers

Most contributions concern the output of some tool. Please start with a recording:

1. Save the real stdout and stderr of the tool as `tests/fixtures/<tool>/<case>.stdout.log` and `.stderr.log`. Remove user names, paths and secrets.
2. Describe the expected result in `tests/unit/parsers.test.ts`.
3. Change the recognizer.

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains how recognizers work and how to add one.

## Ground rules

- Never report a success that the exit code does not confirm, or a value that the output does not contain. Unknown is `null`.
- Prefer showing a line too many to hiding an error.
- No network access, no telemetry, and no runtime dependency without a very good reason.
- Fix bugs together with a test that fails without the fix.
- Update the documentation and `CHANGELOG.md` with the behavior.
