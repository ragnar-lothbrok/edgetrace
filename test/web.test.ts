import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseRules, trace, type MockRequest, type Platform } from '../src/index.ts';
import { levers, stops } from '../web/board.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (file: string) => readFileSync(join(root, file), 'utf8');

const board = (platform: Platform, rules: string, request: MockRequest, files?: string[]) => {
  const set = parseRules(rules, platform);
  const result = trace(set, request, { files });
  return { levers: levers(set.rules, set.diagnostics, result), stops: stops(result) };
};

test('levers: used, near miss, never used and not used', () => {
  const b = board('netlify', '/ /anz 302 Country=nz\n\n/blog/* /journal/:splat 301\n/blog/faq /help 301\n/Blog/FAQ /x 301\n/* /index.html 200', { url: '/blog/faq' });
  assert.deepEqual(b.levers.map((l) => [l.plate, l.state]), [['1', 'rest'], ['3', 'pulled'], ['4', 'spare'], ['5', 'near'], ['6', 'pulled']]);
  assert.match(b.levers[1]!.label, /^line 3, \/blog\/\*: used in step 1$/);
  assert.match(b.levers[2]!.label, /never used$/);
});

test('levers: a header rule that applies is pulled, a rule that is not modelled is marked', () => {
  const vercel = JSON.stringify({ headers: [{ source: '/a', headers: [{ key: 'x-a', value: '1' }] }], rewrites: [{ source: '/b', destination: '/c' }] });
  assert.deepEqual(board('vercel', vercel, { url: '/a' }).levers.map((l) => [l.plate, l.state]), [['1', 'pulled'], ['2', 'rest']]);
  const b = board('netlify', '/a /b 301 Planet=mars', { url: '/a' });
  assert.deepEqual(b.levers.map((l) => l.state), ['unsupported']);
  assert.equal(b.stops.at(-1)!.name, 'Not known');
});

test('stops: a redirect and the page that answers', () => {
  assert.deepEqual(board('netlify', '/a /b 301\n/b /c.html 200', { url: '/a' }).stops, [
    { name: '/a', code: '301', via: 'line 1' }, { name: '/b', code: '200', via: 'line 2' }, { name: '/c.html', via: 'served here', code: '', end: true }]);
});

test('stops: another site, a loop, nothing found and no rule', () => {
  const end = (rules: string, files?: string[]) => board('netlify', rules, { url: '/a' }, files).stops.at(-1)!;
  assert.deepEqual([end('/a https://other.example/x').name, end('/a https://other.example/x').via], ['https://other.example/x', 'another site']);
  assert.deepEqual([end('/a /b\n/b /a').name, end('/a /b\n/b /a').via], ['/a', 'back where it has been']);
  assert.equal(end('/x /y', ['/index.html']).name, 'Nothing found');
  assert.equal(end('/x /y').name, 'The site answers');
  assert.equal(end('/x /y', ['/a.html']).name, '/a.html');
});

test('stops: a long journey keeps its ends and says how many are left out', () => {
  const rules = Array.from({ length: 30 }, (_, i) => `/p${i} /p${i + 1} 301`).join('\n');
  const all = board('netlify', rules, { url: '/p0' }).stops;
  assert.equal(all.length, 7);
  assert.deepEqual([all[0]!.name, all[3]!.name, all.at(-1)!.name], ['/p0', '16 more stops', 'Gives up']);
});

const BASE = 'https://ragnar-lothbrok.github.io/edgetrace/';
const pages = [['web/index.html', ''], ...readdirSync(join(root, 'docs')).filter((f) => f.endsWith('.html')).map((f) => [`docs/${f}`, f === 'index.html' ? 'docs/' : `docs/${f}`])] as [string, string][];
const meta = (page: string, name: string) => new RegExp(`<meta (?:name|property)="${name}" content="([^"]*)"`).exec(page)?.[1];

