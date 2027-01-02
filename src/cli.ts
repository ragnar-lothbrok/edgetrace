#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { formatDiagnostics, formatTrace } from './format.ts';
import { compareTraces, formatComparison } from './compare.ts';
import { parseHeaders } from './headers.ts';
import { formatList, parseUrlList, starterTests } from './list.ts';
import { runTests, validateTestFile } from './testfile.ts';
import { combineNetlify, parseCookies, parseRules, trace } from './trace.ts';
import { addBulkRedirects } from './vercel-bulk.ts';
import { HTML_HANDLING, NOT_FOUND_HANDLING, PLATFORMS, type Diagnostic, type HeaderSet, type ParseOptions, type Platform, type RuleSet, type TraceOptions } from './types.ts';

const HELP = `edgetrace - see how redirect and rewrite rules handle a request

Usage
  edgetrace trace <rules file> <url> --platform <name> [options]
  edgetrace test <test file> [--strict] [--json]
  edgetrace check <rules file> --platform <name> [--strict] [--json]
  edgetrace list <rules file> <urls file> --platform <name> [options]
  edgetrace compare <old rules> <new rules> <urls file> --platform <name> [options]

Platforms: ${PLATFORMS.join(', ')}
A Netlify rules file whose name ends in .toml is read as netlify.toml.
Bulk redirects that a vercel.json points to are read from the folder it is in.
The urls file has one URL or path per line, or is a sitemap.

Request options
  -X, --method <verb>      Request method (default GET)
  -H, --header <k: v>      Request header, can be repeated
  -b, --cookie <k=v>       Cookie, can be repeated
      --country <code>     Visitor's country, such as IN
      --role <name>        Netlify: a role the visitor has, can be repeated

Site options
      --dir <folder>       Folder that gets deployed; its files are used in the trace
      --file <path>        One deployed file, such as /index.html, can be repeated
      --host <name>        Another host served by the same rules, can be repeated
      --headers-file <f>   A _headers file (Cloudflare, Netlify); its headers are shown
      --netlify-toml <f>   A netlify.toml used next to a _redirects file

Cloudflare Workers options (leave out for Pages)
      --html-handling <v>  ${HTML_HANDLING.slice(1).join(', ')}
      --not-found-handling <v>  ${NOT_FOUND_HANDLING.join(', ')}

Output options
      --all                Also list rules that do not match, or URLs that stay the same
      --json               Print JSON
      --strict             Fail on warnings about the rules file too, or on any change
      --write-tests <f>    With list: save what happens now as a new test file

Exit codes: 0 fine, 1 failed test, loop, unsupported rule or a URL that breaks, 2 wrong usage
`;

class UsageError extends Error {}

function read(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    throw new UsageError(`Cannot read ${path}: ${(error as Error).message}`);
  }
}

function listFiles(folder: string): string[] {
  try {
    return readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => `/${relative(folder, join(e.parentPath, e.name)).split(sep).join('/')}`)
      .filter((f) => !['/_redirects', '/_headers'].includes(f));
  } catch (error) {
    throw new UsageError(`Cannot read folder ${folder}: ${(error as Error).message}`);
  }
}

