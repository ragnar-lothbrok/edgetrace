import type { Diagnostic, HeaderRule, HeaderSet, Hop, HopRequest, Platform, RuleSet } from './types.ts';
import { DOCS } from './docs.ts';
import { escapeRegex } from './util.ts';

const CF_MAX_RULES = 100;
const CF_MAX_LINE = 2000;

/** Netlify's servers set these themselves, so custom values are usually ignored. */
export const NETLIFY_RESERVED = new Set([
  'accept-ranges', 'age', 'allow', 'alt-svc', 'connection', 'content-encoding', 'content-length', 'content-range',
  'date', 'location', 'server', 'set-cookie', 'trailer', 'transfer-encoding', 'upgrade',
]);

/** Read a `_headers` file for Cloudflare or Netlify. Vercel keeps headers in vercel.json. */
export function parseHeaders(text: string, platform: Platform): HeaderSet {
  if (platform === 'vercel') throw new Error('Vercel has no _headers file. Put headers in vercel.json.');
  if (platform !== 'cloudflare' && platform !== 'netlify') throw new Error(`Unknown platform "${platform}".`);
  const cloudflare = platform === 'cloudflare';
  const page = cloudflare ? DOCS.cfHeaders : DOCS.nlHeaders;
  const rules: HeaderRule[] = [];
  const diagnostics: Diagnostic[] = [];
  let rule: HeaderRule | undefined;
  /** After a path line that is rejected, its header lines are skipped too. */
  let skipping = false;
  /** Rules that lost a header because the platform sets it itself. */
  const leftOut = new Set<HeaderRule>();

  const close = () => {
    if (!rule) return;
    if (rule.set.length || rule.unset.length) rules.push(rule);
    else if (leftOut.has(rule)) return void (rule = undefined);
    else diagnostics.push({ severity: 'warning', code: 'no-headers', message: 'Ignored: no headers are listed under this path.', where: rule.where, source: page });
    rule = undefined;
  };

  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  for (const [index, rawLine] of lines.entries()) {
    const raw = rawLine.trim();
    if (!raw || raw.startsWith('#')) continue;
    const line = index + 1;
    const where = `_headers line ${line}`;
    const report = (severity: Diagnostic['severity'], code: string, message: string, source: string = page) =>
      diagnostics.push({ severity, code, message, where, source });

    if (cloudflare && raw.length > CF_MAX_LINE) {
      report('error', 'line-too-long', `Ignored: the line has ${raw.length} characters. The limit is ${CF_MAX_LINE}.`);
      continue;
    }
    const isPath = cloudflare ? /^(\S+:\/\/|\/)/.test(raw) : raw.startsWith('/');
    if (isPath) {
      close();
      skipping = false;
      if (cloudflare && rules.length >= CF_MAX_RULES) {
        report('error', 'too-many-rules', `Only ${CF_MAX_RULES} header rules are allowed. This line and everything after it is ignored.`);
        skipping = true;
        break;
      }
      const source = cloudflare ? cloudflarePath(raw, report) : raw;
      if (source === undefined) {
        skipping = true;
        continue;
      }
      if (!cloudflare && raw.split('/').some((part) => part.startsWith(':') && part.includes('*'))) {
        report('warning', 'mixed-segment', 'A wildcard and a placeholder in the same path segment do not work together. The "*" is read as part of the placeholder name.');
      }
      rule = { where, line, source, set: [], unset: [], raw };
      continue;
    }
    if (skipping) continue;

    if (!raw.includes(':')) {
      if (!rule) report('error', 'no-path', 'Ignored: a path that starts with "/" must come before the headers.');
      else if (cloudflare && raw.startsWith('! ')) rule.unset.push(raw.slice(2).trim().toLowerCase());
      else if (cloudflare && raw.startsWith('!')) report('error', 'bad-header', 'Ignored: to remove a header, write "! Name" with a space after the "!".');
      else report('error', 'bad-header', 'Ignored: expected "Name: value".', cloudflare ? DOCS.cfHeadersParser : DOCS.nlHeadersParser);
      continue;
    }
    const colon = raw.indexOf(':');
    const key = raw.slice(0, colon).trim().toLowerCase();
    // Netlify tidies the spaces around commas in a list of values.
    const value = cloudflare ? raw.slice(colon + 1).trim() : raw.slice(colon + 1).trim().split(/\s*,\s*/).join(', ');
    if (!key || !value) {
      report('error', 'bad-header', `Ignored: the header has no ${key ? 'value' : 'name'}.`);
      continue;
    }
    if (cloudflare && key.includes(' ')) {
      report('error', 'bad-header', 'Ignored: a header name cannot include spaces.', DOCS.cfHeadersParser);
      continue;
    }
    if (!rule) {
      report('error', 'no-path', `Ignored: a path must come before the header "${key}".`);
      continue;
    }
    if (!cloudflare && NETLIFY_RESERVED.has(key)) {
      report('warning', 'reserved-header', `Netlify sets "${key}" itself, so a custom value is usually ignored. edgetrace leaves it out.${key === 'location' ? ' Use a redirect rule.' : ''}`);
      leftOut.add(rule);
      continue;
    }
    // The same name twice under one path is joined with a comma.
    const same = rule.set.find((h) => h.key === key);
    if (same) same.value += `, ${value}`;
    else rule.set.push({ key, value });
  }
  if (!skipping) close();
  return { platform, rules: cloudflare ? cloudflareOrder(rules, diagnostics) : rules, diagnostics };
}

