// Runs the README examples exactly as they are written there.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const readme = readFileSync(join(root, 'README.md'), 'utf8');

/** First code block after a piece of text, with the given language. */
function block(after: string, language = ''): string {
  const start = readme.indexOf(after);
  assert.notEqual(start, -1, `README no longer contains "${after}"`);
  const found = new RegExp('^```' + language + '\\n([\\s\\S]*?)^```$', 'm').exec(readme.slice(start));
  assert.ok(found, `no code block after "${after}"`);
  return found[1]!;
}

function run(files: Record<string, string>, ...args: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'edgetrace-'));
  try {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), text);
    }
    return spawnSync(process.execPath, [join(root, 'src/cli.ts'), ...args], { cwd: dir, encoding: 'utf8' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('README quick start prints what it shows', () => {
  const command = /edgetrace (trace .*)/.exec(block('run it from GitHub', 'sh'))![1]!;
  const result = run({ 'public/_redirects': block('For these rules:') }, ...command.split(' '));
  assert.equal(result.status, 0);
  const shown = block('it prints:').split('   ...')[0]!;
  assert.ok(result.stdout.startsWith(shown), result.stdout);
});

test('README test file passes with the rules shown next to it', () => {
  const files = {
    'public/_redirects': block('holds these rules'),
    'redirects.test.json': block('Write down what should happen', 'json'),
  };
  const command = /edgetrace (test .*)/.exec(block('Then run it:', 'sh'))![1]!;
  const result = run(files, ...command.split(' '), '--strict');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /2 passed, 0 failed/);
});

test('exit codes in the README', () => {
  const files = { loop: '/a /b\n/b /a\n', odd: '/a /b 307\n', bad: '/a\n', ok: '/a /b\n' };
  const status = (...args: string[]) => run(files, ...args, '-p', 'netlify').status;
  assert.equal(status('trace', 'ok', '/a'), 0);
  assert.equal(status('trace', 'loop', '/a'), 1);
  assert.equal(status('trace', 'odd', '/a'), 1);
  assert.equal(status('check', 'ok'), 0);
  assert.equal(status('check', 'bad'), 1);
  assert.equal(status('trace', 'missing', '/a'), 2);
  assert.equal(run(files, 'trace', 'ok', '/a').status, 2);
});

test('documented defaults for maxRedirects and longChain', async () => {
  const { parseRules, trace } = await import('../src/index.ts');
  const chain = (n: number) => Array.from({ length: n }, (_, i) => `/p${i} /p${i + 1}`).join('\n');
  const go = (n: number) => trace(parseRules(chain(n), 'netlify'), { url: '/p0' });
  assert.equal(go(20).outcome, 'redirect');
  assert.equal(go(21).outcome, 'too-many-redirects');
  assert.equal(go(2).warnings.length, 0);
  assert.equal(go(3).warnings.length, 1);
});

test('README examples for netlify.toml, headers and URL lists print what they show', () => {
  const inRepo = (after: string) => {
    const args = /edgetrace (.*)/.exec(block(after, 'sh'))![1]!.split(' ');
    return spawnSync(process.execPath, [join(root, 'src/cli.ts'), ...args], { cwd: root, encoding: 'utf8' });
  };
  /** The plain block that follows the first command block of a section. */
  const output = (after: string) => {
    const rest = readme.slice(readme.indexOf(after));
    const found = /^```sh\n[\s\S]*?^```\n+```\n([\s\S]*?)^```$/m.exec(rest);
    assert.ok(found, `no output block after "${after}"`);
    return found[1]!;
  };
  const toml = inRepo('### netlify.toml');
  assert.equal(toml.status, 0, toml.stderr);
  assert.match(toml.stdout, /redirect 301 \/journal\/hello \(redirects\[2\]\)/);

  const headers = inRepo('### Response headers');
  assert.equal(headers.status, 0, headers.stderr);
  const shown = output('### Response headers').split('   ...')[0]!;
  assert.ok(headers.stdout.startsWith(shown), headers.stdout);

  const list = inRepo('### A list of URLs');
  assert.equal(list.status, 0, list.stderr);
  assert.equal(list.stdout, output('### A list of URLs'));
});

test('README commands for both Netlify files and for roles', () => {
  const trace = (after: string) => {
    const args = /edgetrace (.*)/.exec(block(after, 'sh'))![1]!.split(' ');
    const result = spawnSync(process.execPath, [join(root, 'src/cli.ts'), ...args, '--json'], { cwd: root, encoding: 'utf8' });
    return JSON.parse(result.stdout);
  };
  const both = trace('add the other with `--netlify-toml`');
  assert.deepEqual([both.finalUrl, both.redirects], ['https://example.com/journal/today', 2]);
  assert.equal(trace('Say which roles a visitor has').finalStatus, 200);
});

test('README: the comparison of old and new rules prints what it says', () => {
  const args = /edgetrace (.*)/.exec(block('compare the two versions of the file', 'sh'))![1]!.split(' ');
  const result = spawnSync(process.execPath, [join(root, 'src/cli.ts'), ...args], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 1);
  const out = result.stdout.slice(result.stdout.indexOf('BROKEN')).trim();
  assert.equal(block('It prints only what changes').trim(), out);
  assert.ok(readFileSync(join(root, 'docs/cli.html'), 'utf8').includes(out));
});
