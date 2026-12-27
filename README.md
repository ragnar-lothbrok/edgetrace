# edgetrace

edgetrace shows which redirect or rewrite rule handles a request, and why the others did not. It reads a Cloudflare or Netlify `_redirects` file or a `vercel.json`, follows a made-up request through it one response at a time, and explains every rule on the way.

It is for people who look after redirects on a static site, docs site or single-page app, and want to know what a change will do before they deploy it. You can use it in the browser, on the command line, in CI, or as a library.

**Try it in the browser: https://ragnar-lothbrok.github.io/edgetrace/** (your rules stay on the page)

## The problem

`_redirects` and `vercel.json` files grow until nobody is sure what a new line will do. You usually find out after a deploy, when a page loops, a rule never fires, or a query string goes missing. The platforms also differ in ways that are easy to forget:

- Netlify needs `301!` to redirect a path where a file exists. Cloudflare ignores a line that has the `!`.
- `/blog/*` matches `/blog` on Netlify, but not on Cloudflare.
- `/about /about.html 301` loops on Cloudflare, because it strips `.html` again.

## Features

- **Hop by hop trace.** Each response on the way: the rule that matched, the status, and where the visitor goes next, up to the final URL.
- **Reasons for the misses.** A rule that nearly matched says why not: a trailing slash, letter case, a missing cookie, an existing file, or an earlier rule.
- **Checks on the rules file.** Lines the platform ignores, rules that can never be reached, redirect loops and chains of more than two redirects.
- **Tests for CI.** A JSON file of requests and expected outcomes. The exit code is non-zero when one fails.
- **Three platforms, chosen by you.** Cloudflare, Netlify and Vercel each have their own parser, because the same line can mean different things.
- **Request details.** Method, headers, cookies, the visitor's country, and the list of files on the site.
- **No guessing.** A rule that edgetrace cannot model gives the result `unsupported`, with the reason.
- **A web page with the same core.** Paste rules and edit a request. Nothing is uploaded.

The [docs](docs/index.html) cover the [command line](docs/cli.html), the [test file format](docs/test-file.html), [platform notes](docs/platforms.html) and the [library](docs/api.html). They are plain HTML files in `docs/`, shipped next to the web page.

## Requirements

- Node.js 20.12 or later, for the command line and the library. Working on the code needs Node.js 22.18 or later.
- Nothing for the web page. It runs in any current browser.

There are no accounts, API keys or services to set up. edgetrace never contacts a platform.

## Quick start

edgetrace is not on npm, so run it from GitHub:

```sh
npx github:ragnar-lothbrok/edgetrace trace public/_redirects /blog/faq --platform netlify
```

For these rules:

```
/blog/*     /journal/:splat   301
/blog/faq   /help             301
```

it prints:

```
warning: line 2: Never used: line 1 (/blog/*     /journal/:splat   301) matches everything this rule matches and comes first.
  https://docs.netlify.com/manage/routing/redirects/overview/

1. GET https://example.com/blog/faq
   ✓ line 1: /blog/*     /journal/:splat   301
       First rule whose path matches.
   - line 2: /blog/faq   /help             301
       Would also match, but line 1 comes first.
   => redirect 301 /journal/faq (line 1)
   ...
```

You always name the platform: `cloudflare`, `netlify` or `vercel`. edgetrace does not guess it, because the same `_redirects` line can mean different things.

To keep it in a project, install it pinned to a release and call it as `npx edgetrace`:

```sh
npm install --save-dev github:ragnar-lothbrok/edgetrace#v0.1.0
npx edgetrace --help
```

More options. Here `edgetrace` stands for either form:

```sh
# Cookies, headers and country
edgetrace trace vercel.json /dashboard -p vercel --cookie session=abc --country GB -H "Accept-Language: en-GB"

# Use the files you are about to deploy, since a file can win over a rule
edgetrace trace dist/_redirects /about -p cloudflare --dir dist

# Only look for mistakes in the rules file
edgetrace check dist/_redirects -p cloudflare --strict
```

`edgetrace --help` lists everything, and so does the [command line page](docs/cli.html) of the docs. `--json` works with each command.

### Configuration

There is no config file, and edgetrace reads no environment variables. Everything is a flag on the command line or a field in the test file. The one thing you must always give is the platform.

## Tests in CI

Say `public/_redirects` holds these rules. The `!` is needed because the site has an `/index.html`, which would otherwise win:

```
/           /anz              302!  Country=au,nz
/blog/*     /journal/:splat   301
```

