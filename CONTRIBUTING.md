# Contributing

You need Node.js 22.18 or newer and [pnpm](https://pnpm.io).

```sh
pnpm install
pnpm exec playwright install chromium
```

| Command                 | What it does                                                       |
| ----------------------- | ------------------------------------------------------------------ |
| `pnpm test`             | Runs the tests in Node.js and in Chromium, and watches for changes |
| `pnpm check`            | Checks format, lint and types                                      |
| `pnpm fix`              | Fixes format and lint                                              |
| `pnpm build`            | Builds the package into `dist`                                     |
| `pnpm smoke`            | Uses the built package the way an app would                        |
| `pnpm dev`              | Opens the test bench                                               |
| `pnpm build:test-bench` | Builds the test bench into one HTML file                           |

Set `CHROMIUM_PATH` to use your own Chromium.

## How it fits together

```
src/protocol/     bitmaps in, bytes out, status messages back. No IO.
src/printer.ts    runs a job on any connection
src/connection.ts what a connection must provide
src/io/           Web Serial and WebUSB
src/virtual/      the printer's side of the protocol
test-bench/       a page for tests on a real printer
```

- **`src/protocol`, `src/virtual` and the core know no browser and no Node.js.** `pnpm check` fails
  if they use either: `tsconfig.core.json` gives them no such types.
- **Facts need a source.** Put the section of Brother's manual, or a recording from a real printer,
  next to a new one. Add it to [the protocol notes](docs/protocol-notes.md) if it differs from the
  manual.
- **A bug in a real print** should become a test. Copy the test bench's report into the issue. It has
  everything that the printer said.
