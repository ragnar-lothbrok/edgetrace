# Contributing to edgetrace

Thanks for wanting to help. Bug reports, platform corrections and code are all welcome. edgetrace is open source under the [MIT licence](LICENSE), and anything you contribute is released under the same licence.

## The most useful report

edgetrace is a model of three platforms, so the most valuable thing you can send is a case where the model is wrong. Open an issue with:

- the platform,
- the rule lines or the `vercel.json` part, cut down to the smallest version that shows it,
- the request: URL, and any headers, cookies or country that matter,
- what edgetrace said, and what the platform really did on a deploy,
- a link to the platform's docs, if they cover it.

## What you need

- Node.js 22.18 or later. The tests run the TypeScript sources directly.
- npm, which comes with Node.js.
- git.

## Set up

```sh
git clone https://github.com/ragnar-lothbrok/edgetrace.git
cd edgetrace
npm ci
```

## Run the checks

```sh
npm test            # every test
npm run typecheck   # TypeScript in strict mode
npm run build       # command line and library, in dist/
npm run build:web   # web page and docs, in site/
```

CI runs these four on every pull request. There is no separate lint step.

One file at a time is quicker while you work:

```sh
node --test test/netlify.test.ts
```

| Test file | What it covers |
| --- | --- |
| `test/cloudflare.test.ts`, `test/netlify.test.ts`, `test/vercel.test.ts` | Each platform, starting from the examples in its docs |
| `test/trace.test.ts` | Loops, long chains, other hosts, test files and exit codes |
| `test/readme.test.ts` | Runs the README examples as they are written |
| `test/netlify-toml.test.ts` | `netlify.toml` redirects and headers, from the examples in the Netlify docs |
| `test/netlify-both.test.ts` | A `_redirects` file next to a `netlify.toml`, and rules for visitors with a role |
| `test/workers.test.ts` | Cloudflare Workers `html_handling` and `not_found_handling`, from the tables in the docs |
| `test/vercel-bulk.test.ts` | Vercel bulk redirects in CSV, JSON and JSONL |
| `test/compare.test.ts` | Old rules against new, and the script behind the GitHub Action |
| `test/web.test.ts` | The signal board, page titles and descriptions, and the colour contrast of both themes |
| `test/cli.test.ts` | What the command line refuses, and that each option reaches the trace |
| `test/headers.test.ts` | `_headers` files for Cloudflare and Netlify, from the examples in their docs |
| `test/list.test.ts` | URL lists, sitemaps, starter tests, and the command line options around them |
| `test/share.test.ts` | Links made by the web page |
| `test/docs.test.ts` | Keeps the pages and diagrams in `docs/`, the version and the changelog in step with the code |

To try the web page or the docs, run `npm run build:web` and serve the `site` folder with any static file server.

## Code layout

- `src/cloudflare.ts`, `src/netlify.ts` and `src/vercel.ts` each parse one platform's file and decide one response.
- `src/trace.ts` follows a request from response to response. `src/analyze.ts` finds rules that are never reached.
- `src/netlify-toml.ts` reads `netlify.toml`, and `src/headers.ts` reads `_headers` files and adds response headers to a trace.
- `src/workers-assets.ts` finds the file that answers a path on Cloudflare Workers.
- `src/vercel-bulk.ts` reads Vercel bulk redirects, and `src/compare.ts` compares two traces.
- `src/testfile.ts`, `src/list.ts` and `src/cli.ts` are the test runner, URL lists and the command line.
- `web/` is the web page, and `docs/` is the docs site. Both use the same code from `src/`.

The README has the full table.

## Diagrams

The pictures in the README are `docs/diagrams/*.drawio.svg`. Open one in [draw.io](https://app.diagrams.net/), change it and save it under the same name: the file is both the picture and its source. A test checks that the data model still names every structure and field in the code.

## Conventions

**Behaviour comes from a source.** A matching rule is taken from the platform's docs or its open source code. Add the link to `src/docs.ts` and pass it with the message, so users can check it.

**Never guess.** If the docs do not say what happens, mark the rule as unsupported, or say in a note what edgetrace assumed. A wrong answer that looks sure is worse than no answer.

**Keep platforms apart.** A fix for one platform must not change another. They only share the rule model in `src/types.ts` and small helpers in `src/util.ts`.

**Code style.**

- TypeScript in strict mode, ES modules, relative imports with the `.ts` ending.
- Only syntax that Node.js can strip: no enums, namespaces or parameter properties.
- No new runtime dependencies without discussing it first. There are two today: a path pattern library and a TOML reader.
- The core must run in a browser. Only `src/cli.ts` may use Node.js modules.
- Text that users read is plain and short. It says what happened and what to do about it.

**Tests.**

- A change in behaviour comes with a test. For platform behaviour, start from an example in the platform's docs and name the page in a comment.
- Do not weaken a test to make a change pass. If a test is wrong, say why in the pull request.
- If you change an option, a field or an example, update the README and `docs/`. `test/readme.test.ts` and `test/docs.test.ts` will tell you when they are out of step.

**Commits.** One change per commit. The subject is a short sentence in the imperative, starting with a capital letter and with no full stop, such as `Handle Netlify wildcard loop check`. No prefixes or tags are needed.

## Sample data

Use invented data only, in tests, examples, issues and docs.

- Hosts: `example.com`, `example.org`, or names the platform docs use.
- Never real personal data, such as names, addresses or account IDs.
- Never secrets: no tokens, keys, cookies from a real session, or `.env` files.
- If you report a bug from a real site, replace its hosts and paths with made-up ones before posting.

## Propose a change

1. For anything larger than a small fix, open an issue first, so we can agree on the approach.
2. Fork the repository and create a branch from `main`.
3. Make the change, with tests and docs.
4. Run the four checks above.
5. Open a pull request. Say what changes for a user, and link the platform docs your change is based on.

A reviewer will look at these things:

- Is the behaviour backed by a source, and is the source linked?
- Is there a test that fails without the change?
- Does anything that cannot be modelled say "unsupported" and not guess?
- Are the other platforms untouched?
- Are the README and docs still true?
- Is the sample data invented?

## Security

Please do not post the details of a security problem in a public issue. Open an issue that only says you have a security report, and the maintainer will arrange a private way to share it.
