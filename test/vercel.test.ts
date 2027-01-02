// Examples from https://vercel.com/docs/project-configuration/vercel-json
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseRules, trace, type MockRequest, type TraceOptions } from '../src/index.ts';

const run = (config: object, request: string | MockRequest, options: TraceOptions = {}) =>
  trace(parseRules(JSON.stringify(config), 'vercel'), typeof request === 'string' ? { url: request } : request, options);
const first = (...args: Parameters<typeof run>) => run(...args).hops[0]!;
const codes = (config: object) => parseRules(JSON.stringify(config), 'vercel').diagnostics.map((d) => d.code);
const answer = (config: object, request: string | MockRequest) => {
  const hop = first(config, request);
  return [hop.status, hop.location];
};

test('redirect status codes', () => {
  const rule = (extra: object) => ({ redirects: [{ source: '/me', destination: '/profile.html', ...extra }] });
  assert.deepEqual(answer(rule({ permanent: false }), '/me'), [307, '/profile.html']);
  assert.deepEqual(answer(rule({ permanent: true }), '/me'), [308, '/profile.html']);
  assert.deepEqual(answer(rule({}), '/me'), [308, '/profile.html']);
  assert.deepEqual(answer(rule({ statusCode: 301 }), '/me'), [301, '/profile.html']);
  assert.deepEqual(codes(rule({ statusCode: 301, permanent: true })), ['bad-rule']);
});

test('external and catch-all redirects', () => {
  assert.equal(run({ redirects: [{ source: '/(.*)', destination: 'https://vercel.com/docs' }] }, '/a/b').finalUrl, 'https://vercel.com/docs');
});

test('wildcards and regex', () => {
  const blog = { redirects: [{ source: '/blog/:path*', destination: '/news/:path*' }] };
  assert.equal(first(blog, '/blog/a/b').location, '/news/a/b');
  const posts = { redirects: [{ source: '/posts/:path(\\d{1,})', destination: '/news/:path*' }] };
  assert.equal(first(posts, '/posts/123').location, '/news/123');
  assert.equal(first(posts, '/posts/abc').action, 'pass-through');
});

test('country header with a negative lookahead', () => {
  const rule = {
    redirects: [{
      source: '/:path((?!uk/).*)',
      has: [{ type: 'header', key: 'x-vercel-ip-country', value: 'GB' }],
      destination: '/uk/:path*', permanent: false,
    }],
  };
  const result = run(rule, { url: '/shop/tea', country: 'GB' });
  assert.deepEqual([result.outcome, result.finalUrl, result.redirects], ['redirect', 'https://example.com/uk/shop/tea', 1]);
  assert.equal(first(rule, { url: '/shop/tea', country: 'IN' }).action, 'pass-through');
  assert.equal(first(rule, { url: '/x', headers: { 'X-Vercel-IP-Country': 'GB' } }).location, '/uk/x');
});

test('query condition and query passing', () => {
  const rule = {
    redirects: [{ source: '/specific/:path*', has: [{ type: 'query', key: 'page', value: 'home' }], destination: '/another/:path*', permanent: false }],
  };
  assert.deepEqual(answer(rule, '/specific/mypath?page=home&id=1000'), [307, '/another/mypath?page=home&id=1000']);
  assert.equal(first(rule, '/specific/mypath?page=about').action, 'pass-through');
  assert.equal(first({ redirects: [{ source: '/', destination: '/new?path=foo' }] }, '/?baz=10').location, '/new?baz=10&path=foo');
});

test('value objects', () => {
  const rule = { redirects: [{ source: '/start', destination: '/end', has: [{ type: 'header', key: 'X-Custom-Header', value: { pre: 'valid', suf: 'value' } }] }] };
  assert.equal(first(rule, { url: '/start', headers: { 'x-custom-header': 'valid-value' } }).location, '/end');
  assert.match(first(rule, { url: '/start', headers: { 'x-custom-header': 'valid' } }).checks[0]!.reason, /does not end with/);
  const number = { redirects: [{ source: '/a', destination: '/b', has: [{ type: 'query', key: 'n', value: { gte: 5 } }] }] };
  assert.equal(first(number, '/a?n=5').action, 'redirect');
  assert.equal(first(number, '/a?n=4').action, 'pass-through');
});

test('named captures from has', () => {
  const rule = { redirects: [{ source: '/a', destination: '/b/:paramName', has: [{ type: 'cookie', key: 'c', value: 'first-(?<paramName>.*)' }] }] };
  assert.equal(first(rule, { url: '/a', cookies: { c: 'first-second' } }).location, '/b/second');
});

