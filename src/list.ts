import type { MockRequest, TraceResult } from './types.ts';
import type { Expectation, TestCase } from './testfile.ts';

/**
 * Read a list of URLs: one per line, with "#" comments, or a sitemap, from
 * which every <loc> is taken.
 */
export function parseUrlList(text: string): string[] {
  const clean = text.replace(/^\uFEFF/, '');
  if (clean.trimStart().startsWith('<')) {
    const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[name]!);
    return [...clean.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)\s*(?:\]\]>)?\s*<\/loc>/g)].map((m) => decode(m[1]!));
  }
  return clean.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
}

/** What a trace expects of itself: the starting point for a test you then review. */
export function expectationOf(url: string, result: TraceResult): Expectation {
  const final = new URL(result.finalUrl);
  const expect: Expectation = {
    outcome: result.outcome,
    // A path in gives a path out, so the test does not depend on the host.
    finalUrl: url.startsWith('/') ? final.pathname + final.search + final.hash : result.finalUrl,
    redirects: result.redirects,
  };
  if (result.finalStatus !== null) expect.finalStatus = result.finalStatus;
  return expect;
}

/** One test case per URL, expecting what the rules do today. */
export function starterTests(urls: string[], results: TraceResult[], request: Omit<MockRequest, 'url'> = {}): TestCase[] {
  const extra = Object.fromEntries(Object.entries(request).filter(([, v]) => v !== undefined && (typeof v !== 'object' || Object.keys(v).length)));
  return urls.map((url, i) => ({ url, ...extra, expect: expectationOf(url, results[i]!) }));
}

/** One line per URL: where it ends up, the status codes on the way, and the first rule. */
export function formatList(urls: string[], results: TraceResult[]): string {
  const width = Math.min(48, Math.max(...urls.map((u) => u.length), 1));
  const rows = results.map((r, i) => {
    const url = urls[i]!.padEnd(width);
    const codes = r.hops.map((h) => h.status ?? '?').join(' → ');
    const rule = r.hops[0]?.rule ? `  ${r.hops[0].rule}` : '';
    if (r.outcome === 'loop') return `${url}  LOOP  ${r.summary}`;
    if (r.outcome === 'too-many-redirects') return `${url}  TOO MANY REDIRECTS  ${r.summary}`;
    if (r.outcome === 'unsupported') return `${url}  NOT SUPPORTED  ${r.summary}`;
    const final = new URL(r.finalUrl);
    const end = urls[i]!.startsWith('/') && !r.external ? final.pathname + final.search : r.finalUrl;
    if (r.outcome === 'redirect') return `${url}  →  ${end}  [${codes}]${rule}`;
    if (r.outcome === 'rewrite') return `${url}  serves ${r.hops[0]!.target}  [${codes}]${rule}`;
    return `${url}  no rule  [${codes}]`;
  });
  const count = (name: string) => results.filter((r) => r.outcome === name).length;
  const parts = [
    [count('redirect'), 'redirected'], [count('rewrite'), 'rewritten'], [count('pass-through'), 'unchanged'],
    [count('loop'), 'in a loop'], [count('too-many-redirects'), 'with too many redirects'], [count('unsupported'), 'not supported'],
  ].filter(([n]) => n).map(([n, label]) => `${n} ${label}`);
  const long = results.filter((r) => r.warnings.some((w) => w.startsWith('Long chain'))).length;
  return `${rows.join('\n')}\n\n${results.length} URL${results.length === 1 ? '' : 's'}: ${parts.join(', ')}${long ? `\n${long} with a long redirect chain` : ''}`;
}
