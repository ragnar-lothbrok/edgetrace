import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { compareTraces, parseRules, trace } from '../src/index.ts';
import { describeEnd, formatComparison } from '../src/compare.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'edgetrace-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const put = (name: string, text: string) => { writeFileSync(join(dir, name), text); return name; };
const cli = (...args: string[]) => spawnSync(process.execPath, [join(root, 'src/cli.ts'), ...args], { cwd: dir, encoding: 'utf8' });

const compare = (before: string, now: string, files?: string[]) => {
  const run = (rules: string) => trace(parseRules(rules, 'netlify'), { url: '/a' }, { files });
  return compareTraces('/a', run(before), run(now));
};

test('each kind of change', () => {
  const cases: [string, string, string, string[]?][] = [
    ['/a /b', '/a /b', 'same'], ['/a /b', '/a /b\n/c /d', 'same'],
    ['/a /b', '/a /c', 'moved'], ['/a /x 200', '/a /y 200', 'moved'],
    ['/a /b 301', '/a /b 302', 'status'], ['/a /b\n/b /c', '/a /c', 'redirects'],
    ['/a /b', '/a /b\n/b /a', 'broken'], ['/a /b\n/b /a', '/a /b', 'fixed'],
    ['/a /b.html', '/x /y', 'broken', ['/b.html']], ['/a /b\n/b /a', '/x /y', 'moved', ['/z.html']],
  ];
  for (const [before, now, want, files] of cases) assert.equal(compare(before, now, files).change, want, `${before} => ${now}`);
});

test('the end of a request in words', () => {
  const end = (rules: string, url = '/a') => describeEnd(url, trace(parseRules(rules, 'netlify'), { url }));
  assert.equal(end('/a /b 301\n/b /c.html 200'), '/b serves /c.html [301 → 200]');
  assert.equal(end('/a https://other.example/x'), 'https://other.example/x [301]');
  assert.equal(end('/a /b', 'https://www.example.com/a'), 'https://www.example.com/b [301 → ?]');
  assert.equal(end('/a /b\n/b /a'), 'redirect loop');
  assert.equal(end('/a /b 301 Planet=mars'), 'not supported');
});

test('the worst changes come first, and equal URLs only show with --all', () => {
  const list = [compare('/a /b', '/a /b'), compare('/a /b', '/a /c'), compare('/a /b', '/a /b\n/b /a')];
  const text = formatComparison(list);
  assert.ok(text.indexOf('BROKEN') < text.indexOf('moved'));
  assert.doesNotMatch(text, /^same/m);
  assert.match(text, /3 URLs: 1 broken, 1 moved, 1 same$/);
  assert.match(formatComparison(list, true), /^same/m);
});

test('compare on the command line: output, JSON and exit codes', () => {
  const old = put('old', '/a /b 301\n'), moved = put('moved', '/a /c 301\n'), broken = put('broken', '/a /b 301\n/b /a 301\n'), urls = put('urls', '/a\n/z\n');
  const run = (now: string, ...more: string[]) => cli('compare', old, now, urls, '-p', 'netlify', ...more);
  assert.equal(run(moved).status, 0);
  assert.match(run(moved).stdout, /before {3}\/b \[301 → \?\]\n {4}after {4}\/c/);
  assert.equal(run(moved, '--strict').status, 1);
  assert.equal(run(old, '--strict').status, 0);
  assert.equal(run(broken).status, 1);
  assert.deepEqual(JSON.parse(run(moved, '--json').stdout).changes.map((c: { change: string }) => c.change), ['moved', 'same']);
  for (const [args, reason] of [[[old, moved], /needs the old rules file/], [[old, moved, put('none', '# nothing\n')], /no URLs in it/], [[old, moved, urls, 'x'], /takes 3 arguments/]] as const) {
    const result = cli('compare', ...args, '-p', 'netlify');
    assert.equal(result.status, 2);
    assert.match(result.stderr, reason);
  }
});

test('the command line reads the bulk redirects that vercel.json names: a file, a folder, or nothing yet', () => {
  mkdirSync(join(dir, 'bulk'));
  put('bulk/one.csv', 'source,destination\n/one,/1\n'); put('bulk/two.jsonl', '{"source":"/two","destination":"/2"}\n'); put('bulk/notes.md', 'not redirects');
  put('folder.json', '{"bulkRedirectsPath":"bulk"}'); put('file.json', '{"bulkRedirectsPath":"./bulk/one.csv"}'); put('later.json', '{"bulkRedirectsPath":"built/later.csv"}');
  const go = (file: string, url: string) => JSON.parse(cli('trace', file, url, '-p', 'vercel', '--json').stdout);
  assert.deepEqual([go('folder.json', '/one').hops[0].location, go('folder.json', '/two').hops[0].location], ['/1', '/2']);
  assert.deepEqual([go('file.json', '/one').hops[0].location, go('file.json', '/two').outcome], ['/1', 'pass-through']);
  assert.equal(go('later.json', '/one').diagnostics[0].code, 'bulk-not-read');
});

test('the GitHub Action runs each test file, and fails when one fails or none is given', () => {
  cpSync(join(root, 'examples'), join(dir, 'examples'), { recursive: true });
  put('bad.test.json', '{"platform":"netlify","rules":"./old","tests":[{"url":"/a","expect":{"location":"/elsewhere"}}]}');
  put('old', '/a /b 301\n');
  const run = (tests: string, strict = 'false') => spawnSync('bash', [join(root, '.github/run-tests.sh')], { cwd: dir, encoding: 'utf8', env: { ...process.env, EDGETRACE: join(root, 'src/cli.ts'), TESTS: tests, STRICT: strict } });
  const good = run('examples/netlify.test.json\n  examples/vercel-bulk.test.json  \n');
  assert.equal(good.status, 0, good.stdout + good.stderr);
  assert.match(good.stdout, /8 passed[\s\S]*4 passed/);
  const mixed = run('bad.test.json\nexamples/netlify.test.json');
  assert.equal(mixed.status, 1);
  assert.match(mixed.stdout, /::error title=Redirect tests::bad\.test\.json failed[\s\S]*8 passed/);
  assert.equal(run('\n').status, 2);
  const action = readFileSync(join(root, 'action.yml'), 'utf8');
  for (const name of ['EDGETRACE', 'TESTS', 'STRICT']) assert.match(action, new RegExp(`^ {8}${name}: `, 'm'));
  // Inputs reach the shell as variables, never as text inside the command.
  assert.doesNotMatch(action, /run: .*inputs\./);
});