Write down what should happen in `redirects.test.json`:

```json
{
  "platform": "netlify",
  "rules": "./public/_redirects",
  "files": ["/index.html"],
  "tests": [
    { "url": "/blog/hello", "expect": { "status": 301, "finalUrl": "/journal/hello", "redirects": 1 } },
    { "name": "home page in New Zealand", "url": "/", "country": "NZ", "expect": { "location": "/anz" } }
  ]
}
```

Then run it:

```sh
npx github:ragnar-lothbrok/edgetrace test redirects.test.json
```

In CI, the same command fails the job when a test fails:

```yaml
# .github/workflows/redirects.yml
name: Redirects
on: [push, pull_request]
jobs:
  redirects:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: npx --yes github:ragnar-lothbrok/edgetrace#v0.1.0 test redirects.test.json
```

Add `--strict` to fail on warnings too, such as rules that are never reached.

### Exit codes

| Code | `trace` | `test` | `check` |
| --- | --- | --- | --- |
| 0 | The request was traced | All tests passed | No errors in the rules file |
| 1 | A loop, too many redirects, or an unsupported rule | A test failed, or the rules file has an error | The rules file has an error |
| 2 | Wrong usage | Wrong usage | Wrong usage |

With `--strict`, warnings about the rules file also give 1 in `test` and `check`. Wrong usage covers things like an unknown option, a missing platform, a file that cannot be read, or a test file with a typo in a field name.

### Test file fields

What you can expect:

| Field | Meaning |
| --- | --- |
| `outcome` | `pass-through`, `rewrite`, `redirect`, `loop`, `too-many-redirects` or `unsupported` |
| `status`, `location`, `rule` | First response: its status, `Location` header, and the rule behind it, such as `"line 3"` or `"redirects[0]"` |
| `finalUrl`, `finalStatus` | Where the visitor ends up. Start `finalUrl` with `/` to ignore the host |
| `target` | The file, path or URL that answers the last request |
| `redirects` | Number of redirects on the way |
| `headers` | Response headers added by `vercel.json` |

A test can also set `method`, `headers`, `cookies` and `country`. Next to `platform`, `rules` and `tests`, the file can set:

| Field | Default | Meaning |
| --- | --- | --- |
| `files` | not known | Paths of the deployed files |
| `hosts` | none | Other hosts served by the same rules |
| `htmlHandling` | `"auto"` | Cloudflare Workers `html_handling`: `"auto"` or `"none"` |
| `maxRedirects` | 20 | Redirects to follow before giving up with `too-many-redirects` |
| `longChain` | 2 | Warn when a request goes through more redirects than this |

Unknown fields are an error, so a typo cannot pass quietly. There are complete examples in [examples](examples), and a JSON Schema for editors in [docs/test-file.schema.json](docs/test-file.schema.json).

## What it covers

| | Cloudflare | Netlify | Vercel |
| --- | --- | --- | --- |
| File | `_redirects` (Pages, Workers static assets) | `_redirects` | `vercel.json` |
| Matching | splats, placeholders | splats, placeholders, query, domain | path patterns, regex |
| Conditions | none on this platform | country, language, cookie | `has`, `missing` |
| Files on the site | `.html` stripping, 404 page, single-page app fallback | a file wins unless the rule has `!` | files come after redirects, before rewrites |
| Also | rule limits, ignored lines | rewrites to the same path | `headers`, `cleanUrls`, `trailingSlash` |

It also reports redirect loops, chains of more than two redirects, and rules that an earlier rule always hides.

### Not supported

When one of these could decide a request, the result is `unsupported` and a test fails unless it expects that. edgetrace does not guess.

- **Netlify:** `netlify.toml`, `Role` conditions, unknown conditions, `*` or placeholders that fill only part of a segment, and status codes the docs do not describe. The docs list 200, 301, 302 and 404, and say 307 is not supported.
- **Vercel:** `routes`, `builds`, rules with other fields such as `env` or `transforms`, and destinations that are objects. `bulkRedirectsPath` and `proxy` give a warning and are left out.
- **Cloudflare:** the `force-trailing-slash` and `drop-trailing-slash` modes, and Workers `not_found_handling`.

`_headers` files, functions, middleware, edge functions and dashboard rules are not read at all. They can run before your rules and change the result.

## A model, not the real thing

