# edgetrace

edgetrace is a redirect tester for static sites on Netlify, Cloudflare and Vercel. It shows which redirect or rewrite rule handles a URL, and why the others did not. It reads a `_redirects` file, a `netlify.toml` or a `vercel.json`, follows a made-up request through it one response at a time, and explains every rule on the way.

It is for people who look after redirects on a static site, docs site or single-page app, and want to know what a change will do before they deploy it. You can use it in the browser, on the command line, in CI, or as a library.

**Try it in the browser: https://ragnar-lothbrok.github.io/edgetrace/** (your rules stay on the page)

![The web page: a signal board shows the redirect from /blog/faq to /journal/faq, with one lever for each rule, above the form and the steps](docs/screenshots/desktop-light.png)

The board on top shows the journey from the first URL to the final page. Each rule has a lever: red when it was used, yellow for a near miss, white when it can never be used. It also comes [in dark](docs/screenshots/desktop-dark.png) and [on a phone](docs/screenshots/phone.png).

## Contents

- [The problem](#the-problem) and [features](#features)
- [Architecture and design](#architecture-and-design): diagrams, main flows, data model, decisions
- [How to use it](#how-to-use-it): in the browser, on the command line, in CI, as a library
- [What it covers](#what-it-covers), [what it does not](#not-supported) and [known limits](#known-limits)
- [If something looks wrong](#if-something-looks-wrong)
- [Development](#development)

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
- **Response headers.** Give it a Cloudflare or Netlify `_headers` file, and each step shows the headers it gets. `[[headers]]` in `netlify.toml` and `headers` in `vercel.json` are read too.
- **A whole list of URLs at once.** Check every old link, or a sitemap, in one run, and save the result as a starter test file.
- **Old rules against new.** See which URLs a change breaks, fixes or moves, before you deploy it.
- **Three platforms, chosen by you.** Cloudflare, Netlify and Vercel each have their own parser, because the same line can mean different things.
- **Request details.** Method, headers, cookies, the visitor's country and roles, and the list of files on the site.
- **No guessing.** A rule that edgetrace cannot model gives the result `unsupported`, with the reason.
- **A web page with the same core.** Paste rules and edit a request. Nothing is uploaded. A button copies a link that opens the same trace for a colleague.

The [docs](docs/index.html) cover the [command line](docs/cli.html), the [test file format](docs/test-file.html), [platform notes](docs/platforms.html) and the [library](docs/api.html). They are plain HTML files in `docs/`, shipped next to the web page.

## Architecture and design

### Architecture

edgetrace has no server and no database. One core, written in TypeScript, is used in three ways: by the web page, by the command line and as a library. The web page runs the core inside the browser, so the rules and the request never leave it.

![Architecture: the web page, the command line and your own script all call one core library, which never contacts a platform](docs/diagrams/architecture.drawio.svg)

Nothing in the picture sends your rules anywhere. GitHub Pages only hands out the static files of the page. A shared link keeps the form after the `#` of the address, and browsers do not send that part to a server.

| Part | What it does | Code |
| --- | --- | --- |
| Web page | A form for rules and a request, the signal board, and the steps | `web/index.html`, `web/main.ts`, `web/board.ts`, `web/style.css` |
| Theme | Every colour, size and speed, for the web page and the docs pages | `docs/theme.css` |
| Share link | Packs the form into text for a link, and reads it back | `web/share.ts` |
| Docs pages | Plain HTML pages about the command line, test file, platforms and library | `docs/` |
| Command line | The `trace`, `test`, `check` and `list` commands. The only part that reads and writes files | `src/cli.ts`, `src/format.ts` |
| Public entry | What the web page, the command line and your script import | `src/index.ts` |
| Platform parsers | Turn one platform's file into the shared rule model, and report lines the platform ignores | `src/cloudflare.ts`, `src/netlify.ts`, `src/netlify-toml.ts`, `src/vercel.ts` |
| Platform matchers | Decide one response for one request, and say why each rule did or did not match | the same four files |
| Workers file lookup | Finds the file that answers a path on Cloudflare Workers, for each `html_handling` and `not_found_handling` setting | `src/workers-assets.ts` |
| Header rules | Read `_headers` files and add response headers to each step | `src/headers.ts` |
| Hidden rule check | Finds rules that an earlier rule always hides | `src/analyze.ts` |
| Tracer | Follows the request from response to response, and finds loops and long chains | `src/trace.ts` |
| Test runner | Checks a test file and compares each trace with what the file expects | `src/testfile.ts` |
| URL lists | Reads a list of URLs or a sitemap, and makes starter tests | `src/list.ts` |
| Shared types and helpers | The rule model, links to the platform docs, small helpers | `src/types.ts`, `src/docs.ts`, `src/util.ts` |
| Site build | Bundles the web page and copies the docs into `site/` | `web/build.mjs` |
| GitHub Pages | Hosts `site/` as static files. Deployed by a workflow on each push to `main` | `.github/workflows/pages.yml` |

The three pictures in this section are draw.io files. To change one, open `docs/diagrams/*.drawio.svg` in [draw.io](https://app.diagrams.net/), edit it and save it under the same name. The picture and its source are one file, so they cannot drift apart.

### Main flows

What happens to one request:

![Flow: every rule is tried in order, then the answer is a file, a rewrite, or a redirect that is followed to the next URL until it ends, loops or takes too long](docs/diagrams/request-flow.drawio.svg)

Tracing a request in the browser. Every step happens on the page:

```mermaid
sequenceDiagram
  actor User
  participant Page as Web page
  participant Parser as Platform parser
  participant Tracer
  participant Matcher as Platform matcher
  participant Headers as Header rules

  User->>Page: Types rules and a request
  Page->>Parser: parseRules(text, platform)
  Parser-->>Page: RuleSet with rules and diagnostics
  opt A headers file was pasted
    Page->>Headers: parseHeaders(text, platform)
    Headers-->>Page: HeaderSet
  end
  Page->>Tracer: trace(ruleSet, request, options)
  loop Until a response is not a redirect, or a loop is found
    Tracer->>Matcher: Decide one response for this URL
    Matcher-->>Tracer: Hop with a check for every rule
    Tracer->>Headers: Add response headers to the hop
    Note over Tracer: A redirect to one of the site's hosts becomes the next URL
  end
  Tracer-->>Page: TraceResult
  Page-->>User: Verdict and one card for each hop
```

Running a test file in CI:

```mermaid
sequenceDiagram
  participant Job as CI job
  participant CLI as Command line
  participant Disk as Local files
  participant Core as Core library

  Job->>CLI: edgetrace test redirects.test.json
  CLI->>Disk: Read the test file
  CLI->>Core: validateTestFile(data)
  Core-->>CLI: Test file, or an error for an unknown field
  CLI->>Disk: Read the rules file and the headers file, if named
  CLI->>Core: parseRules and parseHeaders
  Core-->>CLI: RuleSet and HeaderSet with diagnostics
  CLI->>Core: runTests(ruleSet, file)
  loop Each test case
    Core->>Core: Trace the request and compare with expect
  end
  Core-->>CLI: Passed, failed and the trace of each case
  CLI-->>Job: Report, and exit code 0, 1 or 2
```

### Data model

There is no database. These are the structures the code works with. A parser makes a `RuleSet`, the tracer turns a `RuleSet` and a `MockRequest` into a `TraceResult`, and a test file wraps requests with what they should give.

![Data model: a RuleSet holds Rules, a TraceResult holds Hops, and a TestFile holds TestCases with an Expectation](docs/diagrams/data-model.drawio.svg)

A filled diamond means "holds", and an open arrow means "has the same fields, and adds to them". Blue is what a parser makes, yellow is what you pass in, green is what comes out, and purple is the test file.

A `Rule` has a `kind` of redirect, rewrite or header. A `Hop` and a `RuleCheck` name a rule by its `where` label, such as `line 3` or `redirects[0]`, and do not hold the rule itself. All of these are declared in `src/types.ts` and `src/testfile.ts`.

**Where state is kept**

- **Memory only.** The core keeps nothing between calls. Each parse and each trace starts from its inputs.
- **The web page** keeps the form in the page. It uses no cookies and no browser storage, and makes no network calls after it has loaded. A link is made only when you press the button. It holds the form after the `#`, and the address bar is not changed.
- **The command line** reads the files you name, and writes one file only when you ask for it with `--write-tests`.

**Files read**

| File | Format | Read by |
| --- | --- | --- |
| `_redirects` | Text, one rule per line | Cloudflare and Netlify parsers |
| `netlify.toml` | TOML. Only the `[[redirects]]` and `[[headers]]` tables are used | Netlify parser |
| `vercel.json` | JSON | Vercel parser |
| `_headers` | Text, a path line followed by indented header lines | Header rules, for Cloudflare and Netlify |
| Test file | JSON, described by `docs/test-file.schema.json` | Test runner |
| URL list | Text with one URL or path per line, or a sitemap in XML | `list` command |
| Deployed folder | Only the file names under `--dir` are read, never the contents | `trace` and `list` commands |

**Files written**

| File | Format | Written by |
| --- | --- | --- |
| Starter test file | JSON, the same format as a test file | `list --write-tests`, and never over an existing file |
| `dist/`, `site/` | Build output, not kept in git | `npm run build`, `npm run build:web` |

### Design decisions

- **One core for the page, the command line and the library**, so all three give the same answer. Only `src/cli.ts` touches the file system, which is what lets the same code run in a browser.
- **The platform is always chosen by the user and never guessed**, because the same line means different things on two platforms.
- **One parser and one matcher per platform, with a shared rule model.** A fix for one platform cannot change another, and the tracer, the tests and the output code are written once.
- **"Not supported" is a result of its own.** When a rule uses something edgetrace does not model, the trace stops and a test fails. A confident wrong answer would be worse than none.
- **Every message carries a link to its source.** The links to the platform docs sit in one file, `src/docs.ts`, so a claim can be checked.
- **The tracer follows redirects the way a browser does**, changing the method where a browser would. It stops at a loop, at a host that is not part of the site, or after 20 redirects unless you set another limit.
- **A rule is called hidden only when that can be proved.** A false alarm would teach people to ignore the warning.
- **A test file is strict.** An unknown field, a misspelt outcome or an empty `expect` is an error, so a typo cannot pass quietly.
- **Few dependencies.** There are two at run time: the path pattern library that Vercel itself uses, and a TOML reader. The web page loads no outside scripts, fonts or trackers, and its content security policy blocks them.
- **Docs are plain HTML with no build step**, and tests fail when the README or the docs drift away from the code.

## How to use it

### Requirements

- Node.js 20.12 or later, for the command line and the library. Working on the code needs Node.js 22.18 or later.
- Nothing for the web page. It runs in any current browser.

There are no accounts, API keys or services to set up. edgetrace never contacts a platform.

### In the browser

1. Open https://ragnar-lothbrok.github.io/edgetrace/ and pick your platform.
2. Paste your rules over the sample. For a `netlify.toml`, tick the box above the rules. If your Netlify site has both files, paste the second one under "A netlify.toml next to it".
3. Type the URL to check. Add a country, cookies, headers or roles if your rules look at them.
4. List your deployed files if you can, one per line. A file can win over a rule, so the trace gets more exact.
5. Read the result on the right. It changes as you type. The top box says where the visitor ends up, and the cards below show each step and why each rule did or did not match.
6. Press "Copy a link to this trace" to show a colleague the same thing.

### On the command line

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

To keep it in a project, install it and call it as `npx edgetrace`. Your lock file pins the exact commit, so it only changes when you update it:

```sh
npm install --save-dev github:ragnar-lothbrok/edgetrace
npx edgetrace --help
```

There are five commands:

| To do this | Use |
| --- | --- |
| See what happens to one URL | `edgetrace trace <rules file> <url> -p <platform>` |
| Look for mistakes in a rules file | `edgetrace check <rules file> -p <platform>` |
| Check many URLs at once | `edgetrace list <rules file> <urls file> -p <platform>` |
| See what a change does to your URLs | `edgetrace compare <old rules> <new rules> <urls file> -p <platform>` |
| Make a build fail when a redirect breaks | `edgetrace test <test file>` |

In a trace, `✓` marks the rule that decided, `~` a near miss, `-` a rule that came too late, and `+` a rule that added headers. Rules that do not match are only counted. Add `--all` to list them too.

More options. Here `edgetrace` stands for either form:

```sh
# Cookies, headers and country
edgetrace trace vercel.json /dashboard -p vercel --cookie session=abc --country GB -H "Accept-Language: en-GB"

# Use the files you are about to deploy, since a file can win over a rule
edgetrace trace dist/_redirects /about -p cloudflare --dir dist

# Only look for mistakes in the rules file
edgetrace check dist/_redirects -p cloudflare --strict
```

#### netlify.toml

A Netlify rules file whose name ends in `.toml` is read as a `netlify.toml`: its `[[redirects]]` tables are the rules, and its `[[headers]]` tables add response headers. Everything else in the file is ignored.

```sh
edgetrace trace examples/netlify-toml/netlify.toml /blog/hello -p netlify
```

Rules are named by their place in the file, such as `redirects[2]`, since a table has no single line.

If the site has a `_redirects` file as well, give that one first and add the other with `--netlify-toml`. Netlify applies every `_redirects` rule before the ones in `netlify.toml`, and so does the trace:

```sh
edgetrace trace examples/netlify-both/_redirects /news/today -p netlify --netlify-toml examples/netlify-both/netlify.toml
```

Watch out for a catch-all such as `/* /index.html 200` in `_redirects`. It hides every rule in `netlify.toml`, and `edgetrace check` says so.

#### Visitors with a role

Netlify can open a path only to people with a role, as in `/admin/* /admin/:splat 200! Role=admin`. Without `--role` the visitor is not logged in, and gets a 404 or your fallback rule. Say which roles a visitor has to see the other side:

```sh
edgetrace trace examples/netlify/_redirects /admin/users -p netlify --role admin
```

edgetrace never reads a login token. You name the roles yourself.

#### Cloudflare Workers

Without more options, Cloudflare means Pages. If your site runs on Workers static assets, pass the two settings from your Wrangler file:

```sh
edgetrace trace _redirects /about -p cloudflare --dir dist --html-handling drop-trailing-slash --not-found-handling 404-page
```

`--html-handling` takes `auto-trailing-slash`, `force-trailing-slash`, `drop-trailing-slash` or `none`. `--not-found-handling` takes `none`, `404-page` or `single-page-application`. Giving either one means Workers, so a page's other addresses answer with 307 and not with the 308 of Pages.

#### Response headers

Cloudflare and Netlify keep custom headers in a `_headers` file. Pass it with `--headers-file`, and each step of the trace lists the header rules that matched and the headers they give:

```sh
edgetrace trace examples/cloudflare/_redirects /app/settings -p cloudflare --headers-file examples/cloudflare/_headers
```

```
1. GET https://example.com/app/settings
   ✓ line 5: /app/*             /shell                 200
       First rule whose source matches the path.
   + _headers line 2: /*
       Matches and changes response headers.
   + _headers line 7: /app/*
       Matches and changes response headers.
   · 4 other rules do not match (--all shows them)
   => rewrite 200 /shell (line 5)
   header x-frame-options: DENY
   header cache-control: no-store
   header x-app-section: settings
   ...
```

Only headers from your own rules are shown. The defaults a platform adds, such as `Content-Type` or `ETag`, are not.

#### A list of URLs

`list` traces every URL in a file and prints one line for each: where it ends up, the status codes on the way, and the first rule that applied. The file has one URL or path per line, or is a sitemap.

```sh
edgetrace list examples/cloudflare/_redirects examples/old-urls.txt -p cloudflare
```

```
/home            →  /  [301 → ?]  line 1
/about-us        →  /about  [301 → ?]  line 2
/shop/cups/blue  →  /products/blue?from=cups  [302 → ?]  line 3
/docs/start      →  https://docs.example.com/start  [301]  line 4
/app/settings    serves /shell  [200]  line 5
/contact         no rule  [?]

6 URLs: 4 redirected, 1 rewritten, 1 unchanged
```

A `?` is a status the rules alone do not decide. Add `--dir` or `--file` to say which files exist, and it becomes 200 or 404.

Add `--write-tests starter.test.json` to save what happens now as a test file. The tests expect today's behaviour, right or wrong, so read them before you rely on them. An existing file is never overwritten.

`edgetrace --help` lists everything, and so does the [command line page](docs/cli.html) of the docs. `--json` works with each command.

#### Old rules against new

Before you merge a change, compare the two versions of the file over a list of URLs:

```sh
edgetrace compare examples/compare/before_redirects examples/compare/after_redirects examples/compare/urls.txt -p netlify
```

It prints only what changes, worst first:

```
BROKEN     /help
    before   /support [301 → ?]
    after    redirect loop
moved      /news/today
    before   /blog/today [301 → ?]
    after    /journal/today [301 → ?]
status     /shop
    before   /store [302 → ?]
    after    /store [301 → ?]

4 URLs: 1 broken, 1 moved, 1 with another status, 1 same
```

A `?` means that the rules do not decide the status. Add `--dir dist` to settle it. To compare with the version in git, write it to a file first: `git show main:_redirects > /tmp/old_redirects`. The exit code is 1 when a URL breaks, and with `--strict` when anything changes.

#### Vercel bulk redirects

When `vercel.json` has a `bulkRedirectsPath`, `edgetrace` reads that file or folder too, whether it holds CSV, JSON or JSONL. Vercel checks bulk redirects before everything else:

```sh
edgetrace trace examples/vercel-bulk/vercel.json /docs/start -p vercel
```

#### Configuration

There is no config file, and edgetrace reads no environment variables. Everything is a flag on the command line or a field in the test file. The one thing you must always give is the platform.

### In CI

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
      - run: npx --yes github:ragnar-lothbrok/edgetrace test redirects.test.json
```

Add `--strict` to fail on warnings too, such as rules that are never reached.

There is also a GitHub Action, which takes one or more test files and marks the ones that fail:

```yaml
      - uses: actions/checkout@v4
      - uses: ragnar-lothbrok/edgetrace@main
        with:
          tests: redirects.test.json
          strict: true
```

`@main` follows every change. To stay on one version, put a commit id in its place.

#### Exit codes

| Code | `trace` | `test` | `check` | `list` | `compare` |
| --- | --- | --- | --- | --- | --- |
| 0 | The request was traced | All tests passed | No errors in the rules file | Every URL was traced | No URL breaks |
| 1 | A loop, too many redirects, or an unsupported rule | A test failed, or the rules file has an error | The rules file has an error | A URL hit a loop, too many redirects or an unsupported rule, or the rules file has an error | A URL that worked now loops, is not supported or ends in a 404, or the new rules file has an error |
| 2 | Wrong usage | Wrong usage | Wrong usage | Wrong usage | Wrong usage |

With `--strict`, warnings about the rules file also give 1 in `test`, `check`, `list` and `compare`, and so does any change in `compare`. An error in a `_headers` file counts like one in the rules file. Wrong usage covers things like an unknown option, a missing platform, a file that cannot be read, or a test file with a typo in a field name.

#### Test file fields

What you can expect:

| Field | Meaning |
| --- | --- |
| `outcome` | `pass-through`, `rewrite`, `redirect`, `loop`, `too-many-redirects` or `unsupported` |
| `status`, `location`, `rule` | First response: its status, `Location` header, and the rule behind it, such as `"line 3"` or `"redirects[0]"` |
| `finalUrl`, `finalStatus` | Where the visitor ends up. Start `finalUrl` with `/` to ignore the host |
| `target` | The file, path or URL that answers the last request |
| `redirects` | Number of redirects on the way |
| `headers` | Response headers on the last response, from `vercel.json`, a `_headers` file or `netlify.toml`. Use `null` for a header that must not be set |

A test can also set `method`, `headers`, `cookies`, `country` and, for Netlify, `roles`. A `rules` path that ends in `.toml` is read as a `netlify.toml`. Next to `platform`, `rules` and `tests`, the file can set:

| Field | Default | Meaning |
| --- | --- | --- |
| `headersFile` | none | Path of a `_headers` file, relative to the test file. Cloudflare and Netlify |
| `netlifyToml` | none | Path of a `netlify.toml` used next to a `_redirects` file. Netlify |
| `files` | not known | Paths of the deployed files |
| `hosts` | none | Other hosts served by the same rules |
| `htmlHandling` | `"auto"` | `"auto"` is Cloudflare Pages. For Workers, the value of `html_handling` |
| `notFoundHandling` | none | For Cloudflare Workers, the value of `not_found_handling` |
| `maxRedirects` | 20 | Redirects to follow before giving up with `too-many-redirects` |
| `longChain` | 2 | Warn when a request goes through more redirects than this |

Unknown fields are an error, so a typo cannot pass quietly. There are complete examples in [examples](examples), and a JSON Schema for editors in [docs/test-file.schema.json](docs/test-file.schema.json).

### As a library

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

## What it covers

| | Cloudflare | Netlify | Vercel |
| --- | --- | --- | --- |
| File | `_redirects` (Pages, Workers static assets) | `_redirects` or `netlify.toml` | `vercel.json`, and the bulk redirects it points to |
| Response headers | `_headers` | `_headers`, `[[headers]]` in `netlify.toml` | `headers` in `vercel.json` |
| Matching | splats, placeholders | splats, placeholders, query, domain | path patterns, regex |
| Conditions | none on this platform | country, language, cookie, role | `has`, `missing` |
| Files on the site | `.html` stripping, 404 page, single-page app fallback, and the Workers settings for both | a file wins unless the rule has `!` | files come after redirects, before rewrites |
| Also | rule limits, ignored lines | rewrites to the same path | `cleanUrls`, `trailingSlash` |

It also reports redirect loops, chains of more than two redirects, and rules that an earlier rule always hides.

### Not supported

When one of these could decide a request, the result is `unsupported` and a test fails unless it expects that. edgetrace does not guess.

- **Netlify:** unknown conditions, `*` or placeholders that fill only part of a segment, and status codes the docs do not describe. The docs show 200, 301, 302, 401 and 404, and say 307 is not supported.
- **Vercel:** `routes`, `builds`, rules with other fields such as `env` or `transforms`, and destinations that are objects. `proxy` gives a warning and is left out. Bulk redirects made in the dashboard are not read.
- **Cloudflare:** the Worker script itself, `run_worker_first`, and serving assets under a base path.

Functions, middleware, edge functions and dashboard rules are not read at all. They can run before your rules and change the result.

## Decisions made for the owner to confirm

These choices were made on the cautious side when the features were built. Each one is easy to change.

| Decision | Choice made | Why |
| --- | --- | --- |
| How a `netlify.toml` is recognised | By a file name that ends in `.toml` on the command line and in test files, and by a tick box on the web page. The library takes `format: 'toml'` | The content is never sniffed, in line with never guessing the platform |
| Reading TOML | A second runtime dependency, `smol-toml` 1.9.1 (BSD-3-Clause, no dependencies of its own), pinned to an exact version | It is the parser Netlify's own tools use. A hand-written TOML reader would be a place for silent mistakes |
| Flag for a headers file | `--headers-file`, and `headersFile` in a test file. A `_headers` file inside `--dir` is not picked up on its own | Nothing is read unless you name it |
| Cloudflare Pages or Workers for `_headers` | Pages behaviour, with a warning where Workers would differ | It is what the docs describe |
| `list --write-tests` and an existing file | Refuses and exits with 2 | A written test file may have been edited by hand |
| What a starter test expects | `outcome`, `finalUrl`, `redirects`, and `finalStatus` when it is known | Enough to catch a change, without pinning rule numbers that move when a line is added |
| Netlify visitors with a role | You name the roles with `--role`, `roles` or the form. A login token is never read. No role given means not logged in | A token is a secret, and has no place on a command line or in a test file |
| A Netlify path that is closed by a role, has a file, and has a later rule without `!` | The result is `unsupported` | The docs do not say whether the file or the rule wins, and a guess could hide an open door |
| Telling Workers from Pages | Giving `--html-handling` or `--not-found-handling` means Workers | No new flag to forget, and a trace without them is the same as before |
| Two Netlify files | `--netlify-toml`, given next to the `_redirects` file | Nothing is read unless you name it |
| Share link on the web page | Made only when the button is pressed, and copied to the clipboard. The address bar is not changed and nothing is stored in the browser. The rules sit after the `#`, which browsers do not send to a server | The promise that nothing leaves the page still holds. The page says that anyone with the link can read the rules |
| npm package | Not published | It needs the owner's npm account and decision. Installing from GitHub works the same way |
| Bulk redirects on Vercel | The file or folder that `bulkRedirectsPath` names is read from disk, next to `vercel.json`. A path that is not there gives a warning | `vercel.json` names it, so nothing is guessed. It may only exist after a build |
| `compare` and the exit code | 1 only when a URL breaks. `--strict` fails on any change | Most changes to a rules file are meant to change something |

## A model, not the real thing

edgetrace does not run your site and does not talk to Cloudflare, Netlify or Vercel. It is a model of how each one handles rules, built from public docs and open source code. The request is made up too: you describe the URL, headers, cookies and country, and nothing is sent anywhere. Treat a trace as a careful prediction, and check rules that matter on a preview deploy.

## Known limits

These are the places where the docs are silent or disagree with published code:

- **After a rewrite**, Netlify and Vercel docs do not say whether other rules are checked for the new path. edgetrace stops there and says so. Cloudflare documents that it stops.
- **Netlify query rules:** the docs say a rule with `id=:id` matches only when no other parameters are present. Netlify's local matcher also accepts extra ones. edgetrace follows the docs.
- **Netlify cookie names:** the docs say letter case is ignored. The local matcher does not ignore it. edgetrace follows the docs and adds a note when it matters.
- **Netlify wildcard redirects** such as `/* /new/:splat 301` are skipped for a request that is already under `/new`, and later rules are not checked. The docs only say that looping rules are ignored. The details come from Netlify's local matcher.
- **Netlify wildcard redirects with a condition:** the local matcher makes that loop check before it looks at country, language or cookie conditions. edgetrace looks at the conditions first, so `/* / 302 Country=au` is passed over for other visitors and later rules are still checked. Check such a rule on a deploy.
- **Netlify roles:** the docs say a visitor without the role gets a 404. edgetrace gives that 404 only when the rule has `!` or no file is there, because without `!` a file wins over any rule. For a 401 rule it shows the page with status 401 at the address that was asked for.
- **Cloudflare Workers table:** the docs print `307 to /folder` for a few addresses in the default mode, while the published code answers `/folder/`. edgetrace follows the code.
- **Netlify Pretty URLs** redirects are not simulated.
- **Netlify headers on redirects:** the docs only promise custom headers on files Netlify serves. edgetrace shows none on a redirect or on proxied content, and adds a note when a header rule matched.
- **Netlify header set by two rules:** the docs do not say which value wins. edgetrace shows the later one, as Netlify's published parser does, and adds a note.
- **Cloudflare `_headers` on Workers:** Pages applies header rules in file order and keeps the last block of a repeated path. The published build code for Workers static assets sorts the rules by path and joins repeated blocks. edgetrace follows Pages, which is also what the docs describe, and warns when the two would give different headers.
- **Cloudflare `_headers` on redirects:** Pages adds them to redirect responses too. The Workers docs only promise them on static asset responses. edgetrace shows them and adds a note.
- **Vercel `has` values:** edgetrace needs a pattern to match the whole value. The docs do not say so, and you get a note when part of a value matches.
- **Cloudflare `/ /index.html 200`** is a valid rule and is never reported as a loop. Cloudflare's own parser ignores it while HTML handling is on, and edgetrace tells you that. See [workers-sdk issue 11824](https://github.com/cloudflare/workers-sdk/issues/11824). Use `--html-handling none` if your Worker has that setting.
- **Cloudflare line length:** the docs say 1,000 characters and the published parser allows 2,000. You get a warning above 1,000.
- **Hidden rules** are reported only when edgetrace can prove it, so some may be missed.
- **Vercel bulk redirects:** the docs do not say what happens when two of them have the same source, or when only the slash at the end differs. Two different answers for one address give `unsupported`, and a path with another ending does not match.
- **Vercel patterns** use `path-to-regexp` 6.1.0, the version Vercel's own code uses. `npm audit` flags it because some patterns can make it slow. Do not run edgetrace on rules from people you do not trust.

## Where the rules come from

Each platform's behaviour was taken from its docs and open source code in December 2026 and January 2027. The links are in [src/docs.ts](src/docs.ts) and appear next to each message. The unit tests start from the examples in those docs. Before v0.1.0 the results were also compared with the platforms' published matching code on generated rules, outside this repo. The `netlify.toml`, `_headers` and Workers support was compared in the same way. That code is not included here, and the platforms' live servers were not tested. If a platform does something else for you, please open an issue with the rule and the request.

## If something looks wrong

| What you see | What to do |
| --- | --- |
| `Say which platform the rules are for` | Add `-p cloudflare`, `-p netlify` or `-p vercel` |
| A `?` for the status, or "List the deployed files" | The rules alone do not decide it. Add `--dir dist`, or `--file /index.html` |
| A Netlify rule is a near miss because a file exists | Add `!` to the status, such as `301!`, to apply the rule anyway |
| `got more. Put a URL with "?" or "&" in quotes` | Your shell split the URL. Write `'/store?id=1&x=2'` |
| `Not supported` | The rule uses something edgetrace does not model. The message says what. See [Not supported](#not-supported) |
| The trace says one thing and your site does another | A function, middleware or dashboard rule may run first. If not, please open an issue with the rule and the request |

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
| `src/netlify-toml.ts` | Reads the `[[redirects]]` and `[[headers]]` tables of a `netlify.toml` |
| `src/headers.ts` | Reads `_headers` files and adds response headers to each step |
| `src/workers-assets.ts` | Which file answers a path on Cloudflare Workers |
| `src/list.ts` | URL lists, sitemaps and starter tests |
| `src/testfile.ts` | Reads a test file and compares results with expectations |
| `src/cli.ts`, `src/format.ts` | The command line and its text output |
| `src/docs.ts` | Links to the platform pages the behaviour was taken from |
| `web/` | The web page. `web/share.ts` packs the form into a link. `web/build.mjs` bundles it into `site/` |
| `docs/` | The docs site: plain HTML and CSS, no build step. `docs/diagrams/` holds the draw.io pictures |
| `test/` | Unit tests per platform, the command line, and tests that run the README and docs examples |
| `examples/` | A rules file and a test file for each platform |

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to propose a change.

edgetrace is not affiliated with Cloudflare, Netlify or Vercel.

## License

[MIT](LICENSE)
