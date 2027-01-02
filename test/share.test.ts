import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeShare, encodeShare, SHARE_FIELDS } from '../web/share.ts';

const state = {
  platform: 'netlify', rules: '/blog/*  /journal/:splat  301\n/café  /coffee ☕', url: '/blog/faq?x=1&y=2', method: 'POST',
  country: 'NZ', cookies: 'a=1; b=2', headers: 'Accept-Language: en-NZ', files: '/index.html\n/a.html',
  headersfile: '/*\n  X-Frame-Options: DENY', toml: '1', tomlfile: '', roles: 'admin', 'html-handling': 'auto', 'not-found': '404-page',
};

test('a link gives back the same form, including non-English text', () => {
  const text = encodeShare(state);
  assert.match(text, /^[A-Za-z0-9_-]+$/);
  const { tomlfile: _empty, ...filled } = state;
  assert.deepEqual(decodeShare(text), filled);
});

test('empty fields are left out, so a small trace gives a short link', () => {
  const small = encodeShare({ platform: 'cloudflare', rules: '/a /b', url: '/a', method: '', country: '' });
  assert.ok(small.length < 90, String(small.length));
  assert.deepEqual(decodeShare(small), { platform: 'cloudflare', rules: '/a /b', url: '/a' });
});

test('damaged or foreign text is refused', () => {
  const pack = (value: unknown) => btoa(JSON.stringify(value)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  for (const bad of ['', 'not base64!', 'aGVsbG8', pack([1]), pack('text'), pack(null), pack({ v: 2, platform: 'netlify' }), pack({ v: 1, platform: 'apache' }), pack({ platform: 'netlify' })]) {
    assert.equal(decodeShare(bad), undefined, bad);
  }
  assert.equal(decodeShare('A'.repeat(200_001)), undefined);
  // Cut in half on the way.
  assert.equal(decodeShare(encodeShare(state).slice(0, 40)), undefined);
});

test('only known text fields are taken from a link', () => {
  const pack = (value: unknown) => btoa(JSON.stringify(value)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  const got = decodeShare(pack({ v: 1, platform: 'vercel', rules: '{}', url: 5, files: ['/a'], onload: 'x', __proto__: { a: 1 } }));
  assert.deepEqual(got, { platform: 'vercel', rules: '{}' });
  assert.ok(Object.keys(got!).every((key) => key === 'platform' || (SHARE_FIELDS as readonly string[]).includes(key)));
});

test('a link made before the Workers settings were added still opens', () => {
  const old = btoa(JSON.stringify({ v: 1, platform: 'cloudflare', rules: '/a /b', 'html-none': '1' })).replace(/=+$/, '');
  assert.deepEqual(decodeShare(old), { platform: 'cloudflare', rules: '/a /b', 'html-handling': 'none' });
});