test('each page has its own title, description, address and preview picture', () => {
  const titles = new Set<string>(), descriptions = new Set<string>();
  const sitemap = read('web/sitemap.xml');
  for (const [file, path] of pages) {
    const page = read(file);
    const title = /<title>([^<]+)<\/title>/.exec(page)![1]!;
    const description = meta(page, 'description')!;
    assert.ok(title.length < 60, `${file}: ${title.length}`);
    assert.ok(description.length >= 120 && description.length <= 155, `${file}: ${description.length}`);
    titles.add(title); descriptions.add(description);
    assert.deepEqual([meta(page, 'og:title'), meta(page, 'og:description'), meta(page, 'og:url')], [title, description, BASE + path], file);
    assert.ok(page.includes(`<link rel="canonical" href="${BASE}${path}">`), file);
    assert.ok(existsSync(join(root, meta(page, 'og:image')!.replace(BASE, ''))), file);
    assert.ok(meta(page, 'og:image:alt') && meta(page, 'twitter:card'), file);
    assert.match(page, /<html lang="en">/, file);
    assert.match(page, /<link rel="icon" href="data:image\/svg\+xml,/, file);
    assert.ok(sitemap.includes(`<loc>${BASE}${path}</loc>`), file);
    // One h1, and no level is skipped on the way down.
    const levels = [...page.matchAll(/<h([1-6])[ >]/g)].map((m) => Number(m[1]));
    assert.equal(levels.filter((n) => n === 1).length, 1, file);
    levels.forEach((n, i) => assert.ok(i === 0 ? n === 1 : n <= levels[i - 1]! + 1, `${file}: h${n} after h${levels[i - 1]}`));
  }
  assert.equal(titles.size, pages.length);
  assert.equal(descriptions.size, pages.length);
  assert.equal(sitemap.match(/<loc>/g)!.length, pages.length);
  assert.ok(read('web/robots.txt').includes(`Sitemap: ${BASE}sitemap.xml`));
});

test('the preview picture is 1200 by 630', () => {
  const png = readFileSync(join(root, 'docs/images/social.png'));
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
});

test('the structured data is valid and claims no ratings', () => {
  const page = read('web/index.html');
  const data = JSON.parse(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(page)![1]!);
  assert.deepEqual([data['@type'], data.url, data.offers.price, data.description], ['WebApplication', BASE, '0', meta(page, 'description')]);
  assert.ok(!('aggregateRating' in data || 'review' in data));
});

test('the page still loads nothing from elsewhere and sends nothing', () => {
  const page = read('web/index.html');
  assert.match(page, /default-src 'none'; script-src 'self'; style-src 'self'; img-src data:; base-uri 'none'; form-action 'none'/);
  assert.doesNotMatch(read('web/style.css') + read('docs/theme.css'), /@import|url\(/);
  assert.doesNotMatch(read('web/main.ts'), /fetch\(|localStorage|sessionStorage|document\.cookie|innerHTML/);
});

test('every page has the light and dark switch, and the theme answers to it', () => {
  for (const [file] of pages) {
    assert.match(read(file), /<input type="checkbox" id="shift" role="switch"/, file);
    assert.match(read(file), /href="(docs\/)?theme\.css"/, file);
  }
  const css = read('docs/theme.css');
  assert.match(css, /:root:has\(#shift:checked\) \{ color-scheme: dark; \}/);
  assert.match(css, /prefers-color-scheme: dark\) \{ :root:has\(#shift:checked\) \{ color-scheme: light; \}/);
});

test('text is easy to read in both themes', () => {
  const css = read('docs/theme.css');
  const colour = (name: string, theme: 0 | 1) => {
    const value = new RegExp(`--${name}: ([^;]+);`).exec(css)![1]!;
    return (/light-dark\((#\w+), (#\w+)\)/.exec(value)?.slice(1)[theme] ?? value);
  };
  const light = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const pairs: [string, string, number][] = [
    ...['ink', 'dim', 'accent', 'good', 'warn', 'bad'].flatMap((c): [string, string, number][] => [[c, 'bg', 4.5], [c, 'panel', 4.5]]),
    ['on-accent', 'accent', 4.5], ['edge', 'bg', 3], ['edge', 'panel', 3], ['enamel-ink', 'enamel', 4.5],
    ...['board-ink', 'board-dim', 'lamp-go', 'lamp-slow', 'lamp-stop'].map((c): [string, string, number] => [c, 'board', 4.5]),
  ];
  for (const theme of [0, 1] as const) {
    for (const [a, b, least] of pairs) {
      const [x, y] = [light(colour(a, theme)), light(colour(b, theme))].sort((p, q) => q - p);
      const ratio = (x! + 0.05) / (y! + 0.05);
      assert.ok(ratio >= least, `${a} on ${b}, ${theme ? 'dark' : 'light'}: ${ratio.toFixed(2)}`);
    }
  }
});
