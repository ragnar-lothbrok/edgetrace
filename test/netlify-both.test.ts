// A _redirects file next to a netlify.toml, and rules for visitors with a role.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { combineNetlify, parseRules, trace, type MockRequest, type TraceOptions } from '../src/index.ts';

const both = (redirects: string, toml: string) => combineNetlify(parseRules(redirects, 'netlify'), parseRules(toml, 'netlify', { format: 'toml' }));
const table = (from: string, to: string, more = '') => `[[redirects]]\n  from = "${from}"\n  to = "${to}"\n${more}\n`;

test('_redirects rules come first, whatever netlify.toml says', () => {
  const set = both('/a /one', table('/a', '/two') + table('/b', '/three'));
  assert.deepEqual(set.rules.map((r) => r.where), ['line 1', 'redirects[0]', 'redirects[1]']);
  const a = trace(set, { url: '/a' }).hops[0]!;
  assert.deepEqual([a.rule, a.location], ['line 1', '/one']);
  assert.equal(a.checks[1]!.result, 'later');
  assert.equal(trace(set, { url: '/b' }).hops[0]!.rule, 'redirects[1]');
});

test('a request can go from one file to the other, and loop between them', () => {
  const chain = trace(both('/a /b', table('/b', '/c')), { url: '/a' });
  assert.deepEqual(chain.hops.map((h) => h.rule), ['line 1', 'redirects[0]', undefined]);
  assert.equal(trace(both('/a /b', table('/b', '/a')), { url: '/a' }).outcome, 'loop');
});

test('a rule hidden by the other file is reported once', () => {
  const set = both('/blog/* /journal/:splat\n/blog/x /y', table('/blog/old', '/z'));
  assert.deepEqual(set.diagnostics.map((d) => [d.code, d.where]), [['unreachable', 'line 2'], ['unreachable', 'redirects[0]']]);
});

test('headers from netlify.toml still apply, and a broken file is not skipped', () => {
  const headers = '[[headers]]\n  for = "/*"\n  [headers.values]\n  X-A = "1"';
  assert.deepEqual(trace(both('/a /b 200', headers), { url: '/a' }).hops[0]!.headers, { 'x-a': '1' });
  assert.equal(trace(both('/a /b', 'not toml ['), { url: '/a' }).outcome, 'unsupported');
});

test('only Netlify rules can be combined', () => {
  assert.throws(() => combineNetlify(parseRules('/a /b', 'cloudflare'), parseRules('/a /b', 'netlify')), /Only Netlify/);
});

// Examples from https://docs.netlify.com/manage/security/secure-access-to-sites/role-based-access-control/
const GUARD = '/admin/*  /admin/:splat  200!  Role=admin';
const open = (rules: string, request: Partial<MockRequest>, options: TraceOptions = {}) =>
  trace(parseRules(rules, 'netlify'), { url: '/admin/users', ...request }, options).hops[0]!;

test('a role lets a visitor in, and everyone else gets a 404', () => {
  const inside = open(GUARD, { roles: ['admin'] });
  assert.deepEqual([inside.action, inside.status, inside.target], ['rewrite', 200, '/admin/users']);
  for (const roles of [undefined, [], ['editor'], ['Admin']]) {
    // The page exists, and still is not shown.
    const out = open(GUARD, { roles }, { files: ['/admin/users.html'] });
    assert.deepEqual([out.status, out.rule], [404, undefined], String(roles));
  }
  assert.equal(open(GUARD, {}, { files: ['/404.html'] }).target, '/404.html');
  assert.match(open(GUARD, { roles: ['editor'] }).checks[0]!.reason, /Needs the role admin, but the visitor has editor/);
  assert.match(open(GUARD, {}).checks[0]!.reason, /has no role/);
});

test('the fallback rule sends everyone else to the login page', () => {
  const rules = `${GUARD}\n/admin/*  /login  401!`;
  assert.deepEqual(parseRules(rules, 'netlify').diagnostics, []);
  const out = open(rules, {});
  assert.deepEqual([out.rule, out.status, out.target], ['line 2', 401, '/login']);
  assert.equal(open(rules, { roles: ['admin'] }).rule, 'line 1');
});

test('several roles in one rule, in both files', () => {
  assert.equal(open('/admin/* /x 200! Role=editor,admin', { roles: ['editor'] }).target, '/x');
  const toml = parseRules(table('/admin/*', '/x', '  status = 200\n  force = true\n  conditions = {Role = ["editor", "admin"]}'), 'netlify', { format: 'toml' });
  assert.equal(trace(toml, { url: '/admin/a', roles: ['admin'] }).hops[0]!.target, '/x');
  assert.equal(trace(toml, { url: '/admin/a' }).hops[0]!.status, 404);
  const codes = (rules: string) => parseRules(rules, 'netlify').diagnostics.map((d) => d.code);
  assert.deepEqual(codes('/a /x 302 Role=editor,admin\n/a /y 302 Role=admin'), ['unreachable']);
  assert.deepEqual(codes('/a /x 302 Role=admin\n/a /y 302 Role=editor,admin'), []);
});

test('a role rule without "!" guards nothing when the file exists', () => {
  const rule = '/admin/*  /secret  200  Role=admin';
  assert.deepEqual([open(rule, {}, { files: ['/admin/users.html'] }).status, open(rule, {}).status], [200, 404]);
});

test('no guess when a guarded path has a file and a later rule without "!"', () => {
  const hop = open(`${GUARD}\n/*  /index.html  200`, {}, { files: ['/admin/users.html', '/index.html'] });
  assert.equal(hop.action, 'unsupported');
  assert.match(hop.notes.join(' '), /do not say which of them wins/);
});

test('a role rule whose other condition fails does not turn anyone away', () => {
  const hop = open('/admin/*  /x  200!  Country=us Role=admin', { country: 'IN' }, { files: ['/admin/users.html'] });
  assert.equal(hop.status, 200);
});
