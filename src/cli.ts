#!/usr/bin/env node
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { formatDiagnostics, formatTrace } from './format.ts';
import { runTests, validateTestFile } from './testfile.ts';
import { parseCookies, parseRules, trace } from './trace.ts';
import { PLATFORMS, type Platform, type TraceOptions } from './types.ts';

const HELP = `edgetrace - see how redirect and rewrite rules handle a request

Usage
  edgetrace trace <rules file> <url> --platform <name> [options]
  edgetrace test <test file> [--strict] [--json]
  edgetrace check <rules file> --platform <name> [--strict] [--json]

Platforms: ${PLATFORMS.join(', ')}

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

Output options
      --all                Also list rules that do not match
      --json               Print JSON
      --strict             Fail on warnings about the rules file too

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
  const [command, first, second] = positionals;
  if (v.help || !command) {
    console.log(HELP);
    return v.help ? 0 : 2;
  }
  if (!['trace', 'test', 'check'].includes(command)) throw new UsageError(`Unknown command "${command}".`);
  if (!first) throw new UsageError(`"${command}" needs a file.`);

  const htmlHandling = (value: string | undefined): 'auto' | 'none' | undefined => {
    if (value === undefined || value === 'auto' || value === 'none') return value;
    throw new UsageError(`html handling "${value}" is not supported. Use auto or none.`);
  };
  const platformOf = (value: string | undefined): Platform => {
    if (PLATFORMS.includes(value as Platform)) return value as Platform;
    throw new UsageError(`${value ? `Unknown platform "${value}".` : 'Say which platform the rules are for.'} Use ${PLATFORMS.join(', ')}.`);
  };

  if (command === 'test') {
    const data = (() => {
      try {
        return validateTestFile(JSON.parse(read(first)));
      } catch (error) {
        throw new UsageError((error as Error).message);
      }
    })();
    const handling = htmlHandling(data.htmlHandling);
    const set = parseRules(read(resolve(dirname(first), data.rules)), platformOf(data.platform), { htmlHandling: handling });
    const report = runTests(set, data);
    const problems = set.diagnostics.filter((d) => d.severity === 'error' || (v.strict && d.severity === 'warning'));
    if (v.json) console.log(JSON.stringify({ ...report, diagnostics: set.diagnostics }, null, 2));
    else {
      for (const c of report.cases) {
        console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}`);
        for (const f of c.failures) console.log(`       ${f}`);
        if (!c.ok && c.result) console.log(formatTrace(c.result, v.all).replace(/^/gm, '       '));
      }
      if (set.diagnostics.length) console.log(`\nAbout ${data.rules}\n${formatDiagnostics(set.diagnostics)}`);
      console.log(`\n${report.passed} passed, ${report.failed} failed${problems.length ? `, ${problems.length} problem${problems.length > 1 ? 's' : ''} in the rules file` : ''}`);
    }
    return report.failed || problems.length ? 1 : 0;
  }

  const options: TraceOptions = { hosts: v.host, htmlHandling: htmlHandling(v['html-handling']) };
  if (v.dir || v.file) options.files = [...(v.dir ? listFiles(v.dir) : []), ...(v.file ?? [])];
  const set = parseRules(read(first), platformOf(v.platform), options);

  if (command === 'check') {
    if (v.json) console.log(JSON.stringify(set.diagnostics, null, 2));
    else console.log(set.diagnostics.length ? formatDiagnostics(set.diagnostics) : `${set.rules.length} rules, no problems found.`);
    return set.diagnostics.some((d) => d.severity === 'error' || (v.strict && d.severity === 'warning')) ? 1 : 0;
  }

  if (!second) throw new UsageError('"trace" needs a URL or path.');
  const headers: Record<string, string> = {};
  for (const h of v.header ?? []) {
    const colon = h.indexOf(':');
    if (colon < 1) throw new UsageError(`Header "${h}" should look like "Name: value".`);
    headers[h.slice(0, colon).trim()] = h.slice(colon + 1).trim();
  }
  let result;
  try {
    result = trace(set, { url: second, method: v.method, headers, cookies: parseCookies(v.cookie?.join(';')), country: v.country }, options);
  } catch (error) {
    throw new UsageError(`Cannot trace "${second}": ${(error as Error).message}`);
  }
  if (v.json) console.log(JSON.stringify({ ...result, diagnostics: set.diagnostics }, null, 2));
  else {
    if (set.diagnostics.length) console.log(`${formatDiagnostics(set.diagnostics)}\n`);
    console.log(formatTrace(result, v.all));
  }
  return ['loop', 'too-many-redirects', 'unsupported'].includes(result.outcome) ? 1 : 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  if (!(error instanceof UsageError)) throw error;
  console.error(`edgetrace: ${error.message}\nRun "edgetrace --help" for usage.`);
  process.exitCode = 2;
}
