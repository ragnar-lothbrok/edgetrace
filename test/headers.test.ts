// Examples from https://developers.cloudflare.com/pages/configuration/headers/
// and https://docs.netlify.com/manage/routing/headers/
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseHeaders, parseRules, trace, type Platform } from '../src/index.ts';

const headersFor = (platform: Platform, text: string, url: string, rules = '', files?: string[]) => {
  const result = trace(parseRules(rules, platform), { url }, { headerRules: parseHeaders(text, platform), files });
  return result.hops.at(-1)!.headers;
};
const codes = (platform: Platform, text: string) => parseHeaders(text, platform).diagnostics.map((d) => d.code);

const CF_DOCS = `# This is a comment
/secure/page
	X-Frame-Options: DENY
	X-Content-Type-Options: nosniff
	Referrer-Policy: no-referrer

/static/*
	Access-Control-Allow-Origin: *
	X-Robots-Tag: nosnippet

https://myproject.pages.dev/*
	X-Robots-Tag: noindex`;

test('cloudflare: the table of examples in the docs', () => {
  assert.deepEqual(headersFor('cloudflare', CF_DOCS, 'https://custom.domain/secure/page'),
    { 'x-frame-options': 'DENY', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
  assert.deepEqual(headersFor('cloudflare', CF_DOCS, 'https://custom.domain/static/image.jpg'),
    { 'access-control-allow-origin': '*', 'x-robots-tag': 'nosnippet' });
  assert.deepEqual(headersFor('cloudflare', CF_DOCS, 'https://myproject.pages.dev/home'), { 'x-robots-tag': 'noindex' });
  assert.deepEqual(headersFor('cloudflare', CF_DOCS, 'https://myproject.pages.dev/secure/page'),
    { 'x-frame-options': 'DENY', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex' });
  // A header set by two rules is joined with a comma.
  assert.deepEqual(headersFor('cloudflare', CF_DOCS, 'https://myproject.pages.dev/static/styles.css'),
    { 'access-control-allow-origin': '*', 'x-robots-tag': 'nosnippet, noindex' });
});

test('cloudflare: a rule with a host ignores the scheme and port of the request', () => {
  assert.deepEqual(headersFor('cloudflare', 'https://example.com/path\n  X-A: 1', 'http://example.com:1234/path'), { 'x-a': '1' });
  assert.deepEqual(headersFor('cloudflare', 'https://example.com/path\n  X-A: 1', 'https://other.example/path'), {});
});

test('cloudflare: "! Name" removes what an earlier rule added, and order matters', () => {
  const file = `/assets/*
  Cache-Control: public, max-age=0, s-maxage=86400

/assets/model.bin
  ! Cache-Control
  Cache-Control: public, max-age=604800`;
  assert.deepEqual(headersFor('cloudflare', file, '/assets/model.bin'), { 'cache-control': 'public, max-age=604800' });
  assert.deepEqual(headersFor('cloudflare', file, '/assets/other.bin'), { 'cache-control': 'public, max-age=0, s-maxage=86400' });
  const reversed = `/assets/model.bin
  ! Cache-Control
  Cache-Control: public, max-age=604800

/assets/*
  Cache-Control: public, max-age=0, s-maxage=86400`;
  assert.deepEqual(headersFor('cloudflare', reversed, '/assets/model.bin'),
    { 'cache-control': 'public, max-age=604800, public, max-age=0, s-maxage=86400' });
  assert.deepEqual(headersFor('cloudflare', '/*\n  Content-Security-Policy: default-src \'self\';\n\n/*.jpg\n  ! Content-Security-Policy', '/a.jpg'), {});
  // Without the space it is not a removal.
  assert.deepEqual(codes('cloudflare', '/*\n  !X-A'), ['bad-header', 'no-headers']);
});

test('cloudflare: splats and placeholders can be used in values', () => {
  assert.deepEqual(headersFor('cloudflare', '/movies/:title\n  x-movie-name: You are watching ":title"', '/movies/heat'),
    { 'x-movie-name': 'You are watching "heat"' });
  assert.deepEqual(headersFor('cloudflare', 'https://:project.pages.dev/*\n  Access-Control-Allow-Origin: https://staging.:project.pages.dev/', 'https://shop.pages.dev/a/b'),
    { 'access-control-allow-origin': 'https://staging.shop.pages.dev/' });
  // A placeholder does not cross "/", and the path is case-sensitive.
  assert.deepEqual(headersFor('cloudflare', '/movies/:title\n  X-A: 1', '/movies/a/b'), {});
  assert.deepEqual(headersFor('cloudflare', '/Movies\n  X-A: 1', '/movies'), {});
});

test('cloudflare: paths and lines that are ignored are reported', () => {
  assert.deepEqual(codes('cloudflare', 'http://example.com/a\n  X-A: 1'), ['bad-path']);
  assert.deepEqual(codes('cloudflare', 'https://example.com:8080/a\n  X-A: 1'), ['bad-path']);
  assert.deepEqual(codes('cloudflare', '/a/*/b/*\n  X-A: 1'), ['bad-path']);
  assert.deepEqual(codes('cloudflare', '/*/:splat\n  X-A: 1'), ['bad-path']);
  assert.deepEqual(codes('cloudflare', 'X-A: 1'), ['no-path']);
  assert.deepEqual(codes('cloudflare', '/a\n  X A: 1\n  X-B'), ['bad-header', 'bad-header', 'no-headers']);
  assert.deepEqual(codes('cloudflare', `/a\n  X-A: ${'x'.repeat(2000)}`), ['line-too-long', 'no-headers']);
  // The headers under a rejected path are skipped quietly, not reported one by one.
  assert.equal(parseHeaders('http://example.com/a\n  X-A: 1\n  X-B: 2\n/b\n  X-C: 3', 'cloudflare').rules.length, 1);
});

test('cloudflare: only 100 rules are read', () => {
  const file = Array.from({ length: 101 }, (_, i) => `/p${i}\n  X-A: ${i}`).join('\n');
  const set = parseHeaders(file, 'cloudflare');
  assert.equal(set.rules.length, 100);
  assert.deepEqual(set.diagnostics.map((d) => d.code), ['too-many-rules']);
  assert.deepEqual(headersFor('cloudflare', file, '/p100'), {});
});

test('cloudflare: a repeated path keeps the later block, as Pages does, and says so', () => {
  const file = '/a\n  X-A: 1\n/b\n  X-B: 1\n/a\n  X-C: 1';
  assert.deepEqual(headersFor('cloudflare', file, '/a'), { 'x-c': '1' });
  assert.deepEqual(codes('cloudflare', file), ['duplicate-path']);
});

test('cloudflare: warns when Workers would apply the rules in another order', () => {
  // "/*" sorts before "/z/*", so on Workers the removal would run first and do nothing.
  assert.deepEqual(codes('cloudflare', '/z/*\n  X-A: 1\n/*/b\n  ! X-A'), []);
  assert.deepEqual(codes('cloudflare', '/z/*\n  X-A: 1\n/*\n  ! X-A'), ['workers-order']);
  assert.deepEqual(codes('cloudflare', '/z/:page\n  X-A: 1\n/*\n  X-A: 2'), ['workers-order']);
  // Rules that never meet on one request are left alone.
  assert.deepEqual(codes('cloudflare', '/z\n  X-A: 1\n/a\n  X-A: 2'), []);
  // Different headers, or already sorted: the order makes no difference.
  assert.deepEqual(codes('cloudflare', '/z/*\n  X-A: 1\n/*\n  X-B: 2'), []);
  assert.deepEqual(codes('cloudflare', '/*\n  X-A: 1\n/z\n  ! X-A'), []);
});

test('cloudflare: redirects get the headers too, and a 404 loses its Cache-Control', () => {
  const set = parseRules('/old /new 301', 'cloudflare');
  const result = trace(set, { url: '/old' }, { headerRules: parseHeaders('/*\n  X-A: 1\n  Cache-Control: max-age=600', 'cloudflare'), files: ['/index.html', '/404.html'] });
  assert.equal(result.hops[0]!.headers['x-a'], '1');
  assert.match(result.hops[0]!.notes.join(' '), /Pages adds _headers to redirects too/);
  assert.equal(result.finalStatus, 404);
  assert.deepEqual(result.hops[1]!.headers, { 'x-a': '1' });
  assert.match(result.hops[1]!.notes.join(' '), /drops a custom Cache-Control/);
});

test('cloudflare: headers are matched against the request, not the rewritten path', () => {
  const headers = headersFor('cloudflare', '/app/*\n  X-A: app\n/shell\n  X-B: shell', '/app/x', '/app/* /shell 200', ['/shell.html']);
  assert.deepEqual(headers, { 'x-a': 'app' });
});

test('netlify: the examples in the docs', () => {
  const file = `# a path:
/templates/index.html
  # headers for that path:
  X-Frame-Options: DENY
# another path:
/templates/index2.html
  # headers for that path:
  X-Frame-Options: SAMEORIGIN`;
  assert.deepEqual(headersFor('netlify', file, '/templates/index.html'), { 'x-frame-options': 'DENY' });
  assert.deepEqual(headersFor('netlify', file, '/templates/index2.html'), { 'x-frame-options': 'SAMEORIGIN' });
  assert.deepEqual(headersFor('netlify', '/*\n  X-Frame-Options: DENY', '/any/page'), { 'x-frame-options': 'DENY' });
});

test('netlify: the same header several times is joined into one', () => {
  const file = '/*\n  cache-control: max-age=0\n  cache-control: no-cache\n  Cache-Control: no-store\n  cache-control: must-revalidate';
  assert.deepEqual(headersFor('netlify', file, '/'), { 'cache-control': 'max-age=0, no-cache, no-store, must-revalidate' });
});

test('netlify: wildcards, placeholders, letter case and trailing slashes', () => {
  const on = (path: string, url: string) => 'x-a' in headersFor('netlify', `${path}\n  X-A: 1`, url);
  assert.ok(on('/a/*', '/a/b/c'));
  assert.ok(on('/a/*', '/a'));
  assert.ok(on('/a/:x', '/a/b'));
  assert.ok(!on('/a/:x', '/a/b/c'));
  assert.ok(on('/a/*.js', '/a/app.js'));
  assert.ok(!on('/a/*.js', '/a/app.css'));
  assert.ok(on('/Docs/Page', '/docs/page/'));
  assert.deepEqual(codes('netlify', '/templates/:placeholder*\n  X-A: 1'), ['mixed-segment']);
});

test('netlify: headers the platform sets itself get a warning', () => {
  assert.deepEqual(codes('netlify', '/*\n  Location: /x\n  Content-Length: 5\n  X-A: 1'), ['reserved-header', 'reserved-header']);
  assert.deepEqual(headersFor('netlify', '/*\n  Location: /x\n  Content-Length: 5\n  X-A: 1', '/'), { 'x-a': '1' });
  assert.deepEqual(codes('netlify', '/*\n  Location: /x'), ['reserved-header']);
  assert.deepEqual(codes('netlify', 'X-A: 1\n/a\n  nonsense\n/b'), ['no-path', 'bad-header', 'no-headers', 'no-headers']);
});

test('netlify: only files Netlify serves get the headers', () => {
  const file = parseHeaders('/*\n  X-A: 1', 'netlify');
  const set = parseRules('/old /new 301\n/api/* https://api.example.com/:splat 200', 'netlify');
  const moved = trace(set, { url: '/old' }, { headerRules: file, files: ['/new.html'] });
  assert.deepEqual(moved.hops[0]!.headers, {});
  assert.match(moved.hops[0]!.notes.join(' '), /not shown on the redirect/);
  assert.deepEqual(moved.hops[1]!.headers, { 'x-a': '1' });
  const proxied = trace(set, { url: '/api/items' }, { headerRules: file });
  assert.deepEqual(proxied.hops[0]!.headers, {});
  assert.match(proxied.hops[0]!.notes.join(' '), /does not add custom headers to content it proxies/);
});

test('netlify: a later rule for the same header wins, with a note', () => {
  const result = trace(parseRules('', 'netlify'), { url: '/a/b' }, { headerRules: parseHeaders('/*\n  X-A: 1\n  X-B: 1\n/a/*\n  X-A: 2', 'netlify') });
  assert.deepEqual(result.hops[0]!.headers, { 'x-a': '2', 'x-b': '1' });
  assert.match(result.hops[0]!.notes.join(' '), /both set "x-a"/);
});

test('the trace lists the header rules that matched', () => {
  const result = trace(parseRules('', 'cloudflare'), { url: '/a' }, { headerRules: parseHeaders('/a\n  X-A: 1\n/b\n  X-B: 1', 'cloudflare') });
  assert.deepEqual(result.hops[0]!.checks.map((c) => [c.where, c.result]), [['_headers line 1', 'header']]);
});

test('a headers file is refused where it cannot apply', () => {
  assert.throws(() => parseHeaders('/*\n  X-A: 1', 'vercel'), /Vercel has no _headers file/);
  const netlify = parseHeaders('/*\n  X-A: 1', 'netlify');
  assert.throws(() => trace(parseRules('', 'cloudflare'), { url: '/' }, { headerRules: netlify }), /read for netlify, but the rules are for cloudflare/);
});

test('without a headers file nothing changes', () => {
  const hop = trace(parseRules('/a /b 301', 'cloudflare'), { url: '/a' }).hops[0]!;
  assert.deepEqual(hop.headers, {});
  assert.equal(hop.checks.length, 1);
});
