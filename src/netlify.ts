import type {
  Condition, Diagnostic, HopDecision, HopRequest, Rule, RuleCheck, RuleSet, TraceOptions,
} from './types.ts';
import { DOCS } from './docs.ts';
import { check, escapeRegex, explainPathMiss, getHeader, isAbsolute, normaliseFiles, safeDecode } from './util.ts';

/** Codes described in the redirect options page, and 401 from the page on roles. */
const DOCUMENTED_STATUS = new Set([200, 301, 302, 401, 404]);

/** Parse a Netlify `_redirects` file: from [query...] to [status[!]] [conditions...] */
export function parseNetlify(text: string): RuleSet {
  const rules: Rule[] = [];
  const diagnostics: Diagnostic[] = [];

  for (const [index, rawLine] of text.split('\n').entries()) {
    const raw = rawLine.trim();
    if (!raw || raw.startsWith('#')) continue;
    const line = index + 1;
    const where = `line ${line}`;
    const report: Report = (severity, code, message, source = DOCS.nlOptions) =>
      diagnostics.push({ severity, code, message, where, source });

    let tokens = raw.split(/\s+/);
    const comment = tokens.findIndex((t) => t.startsWith('#'));
    if (comment !== -1) tokens = tokens.slice(0, comment);
    const [from, ...rest] = tokens as [string, ...string[]];
    if (!rest.length) {
      report('error', 'bad-line', 'Ignored: there is no destination.', DOCS.nlParser);
      continue;
    }

    let query: string[] = [];
    let to: string;
    let tail: string[];
    if (/^\d/.test(rest[0]!)) {
      // Short form "/path/* 200": the destination is the same path.
      if (!from.endsWith('/*') || !/^2\d\d!?$/.test(rest[0]!)) {
        report('error', 'bad-line', 'Ignored: only a "/*" source with a 2xx code may leave out the destination.', DOCS.nlParser);
        continue;
      }
      to = from.replace(/\/\*$/, '/:splat');
      tail = rest;
    } else {
      const at = rest.findIndex((t) => t.startsWith('/') || isAbsolute(t));
      if (at === -1) {
        report('error', 'bad-line', 'Ignored: the destination must start with "/", "http://" or "https://".', DOCS.nlParser);
        continue;
      }
      query = rest.slice(0, at);
      to = rest[at]!;
      tail = rest.slice(at + 1);
    }

    const [statusToken = '301', ...conditionTokens] = tail;
    const statusMatch = /^(\d{3})(!?)$/.exec(statusToken);
    if (!statusMatch) {
      const hint = statusToken.includes('=') ? ' Conditions must come after a status code.' : '';
      report('error', 'bad-status', `Ignored: "${statusToken}" is not a status code.${hint}`, DOCS.nlParser);
      continue;
    }
    const status = Number(statusMatch[1]);
    const force = statusMatch[2] === '!';

    const params: Record<string, string> = {};
    let bad = false;
    for (const token of query) {
      const eq = token.indexOf('=');
      if (eq < 1) {
        report('error', 'bad-query', `Ignored: "${token}" is not a key=value query parameter.`);
        bad = true;
        break;
      }
      params[token.slice(0, eq)] = token.slice(eq + 1);
    }
    if (bad) continue;
    const conditions = conditionTokens.map((token): RawCondition => {
      const eq = token.indexOf('=');
      return { name: eq === -1 ? token : token.slice(0, eq), values: eq === -1 ? [] : token.slice(eq + 1).split(',').filter(Boolean), text: token };
    });
    const rule = buildRule({ where, line, raw, from, to, status, force, params: query.length ? params : undefined, conditions }, report);
    if (rule) rules.push(rule);
  }
  return { platform: 'netlify', rules, diagnostics };
}

