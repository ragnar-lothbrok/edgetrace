import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseRules, runTests, trace, type Platform } from '../src/index.ts';
import { validateTestFile } from '../src/testfile.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = (...args: string[]) => spawnSync(process.execPath, ['src/cli.ts', ...args], { cwd: root, encoding: 'utf8' });
const go = (platform: Platform, rules: string, url: string) => trace(parseRules(rules, platform), { url });

test('two rules that point at each other loop', () => {
  for (const platform of ['cloudflare', 'netlify'] as const) {
    const result = go(platform, '/a /b 301\n/b /a 301', '/a');
    assert.equal(result.outcome, 'loop');
    assert.equal(result.redirects, 2);
    assert.match(result.summary, /line 1, line 2/);
  }
});

test('a URL that keeps growing is cut off', () => {
  assert.equal(go('cloudflare', '/a/* /a/b/:splat 301', '/a/x').outcome, 'too-many-redirects');
});

test('long chains get a warning', () => {
  const result = go('netlify', '/a /b\n/b /c\n/c /d', '/a');
  assert.equal(result.outcome, 'redirect');
  assert.match(result.warnings[0]!, /3 redirects/);
  assert.deepEqual(go('netlify', '/a /b\n/b /c', '/a').warnings, []);
});

test('other hosts are followed only when listed', () => {
  const set = parseRules('/a https://www.example.com/b 301\n/b /c 301', 'netlify');
  assert.equal(trace(set, { url: 'https://example.com/a' }).external, true);
  assert.equal(trace(set, { url: 'https://example.com/a' }, { hosts: ['www.example.com'] }).finalUrl, 'https://www.example.com/c');
});

test('unreachable check stays quiet when it cannot be sure', () => {
  const codes = (platform: Platform, rules: string) => parseRules(rules, platform).diagnostics.map((d) => d.code);
  assert.deepEqual(codes('cloudflare', '/blog/* /x 302\n/blog /y'), ['static-after-dynamic']);
  assert.deepEqual(codes('netlify', '/blog/* /x\n/blog /y'), ['unreachable']);
  assert.deepEqual(codes('netlify', '/a /x\n/a /y 301!'), []);
  assert.deepEqual(codes('netlify', '/a /x 302 Country=us\n/a /y'), []);
  assert.deepEqual(codes('netlify', '/* /index.html 200\n/index.html /home'), []);
});

test('test files: failures, typos and unsupported rules', () => {
  const set = parseRules('/a /b 301\n/c /d 307', 'netlify');
  const report = runTests(set, {
    tests: [
      { url: '/a', expect: { status: 301, location: '/b', rule: 'line 1', finalUrl: '/b', redirects: 1 } },
      { url: '/a', expect: { status: 302 } },
      { url: '/c', expect: { rule: 'line 2' } },
      { url: '/c', expect: { outcome: 'unsupported' } },
    ],
  });
  assert.deepEqual(report.cases.map((c) => c.ok), [true, false, false, true]);
  const file = (test: object) => () => validateTestFile({ platform: 'netlify', rules: 'x', tests: [test] });
  assert.throws(file({ url: '/a', expect: { stauts: 301 } }), /unknown field "stauts"/);
  assert.throws(file({ url: '/a', expect: {} }), /always pass/);
});

test('CLI exit codes', () => {
  assert.equal(cli('test', 'examples/netlify.test.json').status, 0);
  assert.equal(cli('test', 'examples/cloudflare.test.json').status, 0);
  assert.equal(cli('test', 'examples/vercel.test.json').status, 0);
  const failing = cli('test', 'test/fixtures/failing.test.json');
  assert.equal(failing.status, 1);
  assert.match(failing.stdout, /expected 302, got 301/);
  const traced = cli('trace', 'examples/netlify/_redirects', '/', '-p', 'netlify', '--country', 'nz', '--json');
  assert.equal(traced.status, 0);
  assert.equal(JSON.parse(traced.stdout).finalUrl, 'https://example.com/anz');
  assert.equal(cli('trace', 'examples/netlify/_redirects', '/').status, 2);
  assert.equal(cli('trace', 'missing', '/', '-p', 'netlify').status, 2);
  assert.equal(cli('check', 'test/fixtures/loop_redirects', '-p', 'netlify').status, 0);
  assert.equal(cli('check', 'test/fixtures/loop_redirects', '-p', 'netlify', '--strict').status, 1);
  assert.equal(cli('trace', 'test/fixtures/loop_redirects', '/old', '-p', 'netlify').status, 1);
});
