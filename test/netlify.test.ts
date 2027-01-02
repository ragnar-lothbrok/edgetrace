// Examples from https://docs.netlify.com/manage/routing/redirects/
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseRules, trace, type MockRequest, type TraceOptions } from '../src/index.ts';

const run = (rules: string, request: string | MockRequest, options: TraceOptions = {}) =>
  trace(parseRules(rules, 'netlify'), typeof request === 'string' ? { url: request } : request, options);
const first = (...args: Parameters<typeof run>) => run(...args).hops[0]!;
const codes = (rules: string) => parseRules(rules, 'netlify').diagnostics.map((d) => d.code);

test('status codes, with 301 as the default', () => {
  const rules = `# Redirect with a 301
/home         /              301
/my-redirect  /              302
/ecommerce    /store-closed  404
/pass-through /index.html    200
/news         /blog
/cuties       https://www.petsofnetlify.com`;
  assert.deepEqual([first(rules, '/home').status, first(rules, '/home').location], [301, '/']);
  assert.equal(first(rules, '/my-redirect').status, 302);
  assert.deepEqual([first(rules, '/ecommerce').action, first(rules, '/ecommerce').status], ['rewrite', 404]);
  assert.equal(first(rules, '/pass-through').target, '/index.html');
  assert.equal(first(rules, '/news').status, 301);
  assert.equal(run(rules, '/cuties').external, true);
});

test('shadowing and "!"', () => {
  const files = ['/partials/chat.html', '/best-pets/dogs/index.html', '/index.html'];
  assert.equal(first('/* /index.html 200', '/partials/chat.html', { files }).target, '/partials/chat.html');
  assert.equal(first('/* /index.html 200', '/anything', { files }).target, '/index.html');
  assert.equal(first('/best-pets/dogs /best-pets/cats.html 200!', '/best-pets/dogs', { files }).target, '/best-pets/cats.html');
  const blocked = first('/best-pets/dogs /best-pets/cats.html 200', '/best-pets/dogs', { files });
  assert.equal(blocked.action, 'pass-through');
  assert.equal(blocked.checks[0]!.result, 'near');
  assert.match(blocked.checks[0]!.reason, /200!/);
});

test('splats, order and the rule that never triggers', () => {
  const rules = `/jobs/customer-ninja-rockstar  /careers/support-engineer
/jobs/*                        /careers/:splat
/jobs/outdated-job-link        /careers/position-filled`;
  assert.equal(first(rules, '/jobs/customer-ninja-rockstar').location, '/careers/support-engineer');
  assert.equal(first(rules, '/jobs/outdated-job-link').location, '/careers/outdated-job-link');
  assert.equal(first(rules, '/jobs/outdated-job-link').checks[2]!.result, 'later');
  assert.deepEqual(codes(rules), ['unreachable']);
  assert.equal(first('/news/* /blog/:splat', '/news/2004/01/10/my-story').location, '/blog/2004/01/10/my-story');
  assert.deepEqual(codes('/blog/my-old-title /blog/my-new-title\n/blog/my-old-title /blog/an-even-better-title'), ['unreachable']);
});

test('a wildcard in the middle is not supported', () => {
  assert.equal(run('/jobs/*.html /x', '/jobs/a.html').outcome, 'unsupported');
  assert.equal(run('/jobs/*.html /x', '/other').outcome, 'pass-through');
});

test('placeholders', () => {
  assert.equal(first('/news/:month/:date/:year/:slug  /blog/:year/:month/:date/:slug', '/news/02/12/2004/my-story').location, '/blog/2004/02/12/my-story');
});

test('query parameters', () => {
  const one = '/store id=:id  /blog/:id  301';
  assert.match(first(one, '/store?id=my-blog-post').location!, /^\/blog\/my-blog-post(\?|$)/);
  assert.equal(first(one, '/store?id=1&page=2').action, 'pass-through');
  assert.match(first(one, '/store?id=1&page=2').checks[0]!.reason, /also has "page"/);
  assert.equal(first(one, '/store').action, 'pass-through');
  assert.match(first('/articles id=:id tag=:tag /posts/:tag/:id 301', '/articles?tag=t&id=1').location!, /^\/posts\/t\/1/);
  const optional = `/path/* param1=:value1 param2=:value2 /otherpath/:value1/:value2/:splat 301
/path/* param1=:value1 /otherpath/:value1/:splat 301
/path/* param2=:value2 /otherpath/:value2/:splat 301
/path/* /otherpath/:splat 301`;
  assert.deepEqual(codes(optional), []);
  assert.match(first(optional, '/path/x?param2=b&param1=a').location!, /^\/otherpath\/a\/b\/x/);
  assert.match(first(optional, '/path/x?param2=b').location!, /^\/otherpath\/b\/x/);
  assert.equal(first(optional, '/path/x').location, '/otherpath/x');
});

