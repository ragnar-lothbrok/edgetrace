# Changelog

## 0.2.0

New:

- `netlify.toml`: `[[redirects]]` and `[[headers]]` tables, on their own or next to a `_redirects` file (`--netlify-toml`).
- `_headers` files for Cloudflare and Netlify (`--headers-file`).
- Netlify `Role` conditions and 401 fallback rules (`--role`).
- Cloudflare Workers: every `html_handling` mode and `not_found_handling` (`--html-handling`, `--not-found-handling`).
- `edgetrace list` checks a list of URLs or a sitemap, and `--write-tests` saves the result as a starter test file.
- A link on the web page that opens the same rules and request for someone else.
- A docs site, and draw.io diagrams of the design.
- `edgetrace compare` shows what a change to the rules does to a list of URLs (`compareTraces` in the library).
- Vercel bulk redirects: the CSV, JSON or JSONL files that `bulkRedirectsPath` names.
- The web page checks many URLs at once, compares them with an older version of the rules, opens a rules file from disk, and saves a test file.
- A GitHub Action.
- A new look for the web page and the docs: a signal board that lights up the journey, with one lever for each rule, in light and dark.

Changed:

- A Netlify rule with a `Role` condition used to give `unsupported`. It now treats the visitor as not logged in, unless you name a role.
- `--html-handling none` without `--not-found-handling` is read as a Worker, so a file whose name needs encoding now redirects to its encoded address first.
- Too many arguments, and an option that belongs to another platform, are now wrong usage (exit code 2).

## 0.1.0

First release: traces for Cloudflare `_redirects`, Netlify `_redirects` and `vercel.json`, test files for CI, and the web page.
