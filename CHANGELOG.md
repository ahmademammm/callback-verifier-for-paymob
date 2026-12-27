# Changelog

Changes that matter to people using this project, newest first.

## Unreleased

### Added

- A quick start, a table of all 13 checks, a list of options and a troubleshooting section in the README.
- A Python example server, `examples/server.py`.
- `npm run example` to start the TypeScript example.
- This changelog.

### Changed

- The project is now called Callback Verifier for Paymob. It was first published as TrickyHook. The package name is `callback-verifier-for-paymob` and the command is `callback-verifier`.

## 0.1.0

First public version.

- `check` command that sends 13 test callbacks to a webhook over HTTP.
- `verifyCallback`, `verifyRedirect` and `matchesOrder`.
- `fakeCallback` and `buildScenarios` for your own tests.
- TypeScript example server.