test('a destination may only use names that exist', () => {
  assert.deepEqual(codes({ redirects: [{ source: '/a/:id', destination: '/b/:slug' }] }), ['bad-rule']);
  assert.deepEqual(codes({ redirects: [{ source: '/a', destination: 'http://localhost:3000/b' }] }), []);
  assert.deepEqual(codes({ redirects: [{ source: '/a', has: [{ type: 'query', key: 'id' }], destination: '/b/:id' }] }), []);
});

test('rewrites', () => {
  assert.equal(first({ rewrites: [{ source: '/(.*)', destination: '/index.html' }] }, '/any/page').target, '/index.html');
  assert.equal(first({ rewrites: [{ source: '/resize/:width/:height', destination: '/api/sharp' }] }, '/resize/10/20').target, '/api/sharp?width=10&height=20');
  const proxy = first({ rewrites: [{ source: '/proxy/:match*', destination: 'https://example.org/:match*' }] }, '/proxy/a/b');
  assert.deepEqual([proxy.target, proxy.external], ['https://example.org/a/b', true]);
  const login = { rewrites: [{ source: '/dashboard', missing: [{ type: 'cookie', key: 'auth_token' }], destination: '/login' }] };
  assert.equal(first(login, '/dashboard').target, '/login');
  assert.equal(first(login, { url: '/dashboard', cookies: { auth_token: 'x' } }).action, 'pass-through');
  assert.equal(first({ rewrites: [{ source: '/atom.xml', destination: '/api/rss' }] }, '/atomXxml').action, 'pass-through');
  assert.equal(first({ rewrites: [{ source: '/((?!maintenance).*)', destination: '/maintenance' }] }, '/maintenance').action, 'pass-through');
});

test('order: redirects, then files, then rewrites', () => {
  const config = { rewrites: [{ source: '/a', destination: '/w' }], redirects: [{ source: '/a', destination: '/r' }] };
  assert.equal(first(config, '/a').rule, 'redirects[0]');
  assert.deepEqual(codes(config), ['unreachable']);
  const files = ['/a/index.html'];
  assert.equal(first({ rewrites: config.rewrites }, '/a', { files }).target, '/a/index.html');
  assert.equal(first({ redirects: config.redirects }, '/a', { files }).location, '/r');
});

test('headers add up and do not stop the search', () => {
  const config = {
    headers: [
      { source: '/service-worker.js', headers: [{ key: 'Cache-Control', value: 'public, max-age=0, must-revalidate' }] },
      { source: '/(.*)', headers: [{ key: 'X-Frame-Options', value: 'DENY' }] },
      { source: '/:path*', has: [{ type: 'query', key: 'authorized' }], headers: [{ key: 'x-authorized', value: 'true' }] },
    ],
  };
  assert.deepEqual(first(config, '/service-worker.js?authorized=1').headers, {
    'cache-control': 'public, max-age=0, must-revalidate', 'x-frame-options': 'DENY', 'x-authorized': 'true',
  });
  assert.deepEqual(first(config, '/x').headers, { 'x-frame-options': 'DENY' });
});

test('trailingSlash and cleanUrls', () => {
  assert.deepEqual(answer({ trailingSlash: false }, '/about/'), [308, '/about']);
  assert.deepEqual(answer({ trailingSlash: true }, '/about'), [308, '/about/']);
  assert.equal(first({ trailingSlash: true }, '/about/styles.css').action, 'pass-through');
  assert.deepEqual(answer({ trailingSlash: true }, '/about/styles'), [308, '/about/styles/']);
  assert.deepEqual(answer({ cleanUrls: true }, '/about.html'), [308, '/about']);
  assert.equal(first({ cleanUrls: true }, '/about', { files: ['/about.html'] }).target, '/about.html');
  assert.equal(first({ rewrites: [{ source: '/blog/:slug', destination: '/p' }] }, '/blog/hello/').checks[0]!.result, 'near');
});

test('trailingSlash against a rule that removes the slash is a loop', () => {
  const result = run({ trailingSlash: true, redirects: [{ source: '/about/', destination: '/about' }] }, '/about');
  assert.equal(result.outcome, 'loop');
});

test('source is case-sensitive and .well-known is reserved', () => {
  assert.match(first({ redirects: [{ source: '/Me', destination: '/b' }] }, '/me').checks[0]!.reason, /letter case/);
  assert.equal(first({ redirects: [{ source: '/(.*)', destination: '/b' }] }, '/.well-known/x').action, 'pass-through');
});