test('trailing slashes are ignored, so a slash rule loops', () => {
  for (const url of ['/blog/title-with-a-typo', '/blog/title-with-a-typo/']) {
    assert.equal(first('/blog/title-with-a-typo /blog/typo-free-title', url).location, '/blog/typo-free-title');
    assert.equal(first('/blog/title-with-a-typo/ /blog/typo-free-title', url).location, '/blog/typo-free-title');
  }
  const loop = '/blog/remove-my-slashes/   /blog/remove-my-slashes  301!';
  assert.equal(run(loop, '/blog/remove-my-slashes/').outcome, 'loop');
  assert.deepEqual(codes(loop), ['slash-loop']);
});

test('a rewrite to the same path is ignored, and "/ /index.html 200" is fine', () => {
  assert.equal(run('/* /index.html 200', '/index.html').outcome, 'pass-through');
  assert.equal(run('/ /index.html 200', '/').outcome, 'rewrite');
  assert.deepEqual(codes('/ /index.html 200'), []);
});

test('a wildcard redirect does not run again under its own destination', () => {
  // Seen in Netlify's local matcher. The docs only say that looping rules are ignored.
  const result = run('/* /new/:splat 301', '/a');
  assert.deepEqual([result.outcome, result.finalUrl, result.redirects], ['redirect', 'https://example.com/new/a', 1]);
  assert.match(result.hops[1]!.notes[0]!, /skipped to avoid a loop/);
  assert.equal(first('/a/* / 301', '/a/x').location, '/');
  assert.equal(run('/a /b\n/b /a', '/a').outcome, 'loop');
});

test('domain-level rules', () => {
  const rules = `http://blog.yoursite.com/* https://www.yoursite.com/blog/:splat 301!
https://blog.yoursite.com/* https://www.yoursite.com/blog/:splat 301!`;
  assert.equal(first(rules, 'http://blog.yoursite.com/a').location, 'https://www.yoursite.com/blog/a');
  assert.equal(first(rules, 'https://blog.yoursite.com/a').rule, 'line 2');
  assert.equal(first(rules, 'https://www.yoursite.com/a').action, 'pass-through');
  assert.deepEqual(codes(rules), []);
});

test('country and language', () => {
  const country = '/  /anz     302  Country=au,nz\n/  /israel  302  Country=il\n/israel/*  /israel/he/:splat  302  Language=he';
  assert.equal(first(country, { url: '/', country: 'NZ' }).location, '/anz');
  assert.equal(first(country, { url: '/', country: 'IL' }).location, '/israel');
  assert.equal(first(country, { url: '/', country: 'IN' }).action, 'pass-through');
  assert.equal(first(country, { url: '/', country: 'IN', cookies: { nf_country: 'au' } }).location, '/anz');
  const language = '/products /en-us/products 301! Language=en-us\n/products /en/products 301! Language=en';
  const ask = (value: string) => first(language, { url: '/products', headers: { 'Accept-Language': value } }).location;
  assert.equal(ask('en-US,en;q=0.9'), '/en-us/products');
  assert.equal(ask('en-AU'), '/en/products');
  assert.equal(ask('he,en;q=0.9'), undefined);
});

test('cookie presence', () => {
  const rule = '/* /legacy/:splat 200 Cookie=is_legacy,my_other_cookie';
  assert.equal(first(rule, { url: '/a', headers: { cookie: 'x=1; my_other_cookie=' } }).target, '/legacy/a');
  assert.equal(first(rule, { url: '/a', cookies: { IS_LEGACY: '1' } }).target, '/legacy/a');
  assert.equal(first(rule, { url: '/a', cookies: { other: '1' } }).action, 'pass-through');
});

test('proxy to another service', () => {
  const result = run('/api/* https://api.example.com/:splat 200', '/api/v1/users?x=1');
  assert.deepEqual([result.outcome, result.external, result.hops[0]!.target], ['rewrite', true, 'https://api.example.com/v1/users?x=1']);
});

test('unsupported rules say so instead of guessing', () => {
  assert.equal(run('/a /b 307', '/a').outcome, 'unsupported');
  assert.equal(run('/a /b 410', '/a').outcome, 'unsupported');
  assert.equal(run('/a /b 302 Planet=mars', '/a').outcome, 'unsupported');
  assert.equal(run('/a /b 307', '/z').outcome, 'pass-through');
});

test('bad lines are reported', () => {
  assert.deepEqual(codes('/a\n/a b 301\n/* /c Country=us\n/.netlify/x /y'), ['bad-line', 'bad-line', 'bad-status', 'reserved-path']);
});

test('the short form, and lines that leave something out', () => {
  assert.equal(first('/app/* 200', '/app/x').action, 'pass-through');
  assert.deepEqual(codes('/app 200\n/app/* 301'), ['bad-line', 'bad-line']);
  assert.deepEqual(codes('/a =x /b 301'), ['bad-query']);
  assert.deepEqual(codes('a /b 301'), ['bad-source']);
  assert.deepEqual(codes('/café /b 301'), ['not-encoded']);
  assert.deepEqual(codes('/a https://x.example/ 200 Signed=KEY'), ['signed']);
});
