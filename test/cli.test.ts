// The command line from the outside: what it refuses, and what it prints.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'edgetrace-cli-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const put = (name: string, text: string) => {
  mkdirSync(dirname(join(dir, name)), { recursive: true });
  writeFileSync(join(dir, name), text);
};
const json = (name: string, value: unknown) => put(name, JSON.stringify(value));
const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd: dir, encoding: 'utf8' });

put('_redirects', '/a /b\n/admin/* /admin/:splat 200! Role=admin\n');
put('netlify.toml', '[[redirects]]\n  from = "/b"\n  to = "/c"\n');
put('cf', '/app/* /shell 200\n');
put('vercel.json', '{ "redirects": [{ "source": "/a", "destination": "/b" }] }');
put('_headers', '/*\n  X-A: 1\n');
put('bad-headers', '  X-A: 1\n');
put('urls', '/a\n/z\n');
put('empty', '# nothing\n');
put('site/index.html', '');
put('site/deep/page.html', '');
put('site/_redirects', '');

test('wrong usage gives exit code 2 and says what to do', () => {
  const cases: [string[], RegExp][] = [
    [['fly', '_redirects'], /Unknown command "fly"/],
    [['trace'], /needs a file/],
    [['trace', '_redirects', '-p', 'netlify'], /needs a URL or path/],
    [['trace', '_redirects', '/a', '/b', '-p', 'netlify'], /got more.*in quotes/],
    [['check', '_redirects', 'urls', '-p', 'netlify'], /takes 1 file/],
    [['trace', '_redirects', '/a'], /Say which platform/],
    [['trace', '_redirects', '/a', '-p', 'apache'], /Unknown platform "apache"/],
    [['trace', '_redirects', '/a', '-p', 'netlify', '--colour'], /--colour/],
    [['trace', 'missing', '/a', '-p', 'netlify'], /Cannot read missing/],
    [['trace', '_redirects', '/a', '-p', 'netlify', '--dir', 'missing'], /Cannot read folder missing/],
    [['trace', '_redirects', '/a', '-p', 'netlify', '-H', 'nocolon'], /should look like "Name: value"/],
    [['trace', '_redirects', 'https://[bad', '-p', 'netlify'], /Cannot trace/],
    [['trace', 'netlify.toml', '/a', '-p', 'cloudflare'], /looks like a netlify.toml/],
    [['trace', 'vercel.json', '/a', '-p', 'vercel', '--headers-file', '_headers'], /Vercel has no _headers/],
    [['trace', 'cf', '/a', '-p', 'cloudflare', '--html-handling', 'maybe'], /--html-handling "maybe" is not known/],
    [['trace', 'cf', '/a', '-p', 'cloudflare', '--not-found-handling', 'maybe'], /--not-found-handling "maybe" is not known/],
    [['trace', '_redirects', '/a', '-p', 'netlify', '--html-handling', 'none'], /--html-handling is for cloudflare/],
    [['trace', 'cf', '/a', '-p', 'cloudflare', '--role', 'admin'], /--role is for netlify/],
    [['trace', 'cf', '/a', '-p', 'cloudflare', '--netlify-toml', 'netlify.toml'], /--netlify-toml is for netlify/],
    [['trace', 'netlify.toml', '/a', '-p', 'netlify', '--netlify-toml', 'netlify.toml'], /already a netlify.toml/],
    [['trace', '_redirects', '/a', '-p', 'netlify', '--write-tests', 'x.json'], /only works with "list"/],
    [['list', '_redirects', '-p', 'netlify'], /needs a file of URLs/],
    [['list', '_redirects', 'empty', '-p', 'netlify'], /has no URLs/],
  ];
  for (const [args, message] of cases) {
    const result = run(...args);
    assert.equal(result.status, 2, args.join(' '));
    assert.match(result.stderr, message, args.join(' '));
    assert.equal(result.stdout, '', args.join(' '));
  }
});

test('help is fine when asked for, and wrong usage when nothing was asked', () => {
  assert.deepEqual([run('--help').status, run().status], [0, 2]);
});

test('a netlify.toml next to a _redirects file, and a role', () => {
  const both = run('trace', '_redirects', '/a', '-p', 'netlify', '--netlify-toml', 'netlify.toml', '--json');
  assert.deepEqual(JSON.parse(both.stdout).hops.map((h: { rule?: string }) => h.rule), ['line 1', 'redirects[0]', undefined]);
  const status = (...more: string[]) => JSON.parse(run('trace', '_redirects', '/admin/x', '-p', 'netlify', '--json', ...more).stdout).finalStatus;
  assert.deepEqual([status(), status('--role', 'editor', '--role', 'admin')], [404, 200]);
});

test('Workers settings and the files in a folder', () => {
  const end = (url: string, ...more: string[]) => {
    const { hops } = JSON.parse(run('trace', 'cf', url, '-p', 'cloudflare', '--dir', 'site', '--json', ...more).stdout);
    return [hops[0].status, hops[0].location ?? hops[0].target];
  };
  assert.deepEqual(end('/deep/page', '--html-handling', 'force-trailing-slash'), [307, '/deep/page/']);
  assert.deepEqual(end('/nope', '--not-found-handling', 'single-page-application'), [200, '/index.html']);
  // The rules file itself is not served.
  assert.deepEqual(end('/_redirects', '--html-handling', 'none'), [404, '/_redirects']);
});