test('unsupported settings say so', () => {
  assert.equal(run({ routes: [{ src: '/a', dest: '/b' }] }, '/a').outcome, 'unsupported');
  assert.equal(run({ rewrites: [{ source: '/a', destination: { service: 'x' } }] }, '/a').outcome, 'unsupported');
  assert.equal(run({ redirects: [{ source: '/a', destination: '/b', env: ['X'] }] }, '/a').outcome, 'unsupported');
  assert.equal(trace(parseRules('{ nope', 'vercel'), { url: '/' }).outcome, 'unsupported');
});

test('unreachable rules', () => {
  const list = (...sources: string[]) => ({ rewrites: sources.map((source) => ({ source, destination: '/x' })) });
  assert.deepEqual(codes(list('/docs/:path*', '/docs/:page')), ['unreachable']);
  assert.deepEqual(codes(list('/(.*)', '/a/b')), ['unreachable']);
  assert.deepEqual(codes(list('/docs/:page', '/docs/:path*')), []);
  assert.deepEqual(codes(list('/docs/:id(\\d+)', '/docs/:page')), []);
  assert.deepEqual(codes({ rewrites: [{ source: '/a', destination: '/x', has: [{ type: 'host', value: 'b.example' }] }, { source: '/a', destination: '/y' }] }), []);
});

test('a broken file or rule is left out with a reason', () => {
  const messages = (config: unknown) => parseRules(JSON.stringify(config), 'vercel').diagnostics.map((d) => d.message).join(' ');
  const redirect = (rule: object) => messages({ redirects: [{ source: '/a', destination: '/b', ...rule }] });
  const cases: [string, RegExp][] = [
    [messages([]), /must hold a JSON object/],
    [messages({ proxy: {} }), /"proxy" is not supported and is left out/],
    [messages({ cleanUrls: 'yes' }), /"cleanUrls" must be true or false/],
    [messages({ redirects: {} }), /"redirects" must be an array/],
    [messages({ rewrites: { beforeFiles: [] } }), /Grouped "rewrites"/],
    [messages({ redirects: ['/a'] }), /must be an object/],
    [redirect({ source: 'a' }), /must be a path that starts/],
    [redirect({ destination: undefined }), /"destination" is missing/],
    [redirect({ source: '/a(' }), /not a valid pattern/],
    [redirect({ source: `/${'a'.repeat(4097)}` }), /at most 4096 characters/],
    [redirect({ has: {} }), /"has" must be an array/],
    [redirect({ has: ['x'] }), /each "has" entry must be an object/],
    [redirect({ has: [{ type: 'moon', key: 'x' }] }), /must be header, cookie, host or query/],
    [redirect({ has: [{ type: 'cookie' }] }), /needs a "key"/],
    [redirect({ missing: [{ type: 'host' }] }), /needs a "value"/],
    [redirect({ has: [{ type: 'query', key: 'a', value: 5 }] }), /must be text or an object/],
    [redirect({ has: [{ type: 'query', key: 'a', value: { like: 'x' } }] }), /does not know the value test "like"/],
    [redirect({ has: [{ type: 'query', key: 'a', value: '(?i)x' }] }), /syntax that JavaScript does not have/],
    [redirect({ permanent: true, statusCode: 301 }), /cannot be used together/],
    [redirect({ statusCode: 200 }), /200 is not a redirect status/],
    [redirect({ destination: '/a' }), /Redirects to itself/],
    [messages({ headers: [{ source: '/a', headers: [] }] }), /non-empty list of key and value/],
    [messages({ redirects: Array.from({ length: 2049 }, (_, i) => ({ source: `/${i}`, destination: '/b' })) }), /The limit is 2048/],
  ];
  for (const [got, want] of cases) assert.match(got, want);
});

test('headers from a rule that is not supported are left out, and a part match is explained', () => {
  const hop = first({ headers: [{ source: '/a', headers: [{ key: 'X-A', value: '1' }], odd: 1 }] }, '/a');
  assert.deepEqual(hop.headers, {});
  assert.match(hop.notes.join(' '), /headers from headers\[0\] are left out/);
  const near = first({ redirects: [{ source: '/a', destination: '/b', has: [{ type: 'cookie', key: 'c', value: 'ab' }] }] }, { url: '/a', cookies: { c: 'xabx' } });
  assert.match(near.checks[0]!.reason, /Part of the value does match/);
});
