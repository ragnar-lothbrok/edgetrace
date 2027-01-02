import type {
  Diagnostic, HopDecision, HopRequest, HtmlHandling, ParseOptions, Rule, RuleCheck, RuleSet, TraceOptions,
} from './types.ts';
import { DOCS } from './docs.ts';
import { findWorkersAsset } from './workers-assets.ts';
import { check, escapeRegex, explainPathMiss, normaliseFiles, safeDecode } from './util.ts';

const STATUS_CODES = new Set([200, 301, 302, 303, 307, 308]);
const MAX_STATIC = 2000;
const MAX_DYNAMIC = 100;
/** The docs say 1,000 characters. Cloudflare's published parser allows 2,000. */
const DOCUMENTED_LINE_LENGTH = 1000;
const PARSER_LINE_LENGTH = 2000;
const PLACEHOLDER = /:[A-Za-z]\w*/;

/** Parse a Cloudflare `_redirects` file. Lines Cloudflare ignores are reported and dropped. */
export function parseCloudflare(text: string, options: ParseOptions = {}): RuleSet {
  const rules: Rule[] = [];
  const diagnostics: Diagnostic[] = [];
  const seen = new Map<string, string>();
  let staticCount = 0;
  let dynamicCount = 0;
  let sawDynamic = false;

  for (const [index, rawLine] of text.split('\n').entries()) {
    const raw = rawLine.trim();
    if (!raw || raw.startsWith('#')) continue;
    const line = index + 1;
    const where = `line ${line}`;
    const report = (severity: Diagnostic['severity'], code: string, message: string, source: string = DOCS.cfRedirects) =>
      diagnostics.push({ severity, code, message, where, source });

    if (raw.length > PARSER_LINE_LENGTH) {
      report('error', 'line-too-long', `Ignored: the line has ${raw.length} characters. The documented limit is ${DOCUMENTED_LINE_LENGTH}.`);
      continue;
    }
    if (raw.length > DOCUMENTED_LINE_LENGTH) {
      report('warning', 'line-too-long', `The line has ${raw.length} characters. The documented limit is ${DOCUMENTED_LINE_LENGTH}, though Cloudflare's parser currently accepts ${PARSER_LINE_LENGTH}.`);
    }

    const tokens = raw.replace(/\s+#.*$/, '').split(/\s+/);
    if (tokens.length < 2 || tokens.length > 3) {
      const extra = tokens.slice(1).some((t) => /^[\w-]+=/.test(t))
        ? ' Cloudflare does not support query, country, language or cookie conditions in _redirects.'
        : '';
      report('error', 'bad-line', `Ignored: expected "source destination [code]" but found ${tokens.length} part${tokens.length === 1 ? '' : 's'}.${extra}`);
      continue;
    }
    const [fromToken, toToken, statusToken = '302'] = tokens as [string, string, string?];

    if (/^https?:\/\//i.test(fromToken)) {
      report('error', 'absolute-source', 'Ignored: the source must be a path. Domain-level redirects are not supported in _redirects.');
      continue;
    }
    const source = new URL(`https://x${fromToken.startsWith('/') ? '' : '/'}${fromToken}`).pathname;
    const dynamic = source.includes('*') || PLACEHOLDER.test(source);
    if (dynamic || sawDynamic) {
      dynamicCount++;
      if (dynamicCount > MAX_DYNAMIC) {
        report('error', 'too-many-dynamic', `Only ${MAX_DYNAMIC} dynamic redirects are allowed. This line and everything after it is ignored.`);
        break;
      }
      if (!dynamic) {
        report('info', 'static-after-dynamic', 'Static redirects should come before dynamic ones. Here this line uses up one of the 100 dynamic slots.');
      }
      sawDynamic = true;
    } else if (++staticCount > MAX_STATIC) {
      report('error', 'too-many-static', `Ignored: only ${MAX_STATIC} static redirects are allowed.`);
      continue;
    }

    const external = /^https:\/\/[^/]+/i.test(toToken);
    if (!external && !toToken.startsWith('/')) {
      report('error', 'bad-destination', 'Ignored: the destination must start with "/" or "https://".', DOCS.cfParser);
      continue;
    }
    const status = Number(statusToken);
    if (!STATUS_CODES.has(status)) {
      const hint = statusToken.endsWith('!') ? ' The "!" suffix is Netlify syntax. Cloudflare always applies redirects, even when a file exists.' : '';
      report('error', 'bad-status', `Ignored: "${statusToken}" is not a supported code. Use 200, 301, 302, 303, 307 or 308.${hint}`);
      continue;
    }

    // Cloudflare's parser drops these lines to protect against its own ".html"
    // stripping. It is not a loop in the rule itself, so do not call it one.
    if (!external && /\/index(\.html)?$/.test(toToken)) {
      const wildcard = source.endsWith('/*');
      const root = source.endsWith('/') && options.htmlHandling !== 'none';
      if (wildcard || root) {
        report('warning', 'index-rewrite-ignored',
          wildcard
            ? `Cloudflare's parser ignores this line. For a single-page app you do not need it: Pages serves /index.html for unknown paths when there is no top-level 404.html.`
            : `The rule is valid and is not a loop in itself, but Cloudflare's parser ignores it while HTML handling is on, because Cloudflare would answer "${toToken}" with a redirect to "${pageAddress(toToken, options.htmlHandling)}".${source === '/' ? ' You do not need it: "/" already serves /index.html.' : ''} With html_handling "none" on Workers the rule applies.`,
          root && !wildcard ? DOCS.cfIndexIssue : DOCS.cfParser);
        continue;
      }
    }

    const earlier = seen.get(source);
    if (earlier) {
      report('warning', 'unreachable', `Never used: ${earlier} already handles "${source}", and the top-most rule wins.`);
      continue;
    }
    seen.set(source, where);

    if (status === 200 && external) {
      report('error', 'external-proxy', 'Ignored: a 200 rewrite can only point to a path on your own site.');
      continue;
    }
    try {
      compile(source);
    } catch {
      report('error', 'bad-pattern', 'Ignored: a source may contain one "*" only, and each placeholder name once.');
      continue;
    }
    if (status !== 200 && !external && !dynamic) {
      const target = toToken.replace(/[?#].*$/, '');
      if (pageAddress(target, options.htmlHandling) === source && target !== source) {
        const pages = !isWorkers(options);
        report('warning', 'html-strip-loop', `Will loop if "${target}" exists: ${pages ? 'Pages' : 'Cloudflare'} redirects "${target}" back to "${source}".`, pages ? DOCS.cfServing : DOCS.cfHtmlHandling);
      }
    }

    rules.push({
      where, line, kind: status === 200 ? 'rewrite' : 'redirect', source,
      destination: toToken, status, force: true, conditions: [], raw,
    });
  }
  return { platform: 'cloudflare', rules, diagnostics };
}

/** A splat matches everything. A placeholder matches up to the next slash. */
function compile(source: string, flags = ''): RegExp {
  const body = source
    .split(/(\*|:[A-Za-z]\w*)/)
    .map((part) => {
      if (part === '*') return '(?<splat>.*)';
      if (PLACEHOLDER.test(part) && part.startsWith(':')) return `(?<${part.slice(1)}>[^/]+)`;
      return escapeRegex(part);
    })
    .join('');
  return new RegExp(`^${body}$`, flags);
}

function fill(template: string, groups: Record<string, string>): string {
  let out = template;
  for (const [name, value] of Object.entries(groups)) out = out.replaceAll(`:${name}`, value);
  if (/^https:\/\//i.test(template)) return out;
  const [, path = '', suffix = ''] = /^([^?#]*)(.*)$/s.exec(out) ?? [];
  return path.replace(/[/\\]+/g, '/') + suffix;
}

/** Where Cloudflare sends a request for an HTML file by its full name, going by the name alone. */
function pageAddress(path: string, mode: HtmlHandling = 'auto'): string {
  if (mode === 'none') return path;
  const page = /^(.*?)(\/index(?:\.html)?|\.html)$/.exec(path);
  if (!page || !page[1]) return page?.[2]?.startsWith('/index') ? '/' : path;
  const slash = mode === 'force-trailing-slash' || (mode !== 'drop-trailing-slash' && page[2]!.startsWith('/index'));
  return page[1] + (slash ? '/' : '');
}

/** Any Workers setting says the rules are for Workers static assets and not for Pages. */
function isWorkers(options: ParseOptions): boolean {
  return options.notFoundHandling !== undefined || (options.htmlHandling ?? 'auto') !== 'auto';
}

type AssetAnswer =
  | { type: 'file'; file: string; status: number; note?: string }
  | { type: 'redirect'; path: string }
  | { type: 'none' };

/** Which file answers a path on Pages. */
function findPagesAsset(pathname: string, files: Set<string>): AssetAnswer {
  const path = safeDecode(pathname);
  const file = (f: string): AssetAnswer => ({ type: 'file', file: f, status: 200 });

  if (path.endsWith('/')) {
    if (files.has(`${path}index.html`)) return file(`${path}index.html`);
    if (path.endsWith('/index/')) return { type: 'redirect', path: path.slice(0, -'index/'.length) };
    if (path !== '/' && files.has(`${path.slice(0, -1)}.html`)) return { type: 'redirect', path: path.slice(0, -1) };
  } else if (files.has(path)) {
    if (!path.endsWith('.html')) return file(path);
    const bare = path.slice(0, -'.html'.length);
    if (bare.endsWith('/index')) return { type: 'redirect', path: bare.slice(0, -'index'.length) };
    return files.has(bare) || bare === '/' ? file(path) : { type: 'redirect', path: bare };
  } else if (path.endsWith('/index')) {
    return { type: 'redirect', path: path.slice(0, -'index'.length) };
  } else if (files.has(`${path}.html`)) {
    return file(`${path}.html`);
  } else if (files.has(`${path}/index.html`)) {
    return { type: 'redirect', path: `${path}/` };
  }

  // Closest 404.html going up the tree, then the single-page app fallback.
  for (let dir = path.slice(0, path.lastIndexOf('/')); ; dir = dir.slice(0, dir.lastIndexOf('/'))) {
    if (files.has(`${dir}/404.html`)) return { type: 'file', file: `${dir}/404.html`, status: 404 };
    if (!dir) break;
  }
  if (files.has('/index.html')) {
    return { type: 'file', file: '/index.html', status: 200, note: 'No file matches and there is no top-level 404.html, so Pages falls back to /index.html. Workers only does this when not_found_handling is single-page-application.' };
  }
  return { type: 'none' };
}

export function decideCloudflare(set: RuleSet, req: HopRequest, options: TraceOptions): HopDecision {
  const workers = isWorkers(options);
  const mode = options.htmlHandling ?? 'auto';
  const files = normaliseFiles(options.files);
  const { pathname, search } = req.url;
  const checks: RuleCheck[] = [];
  const notes: string[] = [];
  let winner: { rule: Rule; to: string } | undefined;

  for (const rule of set.rules) {
    const groups = compile(rule.source).exec(pathname);
    if (!groups) {
      const miss = explainPathMiss(rule.source, pathname, (p) => compile(rule.source).test(p), (p) => compile(rule.source, 'i').test(p));
      checks.push(check(rule, miss.near ? 'near' : 'no-match', miss.reason));
    } else if (winner) {
      checks.push(check(rule, 'later', `Would also match, but ${winner.rule.where} comes first.`));
    } else {
      winner = { rule, to: fill(rule.destination, groups.groups ?? {}) };
      checks.push(check(rule, 'matched', 'First rule whose source matches the path.'));
    }
  }

  const base = { checks, headers: {}, notes, external: false };
  let assetPath = pathname;
  if (winner) {
    const { rule, to } = winner;
    if (rule.status !== 200) {
      const target = new URL(to, req.url);
      // The request's query is kept unless the destination has its own.
      if (!target.search) target.search = search;
      const location = target.origin === req.url.origin ? target.pathname + target.search + target.hash : target.href;
      return { ...base, action: 'redirect', rule: rule.where, status: rule.status, location };
    }
    assetPath = new URL(to, req.url).pathname;
    notes.push('A 200 rewrite is applied once. Other rules are not checked for the new path.');
  }

  const rule = winner?.rule.where;
  const action = winner ? 'rewrite' : 'pass-through';
  if (!files) {
    const address = pageAddress(assetPath, mode);
    if (address !== assetPath) {
      notes.push(`If "${assetPath}" exists, Cloudflare redirects it to "${address}"${address === pathname ? ', which leads back here and loops' : ''}. List the deployed files to check this.`);
    }
    if (!winner) notes.push('No rule matched, so the static files answer. List the deployed files to see which one.');
    return { ...base, action, rule, status: winner ? 200 : null, target: assetPath };
  }
  const encode = (path: string) => path.split('/').map(encodeURIComponent).join('/');
  if (workers) {
    // Workers decodes each segment and joins repeated slashes before it looks for a file.
    const path = assetPath.split('/').map(safeDecode).join('/').replace(/\/+/g, '/');
    const answer = findWorkersAsset(path, files, mode === 'auto' ? 'auto-trailing-slash' : mode, options.notFoundHandling ?? 'none');
    if (answer.type !== 'none' && !['GET', 'HEAD'].includes(req.method)) {
      notes.push(`Static assets only answer GET and HEAD, so a ${req.method} request gets 405.`);
      return { ...base, action, rule, status: 405, target: assetPath };
    }
    const location = answer.type === 'none' ? undefined : encode(answer.type === 'redirect' ? answer.path : path);
    if (location !== undefined && (answer.type === 'redirect' || location !== assetPath)) {
      notes.push(answer.type === 'redirect'
        ? `Workers serves this page at "${location}" and redirects "${assetPath}" there, because html_handling is ${mode === 'auto' ? 'auto-trailing-slash (the default)' : mode}.`
        : `Workers serves this file at its encoded address "${location}" and redirects there.`);
      return { ...base, action: 'redirect', rule: 'HTML handling', status: 307, location: location + search };
    }
    if (answer.type === 'file') {
      if (answer.status === 404 || (answer.file === '/index.html' && path !== '/' && path !== '/index.html')) {
        notes.push(`No file matches, so ${answer.file} answers, because not_found_handling is ${options.notFoundHandling}.`);
      }
      return { ...base, action, rule, status: answer.status, target: answer.file };
    }
    notes.push(`No deployed file answers "${assetPath}".${winner ? '' : ' If the Worker has a script, the script gets the request instead.'}`);
    return { ...base, action, rule, status: 404, target: assetPath };
  }
  const asset = findPagesAsset(assetPath, files);
  if (asset.type === 'redirect') {
    notes.push(`Cloudflare serves HTML pages without ".html" or "/index" and redirects "${assetPath}" there. Pages sends 308; Workers static assets sends 307.`);
    return { ...base, action: 'redirect', rule: 'HTML handling', status: 308, location: encode(asset.path) + search };
  }
  if (asset.type === 'file') {
    if (asset.note) notes.push(asset.note);
    return { ...base, action, rule, status: asset.status, target: asset.file };
  }
  notes.push(`No deployed file answers "${assetPath}".`);
  return { ...base, action, rule, status: 404, target: assetPath };
}