test('request options reach the trace', () => {
  put('conditions', '/a /cookie 302 Cookie=x\n/a /country 302 Country=in\n/a /language 302 Language=fr\n');
  const to = (...more: string[]) => JSON.parse(run('trace', 'conditions', '/a', '-p', 'netlify', '--json', ...more).stdout).hops[0].location;
  assert.equal(to('-b', 'x=1'), '/cookie');
  assert.equal(to('--country', 'IN'), '/country');
  assert.equal(to('-H', 'Accept-Language: fr'), '/language');
  assert.equal(JSON.parse(run('trace', '_redirects', '/a', '-p', 'netlify', '-X', 'post', '--json').stdout).hops[0].method, 'POST');
  const far = run('trace', '_redirects', 'https://one.example/a', '-p', 'netlify', '--host', 'two.example', '--all');
  assert.match(far.stdout, /one\.example/);
});

test('check reports problems in the headers file too', () => {
  assert.match(run('check', 'cf', '-p', 'cloudflare').stdout, /1 rules?, no problems found/);
  assert.equal(run('check', 'cf', '-p', 'cloudflare', '--headers-file', 'bad-headers').status, 1);
  assert.ok(Array.isArray(JSON.parse(run('check', 'cf', '-p', 'cloudflare', '--json').stdout)));
});

test('a failed test prints why, and the trace', () => {
  json('fail.json', { platform: 'netlify', rules: './_redirects', headersFile: './_headers', tests: [{ url: '/a', expect: { finalUrl: '/other' } }, { url: '/a', expect: { finalUrl: '/b' } }] });
  const result = run('test', 'fail.json');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /FAIL GET \/a\n {7}finalUrl: expected "\/other"/);
  assert.match(result.stdout, /redirect 301 \/b/);
  assert.match(result.stdout, /1 passed, 1 failed/);
  assert.equal(JSON.parse(run('test', 'fail.json', '--json').stdout).failed, 1);
});

test('a test file with both Netlify files and roles', () => {
  json('both.json', {
    platform: 'netlify', rules: './_redirects', netlifyToml: './netlify.toml',
    tests: [
      { url: '/a', expect: { finalUrl: '/c', redirects: 2 } },
      { url: '/admin/x', roles: ['admin'], expect: { status: 200 } },
      { url: '/admin/x', expect: { status: 404 } },
    ],
  });
  assert.match(run('test', 'both.json').stdout, /3 passed, 0 failed/);
});

test('a bad test file is refused with the field named', () => {
  const one = [{ url: '/a', expect: { status: 301 } }];
  const cases: [unknown, RegExp][] = [
    [[], /must be an object/],
    [{ rules: 'cf', tests: one }, /"platform" is missing/],
    [{ platform: 'netlify', tests: one }, /"rules" is missing/],
    [{ platform: 'netlify', rules: '_redirects', tests: [] }, /non-empty list/],
    [{ platform: 'netlify', rules: '_redirects', tests: [{ expect: { status: 1 } }] }, /has no "url"/],
    [{ platform: 'netlify', rules: '_redirects', netlifyToml: 5, tests: one }, /"netlifyToml" must be a path/],
    [{ platform: 'netlify', rules: '_redirects', tests: [{ url: '/a', roles: 'admin', expect: { status: 1 } }] }, /roles must be a list/],
    [{ platform: 'cloudflare', rules: 'cf', htmlHandling: 'x', tests: one }, /"htmlHandling" is "x"/],
    [{ platform: 'cloudflare', rules: 'cf', notFoundHandling: 'x', tests: one }, /"notFoundHandling" is "x"/],
    [{ platform: 'cloudflare', rules: 'cf', tests: [{ url: '/a', roles: ['admin'], expect: { status: 200 } }] }, /roles is for netlify/],
    [{ platform: 'netlify', rules: '_redirects', htmlHandling: 'none', tests: one }, /htmlHandling is for cloudflare/],
  ];
  for (const [value, message] of cases) {
    json('bad.json', value);
    const result = run('test', 'bad.json');
    assert.equal(result.status, 2, JSON.stringify(value));
    assert.match(result.stderr, message);
  }
  put('bad.json', '{ nope');
  assert.equal(run('test', 'bad.json').status, 2);
});

test('list writes every setting into the starter test, which then passes', () => {
  const made = run('list', '_redirects', 'urls', '-p', 'netlify', '--netlify-toml', 'netlify.toml', '--headers-file', '_headers', '--role', 'admin', '--host', 'two.example', '--file', '/z', '--write-tests', 'starter.json');
  assert.equal(made.status, 0, made.stderr);
  const file = JSON.parse(readFileSync(join(dir, 'starter.json'), 'utf8'));
  assert.deepEqual([file.netlifyToml, file.headersFile, file.hosts, file.tests[0].roles], ['netlify.toml', '_headers', ['two.example'], ['admin']]);
  assert.equal(run('test', 'starter.json').status, 0);
  const worker = run('list', 'cf', 'urls', '-p', 'cloudflare', '--not-found-handling', '404-page', '--html-handling', 'none', '--write-tests', 'worker.json');
  assert.equal(worker.status, 0, worker.stderr);
  const saved = JSON.parse(readFileSync(join(dir, 'worker.json'), 'utf8'));
  assert.deepEqual([saved.notFoundHandling, saved.htmlHandling], ['404-page', 'none']);
  assert.equal(run('list', '_redirects', 'urls', '-p', 'netlify', '--write-tests', 'nowhere/x.json').status, 2);
});