/**
 * Pages keeps the last block for a path, at the place where the path first
 * appeared. Workers static assets joins repeated blocks and sorts the paths.
 * edgetrace follows Pages and says where Workers would differ.
 */
function cloudflareOrder(parsed: HeaderRule[], diagnostics: Diagnostic[]): HeaderRule[] {
  const byPath = new Map<string, HeaderRule>();
  for (const rule of parsed) {
    const earlier = byPath.get(rule.source);
    if (earlier) {
      diagnostics.push({
        severity: 'warning', code: 'duplicate-path', where: rule.where, source: DOCS.cfHeadersBuild,
        message: `Same path as ${earlier.where}. Pages keeps only this later block and drops the earlier one. Workers static assets joins the two. Put the headers in one block.`,
      });
    }
    byPath.set(rule.source, rule);
  }
  const rules = [...byPath.values()];
  const encoder = new TextEncoder();
  const bytes = (text: string) => [...encoder.encode(text)];
  const before = (a: string, b: string) => {
    const [x, y] = [bytes(a), bytes(b)];
    for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i]! < y[i]!;
    return x.length < y.length;
  };
  // Two rules can meet on one request when one pattern covers the other. Other overlaps are not looked for.
  const pathOf = (source: string) => source.replace(/^https:\/\/[^/]+/, '');
  const overlap = (a: string, b: string) => !!cloudflareRegex(pathOf(a))?.test(pathOf(b)) || !!cloudflareRegex(pathOf(b))?.test(pathOf(a));
  // Order only matters when one rule removes a header, or two rules set the same one.
  const clash = rules.find((later, i) => rules.slice(0, i).some((first) =>
    before(later.source, first.source) && overlap(later.source, first.source)
    && (later.unset.length > 0 || first.unset.length > 0 || later.set.some((h) => first.set.some((g) => g.key === h.key)))));
  if (clash) {
    diagnostics.push({
      severity: 'warning', code: 'workers-order', where: clash.where, source: DOCS.cfHeadersBuild,
      message: 'Workers static assets sorts header rules by path before applying them, so there this rule runs before an earlier one that touches the same header on the same paths. Pages uses the order in the file, and so does edgetrace. The docs describe file order only.',
    });
  }
  return rules;
}

/** Cloudflare accepts a path or an https URL without a port, and one "*" at most. */
function cloudflarePath(raw: string, report: (severity: Diagnostic['severity'], code: string, message: string) => void): string | undefined {
  const absolute = /^https:\/\/+([^/]+)\/?(.*)$/.exec(raw);
  if (!absolute && !raw.startsWith('/')) {
    report('error', 'bad-path', 'Ignored: the path must start with "/" or "https://". The headers under it are ignored too.');
    return undefined;
  }
  if (absolute && /:\d+$/.test(absolute[1]!)) {
    report('error', 'bad-path', 'Ignored: a port is not supported. The headers under it are ignored too.');
    return undefined;
  }
  const stars = raw.split('*').length - 1;
  if (stars > 1) {
    report('error', 'bad-path', 'Ignored: only one "*" is allowed. Use a placeholder such as ":name" for the other part. The headers under it are ignored too.');
    return undefined;
  }
  if (stars && /:splat(?!\w)/.test(raw)) {
    report('error', 'bad-path', 'Ignored: "*" and ":splat" cannot be used together. The headers under it are ignored too.');
    return undefined;
  }
  if (raw.includes(' ')) report('warning', 'bad-path', 'The path has a space in it. Paths cannot contain spaces, so this may not match what you expect.');
  const path = (text: string) => {
    try {
      return new URL(`//${text.startsWith('/') ? '' : '/'}${text}`, 'relative://').pathname;
    } catch {
      return undefined;
    }
  };
  const clean = path(absolute ? absolute[2]! : raw);
  if (clean === undefined) {
    report('error', 'bad-path', 'Ignored: the path cannot be read as a URL. The headers under it are ignored too.');
    return undefined;
  }
  // The URL parser encodes some characters. "*" and ":" stay as they are.
  return absolute ? `https://${absolute[1]}${clean}` : clean;
}