function main(argv: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        platform: { type: 'string', short: 'p' },
        method: { type: 'string', short: 'X' },
        header: { type: 'string', short: 'H', multiple: true },
        cookie: { type: 'string', short: 'b', multiple: true },
        country: { type: 'string' },
        role: { type: 'string', multiple: true },
        dir: { type: 'string' },
        file: { type: 'string', multiple: true },
        host: { type: 'string', multiple: true },
        'html-handling': { type: 'string' },
        'not-found-handling': { type: 'string' },
        'headers-file': { type: 'string' },
        'netlify-toml': { type: 'string' },
        'write-tests': { type: 'string' },
        all: { type: 'boolean' },
        json: { type: 'boolean' },
        strict: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
  const { values: v, positionals } = parsed;
  const [command, first, second, third, fourth] = positionals;
  if (v.help || !command) {
    console.log(HELP);
    return v.help ? 0 : 2;
  }
  if (!['trace', 'test', 'check', 'list', 'compare'].includes(command)) throw new UsageError(`Unknown command "${command}".`);
  if (!first) throw new UsageError(`"${command}" needs a file.`);
  const most = { trace: 2, test: 1, check: 1, list: 2, compare: 3 }[command]!;
  if ([second, third, fourth][most - 1] !== undefined) throw new UsageError(`"${command}" takes ${most} ${most === 1 ? 'file' : 'arguments'}, but got more. Put a URL with "?" or "&" in quotes.`);
  if (v['write-tests'] && command !== 'list') throw new UsageError('--write-tests only works with "list".');

  const pick = <T extends string>(flag: string, value: string | undefined, allowed: readonly T[]): T | undefined => {
    if (value === undefined || allowed.includes(value as T)) return value as T | undefined;
    throw new UsageError(`${flag} "${value}" is not known. Use ${allowed.join(', ')}.`);
  };
  const platformOf = (value: string | undefined): Platform => {
    if (PLATFORMS.includes(value as Platform)) return value as Platform;
    throw new UsageError(`${value ? `Unknown platform "${value}".` : 'Say which platform the rules are for.'} Use ${PLATFORMS.join(', ')}.`);
  };

  const formatOf = (file: string, platform: Platform): 'toml' | 'redirects' => {
    if (!file.toLowerCase().endsWith('.toml')) return 'redirects';
    if (platform !== 'netlify') throw new UsageError(`${file} looks like a netlify.toml file, but the platform is ${platform}.`);
    return 'toml';
  };
  /** Workers settings say nothing about the other platforms, so refuse them there. */
  const onlyFor = (platform: Platform, wanted: Platform, given: Record<string, unknown>) => {
    const odd = Object.keys(given).find((name) => given[name] !== undefined);
    if (odd && platform !== wanted) throw new UsageError(`${odd} is for ${wanted}, but the platform is ${platform}.`);
  };
  /** Read the bulk redirects that vercel.json names. They may only exist after a build, so a missing path is a warning. */
  const withBulk = (set: RuleSet, path: string): RuleSet => {
    if (!existsSync(path)) return set;
    const files = statSync(path).isDirectory()
      ? readdirSync(path).filter((name) => /\.(csv|json|jsonl)$/i.test(name)).sort().map((name) => ({ name, path: join(path, name) }))
      : [{ name: basename(path), path }];
    return addBulkRedirects(set, files.map((f) => ({ name: f.name, text: read(f.path) })));
  };
  const rulesOf = (file: string, toml: string | undefined, platform: Platform, parse: ParseOptions): RuleSet => {
    const format = formatOf(file, platform);
    const set = parseRules(read(file), platform, { ...parse, format });
    if (set.bulkRedirectsPath) return withBulk(set, resolve(dirname(file), set.bulkRedirectsPath));
    if (!toml) return set;
    if (format === 'toml') throw new UsageError(`${file} is already a netlify.toml. Give the _redirects file first, and the netlify.toml as the second file.`);
    return combineNetlify(set, parseRules(read(toml), platform, { format: 'toml' }));
  };
  const headersOf = (file: string | undefined, platform: Platform): HeaderSet | undefined => {
    if (!file) return undefined;
    if (platform === 'vercel') throw new UsageError('Vercel has no _headers file. Put headers in vercel.json.');
    return parseHeaders(read(file), platform);
  };
  const isProblem = (d: Diagnostic) => d.severity === 'error' || (v.strict && d.severity === 'warning');

  if (command === 'test') {
    const data = (() => {
      try {
        return validateTestFile(JSON.parse(read(first)));
      } catch (error) {
        throw new UsageError((error as Error).message);
      }
    })();
    const platform = platformOf(data.platform);
    const { headersFile, netlifyToml, ...rest } = data;
    onlyFor(platform, 'cloudflare', { htmlHandling: data.htmlHandling, notFoundHandling: data.notFoundHandling });
    onlyFor(platform, 'netlify', { netlifyToml, roles: data.tests.find((t) => t.roles)?.roles });
    const beside = (path: string) => resolve(dirname(first), path);
    const set = rulesOf(beside(data.rules), netlifyToml && beside(netlifyToml), platform, { htmlHandling: data.htmlHandling, notFoundHandling: data.notFoundHandling });
    const headerRules = headersOf(headersFile && beside(headersFile), platform);
    const report = runTests(set, { ...rest, headerRules });
    const all = [...set.diagnostics, ...(headerRules?.diagnostics ?? [])];
    const problems = all.filter(isProblem);
    if (v.json) console.log(JSON.stringify({ ...report, diagnostics: all }, null, 2));
    else {
      for (const c of report.cases) {
        console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}`);
        for (const f of c.failures) console.log(`       ${f}`);
        if (!c.ok && c.result) console.log(formatTrace(c.result, v.all).replace(/^/gm, '       '));
      }
      if (set.diagnostics.length) console.log(`\nAbout ${data.rules}${netlifyToml ? ` and ${netlifyToml}` : ''}\n${formatDiagnostics(set.diagnostics)}`);
      if (headerRules?.diagnostics.length) console.log(`\nAbout ${headersFile}\n${formatDiagnostics(headerRules.diagnostics)}`);
      console.log(`\n${report.passed} passed, ${report.failed} failed${problems.length ? `, ${problems.length} problem${problems.length > 1 ? 's' : ''} in the rules file` : ''}`);
    }
    return report.failed || problems.length ? 1 : 0;
  }

  const platform = platformOf(v.platform);
  onlyFor(platform, 'cloudflare', { '--html-handling': v['html-handling'], '--not-found-handling': v['not-found-handling'] });
  onlyFor(platform, 'netlify', { '--netlify-toml': v['netlify-toml'], '--role': v.role });
  const options: TraceOptions = {
    hosts: v.host,
    htmlHandling: pick('--html-handling', v['html-handling'], HTML_HANDLING),
    notFoundHandling: pick('--not-found-handling', v['not-found-handling'], NOT_FOUND_HANDLING),
  };
  if (v.dir || v.file) options.files = [...(v.dir ? listFiles(v.dir) : []), ...(v.file ?? [])];
  const set = rulesOf(first, v['netlify-toml'], platform, options);
  options.headerRules = headersOf(v['headers-file'], platform);
  const diagnostics = [...set.diagnostics, ...(options.headerRules?.diagnostics ?? [])];

  if (command === 'check') {
    if (v.json) console.log(JSON.stringify(diagnostics, null, 2));
    else console.log(diagnostics.length ? formatDiagnostics(diagnostics) : `${set.rules.length} rules, no problems found.`);
    return diagnostics.some(isProblem) ? 1 : 0;
  }

  const headers: Record<string, string> = {};
  for (const h of v.header ?? []) {
    const colon = h.indexOf(':');
    if (colon < 1) throw new UsageError(`Header "${h}" should look like "Name: value".`);
    headers[h.slice(0, colon).trim()] = h.slice(colon + 1).trim();
  }
  const request = { method: v.method, headers, cookies: parseCookies(v.cookie?.join(';')), country: v.country, roles: v.role };
  const run = (url: string, rules = set) => {
    try {
      return trace(rules, { url, ...request }, options);
    } catch (error) {
      throw new UsageError(`Cannot trace "${url}": ${(error as Error).message}`);
    }
  };
  const broken = (outcome: string) => ['loop', 'too-many-redirects', 'unsupported'].includes(outcome);

  if (command === 'list') {
    if (!second) throw new UsageError('"list" needs a file of URLs after the rules file.');
    const urls = parseUrlList(read(second));
    if (!urls.length) throw new UsageError(`${second} has no URLs in it.`);
    const out = v['write-tests'];
    if (out && existsSync(out)) throw new UsageError(`${out} already exists. Pick another name, or remove it first.`);
    const results = urls.map((url) => run(url));
    if (v.json) console.log(JSON.stringify({ results: results.map((result, i) => ({ url: urls[i], ...result })), diagnostics }, null, 2));
    else {
      if (diagnostics.length) console.log(`${formatDiagnostics(diagnostics)}\n`);
      console.log(formatList(urls, results));
    }
    if (out) {
      const from = (file: string) => relative(dirname(resolve(out)), resolve(file)).split(sep).join('/');
      const file = {
        platform,
        rules: from(first),
        ...(v['headers-file'] ? { headersFile: from(v['headers-file']) } : {}),
        ...(v['netlify-toml'] ? { netlifyToml: from(v['netlify-toml']) } : {}),
        ...(options.files ? { files: options.files } : {}),
        ...(v.host ? { hosts: v.host } : {}),
        ...(options.htmlHandling ? { htmlHandling: options.htmlHandling } : {}),
        ...(options.notFoundHandling ? { notFoundHandling: options.notFoundHandling } : {}),
        tests: starterTests(urls, results, { ...request, method: v.method?.toUpperCase() }),
      };
      try {
        writeFileSync(out, `${JSON.stringify(file, null, 2)}\n`, { flag: 'wx' });
      } catch (error) {
        throw new UsageError(`Cannot write ${out}: ${(error as Error).message}`);
      }
      // Keep stdout clean for --json.
      console.error(`\nWrote ${urls.length} test${urls.length === 1 ? '' : 's'} to ${out}. They expect what the rules do now, so read them before you trust them.`);
    }
    return results.some((r) => broken(r.outcome)) || diagnostics.some(isProblem) ? 1 : 0;
  }

  if (command === 'compare') {
    if (!second || !third) throw new UsageError('"compare" needs the old rules file, the new one, and a file of URLs.');
    const next = rulesOf(second, v['netlify-toml'], platform, options);
    const urls = parseUrlList(read(third));
    if (!urls.length) throw new UsageError(`${third} has no URLs in it.`);
    const list = urls.map((url) => compareTraces(url, run(url), run(url, next)));
    if (v.json) console.log(JSON.stringify({ changes: list, diagnostics: next.diagnostics }, null, 2));
    else {
      if (next.diagnostics.length) console.log(`About ${second}\n${formatDiagnostics(next.diagnostics)}\n`);
      console.log(formatComparison(list, v.all));
    }
    return list.some((c) => c.change === 'broken' || (v.strict && c.change !== 'same')) || next.diagnostics.some(isProblem) ? 1 : 0;
  }

  if (!second) throw new UsageError('"trace" needs a URL or path.');
  const result = run(second);
  if (v.json) console.log(JSON.stringify({ ...result, diagnostics }, null, 2));
  else {
    if (diagnostics.length) console.log(`${formatDiagnostics(diagnostics)}\n`);
    console.log(formatTrace(result, v.all));
  }
  return broken(result.outcome) ? 1 : 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  if (!(error instanceof UsageError)) throw error;
  console.error(`edgetrace: ${error.message}\nRun "edgetrace --help" for usage.`);
  process.exitCode = 2;
}