export interface RawCondition { name: string; values: string[]; text: string }
export interface RawRule {
  where: string;
  line?: number;
  raw: string;
  from: string;
  to: string;
  status: number;
  force: boolean;
  params?: Record<string, string>;
  conditions: RawCondition[];
}
export type Report = (severity: Diagnostic['severity'], code: string, message: string, source?: string) => void;

/** Checks shared by `_redirects` lines and `[[redirects]]` tables. Returns nothing when Netlify ignores the rule. */
export function buildRule(r: RawRule, report: Report): Rule | undefined {
  const { from, to, status, force } = r;
  let unsupported: string | undefined;
  const conditions: Condition[] = [];
  if (r.params) conditions.push({ type: 'query-exact', params: r.params });

  for (const { name: rawName, values, text } of r.conditions) {
    const name = rawName.toLowerCase();
    if (name === 'country' && values.length) conditions.push({ type: 'country', values });
    else if (name === 'language' && values.length) conditions.push({ type: 'language', values });
    else if (name === 'cookie' && values.length) conditions.push({ type: 'cookie-any', names: values });
    else if (name === 'role' && values.length) conditions.push({ type: 'role', values });
    else if (name === 'sign' || name === 'signed') report('info', 'signed', 'Signing does not change matching and is not simulated.', DOCS.nlRewrites);
    else unsupported = `edgetrace does not know the condition "${text}".`;
  }

  let source = from;
  let sourceOrigin: Rule['sourceOrigin'];
  if (isAbsolute(from)) {
    const [, scheme = '', host = '', path = ''] = /^(https?):\/\/([^/]+)(.*)$/i.exec(from) ?? [];
    sourceOrigin = { scheme: scheme.toLowerCase(), host: host.toLowerCase() };
    source = path || '/';
  } else if (!from.startsWith('/')) {
    report('error', 'bad-source', 'Ignored: the source must start with "/", "http://" or "https://".');
    return undefined;
  }
  if (source.startsWith('/.netlify')) {
    report('error', 'reserved-path', 'Ignored: sources under "/.netlify" are reserved.', DOCS.nlParser);
    return undefined;
  }
  // eslint-disable-next-line no-control-regex
  if (/[^\x00-\x7f]/.test(source)) {
    report('warning', 'not-encoded', 'Special characters in paths must be URL-encoded.', DOCS.nlOverview);
  }

  const star = source.indexOf('*');
  if (star !== -1 && (star !== source.length - 1 || source[star - 1] !== '/')) {
    unsupported = 'Netlify only documents "*" as the whole last segment, such as "/jobs/*".';
  } else if (source.split('/').some((s) => s.slice(1).includes(':') || /^:\w*\W/.test(s))) {
    unsupported = 'Netlify only documents placeholders that fill a whole segment, such as "/:name/".';
  }
  if (status === 307) unsupported = 'The Netlify docs say 307 is not supported. Use 302.';
  else if (!DOCUMENTED_STATUS.has(status)) unsupported ??= `The Netlify docs do not describe rules with status ${status}.`;
  if (unsupported) report('warning', 'not-supported', `Not supported: ${unsupported}`);

  if (status >= 300 && status < 400 && !conditions.length && samePath(source, to)) {
    report('warning', 'slash-loop', 'Redirects to itself. Netlify treats a path with and without a trailing slash as the same, so this loops.');
  }
  return {
    where: r.where, line: r.line, kind: status >= 300 && status < 400 ? 'redirect' : 'rewrite', source, sourceOrigin,
    destination: to, status, force, conditions, unsupported, raw: r.raw,
  };
}


const trim = (path: string): string => (path.length > 1 ? path.replace(/\/+$/, '') || '/' : path);
const samePath = (a: string, b: string): boolean => trim(a) === trim(b);

