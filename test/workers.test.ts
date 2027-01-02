// The tables in https://developers.cloudflare.com/workers/static-assets/routing/advanced/html-handling/
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseRules, trace, type HtmlHandling, type MockRequest, type TraceOptions } from '../src/index.ts';

const FILES = ['/file.html', '/folder/index.html'];
const first = (url: string | MockRequest, options: TraceOptions, rules = '') =>
  trace(parseRules(rules, 'cloudflare', options), typeof url === 'string' ? { url } : url, options).hops[0]!;
/** "200 /file.html", "307 /file" or "404". */
const answer = (url: string, htmlHandling: HtmlHandling, more: TraceOptions = {}) => {
  const hop = first(url, { files: FILES, htmlHandling, ...more });
  return hop.location ? `${hop.status} ${hop.location}` : hop.status === 404 && hop.target === url ? '404' : `${hop.status} ${hop.target}`;
};
const PATHS = ['/file', '/file.html', '/file/', '/file/index', '/file/index.html', '/folder', '/folder.html', '/folder/', '/folder/index', '/folder/index.html'];

test('the table for each html_handling mode', () => {
  const tables: [HtmlHandling, string[]][] = [
    ['force-trailing-slash', ['307 /file/', '307 /file/', '200 /file.html', '307 /file/', '307 /file/', '307 /folder/', '307 /folder/', '200 /folder/index.html', '307 /folder/', '307 /folder/']],
    ['drop-trailing-slash', ['200 /file.html', '307 /file', '307 /file', '307 /file', '307 /file', '200 /folder/index.html', '307 /folder', '307 /folder', '307 /folder', '307 /folder']],
    // The docs print "/folder" for the last rows here. The published code answers "/folder/", which is what the text above the table says.
    ['auto-trailing-slash', ['200 /file.html', '307 /file', '307 /file', '307 /file', '307 /file', '307 /folder/', '307 /folder/', '200 /folder/index.html', '307 /folder/', '307 /folder/']],
    ['none', ['404', '200 /file.html', '404', '404', '404', '404', '404', '404', '404', '200 /folder/index.html']],
  ];
  for (const [mode, want] of tables) assert.deepEqual(PATHS.map((p) => answer(p, mode)), want, mode);
});

test('the home page keeps its slash in every mode', () => {
  const files = ['/index.html'];
  for (const mode of ['auto-trailing-slash', 'force-trailing-slash', 'drop-trailing-slash'] as const) {
    assert.equal(answer('/', mode, { files }), '200 /index.html', mode);
    assert.equal(answer('/index.html', mode, { files }), '307 /', mode);
    assert.equal(answer('/index', mode, { files }), '307 /', mode);
  }
});

test('a page is never sent to an address that serves another file', () => {
  const both = { files: ['/a.html', '/a/index.html'] };
  assert.equal(answer('/a', 'auto-trailing-slash', both), '200 /a.html');
  assert.equal(answer('/a/', 'auto-trailing-slash', both), '200 /a/index.html');
  assert.equal(answer('/a.html', 'force-trailing-slash', both), '200 /a.html');
  assert.equal(answer('/a/index.html', 'drop-trailing-slash', both), '200 /a/index.html');
  assert.equal(answer('/a/index', 'auto-trailing-slash', { files: ['/a/index', '/a/index.html'] }), '200 /a/index');
  // "/a" is a file of its own, so "/a.html" cannot move there.
  assert.equal(answer('/a.html', 'auto-trailing-slash', { files: ['/a', '/a.html'] }), '200 /a.html');
});

test('not_found_handling', () => {
  const files = ['/index.html', '/404.html', '/docs/404.html'];
  const go = (url: string, notFoundHandling: TraceOptions['notFoundHandling'], list = files) => {
    const hop = first(url, { files: list, notFoundHandling });
    return [hop.status, hop.target];
  };
  assert.deepEqual(go('/docs/a/b', '404-page'), [404, '/docs/404.html']);
  assert.deepEqual(go('/other', '404-page'), [404, '/404.html']);
  assert.deepEqual(go('/other', '404-page', ['/index.html']), [404, '/other']);
  assert.deepEqual(go('/other', 'single-page-application'), [200, '/index.html']);
  assert.deepEqual(go('/other', 'single-page-application', ['/a.html']), [404, '/other']);
  // Unlike Pages, a Worker with no setting has no fallback at all.
  assert.deepEqual(go('/other', 'none'), [404, '/other']);
  const note = first('/other', { files, notFoundHandling: 'single-page-application' }).notes.join(' ');
  assert.match(note, /not_found_handling is single-page-application/);
  assert.match(first('/other', { files, notFoundHandling: 'none' }).notes.join(' '), /If the Worker has a script/);
});

test('Workers sends 307 and keeps the query, Pages sends 308', () => {
  assert.equal(answer('/file.html?a=1', 'auto-trailing-slash'), '307 /file?a=1');
  assert.equal(answer('/file.html?a=1', 'auto'), '308 /file?a=1');
});

test('other methods get 405 from static assets, and encoded addresses are tidied', () => {
  const options: TraceOptions = { files: ['/a.html', '/[x].html'], htmlHandling: 'auto-trailing-slash' };
  assert.equal(first({ url: '/a', method: 'POST' }, options).status, 405);
  assert.equal(first({ url: '/a', method: 'HEAD' }, options).status, 200);
  assert.equal(first({ url: '/none', method: 'POST' }, options).status, 404);
  assert.equal(first('/[x]', options).location, '/%5Bx%5D');
  assert.equal(first('/%5Bx%5D', options).target, '/[x].html');
});

test('a rewrite is looked up with the same settings, and a broken escape is left alone', () => {
  const hop = first('/app/x', { files: ['/shell.html'], htmlHandling: 'force-trailing-slash' }, '/app/* /shell/ 200');
  assert.deepEqual([hop.action, hop.status, hop.target], ['rewrite', 200, '/shell.html']);
  assert.equal(first('/%E0%A4%A', { files: FILES, htmlHandling: 'none' }).status, 404);
});

test('warnings about a redirect to an HTML file follow the mode', () => {
  const codes = (rules: string, options: TraceOptions) => parseRules(rules, 'cloudflare', options).diagnostics.map((d) => d.code);
  assert.deepEqual(codes('/a /a.html 301', { htmlHandling: 'drop-trailing-slash' }), ['html-strip-loop']);
  assert.deepEqual(codes('/a /a.html 301', { htmlHandling: 'force-trailing-slash' }), []);
  assert.deepEqual(codes('/a/ /a.html 301', { htmlHandling: 'force-trailing-slash' }), ['html-strip-loop']);
  assert.deepEqual(codes('/a /a.html 301', { htmlHandling: 'none' }), []);
  // The warning is right: with the file there, the trace loops.
  const options: TraceOptions = { htmlHandling: 'force-trailing-slash', files: ['/a.html'] };
  assert.equal(trace(parseRules('/a/ /a.html 301', 'cloudflare', options), { url: '/a/' }, options).outcome, 'loop');
  // Without a list of files the trace says what would happen.
  assert.match(first('/a.html', { htmlHandling: 'force-trailing-slash' }).notes.join(' '), /redirects it to "\/a\/"/);
});
