import type { TraceResult } from './types.ts';

export const CHANGES = ['broken', 'fixed', 'moved', 'status', 'redirects', 'same'] as const;
/**
 * broken: worked before, and now loops, is not supported or ends in a 404.
 * fixed: the other way round. moved: ends somewhere else. status: the same
 * place, with other status codes. redirects: the same place, with more or fewer redirects.
 */
export type Change = (typeof CHANGES)[number];

export interface Comparison {
  url: string;
  change: Change;
  before: TraceResult;
  after: TraceResult;
}

const fails = (r: TraceResult) => ['loop', 'too-many-redirects', 'unsupported'].includes(r.outcome) || r.finalStatus === 404;
const end = (r: TraceResult) => `${r.finalUrl} ${r.hops.at(-1)?.action === 'rewrite' ? r.hops.at(-1)!.target : ''}`;
const codes = (r: TraceResult) => r.hops.map((h) => h.status ?? '?').join(' → ');

/** What changes for one URL between two versions of the rules. */
export function compareTraces(url: string, before: TraceResult, after: TraceResult): Comparison {
  const change: Change = fails(after) && !fails(before) ? 'broken'
    : fails(before) && !fails(after) ? 'fixed'
    : end(before) !== end(after) || (fails(before) && before.outcome !== after.outcome) ? 'moved'
    : before.redirects !== after.redirects ? 'redirects'
    : codes(before) !== codes(after) ? 'status' : 'same';
  return { url, change, before, after };
}

/** Where a request ends, in a few words. */
export function describeEnd(url: string, r: TraceResult): string {
  if (r.outcome === 'loop') return 'redirect loop';
  if (r.outcome === 'too-many-redirects') return 'too many redirects';
  if (r.outcome === 'unsupported') return 'not supported';
  const final = new URL(r.finalUrl);
  const last = r.hops.at(-1);
  const place = url.startsWith('/') && !r.external ? final.pathname + final.search + final.hash : r.finalUrl;
  return `${place}${last?.action === 'rewrite' ? ` serves ${last.target}` : ''} [${codes(r)}]`;
}

const LABEL: Record<Change, string> = { broken: 'BROKEN', fixed: 'fixed', moved: 'moved', status: 'status', redirects: 'redirects', same: 'same' };

/** The changed URLs, worst first, with a count of each kind. */
export function formatComparison(list: Comparison[], all = false): string {
  const shown = list.filter((c) => all || c.change !== 'same').sort((a, b) => CHANGES.indexOf(a.change) - CHANGES.indexOf(b.change));
  const rows = shown.map((c) => (c.change === 'same'
    ? `${LABEL.same.padEnd(9)}  ${c.url}\n             ${describeEnd(c.url, c.after)}`
    : `${LABEL[c.change].padEnd(9)}  ${c.url}\n    before   ${describeEnd(c.url, c.before)}\n    after    ${describeEnd(c.url, c.after)}`));
  const count = CHANGES.map((k) => [list.filter((c) => c.change === k).length, k] as const).filter(([n]) => n);
  return `${rows.length ? `${rows.join('\n')}\n\n` : ''}${list.length} URL${list.length === 1 ? '' : 's'}: ${count.map(([n, k]) => `${n} ${k === 'status' ? 'with another status' : k === 'redirects' ? 'with more or fewer redirects' : k}`).join(', ')}`;
}