/** Matches with or without a trailing slash; "/news/*" also matches "/news". */
function matchPath(source: string, path: string, ignoreCase = false): Record<string, string> | null {
  const splat = source.endsWith('/*');
  const head = trim(splat ? source.slice(0, -1) : source);
  const body = head === '/' ? '' : head.split('/').slice(1)
    .map((s) => (/^:\w+$/.test(s) ? '/([^/]+)' : `/${escapeRegex(s)}`)).join('');
  const names = head.split('/').filter((s) => /^:\w+$/.test(s)).map((s) => s.slice(1));
  const found = new RegExp(`^${body}${splat ? '(?:/(.*))?' : '/?'}$`, ignoreCase ? 'i' : '').exec(path);
  if (!found) return null;
  const captures: Record<string, string> = {};
  names.forEach((name, i) => (captures[name] ??= found[i + 1]!));
  if (splat) captures.splat = found[names.length + 1] ?? '';
  return captures;
}

const fill = (template: string, captures: Record<string, string>): string =>
  template.replace(/:([A-Za-z_]\w*)/g, (whole, name: string) => captures[name] ?? whole);

/**
 * Netlify's local matcher drops a "/*" rule, other than a rewrite, when the
 * request path starts with the fixed part of a destination under that "/*".
 */
function alreadyThere(rule: Rule, url: URL): boolean {
  if (rule.status === 200 || !rule.source.endsWith('/*')) return false;
  const fixed = rule.destination.split('/:splat')[0]!;
  const path = isAbsolute(fixed) ? (fixed.startsWith(`${url.origin}/`) ? fixed.slice(url.origin.length) : '') : fixed;
  // Only a destination that the rule itself matches can loop.
  return path !== '' && url.pathname.startsWith(path) && matchPath(rule.source, path) !== null;
}

/** For an unsupported pattern: could it match, going by the part before the first special character? */
function mightMatch(source: string, path: string): boolean {
  return path.startsWith(source.split(/[:*]/)[0]!);
}

function languageOf(req: HopRequest): string | undefined {
  const cookie = req.cookies.nf_lang;
  const header = getHeader(req.headers, 'accept-language');
  return (cookie ?? header?.split(',')[0]?.split(';')[0])?.trim().toLowerCase() || undefined;
}

/** Returns why a condition failed, or undefined when it holds. Adds captures and notes. */
function failReason(condition: Condition, req: HopRequest, captures: Record<string, string>, notes: string[]): string | undefined {
  switch (condition.type) {
    case 'query-exact': {
      for (const [key, want] of Object.entries(condition.params)) {
        const got = req.url.searchParams.get(key);
        if (got === null) return `Needs the query parameter "${key}", which is missing.`;
        if (want.startsWith(':')) captures[want.slice(1)] = got;
        else if (got !== want) return `Needs ${key}=${want}, but the request has ${key}=${got}.`;
      }
      const extra = [...req.url.searchParams.keys()].filter((k) => !(k in condition.params));
      if (extra.length) {
        return `The request also has "${extra.join('", "')}". The docs say a query rule only matches when no other parameters are present. Netlify's local dev server is less strict, so check this one on a deploy.`;
      }
      return undefined;
    }
    case 'country': {
      const country = (req.cookies.nf_country ?? req.country)?.toLowerCase();
      if (!country) return `Needs country ${condition.values.join(' or ')}, but the request has no country set.`;
      return condition.values.some((v) => v.toLowerCase() === country) ? undefined
        : `Needs country ${condition.values.join(' or ')}, but the visitor is in ${country.toUpperCase()}.`;
    }
    case 'language': {
      const language = languageOf(req);
      if (!language) return `Needs language ${condition.values.join(' or ')}, but the request has no Accept-Language header.`;
      return condition.values.some((v) => language === v.toLowerCase() || language.startsWith(`${v.toLowerCase()}-`)) ? undefined
        : `Needs language ${condition.values.join(' or ')}, but the first language in the request is ${language}. Netlify only looks at the first one.`;
    }
    case 'cookie-any': {
      const present = Object.keys(req.cookies);
      if (condition.names.some((n) => present.includes(n))) return undefined;
      if (condition.names.some((n) => present.some((p) => p.toLowerCase() === n.toLowerCase()))) {
        notes.push("The cookie name matches only when letter case is ignored. The docs say Netlify ignores case; Netlify's local dev server does not.");
        return undefined;
      }
      return `Needs one of these cookies: ${condition.names.join(', ')}.`;
    }
    case 'role': {
      const roles = req.roles ?? [];
      if (condition.values.some((v) => roles.includes(v))) return undefined;
      return `Needs the role ${condition.values.join(' or ')}, but the visitor ${roles.length ? `has ${roles.join(', ')}` : 'has no role'}.`;
    }
    default:
      return 'Condition is not a Netlify condition.';
  }
}

