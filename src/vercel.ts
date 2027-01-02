import { pathToRegexp, type Key } from 'path-to-regexp';
import type {
  Condition, Diagnostic, HopDecision, HopRequest, Rule, RuleCheck, RuleSet, TraceOptions, ValueTest,
} from './types.ts';
import { DOCS } from './docs.ts';
import { check, explainPathMiss, getHeader, normaliseFiles, safeDecode } from './util.ts';

const RULE_KEYS: Record<string, string[]> = {
  redirects: ['source', 'destination', 'permanent', 'statusCode', 'has', 'missing'],
  rewrites: ['source', 'destination', 'has', 'missing'],
  headers: ['source', 'headers', 'has', 'missing'],
};
const VALUE_KEYS = new Set(['eq', 'neq', 'inc', 'ninc', 'pre', 'suf', 're', 'gt', 'gte', 'lt', 'lte']);
const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 2048;
const MAX_LENGTH = 4096;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Parse redirects, rewrites and headers from the text of a vercel.json file. */
export function parseVercel(text: string): RuleSet {
  const set: RuleSet = { platform: 'vercel', rules: [], diagnostics: [] };
  const report = (severity: Diagnostic['severity'], code: string, message: string, where?: string, source: string = DOCS.vcConfig) =>
    set.diagnostics.push({ severity, code, message, where, source });

  let config: unknown;
  try {
    config = JSON.parse(text);
  } catch (error) {
    set.unsupported = `The file is not valid JSON: ${(error as Error).message}`;
    report('error', 'bad-json', set.unsupported);
    return set;
  }
  if (!isObject(config)) {
    set.unsupported = 'The file must hold a JSON object.';
    report('error', 'bad-json', set.unsupported);
    return set;
  }
  for (const key of ['routes', 'builds']) {
    if (key in config) {
      set.unsupported = `"${key}" is not supported. edgetrace reads redirects, rewrites and headers only.`;
      report('error', 'not-supported', set.unsupported, key);
    }
  }
  if ('proxy' in config) report('warning', 'not-supported', '"proxy" is not supported and is left out of the trace. It can change the result.', 'proxy');
  if (typeof config.bulkRedirectsPath === 'string' && config.bulkRedirectsPath) {
    set.bulkRedirectsPath = config.bulkRedirectsPath;
    report('warning', 'bulk-not-read', `The bulk redirects in "${config.bulkRedirectsPath}" are not part of this trace. Vercel checks them before everything else, so they can change the result.`, 'bulkRedirectsPath', DOCS.vcBulk);
  } else if (config.bulkRedirectsPath !== undefined) report('error', 'bad-value', '"bulkRedirectsPath" must be the path of a file or folder.', 'bulkRedirectsPath', DOCS.vcBulk);
  for (const key of ['cleanUrls', 'trailingSlash'] as const) {
    if (typeof config[key] === 'boolean') set[key] = config[key];
    else if (config[key] !== undefined) report('error', 'bad-value', `"${key}" must be true or false.`, key);
  }

  for (const kind of ['redirects', 'headers', 'rewrites'] as const) {
    const list = config[kind];
    if (list === undefined) continue;
    if (!Array.isArray(list)) {
      if (kind === 'rewrites' && isObject(list)) {
        set.unsupported = 'Grouped "rewrites" objects are not supported. Use a plain array.';
        report('error', 'not-supported', set.unsupported, kind);
      } else report('error', 'bad-value', `"${kind}" must be an array.`, kind);
      continue;
    }
    if (kind === 'redirects' && list.length > MAX_REDIRECTS) {
      report('error', 'too-many', `There are ${list.length} redirects. The limit is ${MAX_REDIRECTS}.`, kind, DOCS.vcRedirects);
    }
    list.forEach((entry, i) => {
      const where = `${kind}[${i}]`;
      const problem = (message: string) => report('error', 'bad-rule', `Left out: ${message} Vercel may reject the whole file.`, where);
      if (!isObject(entry)) return problem('the rule must be an object.');
      const { source, destination } = entry;
      if (typeof source !== 'string' || !source.startsWith('/')) return problem('"source" must be a path that starts with "/".');
      if (kind !== 'headers' && destination === undefined) return problem('"destination" is missing.');

      let unsupported: string | undefined;
      const unknown = Object.keys(entry).filter((k) => !RULE_KEYS[kind]!.includes(k));
      if (unknown.length) unsupported = `edgetrace does not know the field "${unknown[0]}".`;
      if (kind !== 'headers' && typeof destination !== 'string') unsupported = 'Only text destinations are supported.';
      if (source.length > MAX_LENGTH || String(destination ?? '').length > MAX_LENGTH) {
        report('error', 'too-long', `"source" and "destination" may have at most ${MAX_LENGTH} characters.`, where, DOCS.vcRedirects);
      }
      try {
        compile(source);
      } catch (error) {
        return problem(`"source" is not a valid pattern. ${(error as Error).message}.`);
      }

      const conditions: Condition[] = [];
      for (const type of ['has', 'missing'] as const) {
        if (entry[type] === undefined) continue;
        if (!Array.isArray(entry[type])) return problem(`"${type}" must be an array.`);
        for (const item of entry[type]) {
          if (!isObject(item)) return problem(`each "${type}" entry must be an object.`);
          const field = item.type;
          if (field !== 'header' && field !== 'cookie' && field !== 'host' && field !== 'query') {
            return problem(`"${type}" type must be header, cookie, host or query.`);
          }
          if (field !== 'host' && typeof item.key !== 'string') return problem(`a "${field}" entry in "${type}" needs a "key".`);
          if (field === 'host' && item.value === undefined) return problem(`a "host" entry in "${type}" needs a "value".`);
          const value = item.value as string | ValueTest | undefined;
          if (isObject(value)) {
            const odd = Object.keys(value).find((k) => !VALUE_KEYS.has(k));
            if (odd) unsupported = `edgetrace does not know the value test "${odd}".`;
          } else if (value !== undefined && typeof value !== 'string') {
            return problem(`"value" in "${type}" must be text or an object.`);
          }
          const pattern = typeof value === 'string' ? value : (value as ValueTest | undefined)?.re;
          if (pattern !== undefined) {
            try {
              new RegExp(pattern);
            } catch {
              unsupported = `the pattern "${pattern}" uses syntax that JavaScript does not have.`;
            }
          }
          conditions.push({ type, field, key: item.key as string | undefined, value });
        }
      }

      if (typeof destination === 'string') {
        const names = new Set(compile(source).keys.map((k) => String(k.name)));
        for (const c of conditions) if (c.type === 'has') for (const name of capturedNames(c)) names.add(name);
        const stray = [...destination.replace(/#.*$/, '').matchAll(/:([A-Za-z_]\w*)/g)].find((m) => !names.has(m[1]!));
        if (stray) return problem(`"destination" uses "${stray[0]}", but neither "source" nor "has" defines it.`);
      }

      let status = 200;
      if (kind === 'redirects') {
        if (entry.permanent !== undefined && entry.statusCode !== undefined) return problem('"permanent" and "statusCode" cannot be used together.');
        status = typeof entry.statusCode === 'number' ? entry.statusCode : entry.permanent === false ? 307 : 308;
        if (!REDIRECT_CODES.has(status)) return problem(`${status} is not a redirect status.`);
      }
      const headers = entry.headers;
      if (kind === 'headers' && (!Array.isArray(headers) || !headers.length || !headers.every((h) => isObject(h) && typeof h.key === 'string' && typeof h.value === 'string'))) {
        return problem('"headers" must be a non-empty list of key and value pairs.');
      }
      if (unsupported) report('warning', 'not-supported', `Not supported: ${unsupported}`, where);
      const to = typeof destination === 'string' ? destination : JSON.stringify(destination ?? '');
      if (kind === 'redirects' && source === to && !conditions.length) {
        report('warning', 'self-redirect', 'Redirects to itself, so this loops.', where);
      }
      set.rules.push({
        where, kind: kind === 'headers' ? 'header' : kind === 'redirects' ? 'redirect' : 'rewrite',
        source, destination: kind === 'headers' ? '' : to, status, force: kind === 'redirects', conditions,
        headers: headers as Rule['headers'], unsupported,
        raw: kind === 'headers' ? `${source} (headers)` : `${source} → ${to}${kind === 'redirects' ? ` ${status}` : ''}`,
      });
    });
  }
  return set;
}

/** Names that a "has" entry makes available to the destination. */
function capturedNames(c: Extract<Condition, { type: 'has' | 'missing' }>): string[] {
  if (c.value === undefined) return c.key ? [c.key] : [];
  const pattern = typeof c.value === 'string' ? c.value : c.value.re;
  if (pattern === undefined) return [];
  const names = [...pattern.matchAll(/\(\?<([A-Za-z]\w*)>/g)].map((m) => m[1]!);
  return c.field === 'host' ? [...names, 'host'] : names;
}

/** Vercel compiles "source" with path-to-regexp 6.1.0 and these options. */
export function compile(source: string, sensitive = true): { regex: RegExp; keys: Key[] } {
  const keys: Key[] = [];
  const regex = pathToRegexp(source, keys, { strict: true, sensitive, delimiter: '/' });
  return { regex, keys };
}

function testObject(value: string, test: ValueTest): string | undefined {
  const n = Number(value);
  const str = (v: string | number) => String(v);
  if (test.eq !== undefined && value !== str(test.eq)) return `is not equal to "${test.eq}"`;
  if (test.neq !== undefined && value === str(test.neq)) return `is equal to "${test.neq}"`;
  if (test.inc && !test.inc.map(str).includes(value)) return `is not one of ${test.inc.join(', ')}`;
  if (test.ninc && test.ninc.map(str).includes(value)) return `is one of ${test.ninc.join(', ')}`;
  if (test.pre !== undefined && !value.startsWith(test.pre)) return `does not start with "${test.pre}"`;
  if (test.suf !== undefined && !value.endsWith(test.suf)) return `does not end with "${test.suf}"`;
  if (test.gt !== undefined && !(n > test.gt)) return `is not greater than ${test.gt}`;
  if (test.gte !== undefined && !(n >= test.gte)) return `is not at least ${test.gte}`;
  if (test.lt !== undefined && !(n < test.lt)) return `is not less than ${test.lt}`;
  if (test.lte !== undefined && !(n <= test.lte)) return `is not at most ${test.lte}`;
  return undefined;
}

/** Look up one has/missing entry. `why` explains a miss. */
function probe(c: Extract<Condition, { type: 'has' | 'missing' }>, req: HopRequest): { hit: boolean; why: string; captures: Record<string, string> } {
  const label = c.field === 'host' ? 'host' : `${c.field} "${c.key}"`;
  let values: string[];
  if (c.field === 'host') values = [req.url.hostname];
  else if (c.field === 'query') values = req.url.searchParams.getAll(c.key!);
  else if (c.field === 'cookie') values = c.key! in req.cookies ? [req.cookies[c.key!]!] : [];
  else {
    const header = getHeader(req.headers, c.key!)
      ?? (c.key!.toLowerCase() === 'x-vercel-ip-country' ? req.country : undefined)
      ?? (c.key!.toLowerCase() === 'host' ? req.url.host : undefined);
    values = header === undefined ? [] : [header];
  }
  if (!values.length) return { hit: false, why: `the request has no ${label}`, captures: {} };

  let why = '';
  for (const value of values) {
    if (c.value === undefined) return { hit: true, why: '', captures: { [c.key!]: value } };
    const pattern = typeof c.value === 'string' ? c.value : c.value.re;
    if (typeof c.value === 'object') {
      const failed = testObject(value, c.value);
      if (failed) {
        why = `${label} is "${value}", which ${failed}`;
        continue;
      }
    }
    if (pattern === undefined) return { hit: true, why: '', captures: {} };
    const found = new RegExp(`^(?:${pattern})$`).exec(value);
    if (found) {
      const captures: Record<string, string> = { ...found.groups };
      if (c.field === 'host') captures.host = value;
      return { hit: true, why: '', captures };
    }
    why = `${label} is "${value}", which does not match "${pattern}"`;
    if (new RegExp(pattern).test(value)) {
      why += '. Part of the value does match, but edgetrace needs the whole value to match. The docs do not say which one Vercel uses, so check this on a deploy';
    }
  }
  return { hit: false, why, captures: {} };
}

/** Replace :name, :name*, :name+ and :name? with captured values. */
function substitute(template: string, captures: Record<string, string>): { text: string; used: Set<string> } {
  const used = new Set<string>();
  const text = template.replace(/:([A-Za-z_]\w*)[*+?]?/g, (whole, name: string) => {
    if (!(name in captures)) return whole;
    used.add(name);
    return captures[name]!;
  });
  return { text, used };
}

function buildTarget(rule: Rule, captures: Record<string, string>, req: HopRequest): URL {
  const at = rule.destination.search(/\?/);
  const hashAt = rule.destination.indexOf('#');
  const end = hashAt === -1 ? rule.destination.length : hashAt;
  const hasQuery = at !== -1 && at < end;
  const path = substitute(rule.destination.slice(0, hasQuery ? at : end), captures);
  const hash = substitute(rule.destination.slice(end), captures);
  const target = new URL(path.text + hash.text, req.url);

  const own = new URLSearchParams(hasQuery ? rule.destination.slice(at + 1, end) : '');
  const params = new URLSearchParams(req.url.search);
  for (const key of new Set(own.keys())) {
    params.delete(key);
    for (const value of own.getAll(key)) params.append(key, substitute(value, captures).text);
  }
  // Rewrites hand named parameters to the destination when its path uses none.
  if (rule.kind === 'rewrite' && !path.used.size && !hash.used.size) {
    for (const [name, value] of Object.entries(captures)) {
      if (!own.has(name)) params.set(name, value);
    }
  }
  if ([...own.keys()].length || (rule.kind === 'rewrite' && [...params.keys()].length)) target.search = params.toString();
  else target.search = req.url.search;
  return target;
}

function findFile(pathname: string, files: Set<string>, cleanUrls: boolean): string | undefined {
  const path = safeDecode(pathname);
  const bare = path.length > 1 ? path.replace(/\/$/, '') : '';
  const options = [path, `${bare}/index.html`];
  if (cleanUrls && bare) options.push(`${bare}.html`);
  return options.find((o) => files.has(o));
}

const SHOWN_BULK = 200;

/** Bulk redirects match one path each, and come before everything else. */
function decideBulk(rules: Rule[], req: HopRequest, checks: RuleCheck[], notes: string[], reserved: boolean): { rule: Rule; unsupported?: string } | undefined {
  const path = safeDecode(req.url.pathname);
  const bare = (p: string) => p.toLowerCase().replace(/\/$/, '');
  const hits: Rule[] = [];
  const near = (rule: Rule, why: string) => checks.push(check(rule, 'near', why));
  let missed = 0;
  for (const rule of rules) {
    const source = safeDecode(rule.source);
    if (bare(source) !== bare(path)) {
      if (missed++ < SHOWN_BULK) checks.push(check(rule, 'no-match', 'The path is different. Bulk redirects have no wildcards.'));
    } else if (rule.bulk!.host && rule.bulk!.host !== req.url.host) near(rule, `The path matches, but this is for the host ${rule.bulk!.host}.`);
    else if (source.toLowerCase() !== path.toLowerCase()) near(rule, 'Only the slash at the end is different. The Vercel docs do not say whether that matters, so edgetrace takes it as a different path.');
    else if (rule.bulk!.caseSensitive && source !== path) near(rule, 'Only the letter case is different, and this redirect has "caseSensitive".');
    else if (reserved) near(rule, 'Matches, but /.well-known is reserved.');
    else {
      // Filled in below, once it is known whether another one claims the same address.
      hits.push(rule);
      checks.push(check(rule, 'later', `Has the same source as ${hits[0]!.where}.`));
    }
  }
  if (missed > SHOWN_BULK) notes.push(`${missed - SHOWN_BULK} more bulk redirects do not match and are not listed.`);
  const first = hits[0];
  if (!first) return undefined;
  const answer = (r: Rule) => `${r.status} ${r.destination} ${r.bulk!.preserveQuery}`;
  const clash = hits.find((r) => answer(r) !== answer(first));
  const unsupported = clash && `${first.where} and ${clash.where} match the same address and lead to different answers. The Vercel docs do not say which one is used.`;
  checks[checks.findIndex((c) => c.where === first.where)] = unsupported
    ? check(first, 'unsupported', unsupported)
    : check(first, 'matched', 'Bulk redirects come before everything else, and this one has the same path.');
  return { rule: first, unsupported };
}

function bulkLocation(rule: Rule, url: URL): string {
  const target = new URL(rule.destination, url);
  if (rule.bulk!.preserveQuery) for (const [key, value] of url.searchParams) if (!target.searchParams.has(key)) target.searchParams.append(key, value);
  return target.origin === url.origin ? target.pathname + target.search + target.hash : target.href;
}

/** Redirects that the cleanUrls and trailingSlash settings add in front of the rules. */
function settingRedirect(set: RuleSet, pathname: string): { rule: string; path: string } | undefined {
  if (set.cleanUrls) {
    const slash = set.trailingSlash ? '/' : '';
    const index = /^\/(?:(.+)\/)?index(?:\.html)?\/?$/.exec(pathname);
    const html = /^\/(.*)\.html\/?$/.exec(pathname);
    if (index) return { rule: 'cleanUrls', path: index[1] ? `/${index[1]}${slash}` : '/' };
    if (html) return { rule: 'cleanUrls', path: `/${html[1]}${slash}` };
  }
  if (set.trailingSlash === true && !/^\/\.well-known(\/|$)/.test(pathname)) {
    if (/^\/(?:[^/]+\/)*[^/.]+$/.test(pathname)) return { rule: 'trailingSlash', path: `${pathname}/` };
    if (/^\/(?:[^/]+\/)*[^/]+\.\w+\/$/.test(pathname)) return { rule: 'trailingSlash', path: pathname.slice(0, -1) };
  }
  if (set.trailingSlash === false && /^\/.+\/$/.test(pathname)) {
    return { rule: 'trailingSlash', path: pathname.slice(0, -1) };
  }
  return undefined;
}

export function decideVercel(set: RuleSet, req: HopRequest, options: TraceOptions): HopDecision {
  const files = normaliseFiles(options.files);
  const { pathname, search } = req.url;
  const checks: RuleCheck[] = [];
  const notes: string[] = [];
  const headers: Record<string, string> = {};
  const base = { checks, headers, notes, external: false };
  const file = files && findFile(pathname, files, !!set.cleanUrls);
  let decision: HopDecision | undefined;
  let decidedBy = '';

  const reserved = /^\/\.well-known(\/|$)/.test(pathname);
  const bulk = decideBulk(set.rules.filter((r) => r.bulk), req, checks, notes, reserved);
  if (bulk) {
    decidedBy = bulk.rule.where;
    decision = bulk.unsupported ? { ...base, action: 'unsupported', rule: bulk.rule.where, status: null }
      : { ...base, action: 'redirect', rule: bulk.rule.where, status: bulk.rule.status, location: bulkLocation(bulk.rule, req.url) };
    if (bulk.unsupported) notes.push(`Not supported: ${bulk.unsupported}`);
    else if (search && !bulk.rule.bulk!.preserveQuery) notes.push('The query string is dropped, because this bulk redirect does not set "preserveQueryParams".');
  }

  const setting = decision ? undefined : settingRedirect(set, pathname);
  if (setting) {
    decidedBy = setting.rule;
    decision = { ...base, action: 'redirect', rule: setting.rule, status: 308, location: setting.path + search };
    notes.push(`The "${setting.rule}" setting redirects before any rule is checked.`);
  }
  if (reserved) notes.push('The /.well-known path is reserved. Vercel does not redirect or rewrite it.');

  // Order: redirects, headers, files, rewrites.
  const order = { redirect: 0, header: 1, rewrite: 2 };
  const sorted = set.rules.filter((r) => !r.bulk).sort((a, b) => order[a.kind] - order[b.kind]);
  let filesChecked = false;
  for (const rule of sorted) {
    if (rule.kind === 'rewrite' && !filesChecked) {
      filesChecked = true;
      if (!decision && file) {
        decision = { ...base, action: 'pass-through', status: 200, target: file };
        decidedBy = `the file ${file}`;
        notes.push(`Files are checked before rewrites, and ${file} exists.`);
      }
    }
    const { regex, keys } = compile(rule.source);
    const found = regex.exec(pathname);
    if (!found) {
      const miss = explainPathMiss(rule.source, pathname, (p) => regex.test(p), (p) => compile(rule.source, false).regex.test(p));
      checks.push(check(rule, miss.near ? 'near' : 'no-match', miss.reason));
      continue;
    }
    const captures: Record<string, string> = {};
    keys.forEach((key, i) => {
      if (typeof key.name === 'string') captures[key.name] = found[i + 1] ?? '';
    });
    let failed = '';
    for (const c of rule.conditions) {
      if (c.type !== 'has' && c.type !== 'missing') continue;
      const result = probe(c, req);
      if (c.type === 'has' && !result.hit) failed = `"has" needs more: ${result.why}.`;
      if (c.type === 'missing' && result.hit) failed = `"missing" rules it out: the request has a matching ${c.field}${c.key ? ` "${c.key}"` : ''}.`;
      if (failed) break;
      if (c.type === 'has') Object.assign(captures, result.captures);
    }
    if (failed) {
      checks.push(check(rule, 'near', `The path matches, but a condition does not. ${failed}`));
      continue;
    }
    if (decision) {
      checks.push(check(rule, 'later', `Would also match, but ${decidedBy} comes first.`));
      continue;
    }
    if (rule.kind === 'header') {
      if (rule.unsupported) {
        checks.push(check(rule, 'unsupported', rule.unsupported));
        notes.push(`Not supported: headers from ${rule.where} are left out. ${rule.unsupported}`);
        continue;
      }
      for (const { key, value } of rule.headers ?? []) headers[substitute(key, captures).text.toLowerCase()] = substitute(value, captures).text;
      checks.push(check(rule, 'header', 'Matches and adds response headers. Checking goes on.'));
      continue;
    }
    if (reserved) {
      checks.push(check(rule, 'near', 'Matches, but /.well-known is reserved.'));
      continue;
    }
    decidedBy = rule.where;
    if (rule.unsupported) {
      checks.push(check(rule, 'unsupported', rule.unsupported));
      notes.push(`Not supported: ${rule.where} applies here. ${rule.unsupported}`);
      decision = { ...base, action: 'unsupported', rule: rule.where, status: null };
      continue;
    }
    checks.push(check(rule, 'matched', rule.conditions.length ? 'First rule whose source and conditions match.' : 'First rule whose source matches.'));
    const target = buildTarget(rule, captures, req);
    const external = target.origin !== req.url.origin;
    const shown = external ? target.href : target.pathname + target.search + target.hash;
    if (rule.kind === 'redirect') {
      decision = { ...base, action: 'redirect', rule: rule.where, status: rule.status, location: shown };
    } else {
      if (!files) notes.push(`Assumes no file exists at "${pathname}". Files are served before rewrites are checked.`);
      if (!external) {
        notes.push('Other rewrites are not checked for the new path. The Vercel docs do not say whether they would be.');
        if (files && !findFile(target.pathname, files, !!set.cleanUrls)) notes.push(`"${target.pathname}" is not in the list of files. That is fine if it is a function or framework route.`);
      }
      decision = { ...base, action: 'rewrite', rule: rule.where, status: 200, external, target: shown };
    }
  }
  if (decision) return decision;
  if (!files) notes.push('No redirect or rewrite matched, so files or functions answer. List the deployed files to see which one.');
  else if (file) return { ...base, action: 'pass-through', status: 200, target: file };
  else notes.push(`No rule or file matches "${pathname}". A function or framework route could still answer.`);
  return { ...base, action: 'pass-through', status: files ? 404 : null, target: pathname };
}

