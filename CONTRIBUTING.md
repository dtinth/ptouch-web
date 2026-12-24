# Contributing

You need Node.js 22.18 or newer and [pnpm](https://pnpm.io).

```sh
pnpm install
pnpm exec playwright install chromium
```

| Command               | What it does                                                       |
| --------------------- | ------------------------------------------------------------------ |
| `pnpm test`           | Runs the tests in Node.js and in Chromium, and watches for changes |
| `pnpm check`          | Checks format, lint and types                                      |
| `pnpm fix`            | Fixes format and lint                                              |
| `pnpm build`          | Builds the package into `dist`                                     |
| `pnpm smoke`          | Uses the built package the way an app would                        |
| `pnpm dev`            | Opens the test bench                                               |
| `pnpm dev:playground` | Opens the playground                                               |
| `pnpm build:pages`    | Builds the test bench (one HTML file) and the playground           |

- Set `CHROMIUM_PATH` to use your own Chromium.
- If an old corepack can't find `pnpm.cjs`, use `npx pnpm@12` instead of `pnpm`.

## How it fits together

```
src/protocol/     bitmaps in, bytes out, status messages back. No IO.
src/printer.ts    runs a job on any connection
src/connection.ts what a connection must provide
src/io/           Web Serial and WebUSB
src/virtual/      the printer's side of the protocol
test-bench/       a page for tests on a real printer
playground/       a page that prints images
scripts/          a smoke test for the package, and the drawing of docs/cut-test
```

- **`src/protocol`, `src/virtual` and the core know no browser and no Node.js.** `pnpm check` fails
  if they use either: `tsconfig.core.json` gives them no such types.
- **Facts need a source.** Put the section of Brother's manual, or a recording from a real printer,
  next to a new one. Add it to [the protocol notes](docs/protocol-notes.md) if it differs from the
  manual.
- **A bug in a real print** should become a test. Copy the test bench's report into the issue. It has
  everything that the printer said.

## Release

Releases come from the commit messages, by [release-please](https://github.com/googleapis/release-please).

1. Push to `main` with [conventional commits](https://www.conventionalcommits.org).
2. A pull request with the next version and its changelog opens, and stays up to date. Press **Approve
   workflows to run** on it if you want to see the checks there. They run again after the merge.
3. Merge it. After the checks pass, this makes the tag and the GitHub release, and publishes to npm.

| Commit                       | Next version, before 1.0 |
| ---------------------------- | ------------------------ |
| `fix: …`                     | 0.1.0 → 0.1.1            |
| `feat: …`, or `feat!: …`     | 0.1.0 → 0.2.0            |
| `docs: …`, `ci: …`, and such | No release               |

- **There is no npm token.** npm trusts `.github/workflows/release.yml` in this repository
  ([trusted publishing](https://docs.npmjs.com/trusted-publishers)). If you rename that file, tell npm.
- **If only the npm step fails**, run the failed job again. The tag and the release are already there.
- **A new trust ends after 2 days without a release.** Then remove it, and add it again:

  ```sh
  npx npm@latest trust list ptouch-web
  npx npm@latest trust revoke ptouch-web --id <id>
  npx npm@latest trust github ptouch-web --file release.yml --repo dtinth/ptouch-web --allow-publish
  ```
