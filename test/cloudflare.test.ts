// Examples from https://developers.cloudflare.com/pages/configuration/redirects/
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseRules, trace, type TraceOptions } from '../src/index.ts';

const run = (rules: string, url: string, options: TraceOptions = {}) =>
  trace(parseRules(rules, 'cloudflare', options), { url }, options);
const codes = (rules: string, options: TraceOptions = {}) => parseRules(rules, 'cloudflare', options).diagnostics.map((d) => d.code);

const DOCS_FILE = `/home301 / 301
/home302 / 302
/querystrings /?query=string 301
/twitch https://twitch.tv
/trailing /trailing/ 301
/notrailing/ /notrailing 301
/page/ /page2/#fragment 301
/blog/* https://blog.my.domain/:splat
/products/:code/:name /products?code=:code&name=:name`;

test('complete example from the docs', () => {
  const cases: [string, number, string][] = [
    ['/home301', 301, '/'],
    ['/home302', 302, '/'],
    ['/querystrings', 301, '/?query=string'],
    ['/twitch', 302, 'https://twitch.tv/'],
    ['/trailing', 301, '/trailing/'],
    ['/notrailing/', 301, '/notrailing'],
    ['/page/', 301, '/page2/#fragment'],
    ['/blog/a/b', 302, 'https://blog.my.domain/a/b'],
    ['/products/12/cup', 302, '/products?code=12&name=cup'],
  ];
  assert.deepEqual(codes(DOCS_FILE), []);
  for (const [url, status, location] of cases) {
    const hop = run(DOCS_FILE, url).hops[0]!;
    assert.deepEqual([hop.status, hop.location], [status, location], url);
  }
});

test('slash rules do not loop, since a source matches exactly', () => {
  assert.equal(run(DOCS_FILE, '/trailing').outcome, 'redirect');
  assert.equal(run(DOCS_FILE, '/notrailing/').outcome, 'redirect');
});

test('placeholders and splats', () => {
  const dates = '/blog/:year/:month/:date/:slug /news/:year/:month/:date/:slug';
  assert.equal(run(dates, '/blog/2024/01/02/hi').hops[0]!.location, '/news/2024/01/02/hi');
  assert.equal(run('/movies/:title /media/:title', '/movies/up').hops[0]!.location, '/media/up');
  assert.equal(run('/movies/:title /media/:title', '/movies/up/x').outcome, 'pass-through');
  assert.equal(run('/blog/* /posts/:splat', '/blog').outcome, 'pass-through');
});

test('proxying applies the first rule only', () => {
  const result = run('/a /b 200\n/b /c 200', '/a');
  assert.equal(result.outcome, 'rewrite');
  assert.equal(result.hops.length, 1);
  assert.equal(result.hops[0]!.target, '/b');
  assert.equal(run('/a /b 200\n/b /c 200', '/b').hops[0]!.target, '/c');
});

test('features the docs mark as unsupported are ignored with a reason', () => {
  const lines = [
    '/blog/* /blog/404.html 404',
    '/shop id=:id /blog/:id 301',
    '/ /us 302 Country=us',
    '/* /preview/:splat 302 Cookie=preview',
    'https://workers.example.com/* https://workers.example.com/blog/:splat 301',
    '/a https://other.example/ 200',
    '/a /b 301!',
  ];
  for (const line of lines) {
    const set = parseRules(line, 'cloudflare');
    assert.equal(set.rules.length, 0, line);
    assert.equal(set.diagnostics[0]!.severity, 'error', line);
  }
  assert.match(parseRules('/a /b 301!', 'cloudflare').diagnostics[0]!.message, /Netlify syntax/);
});

