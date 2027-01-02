import type {
  Diagnostic, Hop, HopRequest, MockRequest, Outcome, ParseOptions, Platform, RuleSet, TraceOptions, TraceResult,
} from './types.ts';
import { PLATFORMS } from './types.ts';
import { findUnreachable } from './analyze.ts';
import { decideCloudflare, parseCloudflare } from './cloudflare.ts';
import { applyHeaderRules } from './headers.ts';
import { decideNetlify, parseNetlify } from './netlify.ts';
import { parseNetlifyToml } from './netlify-toml.ts';
import { decideVercel, parseVercel } from './vercel.ts';
import { getHeader, isAbsolute } from './util.ts';

const DECIDE = { cloudflare: decideCloudflare, netlify: decideNetlify, vercel: decideVercel };

/** Read a rules file for one platform. The platform is never guessed. */
export function parseRules(text: string, platform: Platform, options: ParseOptions = {}): RuleSet {
  if (!PLATFORMS.includes(platform)) throw new Error(`Unknown platform "${platform}". Use ${PLATFORMS.join(', ')}.`);
  const clean = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const format = options.format ?? 'redirects';
  if (format !== 'redirects' && format !== 'toml') throw new Error(`Unknown format "${String(format)}". Use redirects or toml.`);
  if (format === 'toml' && platform !== 'netlify') throw new Error('Only Netlify rules can be read from a .toml file.');
  const set = platform === 'cloudflare' ? parseCloudflare(clean, options)
    : platform === 'netlify' ? (format === 'toml' ? parseNetlifyToml(clean) : parseNetlify(clean)) : parseVercel(clean);
  set.diagnostics.push(...findUnreachable(set));
  const at = (d: Diagnostic) => Number(/line (\d+)/.exec(d.where ?? '')?.[1] ?? 0);
  set.diagnostics.sort((a, b) => at(a) - at(b));
  return set;
}

/**
 * Put a Netlify `_redirects` file and a netlify.toml together, as Netlify does:
 * every `_redirects` rule comes before the rules in netlify.toml.
 */
export function combineNetlify(redirects: RuleSet, toml: RuleSet): RuleSet {
  if (redirects.platform !== 'netlify' || toml.platform !== 'netlify') throw new Error('Only Netlify rules can be combined.');
  const set: RuleSet = {
    platform: 'netlify',
    rules: [...redirects.rules, ...toml.rules],
    headerRules: [...(redirects.headerRules ?? []), ...(toml.headerRules ?? [])],
    diagnostics: [...redirects.diagnostics, ...toml.diagnostics],
    unsupported: redirects.unsupported ?? toml.unsupported,
  };
  // A rule in one file can hide a rule in the other.
  const known = new Set(set.diagnostics.map((d) => `${d.code} ${d.where}`));
  set.diagnostics.push(...findUnreachable(set).filter((d) => !known.has(`${d.code} ${d.where}`)));
  return set;
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const text = part.trim();
    if (!text) continue;
    const eq = text.indexOf('=');
    cookies[eq === -1 ? text : text.slice(0, eq)] = eq === -1 ? '' : text.slice(eq + 1);
  }
  return cookies;
}

/** Follow a request through the rules, one response at a time, as a browser would. */
export function trace(set: RuleSet, request: MockRequest, options: TraceOptions = {}): TraceResult {
  const base = isAbsolute(request.url) ? undefined : 'https://example.com';
  let url = new URL(request.url, base);
  let method = (request.method ?? 'GET').toUpperCase();
  const maxRedirects = options.maxRedirects ?? 20;
  const longChain = options.longChain ?? 2;
  const hosts = new Set([url.host, ...(options.hosts ?? []).map((h) => h.toLowerCase())]);
  const headers = request.headers ?? {};
  const cookies = { ...parseCookies(getHeader(headers, 'cookie')), ...request.cookies };

  const hops: Hop[] = [];
  const warnings: string[] = [];
  const seen = new Map<string, number>();
  const finish = (outcome: Outcome, summary: string, finalStatus: number | null = null, external = false): TraceResult => {
    const redirects = hops.filter((h) => h.action === 'redirect').length;
    if (outcome !== 'loop' && outcome !== 'too-many-redirects' && redirects > longChain) {
      warnings.push(`Long chain: ${redirects} redirects before the final page. Point the first rule straight at the last URL.`);
    }
    return { platform: set.platform, outcome, external, finalUrl: url.href, finalStatus, redirects, summary, hops, warnings };
  };

  if (set.unsupported) return finish('unsupported', set.unsupported);

  while (true) {
    const key = `${method} ${url.origin}${url.pathname}${url.search}`;
    seen.set(key, hops.length);
    const req: HopRequest = { method, url, headers, cookies, country: request.country, roles: request.roles };
    const hop: Hop = { method, url: url.href, ...DECIDE[set.platform](set, req, options) };
    applyHeaderRules(hop, req, set, options.headerRules);
    hops.push(hop);

    if (hop.action === 'unsupported') return finish('unsupported', `Not supported: ${hop.rule} may decide this request, and edgetrace cannot simulate it.`);
    if (hop.action !== 'redirect') {
      const redirected = hops.length > 1;
      const outcome = redirected ? 'redirect' : hop.action;
      const served = hop.action === 'rewrite' ? `${hop.rule} serves ${hop.target}` : hop.rule ? `${hop.rule} answers` : hop.status === 404 ? 'nothing matches' : hop.status ? `serves ${hop.target}` : 'no rule matches, so the site answers';
      const sentence = `${redirected ? `${hops.length - 1} redirect${hops.length > 2 ? 's' : ''}, then ` : ''}${served}.`;
      return finish(outcome, hop.rule ? sentence : sentence[0]!.toUpperCase() + sentence.slice(1), hop.external ? null : hop.status, hop.external);
    }

    const next = new URL(hop.location!, url);
    if (!next.hash) next.hash = url.hash;
    if ((hop.status === 303 && method !== 'HEAD') || ((hop.status === 301 || hop.status === 302) && method === 'POST')) method = 'GET';
    url = next;
    if (!hosts.has(next.host)) {
      hop.external = true;
      return finish('redirect', `Redirects to another host: ${next.href}.`, null, true);
    }
    const again = seen.get(`${method} ${next.origin}${next.pathname}${next.search}`);
    if (again !== undefined) {
      const rules = [...new Set(hops.slice(again).map((h) => h.rule))].join(', ');
      return finish('loop', `Redirect loop: ${next.pathname}${next.search} comes back after ${hops.length - again} redirect${hops.length - again > 1 ? 's' : ''} (${rules}).`);
    }
    if (hops.length > maxRedirects) {
      return finish('too-many-redirects', `Gave up after ${hops.length} redirects. The URL keeps changing, so this never settles.`);
    }
  }
}
