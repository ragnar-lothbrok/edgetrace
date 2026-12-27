import { parseHeaders, parseRules, trace, type Hop, type Platform, type RuleCheck, type TraceResult } from '../src/index.ts';
import { decodeShare, encodeShare, SHARE_FIELDS } from './share.ts';
import { parseCookies } from '../src/trace.ts';

const TOML_SAMPLE = `[[redirects]]
  from = "/"
  to = "/anz"
  status = 302
  conditions = {Country = ["au", "nz"]}

[[redirects]]
  from = "/blog/*"
  to = "/journal/:splat"

[[redirects]]
  from = "/*"
  to = "/index.html"
  status = 200

[[headers]]
  for = "/*"
  [headers.values]
    X-Frame-Options = "DENY"`;

const SAMPLES: Record<Platform, { rules: string; url: string; files: string; country: string }> = {
  cloudflare: {
    rules: `/home       /                           301
/about      /about.html                 301
/docs/*     https://docs.example.com/:splat  301
/docs/old   /docs/new                   301
/app/*      /shell                      200`,
    url: '/about', files: '/index.html\n/about.html\n/shell.html', country: '',
  },
  netlify: {
    rules: `/           /anz                  302   Country=au,nz
/store      id=:id  /products/:id  301
/blog/*     /journal/:splat       301
/blog/faq   /help                 301
/*          /index.html           200`,
    url: '/blog/faq', files: '', country: 'NZ',
  },
  vercel: {
    rules: `{
  "redirects": [
    { "source": "/old/:slug", "destination": "/news/:slug" }
  ],
  "rewrites": [
    {
      "source": "/dashboard",
      "missing": [{ "type": "cookie", "key": "session" }],
      "destination": "/login"
    },
    { "source": "/api/:path*", "destination": "https://api.example.com/:path*" }
  ]
}`,
    url: '/dashboard', files: '', country: '',
  },
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const form = $<HTMLFormElement>('form');
const output = $('output');
const verdictBox = $('verdict');
const field = (id: string) => $<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(id);
const lines = (id: string) => field(id).value.split('\n').map((l) => l.trim()).filter(Boolean);
const platform = () => new FormData(form).get('platform') as Platform;
const box = (id: string) => $<HTMLInputElement>(id);

/** Build an element. Text always goes in as text, never as HTML. */
function el(tag: string, className = '', ...children: (Node | string)[]): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

const TITLES: Record<TraceResult['outcome'], string> = {
  'pass-through': 'No rule applies', rewrite: 'Rewritten', redirect: 'Redirected',
  loop: 'Redirect loop', 'too-many-redirects': 'Too many redirects', unsupported: 'Not supported',
};
const STATES: Record<RuleCheck['result'], string> = {
  matched: 'Matched', near: 'Near miss', 'no-match': 'No match', later: 'Too late', unsupported: 'Not supported', header: 'Adds headers',
};

function ruleRow(c: RuleCheck): HTMLElement {
  return el('div', `rule ${c.result}`,
    el('span', 'state', STATES[c.result]),
    el('span', 'raw', `${c.where}: ${c.raw}`),
    el('span', 'why', c.reason));
}

function hopCard(hop: Hop): HTMLElement {
  const url = new URL(hop.url);
  const card = el('li', 'hop', el('h4', '', `${hop.method} ${url.host === 'example.com' ? url.pathname + url.search : hop.url}`));
  const verb = { redirect: 'redirects to', rewrite: 'serves', 'pass-through': 'answered by the site', unsupported: 'cannot be simulated' }[hop.action];
  const where = hop.location ?? (hop.action === 'pass-through' && hop.status === null ? '' : hop.target ?? '');
  card.append(el('p', 'answer', hop.status ? el('strong', '', String(hop.status)) : '', ` ${verb} `, where ? el('strong', '', where) : '', hop.rule ? ` (${hop.rule})` : ''));
  const rest = hop.checks.filter((c) => c.result === 'no-match');
  for (const c of hop.checks) if (c.result !== 'no-match') card.append(ruleRow(c));
  if (rest.length) {
    card.append(el('details', '', el('summary', '', `${rest.length} rule${rest.length > 1 ? 's' : ''} did not match`), ...rest.map(ruleRow)));
  }
  const notes = [...Object.entries(hop.headers).map(([k, v]) => `Adds header ${k}: ${v}`), ...hop.notes];
  if (notes.length) card.append(el('ul', 'notes', ...notes.map((n) => el('li', '', n))));
  return card;
}

function render(): void {
  const toml = platform() === 'netlify' && box('toml').checked;
  const options = {
    files: lines('files').length ? lines('files') : undefined,
    htmlHandling: platform() === 'cloudflare' && box('html-none').checked ? 'none' as const : 'auto' as const,
    format: toml ? 'toml' as const : 'redirects' as const,
  };
  const headers: Record<string, string> = {};
  for (const line of lines('headers')) {
    const colon = line.indexOf(':');
    if (colon > 0) headers[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
  }
  const parts: HTMLElement[] = [];
  try {
    const set = parseRules(field('rules').value, platform(), options);
    const headerRules = platform() !== 'vercel' && field('headersfile').value.trim() ? parseHeaders(field('headersfile').value, platform()) : undefined;
    const diagnostics = [...set.diagnostics, ...(headerRules?.diagnostics ?? [])];
    const result = trace(set, {
      url: field('url').value.trim() || '/', method: field('method').value, headers,
      cookies: parseCookies(field('cookies').value), country: field('country').value.trim() || undefined,
    }, { ...options, headerRules });
    const tone = ['loop', 'too-many-redirects', 'unsupported'].includes(result.outcome) ? 'bad' : result.warnings.length ? 'warn' : '';
    const verdict = el('div', `verdict ${tone}`, el('h2', '', TITLES[result.outcome]), el('p', '', result.summary));
    if (!tone || tone === 'warn') verdict.append(el('p', '', 'Final URL ', el('code', '', result.finalUrl), result.finalStatus ? `, status ${result.finalStatus}` : ''));
    for (const w of result.warnings) verdict.append(el('p', '', w));
    verdictBox.replaceChildren(verdict);
    if (diagnostics.length) {
      const n = diagnostics.length;
      const box = el('details', 'about', el('summary', '', `${n} thing${n > 1 ? 's' : ''} to know about these rules`), el('ul', 'problems', ...diagnostics.map((d) => {
        const item = el('li', '', el('span', d.severity, d.severity[0]!.toUpperCase() + d.severity.slice(1)), ` ${d.where ? `${d.where}: ` : ''}${d.message} `);
        if (d.source) {
          const link = el('a', '', 'Source') as HTMLAnchorElement;
          link.href = d.source;
          item.append(link);
        }
        return item;
      }))) as HTMLDetailsElement;
      box.open = n <= 3;
      parts.push(box);
    }
    if (result.hops.length) parts.push(el('h3', '', 'Step by step'), el('ol', 'hops', ...result.hops.map(hopCard)));
  } catch (error) {
    verdictBox.replaceChildren(el('div', 'verdict bad', el('h2', '', 'Cannot trace this request'), el('p', '', (error as Error).message)));
  }
  output.replaceChildren(...parts);
}

function load(name: Platform): void {
  const sample = SAMPLES[name];
  for (const id of ['rules', 'url', 'files', 'country'] as const) field(id).value = sample[id];
  field('headersfile').value = '';
  box('toml').checked = false;
}

const edited = new Map<Platform, Record<string, string>>();
const KEPT = ['rules', 'url', 'files', 'country', 'headersfile'];
let current = platform();
let wasToml = false;
form.addEventListener('submit', (e) => e.preventDefault());
form.addEventListener('input', () => {
  const next = platform();
  if (next !== current) {
    // Keep what was typed for each platform while switching between them.
    edited.set(current, { ...Object.fromEntries(KEPT.map((id) => [id, field(id).value])), toml: String(box('toml').checked) });
    const saved = edited.get(next);
    if (saved) {
      for (const id of KEPT) field(id).value = saved[id]!;
      box('toml').checked = saved.toml === 'true';
    } else load(next);
    current = next;
  } else if (box('toml').checked !== wasToml) {
    // Swap the sample when the file type changes, but never text that was edited.
    const rules = field('rules');
    if (box('toml').checked && rules.value === SAMPLES.netlify.rules) rules.value = TOML_SAMPLE;
    else if (!box('toml').checked && rules.value === TOML_SAMPLE) rules.value = SAMPLES.netlify.rules;
  }
  wasToml = box('toml').checked;
  syncPlatform();
  render();
});

function syncPlatform(): void {
  $('html-row').hidden = current !== 'cloudflare';
  $('toml-row').hidden = current !== 'netlify';
  $('headersfile-row').hidden = current === 'vercel';
  $('rules-label').textContent = current === 'vercel' ? 'vercel.json' : current === 'netlify' && box('toml').checked ? 'netlify.toml' : '_redirects';
}

/** Everything needed to show the same trace again. */
function readState(): Record<string, string> {
  const state: Record<string, string> = { platform: platform() };
  for (const id of SHARE_FIELDS) {
    const node = $<HTMLInputElement>(id);
    state[id] = node.type === 'checkbox' ? (node.checked ? '1' : '') : node.value;
  }
  return state;
}

function writeState(state: Record<string, string>): void {
  const radio = form.querySelector<HTMLInputElement>(`input[name="platform"][value="${state.platform}"]`);
  if (radio) radio.checked = true;
  current = platform();
  for (const id of SHARE_FIELDS) {
    const node = $<HTMLInputElement>(id);
    if (node.type === 'checkbox') node.checked = state[id] === '1';
    else node.value = state[id] ?? '';
  }
  wasToml = box('toml').checked;
  $<HTMLDetailsElement>('headersfile-row').open = !!state.headersfile;
}

const shareStatus = $('share-status');
$('share').addEventListener('click', () => {
  const link = `${location.origin}${location.pathname}#s=${encodeShare(readState())}`;
  const long = link.length > 2000 ? ` It is ${link.length} characters long, and some chat and mail tools cut long links.` : '';
  const manual = $<HTMLInputElement>('share-link');
  const fallback = () => {
    manual.hidden = false;
    manual.value = link;
    manual.select();
    shareStatus.textContent = `Copy the link from the box below.${long}`;
  };
  if (!navigator.clipboard) return fallback();
  navigator.clipboard.writeText(link).then(() => {
    manual.hidden = true;
    shareStatus.textContent = `Link copied.${long}`;
  }, fallback);
});
form.addEventListener('input', () => {
  shareStatus.textContent = '';
  $<HTMLInputElement>('share-link').hidden = true;
});

const shared = location.hash.startsWith('#s=') ? decodeShare(location.hash.slice(3)) : undefined;
if (shared) writeState(shared);
else load(current);
if (location.hash.startsWith('#s=')) shareStatus.textContent = shared ? 'Opened from a shared link.' : 'The link could not be read, so the sample is shown.';
syncPlatform();
render();
