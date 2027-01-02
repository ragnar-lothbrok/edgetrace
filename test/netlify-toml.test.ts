// Examples from https://docs.netlify.com/manage/routing/redirects/overview/
// (Syntax for the Netlify configuration file) and https://docs.netlify.com/manage/routing/headers/
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseRules, trace, type MockRequest, type TraceOptions } from '../src/index.ts';

const toml = (text: string) => parseRules(text, 'netlify', { format: 'toml' });
const go = (text: string, request: MockRequest | string, options: TraceOptions = {}) =>
  trace(toml(text), typeof request === 'string' ? { url: request } : request, options);
const codes = (text: string) => toml(text).diagnostics.map((d) => d.code);

const DOCS = `[[redirects]]
  from = "/old-path"
  to = "/new-path"
  status = 301
  force = false
  query = {path = ":path"}
  conditions = {Language = ["en"], Country = ["US"], Role = ["admin"]}

## This rule redirects to an external API, signing requests with a secret
[[redirects]]
  from = "/search"
  to = "https://api.mysearch.com"
  status = 200
  force = true # COMMENT: ensure that we always redirect
  headers = {X-From = "Netlify"}
  signed = "API_SIGNATURE_TOKEN"`;

test('the example in the docs is read', () => {
  const set = toml(DOCS);
  assert.deepEqual(set.rules.map((r) => [r.where, r.source, r.destination, r.status, r.force]), [
    ['redirects[0]', '/old-path', '/new-path', 301, false],
    ['redirects[1]', '/search', 'https://api.mysearch.com', 200, true],
  ]);
  assert.equal(set.rules[0]!.unsupported, undefined);
  assert.deepEqual(set.diagnostics.map((d) => d.code).sort(), ['proxy-headers', 'signed']);
  const proxied = go(DOCS, '/search', { files: ['/search.html'] });
  assert.equal(proxied.outcome, 'rewrite');
  assert.equal(proxied.hops[0]!.target, 'https://api.mysearch.com/');
  const visitor = { url: '/old-path?path=x', country: 'US', headers: { 'Accept-Language': 'en' } };
  assert.equal(go(DOCS, { ...visitor, roles: ['admin'] }).hops[0]!.rule, 'redirects[0]');
  assert.equal(go(DOCS, visitor).hops[0]!.rule, undefined);
});

test('status is 301 and force is false unless the table says otherwise', () => {
  const rules = '[[redirects]]\n  from = "/a"\n  to = "/b"';
  const moved = go(rules, '/a');
  assert.equal(moved.hops[0]!.status, 301);
  assert.equal(moved.hops[0]!.rule, 'redirects[0]');
  // A file at the path wins without force.
  assert.equal(go(rules, '/a', { files: ['/a.html'] }).outcome, 'pass-through');
  assert.equal(go(`${rules}\n  force = true`, '/a', { files: ['/a.html'] }).outcome, 'redirect');
});

test('query and conditions work as in a _redirects file', () => {
  const rules = `[[redirects]]
  from = "/store"
  to = "/products/:id"
  query = {id = ":id"}

[[redirects]]
  from = "/"
  to = "/anz"
  status = 302
  conditions = {Country = ["au", "nz"]}

[[redirects]]
  from = "/"
  to = "/he"
  status = 302
  conditions = {language = "he, ar"}

[[redirects]]
  from = "/beta"
  to = "/new"
  status = 302
  conditions = {Cookie = ["beta"]}`;
  assert.equal(go(rules, '/store?id=42').hops[0]!.location, '/products/42?id=42');
  assert.equal(go(rules, '/store').outcome, 'pass-through');
  assert.equal(go(rules, { url: '/', country: 'NZ' }).hops[0]!.location, '/anz');
  assert.equal(go(rules, { url: '/', country: 'IN', headers: { 'Accept-Language': 'ar-EG' } }).hops[0]!.location, '/he');
  assert.equal(go(rules, { url: '/', country: 'IN' }).outcome, 'pass-through');
  assert.equal(go(rules, { url: '/beta', cookies: { beta: '1' } }).hops[0]!.location, '/new');
  assert.equal(go(rules, '/beta').outcome, 'pass-through');
});

test('splats, the short form and domain-level rules', () => {
  assert.equal(go('[[redirects]]\n from = "/blog/*"\n to = "/journal/:splat"', '/blog/2024/hello').hops[0]!.location, '/journal/2024/hello');
  // "to" may be left out for a "/*" source with a 2xx status.
  const short = toml('[[redirects]]\n from = "/app/*"\n status = 200');
  assert.equal(short.rules[0]!.destination, '/app/:splat');
  assert.deepEqual(codes('[[redirects]]\n from = "/app"\n status = 200'), ['bad-rule']);
  const domain = '[[redirects]]\n from = "https://blog.example.com/*"\n to = "https://www.example.com/blog/:splat"\n status = 301\n force = true';
  assert.equal(go(domain, 'https://blog.example.com/post').hops[0]!.location, 'https://www.example.com/blog/post');
  assert.equal(go(domain, 'https://www.example.com/post').outcome, 'pass-through');
});

