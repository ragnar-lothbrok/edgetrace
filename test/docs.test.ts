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
  assert.deepEqual(commands, ['trace', 'test', 'check', 'list', 'compare']);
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
    // A canonical link only names the page's own address. Browsers do not load it.
    for (const [, href] of page.matchAll(/<link(?! rel="canonical")[^>]+href="([^"]+)"/g)) assert.doesNotMatch(href!, /^(https?:)?\/\//, name);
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

const diagrams = join(docs, 'diagrams');
/** The draw.io source that is kept inside the picture. */
const source = (file: string) => {
  const unescape = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&');
  const found = / content="([^"]+)"/.exec(readFileSync(join(diagrams, file), 'utf8'));
  assert.ok(found, `${file} has no draw.io source in it. Save it from draw.io as an editable SVG.`);
  return unescape(found[1]!);
};

test('each diagram is used in the README, and its draw.io source is whole', () => {
  const readme = readFileSync(join(root, 'README.md'), 'utf8');
  const files = readdirSync(diagrams);
  assert.ok(files.length >= 3);
  for (const file of files) {
    assert.match(file, /\.drawio\.svg$/);
    assert.ok(readme.includes(`(docs/diagrams/${file})`), file);
    const xml = source(file);
    const ids = new Set([...xml.matchAll(/<mxCell id="([^"]+)"/g)].map((m) => m[1]));
    const ends = [...xml.matchAll(/ (?:source|target)="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(ends.length > 10, file);
    for (const id of ends) assert.ok(ids.has(id), `${file}: a line ends at "${id}", which is not there`);
  }
});

test('the architecture diagram names files that exist', () => {
  const named = new Set(source('architecture.drawio.svg').match(/(?:src|web)\/[\w-]+\.ts|workers-assets\.ts/g));
  assert.ok(named.size >= 9);
  for (const file of named) assert.ok(existsSync(join(root, file.includes('/') ? file : `src/${file}`)), file);
});

test('the data model diagram has every structure and field in the code', () => {
  const code = ['types', 'testfile'].map((f) => readFileSync(join(root, `src/${f}.ts`), 'utf8')).join('\n');
  const xml = source('data-model.drawio.svg');
  const names = [...code.matchAll(/^export interface (\w+)(?: extends \w+)? \{\n([\s\S]*?)^\}/gm)]
    // Helpers inside one step, which a reader of the model does not meet.
    .filter(([, name]) => !['ValueTest', 'HopRequest'].includes(name!));
  assert.ok(names.length >= 15);
  const words = (text: string) => new Set(text.match(/\w+/g));
  for (const [, name, body] of names) {
    const own = new RegExp(`<mxCell id="${name}" value="([^"]*)"`).exec(xml);
    assert.ok(own, `${name} is not in the diagram`);
    const lines = [...xml.matchAll(new RegExp(`<mxCell id="e\\d+" value="([^"]*)"[^>]* source="${name}"`, 'g'))].map((m) => m[1]).join(' ');
    const shown = words(`${own[1]} ${lines}`);
    for (const [, field] of body!.matchAll(/^ {2}(\w+)\??:/gm)) assert.ok(shown.has(field!), `${name}.${field} is not in the diagram`);
  }
});

test('the version is the same in the package, the README and the changelog', () => {
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const readme = readFileSync(join(root, 'README.md'), 'utf8');
  for (const [, pinned] of readme.matchAll(/edgetrace#v([\d.]+\d)/g)) assert.equal(pinned, version);
  assert.equal(/^## ([\d.]+)$/m.exec(readFileSync(join(root, 'CHANGELOG.md'), 'utf8'))![1], version);
});

test('links inside the README go somewhere', () => {
  const readme = readFileSync(join(root, 'README.md'), 'utf8');
  const anchors = new Set([...readme.replace(/^```[\s\S]*?^```$/gm, '').matchAll(/^#+ (.+)$/gm)].map((m) => m[1]!.toLowerCase().replace(/[^\w\- ]/g, '').replaceAll(' ', '-')));
  for (const [, href] of readme.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^https:/.test(href!)) continue;
    if (href!.startsWith('#')) assert.ok(anchors.has(href!.slice(1)), href);
    else assert.ok(existsSync(join(root, href!)), href);
  }
});