test('"/ /index.html 200" is never reported as a loop (workers-sdk issue 11824)', () => {
  const rule = '/ /index.html 200';
  for (const files of [undefined, ['/index.html']]) {
    assert.notEqual(run(rule, '/', { files }).outcome, 'loop');
    assert.equal(run(rule, '/', { files, htmlHandling: 'none' }).outcome, 'rewrite');
    assert.equal(run(rule, '/', { files, htmlHandling: 'none' }).hops[0]!.target, '/index.html');
  }
  assert.equal(run(rule, '/', { files: ['/index.html'] }).finalStatus, 200);
  assert.deepEqual(codes(rule), ['index-rewrite-ignored']);
  assert.deepEqual(codes(rule, { htmlHandling: 'none' }), []);
  assert.match(parseRules(rule, 'cloudflare').diagnostics[0]!.message, /valid and is not a loop/);
});

test('limits', () => {
  const statics = Array.from({ length: 2001 }, (_, i) => `/s${i} /t`).join('\n');
  assert.deepEqual(codes(statics), ['too-many-static']);
  const dynamics = Array.from({ length: 102 }, (_, i) => `/d${i}/* /t`).join('\n');
  assert.deepEqual(codes(dynamics), ['too-many-dynamic']);
  assert.equal(parseRules(dynamics, 'cloudflare').rules.length, 100);
  assert.deepEqual(codes(`/a /${'x'.repeat(1200)}`), ['line-too-long']);
});

test('redirects run even when a file exists', () => {
  assert.equal(run('/a /b', '/a', { files: ['/a.html', '/b.html'] }).finalUrl, 'https://example.com/b');
});

test('".html" stripping turns a redirect to the file into a loop', () => {
  const result = run('/about /about.html 301', '/about', { files: ['/about.html'] });
  assert.equal(result.outcome, 'loop');
  assert.deepEqual(result.hops.map((h) => h.rule), ['line 1', 'HTML handling']);
  assert.deepEqual(codes('/about /about.html 301'), ['html-strip-loop']);
});

test('HTML handling table from the Workers docs', () => {
  const files = ['/file.html', '/folder/index.html'];
  const serve = (url: string) => run('', url, { files }).hops[0]!;
  assert.equal(serve('/file').target, '/file.html');
  assert.equal(serve('/file.html').location, '/file');
  assert.equal(serve('/file/').location, '/file');
  assert.equal(serve('/folder').location, '/folder/');
  assert.equal(serve('/folder/').target, '/folder/index.html');
});

test('404 page and single-page app fallback', () => {
  const deep = ['/index.html', '/static/404.html'];
  assert.equal(run('', '/static/missing.js', { files: deep }).finalStatus, 404);
  assert.equal(run('', '/about', { files: deep }).finalStatus, 200);
  assert.equal(run('', '/about', { files: ['/index.html', '/404.html'] }).finalStatus, 404);
});

test('a captured slash cannot turn a path into another host', () => {
  assert.equal(run('/go/* /:splat 301', '/go//evil.example').hops[0]!.location, '/evil.example');
});

test('query is kept unless the destination has one', () => {
  assert.equal(run('/a /b 301', '/a?x=1').hops[0]!.location, '/b?x=1');
  assert.equal(run('/a /b?y=2 301', '/a?x=1').hops[0]!.location, '/b?y=2');
});

test('long lines, bad patterns and a folder address for a page', () => {
  assert.deepEqual(codes(`/${'a'.repeat(1500)} /b`), ['line-too-long']);
  assert.deepEqual(parseRules(`/${'a'.repeat(2500)} /b`, 'cloudflare').rules, []);
  assert.deepEqual(codes('/a/*/b/* /c\n/:x/:x /c'), ['bad-pattern', 'bad-pattern']);
  assert.equal(run('', '/%E0%A4%A', { files: ['/a.html'] }).hops[0]!.status, 404);
  assert.equal(run('', '/a/index/', { files: ['/b.html'] }).hops[0]!.location, '/a/');
  assert.equal(run('', '/a/index', { files: ['/b.html'] }).hops[0]!.location, '/a/');
});