test('tables Netlify would reject are reported and left out', () => {
  assert.deepEqual(codes('[[redirects]]\n to = "/b"'), ['bad-rule']);
  assert.deepEqual(codes('[[redirects]]\n from = "/a"'), ['bad-rule']);
  assert.deepEqual(codes('[[redirects]]\n from = "/a"\n to = "b"'), ['bad-rule']);
  assert.deepEqual(codes('[[redirects]]\n from = "/a"\n to = "/b"\n status = "soon"'), ['bad-status']);
  assert.deepEqual(codes('[[redirects]]\n from = "/a"\n to = "/b"\n force = "yes"'), ['bad-rule']);
  assert.deepEqual(codes('[[redirects]]\n from = "/a"\n to = "/b"\n query = "id=1"'), ['bad-query']);
  assert.deepEqual(codes('[[redirects]]\n from = "/a"\n to = "/b"\n conditions = {Country = 5}'), ['bad-conditions']);
  assert.deepEqual(codes('[[redirects]]\n from = "/.netlify/x"\n to = "/b"'), ['reserved-path']);
  assert.deepEqual(codes('[redirects]\n from = "/a"\n to = "/b"'), ['bad-table']);
  for (const text of ['[[redirects]]\n to = "/b"', '[redirects]\n from = "/a"']) assert.equal(toml(text).rules.length, 0);
  // A good table next to a bad one still works.
  assert.equal(toml('[[redirects]]\n to = "/b"\n[[redirects]]\n from = "/a"\n to = "/b"').rules[0]!.where, 'redirects[1]');
});

test('things edgetrace cannot simulate are marked, not guessed', () => {
  assert.equal(go('[[redirects]]\n from = "/a"\n to = "/b"\n status = 307', '/a').outcome, 'unsupported');
  assert.equal(go('[[redirects]]\n from = "/a"\n to = "/b"\n conditions = {Planet = ["mars"]}', '/a').outcome, 'unsupported');
  assert.deepEqual(codes('[[redirects]]\n from = "/a"\n to = "/b"\n status = "301!"'), ['force-in-status']);
  assert.deepEqual(codes('[[redirects]]\n from = "/a"\n to = "/b"\n priority = 1'), ['unknown-field']);
});

test('a file that is not valid TOML cannot be traced', () => {
  const set = toml('[[redirects]\n from = ');
  assert.deepEqual(set.diagnostics.map((d) => [d.severity, d.code]), [['error', 'bad-toml']]);
  assert.equal(trace(set, { url: '/' }).outcome, 'unsupported');
});

test('a file with no redirects is fine, and other settings are ignored', () => {
  const set = toml('[build]\n  publish = "dist"\n  command = "npm run build"');
  assert.deepEqual([set.rules.length, set.diagnostics.length], [0, 0]);
  assert.equal(trace(set, { url: '/' }).outcome, 'pass-through');
});

test('rules hidden by an earlier one are found here too', () => {
  const set = toml('[[redirects]]\n from = "/blog/*"\n to = "/journal/:splat"\n[[redirects]]\n from = "/blog/faq"\n to = "/help"');
  assert.match(set.diagnostics[0]!.message, /Never used: redirects\[0\]/);
});

test('[[headers]] tables add response headers', () => {
  const file = `[[headers]]
  for = "/*"
  [headers.values]
    X-Frame-Options = "DENY"

[[headers]]
  for = "/*"
  [headers.values]
  cache-control = '''
  max-age=0,
  no-cache,
  no-store,
  must-revalidate'''`;
  const hop = go(file, '/page').hops[0]!;
  assert.deepEqual(hop.headers, { 'x-frame-options': 'DENY', 'cache-control': 'max-age=0, no-cache, no-store, must-revalidate' });
  assert.deepEqual(hop.checks.map((c) => [c.where, c.result]), [['headers[0]', 'header'], ['headers[1]', 'header']]);
  assert.deepEqual(codes('[[headers]]\n values = {X-A = "1"}'), ['bad-rule']);
  // Headers Netlify sets itself are left out, with a warning.
  const reserved = '[[headers]]\n for = "/*"\n [headers.values]\n Location = "/x"\n X-A = "1"';
  assert.deepEqual(codes(reserved), ['reserved-header']);
  assert.deepEqual(go(reserved, '/').hops[0]!.headers, { 'x-a': '1' });
  assert.deepEqual(codes('[[headers]]\n for = "/*"\n [headers.values]\n X-A = 5'), ['bad-rule']);
});

test('the format has to be asked for, and only Netlify has it', () => {
  // Read as a _redirects file, TOML lines are not rules.
  assert.equal(parseRules('[[redirects]]\n from = "/a"\n to = "/b"', 'netlify').rules.length, 0);
  assert.throws(() => parseRules('', 'cloudflare', { format: 'toml' }), /Only Netlify rules/);
  assert.throws(() => parseRules('', 'vercel', { format: 'toml' }), /Only Netlify rules/);
  assert.throws(() => parseRules('', 'netlify', { format: 'yaml' as 'toml' }), /Unknown format/);
});
