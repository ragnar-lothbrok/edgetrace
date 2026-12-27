import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseRules, parseUrlList, runTests, starterTests, trace, validateTestFile } from '../src/index.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = (...args: string[]) => spawnSync(process.execPath, [join(root, 'src/cli.ts'), ...args], { cwd: root, encoding: 'utf8' });
const SITE = ['/index.html', '/about.html', '/shell.html', '/404.html'].flatMap((f) => ['--file', f]);
const tmp = mkdtempSync(join(tmpdir(), 'edgetrace-list-'));
after(() => rmSync(tmp, { recursive: true, force: true }));
const file = (name: string, text: string) => {
  writeFileSync(join(tmp, name), text);
  return join(tmp, name);
};

test('a URL list is one per line, without comments and blank lines', () => {
  assert.deepEqual(parseUrlList('# old\n/a\n\n  /b?x=1  \r\nhttps://example.com/c\n'), ['/a', '/b?x=1', 'https://example.com/c']);
  assert.deepEqual(parseUrlList(''), []);
});

test('a sitemap gives its <loc> entries', () => {
  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://example.com/</loc><lastmod>2026-01-01</lastmod></url>
  <url>
    <loc> https://example.com/a?x=1&amp;y=2 </loc>
  </url>
  <url><loc><![CDATA[https://example.com/b]]></loc></url>
</urlset>`;
  assert.deepEqual(parseUrlList(sitemap), ['https://example.com/', 'https://example.com/a?x=1&y=2', 'https://example.com/b']);
});

test('starter tests expect what the rules do now, and pass against them', () => {
  const set = parseRules('/a /b 301\n/b /c 301\n/x /x/ 301', 'netlify');
  const urls = ['/a', '/nothing', '/x', 'https://example.com/a'];
  const options = { files: ['/c.html'] };
  const tests = starterTests(urls, urls.map((url) => trace(set, { url }, options)), { country: 'IN', headers: {}, method: undefined });
  assert.deepEqual(tests[0], { url: '/a', country: 'IN', expect: { outcome: 'redirect', finalUrl: '/c', redirects: 2, finalStatus: 200 } });
  assert.deepEqual(tests[1]!.expect, { outcome: 'pass-through', finalUrl: '/nothing', redirects: 0, finalStatus: 404 });
  assert.equal(tests[2]!.expect.outcome, 'loop');
  // A full URL in gives a full URL out.
  assert.equal(tests[3]!.expect.finalUrl, 'https://example.com/c');
  const report = runTests(set, { ...options, tests });
  assert.deepEqual([report.passed, report.failed], [4, 0]);
  // They are real checks: change a rule and one fails.
  assert.equal(runTests(parseRules('/a /b 301\n/b /d 301', 'netlify'), { ...options, tests }).failed > 0, true);
});

test('list prints one line per URL and a count', () => {
  const run = cli('list', 'examples/cloudflare/_redirects', 'examples/old-urls.txt', '-p', 'cloudflare', ...SITE);
  assert.equal(run.status, 0, run.stderr);
  const lines = run.stdout.trim().split('\n');
  assert.match(lines[0]!, /^\/home\s+→ {2}\/ {2}\[301 → 200\] {2}line 1$/);
  assert.match(lines[3]!, /^\/docs\/start\s+→ {2}https:\/\/docs\.example\.com\/start {2}\[301\] {2}line 4$/);
  assert.match(lines[4]!, /^\/app\/settings\s+serves \/shell\.html {2}\[200\] {2}line 5$/);
  assert.match(lines[5]!, /^\/contact\s+no rule {2}\[404\]$/);
  assert.equal(lines.at(-1), '6 URLs: 4 redirected, 1 rewritten, 1 unchanged');
});

test('list exits 1 when a URL loops, and --json has every trace', () => {
  const rules = file('loop_redirects', '/a /b 301\n/b /a 301\n/c /d 301\n');
  const urls = file('urls.txt', '/a\n/c\n');
  const run = cli('list', rules, urls, '-p', 'netlify');
  assert.equal(run.status, 1);
  assert.match(run.stdout, /^\/a\s+LOOP {2}Redirect loop/m);
  assert.match(run.stdout, /2 URLs: 1 redirected, 1 in a loop/);
  const json = JSON.parse(cli('list', rules, urls, '-p', 'netlify', '--json').stdout);
  assert.deepEqual(json.results.map((r: { url: string; outcome: string }) => [r.url, r.outcome]), [['/a', 'loop'], ['/c', 'redirect']]);
});

test('--write-tests saves a test file that passes, and never overwrites one', () => {
  const rules = file('_redirects', '/old/* /new/:splat 301\n/gone /404 404\n');
  const headers = file('_headers', '/new/*\n  X-A: 1\n');
  const urls = file('more.txt', '/old/a?x=1\n/gone\n/stay\n');
  const out = join(tmp, 'starter.test.json');
  const run = cli('list', rules, urls, '-p', 'netlify', '--country', 'nz', '--file', '/new/a.html', '--headers-file', headers, '--write-tests', out);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stderr, /Wrote 3 tests/);
  const written = validateTestFile(JSON.parse(readFileSync(out, 'utf8')));
  assert.deepEqual([written.platform, written.rules, written.headersFile, written.files], ['netlify', '_redirects', '_headers', ['/new/a.html']]);
  assert.deepEqual(written.tests[0], { url: '/old/a?x=1', country: 'nz', expect: { outcome: 'redirect', finalUrl: '/new/a?x=1', redirects: 1, finalStatus: 200 } });
  const check = cli('test', out);
  assert.equal(check.status, 0, check.stdout);
  assert.match(check.stdout, /3 passed, 0 failed/);

  const again = cli('list', rules, urls, '-p', 'netlify', '--write-tests', out);
  assert.equal(again.status, 2);
  assert.match(again.stderr, /already exists/);
  assert.equal(JSON.parse(readFileSync(out, 'utf8')).tests[0].country, 'nz');
});

test('list refuses wrong usage', () => {
  const empty = file('empty.txt', '# nothing here\n');
  assert.equal(cli('list', 'examples/cloudflare/_redirects', '-p', 'cloudflare').status, 2);
  assert.match(cli('list', 'examples/cloudflare/_redirects', empty, '-p', 'cloudflare').stderr, /has no URLs/);
  assert.match(cli('list', 'examples/cloudflare/_redirects', 'examples/old-urls.txt').stderr, /Say which platform/);
  assert.match(cli('list', 'examples/cloudflare/_redirects', file('bad.txt', 'http://[oops\n'), '-p', 'cloudflare').stderr, /Cannot trace/);
  assert.match(cli('trace', 'examples/cloudflare/_redirects', '/a', '-p', 'cloudflare', '--write-tests', 'x.json').stderr, /only works with "list"/);
  assert.match(cli('test', 'examples/netlify.test.json', 'extra').stderr, /takes 1 file/);
});

test('command line: netlify.toml is picked by its file name', () => {
  const run = cli('trace', 'examples/netlify-toml/netlify.toml', '/blog/a', '-p', 'netlify');
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /redirect 301 \/journal\/a \(redirects\[2\]\)/);
  assert.match(run.stdout, /header x-frame-options: DENY/);
  const wrong = cli('trace', 'examples/netlify-toml/netlify.toml', '/', '-p', 'cloudflare');
  assert.equal(wrong.status, 2);
  assert.match(wrong.stderr, /looks like a netlify\.toml file, but the platform is cloudflare/);
  assert.equal(cli('check', file('bad.toml', '[[redirects]\n'), '-p', 'netlify').status, 1);
  assert.equal(cli('trace', file('bad2.toml', '[[redirects]\n'), '/', '-p', 'netlify').status, 1);
});

test('command line: --headers-file shows headers and reports problems in the file', () => {
  const run = cli('trace', 'examples/cloudflare/_redirects', '/app/settings', '-p', 'cloudflare', ...SITE, '--headers-file', 'examples/cloudflare/_headers');
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /\+ _headers line 7: \/app\/\*/);
  assert.match(run.stdout, /header cache-control: no-store\n/);
  assert.match(run.stdout, /header x-app-section: settings/);
  const refused = cli('trace', 'examples/vercel/vercel.json', '/', '-p', 'vercel', '--headers-file', 'examples/cloudflare/_headers');
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /Vercel has no _headers file/);
  assert.equal(cli('trace', 'examples/cloudflare/_redirects', '/', '-p', 'cloudflare', '--headers-file', 'no-such-file').status, 2);
  const bad = file('bad_headers', 'http://example.com/a\n  X-A: 1\n');
  const check = cli('check', 'examples/cloudflare/_redirects', '-p', 'cloudflare', '--headers-file', bad);
  assert.equal(check.status, 1);
  assert.match(check.stdout, /error: _headers line 1: Ignored: the path must start with/);
});

test('test files: headersFile is used, and a header can be required to be absent', () => {
  const dir = mkdtempSync(join(tmp, 'case-'));
  writeFileSync(join(dir, '_redirects'), '/old /new 301\n');
  writeFileSync(join(dir, '_headers'), '/new\n  X-A: 1\n');
  const write = (expectA: string | null, extra = {}) => {
    const path = join(dir, 't.json');
    writeFileSync(path, JSON.stringify({ platform: 'netlify', rules: './_redirects', headersFile: './_headers', ...extra, tests: [
      { url: '/old', expect: { headers: { 'X-A': expectA } } },
      { url: '/other', expect: { headers: { 'x-a': null } } },
    ] }));
    return path;
  };
  assert.match(cli('test', write('1')).stdout, /2 passed, 0 failed/);
  const failing = cli('test', write('2'));
  assert.equal(failing.status, 1);
  assert.match(failing.stdout, /header X-A: expected "2", got "1"/);
  assert.match(cli('test', write(null)).stdout, /header X-A: expected null, got "1"/);
  // Without the headers file the same expectation fails, so the field is really used.
  writeFileSync(join(dir, 'none.json'), JSON.stringify({ platform: 'netlify', rules: './_redirects', tests: [{ url: '/old', expect: { headers: { 'X-A': '1' } } }] }));
  assert.equal(cli('test', join(dir, 'none.json')).status, 1);
  assert.throws(() => validateTestFile({ platform: 'netlify', rules: 'r', headersFile: 5, tests: [{ url: '/', expect: { status: 200 } }] }), /"headersFile" must be a path/);
  const vercel = join(dir, 'v.json');
  writeFileSync(vercel, JSON.stringify({ platform: 'vercel', rules: './_redirects', headersFile: './_headers', tests: [{ url: '/', expect: { status: 200 } }] }));
  assert.equal(cli('test', vercel).status, 2);
});