/** Cloudflare: one "*" becomes :splat, ":name" matches up to "/" (and "." in the host). */
function cloudflareRegex(source: string): RegExp | null {
  let rule = source.split('*').map(escapeRegex).join('(?<splat>.*)');
  for (const m of rule.matchAll(/(?<=^https:\\\/\\\/[^/]*?):([A-Za-z]\w*)(?=\\)/g)) rule = rule.split(m[0]).join(`(?<${m[1]}>[^/.]+)`);
  for (const m of rule.matchAll(/:([A-Za-z]\w*)/g)) rule = rule.split(m[0]).join(`(?<${m[1]}>[^/]+)`);
  try {
    return new RegExp(`^${rule}$`);
  } catch {
    return null;
  }
}

/** Netlify: letter case and a trailing slash are ignored; "/*" also matches the folder itself. */
function netlifyRegex(source: string): RegExp {
  const parts = source.split('/').map((p) => p.trimEnd()).filter(Boolean).map((part) => {
    if (part.startsWith(':')) return '([^/]+)';
    if (part === '*') return '?(.*)';
    return part.split('*').map(escapeRegex).join('(.*)');
  });
  return new RegExp(`^/${parts.join('/')}/?$`, 'iu');
}

function matchRule(rule: HeaderRule, platform: Platform, url: URL): Record<string, string> | null {
  if (platform === 'netlify') return netlifyRegex(rule.source).test(url.pathname) ? {} : null;
  const regex = cloudflareRegex(rule.source);
  // Scheme and port of the request are ignored for rules with a host.
  const found = regex?.exec(rule.source.startsWith('https://') ? `https://${url.hostname}${url.pathname}` : url.pathname);
  return found ? { ...found.groups } : null;
}

/**
 * Add the response headers from header rules to one hop. Each platform decides
 * which responses get them, so some hops only get a note.
 */
export function applyHeaderRules(hop: Hop, req: HopRequest, set: RuleSet, extra: HeaderSet | undefined): void {
  if (extra && extra.platform !== set.platform) throw new Error(`The headers file was read for ${extra.platform}, but the rules are for ${set.platform}.`);
  const platform = set.platform;
  // Netlify reads _headers first and netlify.toml after it.
  const rules = [...(extra?.rules ?? []), ...(set.headerRules ?? [])];
  if (!rules.length || hop.action === 'unsupported') return;
  const matches = rules.map((rule) => ({ rule, captures: matchRule(rule, platform, req.url) })).filter((m) => m.captures);
  if (!matches.length) return;
  const names = matches.map((m) => m.rule.where).join(', ');

  if (platform === 'netlify') {
    if (hop.action === 'redirect') {
      hop.notes.push(`Header rules match this path (${names}), but they are not shown on the redirect. The Netlify docs only promise custom headers on files Netlify serves.`);
      return;
    }
    if (hop.external) {
      hop.notes.push(`Header rules match this path (${names}), but Netlify does not add custom headers to content it proxies from another site.`);
      return;
    }
    const setBy = new Map<string, string>();
    for (const { rule } of matches) {
      hop.checks.push({ where: rule.where, raw: rule.raw, result: 'header', reason: 'Matches and adds response headers.' });
      for (const { key, value } of rule.set) {
        const earlier = setBy.get(key);
        if (earlier && earlier !== rule.where) {
          hop.notes.push(`${earlier} and ${rule.where} both set "${key}". The later one is shown, which is what Netlify's own parser does for the local server. The docs do not say what happens on a deploy.`);
        }
        setBy.set(key, rule.where);
        hop.headers[key] = value;
      }
    }
    return;
  }

  // Cloudflare Pages runs these for every response it builds from static assets, redirects included.
  const mine = new Set<string>();
  for (const { rule, captures } of matches) {
    hop.checks.push({ where: rule.where, raw: rule.raw, result: 'header', reason: 'Matches and changes response headers.' });
    for (const key of rule.unset) {
      if (key in hop.headers) delete hop.headers[key];
      else hop.notes.push(`${rule.where} removes the header "${key}", if Cloudflare sends one by default.`);
      mine.delete(key);
    }
    for (const { key, value } of rule.set) {
      let filled = value;
      for (const [name, text] of Object.entries(captures!)) filled = filled.replaceAll(`:${name}`, text);
      hop.headers[key] = mine.has(key) ? `${hop.headers[key]}, ${filled}` : filled;
      mine.add(key);
    }
  }
  if (hop.action === 'redirect') {
    hop.notes.push('Pages adds _headers to redirects too. The Workers docs only promise them on static asset responses.');
  }
  if (hop.status === 404 && 'cache-control' in hop.headers) {
    delete hop.headers['cache-control'];
    hop.notes.push('Cloudflare drops a custom Cache-Control header from a 404 response, so that the missing page is not cached for long.');
  }
}
