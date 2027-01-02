import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addBulkRedirects, parseRules, trace, type MockRequest } from '../src/index.ts';

const config = (rest: object = {}) => parseRules(JSON.stringify({ bulkRedirectsPath: 'r.csv', ...rest }), 'vercel');
const csv = (text: string, rest: object = {}) => addBulkRedirects(config(rest), [{ name: 'r.csv', text }]);
const first = (set: ReturnType<typeof csv>, url: string, request: Partial<MockRequest> = {}) => trace(set, { url, ...request }).hops[0]!;
const messages = (set: ReturnType<typeof csv>) => set.diagnostics.map((d) => `${d.where}: ${d.message}`).join('\n');

test('the example from the docs, in all three formats', () => {
  const rows = [
    { source: '/source/path', destination: '/destination/path', permanent: true },
    { source: '/source/path-2', destination: 'https://destination-site.example/destination/path', permanent: false },
    { source: 'https://old-domain.example/page', destination: '/new-page', permanent: true },
  ];
  const files = {
    'r.csv': `source,destination,permanent\n${rows.map((r) => `${r.source},${r.destination},${r.permanent}`).join('\r\n')}\n`,
    'r.json': JSON.stringify(rows),
    'r.jsonl': rows.map((r) => JSON.stringify(r)).join('\n'),
  };
  for (const [name, text] of Object.entries(files)) {
    const set = addBulkRedirects(config(), [{ name, text }]);
    assert.deepEqual(set.diagnostics, [], name);
    const go = (url: string) => { const h = first(set, url); return [h.status, h.location, h.external]; };
    assert.deepEqual(go('/source/path'), [308, '/destination/path', false], name);
    assert.deepEqual(go('/source/path-2'), [307, 'https://destination-site.example/destination/path', true], name);
    assert.deepEqual(go('https://old-domain.example/page'), [308, '/new-page', false], name);
    assert.equal(first(set, '/page').action, 'pass-through', `${name}: the host is part of the source`);
  }
  assert.equal(first(csv(files['r.csv']), '/source/path').rule, 'r.csv line 2');
  assert.equal(first(addBulkRedirects(config(), [{ name: 'r.json', text: files['r.json'] }]), '/source/path').rule, 'r.json[0]');
});

test('fields and their defaults: status, letter case and query string', () => {
  const set = csv('destination,source,statusCode,permanent,caseSensitive,preserveQueryParams\n/b,/a,,,,\n/d,/c,301,false,,\n/f,/Exact,,t,t,t\n/h?x=1,/g,,f,f,true');
  const go = (url: string) => { const h = first(set, url); return [h.status, h.location ?? null]; };
  assert.deepEqual(go('/a'), [307, '/b']);
  assert.deepEqual(go('/A?q=1'), [307, '/b']);
  assert.match(first(set, '/a?q=1').notes.join(' '), /query string is dropped/);
  assert.deepEqual(go('/c'), [301, '/d']);
  assert.deepEqual(go('/Exact?q=1'), [308, '/f?q=1']);
  assert.deepEqual(go('/exact'), [null, null]);
  assert.match(first(set, '/exact').checks.find((c) => c.result === 'near')!.reason, /letter case/);
  assert.deepEqual(go('/g?x=9&y=2'), [307, '/h?x=1&y=2']);
});

test('bulk redirects come before every setting and rule of the deployment', () => {
  const set = csv('source,destination\n/a.html,/bulk\n/b,/bulk', { cleanUrls: true, redirects: [{ source: '/:p', destination: '/rule/:p' }], headers: [{ source: '/(.*)', headers: [{ key: 'x-a', value: '1' }] }] });
  assert.equal(first(set, '/a.html').location, '/bulk');
  assert.equal(first(set, '/c.html').rule, 'cleanUrls');
  const hop = first(set, '/b');
  assert.equal(hop.location, '/bulk');
  assert.equal(hop.checks.find((c) => c.where === 'redirects[0]')!.result, 'later');
});

test('a slash at the end, and a path that is reserved', () => {
  const set = csv('source,destination\n/a,/b\n/.well-known/x,/y');
  assert.deepEqual([first(set, '/a/').action, first(set, '/a/').checks[0]!.result], ['pass-through', 'near']);
  assert.equal(first(set, '/.well-known/x').action, 'pass-through');
});