edgetrace does not run your site and does not talk to Cloudflare, Netlify or Vercel. It is a model of how each one handles rules, built from public docs and open source code. The request is made up too: you describe the URL, headers, cookies and country, and nothing is sent anywhere. Treat a trace as a careful prediction, and check rules that matter on a preview deploy.

## Known limits

These are the places where the docs are silent or disagree with published code:

- **After a rewrite**, Netlify and Vercel docs do not say whether other rules are checked for the new path. edgetrace stops there and says so. Cloudflare documents that it stops.
- **Netlify query rules:** the docs say a rule with `id=:id` matches only when no other parameters are present. Netlify's local matcher also accepts extra ones. edgetrace follows the docs.
- **Netlify cookie names:** the docs say letter case is ignored. The local matcher does not ignore it. edgetrace follows the docs and adds a note when it matters.
- **Netlify wildcard redirects** such as `/* /new/:splat 301` are skipped for a request that is already under `/new`, and later rules are not checked. The docs only say that looping rules are ignored. The details come from Netlify's local matcher.
- **Netlify Pretty URLs** redirects are not simulated.
- **Vercel `has` values:** edgetrace needs a pattern to match the whole value. The docs do not say so, and you get a note when part of a value matches.
- **Cloudflare `/ /index.html 200`** is a valid rule and is never reported as a loop. Cloudflare's own parser ignores it while HTML handling is on, and edgetrace tells you that. See [workers-sdk issue 11824](https://github.com/cloudflare/workers-sdk/issues/11824). Use `--html-handling none` if your Worker has that setting.
- **Cloudflare line length:** the docs say 1,000 characters and the published parser allows 2,000. You get a warning above 1,000.
- **Hidden rules** are reported only when edgetrace can prove it, so some may be missed.
- **Vercel patterns** use `path-to-regexp` 6.1.0, the version Vercel's own code uses. `npm audit` flags it because some patterns can make it slow. Do not run edgetrace on rules from people you do not trust.

## Where the rules come from

Each platform's behaviour was taken from its docs and open source code in December 2026. The links are in [src/docs.ts](src/docs.ts) and appear next to each message. The unit tests start from the examples in those docs. Before v0.1.0 the results were also compared with the platforms' published matching code on generated rules, outside this repo. That code is not included here, and the platforms' live servers were not tested. If a platform does something else for you, please open an issue with the rule and the request.

## Use it as a library

```sh
npm install github:ragnar-lothbrok/edgetrace
```

```js
import { parseRules, trace } from 'edgetrace';

const rules = parseRules('/blog/*  /journal/:splat  301', 'netlify');
const result = trace(rules, { url: '/blog/hello?ref=mail', country: 'IN' });

console.log(result.outcome, result.finalUrl);
// redirect https://example.com/journal/hello?ref=mail
```

The package is an ES module with type declarations. The [library page](docs/api.html) describes each function and the shapes they return.

## Development

```sh
git clone https://github.com/ragnar-lothbrok/edgetrace.git
cd edgetrace
npm ci
npm test          # all tests; needs Node.js 22.18 or later, which runs TypeScript directly
npm run typecheck
npm run build     # command line and library, in dist/
npm run build:web # web page and docs, in site/
```

Run the command line from source with `node src/cli.ts`, for example:

```sh
node src/cli.ts test examples/netlify.test.json
```

To look at the web page and docs, build them and serve the `site` folder with any static file server, for example:

```sh
npm run build:web
python3 -m http.server 4188 --bind 127.0.0.1 --directory site
```

There is no lint step. `npm run typecheck` runs the TypeScript compiler in strict mode.

### Project layout

| Path | What is in it |
| --- | --- |
| `src/cloudflare.ts`, `src/netlify.ts`, `src/vercel.ts` | One parser and one matcher per platform |
| `src/trace.ts` | Follows a request from response to response, and finds loops and long chains |
| `src/analyze.ts` | Finds rules that an earlier rule always hides |
| `src/testfile.ts` | Reads a test file and compares results with expectations |
| `src/cli.ts`, `src/format.ts` | The command line and its text output |
| `src/docs.ts` | Links to the platform pages the behaviour was taken from |
| `web/` | The web page. `web/build.mjs` bundles it into `site/` |
| `docs/` | The docs site: plain HTML and CSS, no build step |
| `test/` | Unit tests per platform, plus tests that run the README and docs examples |
| `examples/` | A rules file and a test file for each platform |

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to propose a change.

edgetrace is not affiliated with Cloudflare, Netlify or Vercel.

## License

[MIT](LICENSE)