function shadowingFile(path: string, files: Set<string>): string | undefined {
  const p = safeDecode(path);
  const options = p.endsWith('/')
    ? [`${p}index.html`, ...(p === '/' ? [] : [`${p.slice(0, -1)}.html`])]
    : [p, `${p}.html`, `${p}/index.html`];
  return options.find((o) => files.has(o));
}

export function decideNetlify(set: RuleSet, req: HopRequest, options: TraceOptions): HopDecision {
  const files = normaliseFiles(options.files);
  const { pathname, search } = req.url;
  const checks: RuleCheck[] = [];
  const notes: string[] = [];
  let decision: HopDecision | undefined;
  let decidedBy = '';
  const base = { checks, headers: {}, notes, external: false };
  const file = files && shadowingFile(pathname, files);
  /** A rule that only lets some roles in, and turned this visitor away. */
  let denied: Rule | undefined;

  for (const rule of set.rules) {
    if (rule.sourceOrigin) {
      const { scheme, host } = rule.sourceOrigin;
      if (host !== req.url.host || scheme !== req.url.protocol.slice(0, -1)) {
        const near = host === req.url.host;
        checks.push(check(rule, near ? 'near' : 'no-match', near
          ? `The rule is for ${scheme}, but the request uses ${req.url.protocol.slice(0, -1)}. Each needs its own rule.`
          : `The rule is for host ${host}.`));
        continue;
      }
    }
    const patternUnclear = rule.unsupported?.startsWith('Netlify only documents');
    const captures = patternUnclear ? null : matchPath(rule.source, pathname);
    if (patternUnclear ? !mightMatch(rule.source, pathname) : !captures) {
      const miss = explainPathMiss(rule.source, pathname, () => false, (p) => !patternUnclear && !!matchPath(rule.source, p, true));
      checks.push(check(rule, miss.near ? 'near' : 'no-match', miss.reason));
      continue;
    }
    const values = captures ?? {};
    const conditionNotes: string[] = [];
    const failed = rule.conditions.map((c) => failReason(c, req, values, conditionNotes)).find(Boolean);
    if (failed) {
      checks.push(check(rule, 'near', `The path matches, but a condition does not. ${failed}`));
      // Without "!" an existing file wins over the rule, so the rule guards nothing.
      const onlyRole = rule.conditions.every((c) => c.type === 'role' || !failReason(c, req, { ...values }, []));
      if (!decision && onlyRole && (rule.force || !file)) denied ??= rule;
      continue;
    }
    if (decision) {
      checks.push(check(rule, 'later', `Would also match, but ${decidedBy} comes first.`));
      continue;
    }
    if (rule.unsupported) {
      checks.push(check(rule, 'unsupported', rule.unsupported));
      notes.push(`Not supported: ${rule.where} may apply here. ${rule.unsupported}`);
      decision = { ...base, action: 'unsupported', rule: rule.where, status: null };
      decidedBy = rule.where;
      continue;
    }

    const target = new URL(fill(rule.destination, values), req.url);
    const external = target.origin !== req.url.origin;
    // A role rule may point at its own path: that is how the docs let a role in.
    const guard = rule.conditions.some((c) => c.type === 'role');
    if (rule.status === 200 && !external && !guard && samePath(target.pathname, pathname)) {
      checks.push(check(rule, 'near', 'Matches, but it would rewrite the path to itself. Netlify ignores such rules.'));
      continue;
    }
    if (alreadyThere(rule, req.url)) {
      checks.push(check(rule, 'near', 'Matches, but the request is already under the destination, so Netlify skips the rule to avoid a loop.'));
      notes.push(`${rule.where} is skipped to avoid a loop, and later rules are not checked. The docs only say that looping rules are ignored; the details come from Netlify's local matcher, so check this on a deploy.`);
      decidedBy = `the loop check on ${rule.where}`;
      decision = { ...base, action: 'pass-through', status: file ? 200 : null, target: file ?? pathname };
      continue;
    }
    decidedBy = rule.where;
    notes.push(...conditionNotes);
    if (file && !rule.force && denied) {
      const why = `${denied.where} keeps this visitor out, this rule also matches, and the file ${file} exists. The docs do not say which of them wins. Add "!" to the status (${rule.status}!) to make it clear.`;
      checks.push(check(rule, 'unsupported', why));
      notes.push(`Not supported: ${why}`);
      decision = { ...base, action: 'unsupported', rule: rule.where, status: null };
      continue;
    }
    if (file && !rule.force) {
      checks.push(check(rule, 'near', `Matches, but the file ${file} exists and wins. Add "!" to the status (${rule.status}!) to apply the rule anyway.`));
      decision = { ...base, action: 'pass-through', rule: undefined, status: 200, target: file };
      continue;
    }
    checks.push(check(rule, 'matched', rule.conditions.length ? 'First rule whose path and conditions match.' : 'First rule whose path matches.'));
    if (!files && !rule.force) notes.push(`Assumes no file exists at "${pathname}". If one does, it is served instead, because the status has no "!".`);

    if (search && [200, 301, 302].includes(rule.status)) {
      if (!target.search) {
        target.search = search;
        if (rule.conditions.some((c) => c.type === 'query-exact')) notes.push('The query string is passed on to the destination. The docs say this happens for 200, 301 and 302, but their query example does not show it.');
      } else {
        notes.push("The destination has its own query, so the request's query is dropped. The docs do not cover this; it is what Netlify's local dev server does.");
      }
    }
    if (rule.kind === 'redirect') {
      decision = { ...base, action: 'redirect', rule: rule.where, status: rule.status, location: external ? target.href : target.pathname + target.search + target.hash };
    } else {
      if (!external) {
        notes.push('Other rules are not checked for the rewritten path. The Netlify docs do not say whether they would be.');
        if (files && !shadowingFile(target.pathname, files)) notes.push(`"${target.pathname}" is not in the list of files.`);
      }
      if (rule.status === 401) notes.push('The docs show 401 rules as the way to send people to a login page. edgetrace shows the page served with status 401, at the address that was asked for.');
      decision = { ...base, action: 'rewrite', rule: rule.where, status: rule.status, external, target: external ? target.href : target.pathname + target.search };
    }
  }
  if (decision) return decision;
  if (denied) {
    notes.push(`Only visitors with the right role may open this path (${denied.where}). Everyone else gets a 404 page, unless a later rule sends them somewhere, such as a login page.`);
    return { ...base, action: 'pass-through', status: 404, target: files?.has('/404.html') ? '/404.html' : pathname };
  }
  if (!files) notes.push('No rule matched, so the deployed files answer. List them to see which one.');
  else if (!file) notes.push(files.has('/404.html') ? 'No rule or file matches. Netlify shows /404.html.' : `No rule or file matches "${pathname}".`);
  return { ...base, action: 'pass-through', status: files ? (file ? 200 : 404) : null, target: file ?? (files?.has('/404.html') ? '/404.html' : pathname) };
}