test('two answers for one address are not guessed', () => {
  const set = csv('source,destination\n/a,/b\n/A,/c\n/d,/e\n/d,/e');
  assert.match(messages(set), /r\.csv line 3: The same source as r\.csv line 2/);
  assert.equal(trace(set, { url: '/a' }).outcome, 'unsupported');
  assert.equal(first(set, '/d').location, '/e');
});

test('a path in vercel.json that a bulk redirect always takes is reported', () => {
  const set = csv('source,destination\n/a,/b\nhttps://one.example/c,/d', { redirects: [{ source: '/a', destination: '/x' }, { source: '/c', destination: '/y' }] });
  assert.deepEqual(set.diagnostics.filter((d) => d.code === 'unreachable').map((d) => d.where), ['redirects[0]']);
});

test('rows that cannot be used are left out with a reason', () => {
  const row = (text: string) => messages(csv(`source,destination,permanent,statusCode\n${text}`));
  assert.match(row('a,/b,,'), /line 2: Left out: "source" must be a path/);
  assert.match(row('https://,/b,,'), /"source" must be a path/);
  assert.match(row('/a,b,,'), /"destination" must be a path/);
  assert.match(row('/a,/b,maybe,'), /"permanent" must be true or false/);
  assert.match(row('/a,/b,,200'), /200 is not one of 301/);
  assert.match(row(`/${'a'.repeat(2048)},/b,,`), /at most 2048 characters/);
  assert.match(row('/a?x=1,/b,,'), /ignores the query string/);
  assert.match(row('/blog/*,/b,,'), /no wildcards/);
  assert.match(row('/a,/b,,,extra'), /"column 5" is not a field/);
});

test('files that cannot be read are left out, and the others still count', () => {
  const set = addBulkRedirects(config(), [
    { name: 'a.csv', text: 'from,to\n/a,/b' }, { name: 'b.json', text: '{}' }, { name: 'c.json', text: '[1]' }, { name: 'd.jsonl', text: '\n{oops' },
    { name: 'e.csv', text: 'source,destination\n"/a,/b' }, { name: 'f.txt', text: '' }, { name: 'g.csv', text: '' }, { name: 'h.jsonl', text: '{"source":"/ok","destination":"/fine"}' },
  ]);
  const text = messages(set);
  for (const reason of [/a\.csv: .*no "source" column/, /b\.json: .*must hold a list/, /c\.json: .*not an object/, /d\.jsonl: .*Line 2 is not valid JSON/, /e\.csv: .*never closed/, /f\.txt: .*Only \.csv/, /g\.csv: .*no redirects/]) assert.match(text, reason);
  assert.equal(first(set, '/ok').location, '/fine');
});

test('quoted cells may hold commas, quotes and line breaks', () => {
  const set = csv('source,destination\n"/a","/b?x=1,2"\n/c,"/d?q=""hi"""\n\n/e,"/f\n"\n/g,/h');
  assert.equal(first(set, '/a').location, '/b?x=1,2');
  assert.equal(first(set, '/c').location, '/d?q=%22hi%22');
  assert.equal(first(set, '/g').rule, 'r.csv line 7');
});

test('limits, the other platforms, and a file that was not read', () => {
  assert.throws(() => addBulkRedirects(parseRules('/a /b', 'netlify'), []), /Only Vercel/);
  assert.match(messages(addBulkRedirects(config(), Array.from({ length: 101 }, (_, i) => ({ name: `${i}.json`, text: '[]' })))), /reads up to 100/);
  assert.match(messages(config()), /are not part of this trace/);
  assert.match(messages(parseRules('{"bulkRedirectsPath": 5}', 'vercel')), /must be the path/);
});

test('thousands of bulk redirects stay quick, and the trace does not list them all', () => {
  const set = csv(`source,destination\n${Array.from({ length: 20_000 }, (_, i) => `/old/${i},/new/${i}`).join('\n')}`);
  const hop = first(set, '/old/19999');
  assert.equal(hop.location, '/new/19999');
  assert.ok(hop.checks.length < 300);
  assert.match(hop.notes.join(' '), /19799 more bulk redirects do not match/);
});
