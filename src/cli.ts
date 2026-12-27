#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { formatDiagnostics, formatTrace } from './format.ts';
import { parseHeaders } from './headers.ts';
import { formatList, parseUrlList, starterTests } from './list.ts';
import { runTests, validateTestFile } from './testfile.ts';
import { parseCookies, parseRules, trace } from './trace.ts';
import { PLATFORMS, type Diagnostic, type HeaderSet, type Platform, type TraceOptions } from './types.ts';

const HELP = `edgetrace - see how redirect and rewrite rules handle a request

Usage
  edgetrace trace <rules file> <url> --platform <name> [options]
  edgetrace test <test file> [--strict] [--json]
  edgetrace check <rules file> --platform <name> [--strict] [--json]
  edgetrace list <rules file> <urls file> --platform <name> [options]

Platforms: ${PLATFORMS.join(', ')}
A Netlify rules file whose name ends in .toml is read as netlify.toml.
The urls file has one URL or path per line, or is a sitemap.

Request options
  -X, --method <verb>      Request method (default GET)
  -H, --header <k: v>      Request header, can be repeated
  -b, --cookie <k=v>       Cookie, can be repeated
      --country <code>     Visitor's country, such as IN

Site options
      --dir <folder>       Folder that gets deployed; its files are used in the trace
      --file <path>        One deployed file, such as /index.html, can be repeated
      --host <name>        Another host served by the same rules, can be repeated
      --html-handling <v>  Cloudflare Workers html_handling: auto (default) or none
      --headers-file <f>   A _headers file (Cloudflare, Netlify); its headers are shown

Output options
      --all                Also list rules that do not match
      --json               Print JSON
      --strict             Fail on warnings about the rules file too
      --write-tests <f>    With list: save what happens now as a new test file

Exit codes: 0 fine, 1 failed test, loop, or unsupported rule, 2 wrong usage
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
        dir: { type: 'string' },
        file: { type: 'string', multiple: true },
        host: { type: 'string', multiple: true },
        'html-handling': { type: 'string' },
        'headers-file': { type: 'string' },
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
  const [command, first, second, third] = positionals;
  if (v.help || !command) {
    console.log(HELP);
    return v.help ? 0 : 2;
  }
  if (!['trace', 'test', 'check', 'list'].includes(command)) throw new UsageError(`Unknown command "${command}".`);
  if (!first) throw new UsageError(`"${command}" needs a file.`);
  const most = { trace: 2, test: 1, check: 1, list: 2 }[command]!;
  if (third !== undefined || (most === 1 && second !== undefined)) throw new UsageError(`"${command}" takes ${most} ${most === 1 ? 'file' : 'arguments'}, but got more. Put a URL with "?" or "&" in quotes.`);
  if (v['write-tests'] && command !== 'list') throw new UsageError('--write-tests only works with "list".');

  const htmlHandling = (value: string | undefined): 'auto' | 'none' | undefined => {
    if (value === undefined || value === 'auto' || value === 'none') return value;
    throw new UsageError(`html handling "${value}" is not supported. Use auto or none.`);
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
    const handling = htmlHandling(data.htmlHandling);
    const platform = platformOf(data.platform);
    const set = parseRules(read(resolve(dirname(first), data.rules)), platform, { htmlHandling: handling, format: formatOf(data.rules, platform) });
    const { headersFile, ...rest } = data;
    const headerRules = headersOf(headersFile && resolve(dirname(first), headersFile), platform);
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
      if (set.diagnostics.length) console.log(`\nAbout ${data.rules}\n${formatDiagnostics(set.diagnostics)}`);
      if (headerRules?.diagnostics.length) console.log(`\nAbout ${headersFile}\n${formatDiagnostics(headerRules.diagnostics)}`);
      console.log(`\n${report.passed} passed, ${report.failed} failed${problems.length ? `, ${problems.length} problem${problems.length > 1 ? 's' : ''} in the rules file` : ''}`);
    }
    return report.failed || problems.length ? 1 : 0;
  }

  const platform = platformOf(v.platform);
  const options: TraceOptions = { hosts: v.host, htmlHandling: htmlHandling(v['html-handling']) };
  if (v.dir || v.file) options.files = [...(v.dir ? listFiles(v.dir) : []), ...(v.file ?? [])];
  const set = parseRules(read(first), platform, { ...options, format: formatOf(first, platform) });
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
  const request = { method: v.method, headers, cookies: parseCookies(v.cookie?.join(';')), country: v.country };
  const run = (url: string) => {
    try {
      return trace(set, { url, ...request }, options);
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
    const results = urls.map(run);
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
        ...(options.files ? { files: options.files } : {}),
        ...(v.host ? { hosts: v.host } : {}),
        ...(options.htmlHandling ? { htmlHandling: options.htmlHandling } : {}),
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
