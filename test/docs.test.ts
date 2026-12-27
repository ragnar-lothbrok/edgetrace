// Keeps the pages in docs/ in step with the code.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as api from '../src/index.ts';
import { CASE_KEYS, EXPECT_KEYS, FILE_KEYS } from '../src/testfile.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const docs = join(root, 'docs');
const read = (name: string) => readFileSync(join(docs, name), 'utf8');
const pages = readdirSync(docs).filter((f) => f.endsWith('.html'));
const schema = JSON.parse(read('test-file.schema.json'));

test('the schema has the same fields as the test file reader', () => {
  const test = schema.properties.tests.items;
  assert.deepEqual(Object.keys(schema.properties).sort(), [...FILE_KEYS].sort());
  assert.deepEqual(Object.keys(test.properties).sort(), [...CASE_KEYS].sort());
  assert.deepEqual(Object.keys(test.properties.expect.properties).sort(), [...EXPECT_KEYS].sort());
  assert.deepEqual(test.properties.expect.properties.outcome.enum, [...api.OUTCOMES]);
  assert.deepEqual(schema.properties.platform.enum, api.PLATFORMS);
});

test('the test file page names every field', () => {
  const page = read('test-file.html');
  for (const key of [...FILE_KEYS, ...CASE_KEYS, ...EXPECT_KEYS]) assert.ok(page.includes(`<code>${key}</code>`), key);
  for (const outcome of api.OUTCOMES) assert.ok(page.includes(outcome), outcome);
});

test('documented defaults match the schema and the code', () => {
  assert.equal(schema.properties.maxRedirects.default, 20);
  assert.equal(schema.properties.longChain.default, 2);
  for (const page of ['test-file.html', 'api.html']) {
    assert.match(read(page), /<code>maxRedirects<\/code><\/td>(<td>no<\/td>)?<td>20<\/td>/, page);
    assert.match(read(page), /<code>longChain<\/code><\/td>(<td>no<\/td>)?<td>2<\/td>/, page);
  }
});

test('the example files in the repo follow the schema fields', () => {
  for (const name of readdirSync(join(root, 'examples')).filter((f) => f.endsWith('.test.json'))) {
    api.validateTestFile(JSON.parse(readFileSync(join(root, 'examples', name), 'utf8')));
  }
});

test('the command line page lists every option and command', () => {
  const help = spawnSync(process.execPath, ['src/cli.ts', '--help'], { cwd: root, encoding: 'utf8' }).stdout;
  const page = read('cli.html');
  const options = new Set(help.match(/--[a-z][a-z-]+/g));
  assert.ok(options.size >= 12);
  for (const option of options) assert.ok(page.includes(`<code>${option}</code>`), option);
  const commands = [...help.matchAll(/^ {2}edgetrace (\w+) /gm)].map((m) => m[1]!);
  assert.deepEqual(commands, ['trace', 'test', 'check', 'list']);
  for (const command of commands) assert.ok(page.includes(`edgetrace ${command} `), command);
});

test('the library page names every exported function and constant', () => {
  const page = read('api.html');
  for (const name of Object.keys(api)) assert.ok(page.includes(`<code>${name}`), name);
});

test('pages are plain files: no scripts, nothing loaded from elsewhere, no dead links', () => {
  assert.ok(pages.length >= 5);
  for (const name of pages) {
    const page = read(name);
    assert.doesNotMatch(page, /<script|<iframe|<img|@import|url\(/i, name);
    for (const [, href] of page.matchAll(/<link[^>]+href="([^"]+)"/g)) assert.doesNotMatch(href!, /^(https?:)?\/\//, name);
    for (const [, href] of page.matchAll(/<a[^>]+href="([^"]+)"/g)) {
      if (/^https:\/\//.test(href!) || href === '../') continue;
      const [file, anchor] = href!.split('#');
      assert.ok(existsSync(join(docs, file!)), `${name} links to ${href}`);
      if (anchor) assert.ok(read(file!).includes(`id="${anchor}"`), `${name} links to ${href}`);
    }
  }
  assert.doesNotMatch(read('style.css'), /@import|url\(/);
});

test('the web build ships the docs next to the page', () => {
  assert.match(readFileSync(join(root, 'web/build.mjs'), 'utf8'), /cpSync\('docs', 'site\/docs'/);
  assert.match(readFileSync(join(root, 'web/index.html'), 'utf8'), /href="docs\/"/);
});
