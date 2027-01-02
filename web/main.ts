import { addBulkRedirects, combineNetlify, compareTraces, parseHeaders, parseRules, parseUrlList, starterTests, trace, type MockRequest, type TraceOptions, type Hop, type HtmlHandling, type Change, type NotFoundHandling, type Platform, type RuleCheck, type RuleSet, type TraceResult } from '../src/index.ts';
import { describeEnd } from '../src/compare.ts';
import { levers, stops } from './board.ts';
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

const URLS: Record<Platform, string> = {
  cloudflare: '/\n/home\n/docs/start\n/app/inbox\n/missing',
  netlify: '/\n/blog/faq\n/store?id=7\n/contact',
  vercel: '/old/spring\n/dashboard\n/api/users/7\n/pricing',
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

/** One step: the rules in the platform's order, along a line that stays lit until a rule takes over. */
function hopCard(hop: Hop): HTMLElement {
  const url = new URL(hop.url);
  const card = el('li', hop.action === 'unsupported' ? 'hop stop' : 'hop', el('h3', '', `${hop.method} ${url.host === 'example.com' ? url.pathname + url.search : hop.url}`));
  const line = el('div', 'line');
  const decided = hop.checks.findIndex((c) => c.result === 'matched' || c.result === 'unsupported');
  let missed: HTMLElement[] = [];
  let lit = true;
  const flush = () => {
    const n = missed.length;
    if (n) line.append(el('details', lit ? 'lit' : '', el('summary', '', `${n} rule${n > 1 ? 's' : ''} did not match`), ...missed));
    missed = [];
  };
  hop.checks.forEach((c, i) => {
    const row = ruleRow(c);
    row.dataset.where = c.where;
    row.tabIndex = -1;
    if (c.result === 'no-match') return void missed.push(row);
    flush();
    if (i === decided) row.classList.add('takes', 'lit');
    else if (lit) row.classList.add('lit');
    if (i === decided) lit = false;
    line.append(row);
  });
  flush();
  card.append(line);
  const verb = { redirect: 'redirects to', rewrite: 'serves', 'pass-through': 'answered by the site', unsupported: 'cannot be simulated' }[hop.action];
  const where = hop.location ?? (hop.action === 'pass-through' && hop.status === null ? '' : hop.target ?? '');
  card.append(el('p', lit ? 'answer' : 'answer off', hop.status ? el('strong', '', String(hop.status)) : '', ` ${verb} `, where ? el('strong', '', where) : '', hop.rule ? ` (${hop.rule})` : ''));
  const notes = [...Object.entries(hop.headers).map(([k, v]) => `Adds header ${k}: ${v}`), ...hop.notes];
  if (notes.length) card.append(el('ul', 'notes', ...notes.map((n) => el('li', '', n))));
  return card;
}

/** Most files have fewer rules than this. The steps below always list them all. */
const MAX_LEVERS = 80;

function journeyList(result: TraceResult): HTMLElement {
  const list = el('ol', 'journey', ...stops(result).map((s) => el('li', `${s.end ? 'end' : ''} ${s.dark ? 'dark' : ''}`.trim(),
    s.code ? el('span', 'code', s.code) : '', el('b', '', s.name), el('span', 'via', s.via))));
  list.setAttribute('aria-label', 'The way the request goes');
  return list;
}

function leverFrame(set: RuleSet, result: TraceResult): HTMLElement {
  const all = levers(set.rules, set.diagnostics, result);
  const row = el('div', 'levers', ...all.slice(0, MAX_LEVERS).map((lever) => {
    const button = el('button', `lever ${lever.state}`, el('span', 'lamp'), el('span', 'arm'), el('span', 'plate', lever.plate)) as HTMLButtonElement;
    button.type = 'button';
    button.title = lever.label;
    button.setAttribute('aria-label', `Show ${lever.label}`);
    button.addEventListener('click', () => showRule(lever.where));
    return button;
  }));
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', 'Rules');
  const key = (name: string, text: string) => el('li', '', el('i', name), text);
  const extra = all.length > MAX_LEVERS ? ` The first ${MAX_LEVERS} of ${all.length} are shown.` : '';
  return el('div', 'frame', row, el('div', '', el('p', '', `One lever for each rule. Select one to see why it was used or not.${extra}`),
    el('ul', 'key', key('pulled', 'used'), key('near', 'near miss'), key('', 'not used here'), key('spare', 'never used'))));
}

/** Jump to a rule in the steps, first where it decided something. */
function showRule(where: string): void {
  const rows = [...output.querySelectorAll<HTMLElement>('.rule')].filter((r) => r.dataset.where === where);
  const row = rows.find((r) => r.matches('.takes, .header')) ?? rows[0];
  if (!row) return;
  const fold = row.closest('details');
  if (fold) fold.open = true;
  row.focus({ preventScroll: true });
  row.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

function showVerdict(tone: string, title: string, ...text: (string | HTMLElement)[]): void {
  $('board').className = `board ${tone}`.trim();
  const aspect = { bad: 0, warn: 1 }[tone] ?? 2;
  const signal = el('span', 'signal', ...[0, 1, 2].map((i) => el('i', i === aspect ? 'lit' : '')));
  signal.setAttribute('aria-hidden', 'true');
  verdictBox.replaceChildren(el('div', 'verdict', signal, el('div', '', el('h2', '', title), ...text)));
}

interface Setup { set: RuleSet; options: TraceOptions; request: Omit<MockRequest, 'url'>; diagnostics: RuleSet['diagnostics'] }

/** Read the form. Throws when something in it cannot be used. */
function readForm(): Setup {
  const toml = platform() === 'netlify' && box('toml').checked;
  const options = {
    files: lines('files').length ? lines('files') : undefined,
    ...(platform() === 'cloudflare' ? {
      htmlHandling: field('html-handling').value as HtmlHandling,
      notFoundHandling: (field('not-found').value || undefined) as NotFoundHandling | undefined,
    } : {}),
    format: toml ? 'toml' as const : 'redirects' as const,
  };
  const headers: Record<string, string> = {};
  for (const line of lines('headers')) {
    const colon = line.indexOf(':');
    if (colon > 0) headers[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
  }
  let set = parseRules(field('rules').value, platform(), options);
  const second = platform() === 'netlify' && !toml && field('tomlfile').value.trim();
  if (second) set = combineNetlify(set, parseRules(second, 'netlify', { format: 'toml' }));
  const bulk = platform() === 'vercel' && field('bulk').value;
  if (bulk && bulk.trim()) set = addBulkRedirects(set, [{ name: bulkName(bulk), text: bulk }]);
  const headerRules = platform() !== 'vercel' && field('headersfile').value.trim() ? parseHeaders(field('headersfile').value, platform()) : undefined;
  return {
    set, options: { ...options, headerRules }, diagnostics: [...set.diagnostics, ...(headerRules?.diagnostics ?? [])],
    request: {
      method: field('method').value, headers,
      cookies: parseCookies(field('cookies').value), country: field('country').value.trim() || undefined,
      roles: platform() === 'netlify' ? field('roles').value.split(',').map((r) => r.trim()).filter(Boolean) : undefined,
    },
  };
}

/** The rules that were put aside to compare with. */
let old: Setup | undefined;
/** More rows than this make the page slow. The command line has no limit. */
const MAX_ROWS = 500;

function renderTable(now: Setup | undefined): void {
  $('keep').textContent = old ? 'Forget the old version' : 'Keep as the old version';
  const urls = parseUrlList(field('urls').value);
  if (!now || now.set.unsupported || !urls.length) {
    $('table').replaceChildren(el('p', 'empty', now && !now.set.unsupported ? 'No URLs yet. Paste the old links you must keep working, one per line.' : 'Fix the problem shown on the board to see the table.'));
    return;
  }
  const counts = new Map<string, number>();
  const rows = urls.slice(0, MAX_ROWS).map((url) => {
    const show = el('button', '', url) as HTMLButtonElement;
    show.type = 'button';
    show.addEventListener('click', () => {
      field('url').value = url;
      form.dispatchEvent(new Event('input'));
      $('board').scrollIntoView({ block: 'start' });
    });
    try {
      const after = trace(now.set, { url, ...now.request }, now.options);
      const fails = ['loop', 'too-many-redirects', 'unsupported'].includes(after.outcome) || after.finalStatus === 404;
      const end = el('td', '');
      let kind: string = fails ? 'fails' : '';
      if (old) {
        const diff = compareTraces(url, trace(old.set, { url, ...now.request }, old.options), after);
        counts.set(diff.change, (counts.get(diff.change) ?? 0) + 1);
        kind += ` ${diff.change}`;
        if (diff.change !== 'same') end.append(el('span', 'tag', CHANGE_NAMES[diff.change]));
        end.append(describeEnd(url, after));
        if (diff.change !== 'same') end.append(el('span', 'was', `was ${describeEnd(url, diff.before)}`));
      } else {
        end.append(describeEnd(url, after));
        counts.set(fails ? 'need a look' : 'fine', (counts.get(fails ? 'need a look' : 'fine') ?? 0) + 1);
      }
      return el('tr', kind.trim(), el('td', '', show), end, el('td', '', after.hops[0]?.rule ?? 'no rule'));
    } catch (error) {
      return el('tr', 'fails', el('td', '', url), el('td', '', (error as Error).message), el('td', ''));
    }
  });
  const table = el('table', 'timetable', el('thead', '', el('tr', '', ...['URL', old ? 'Ends at, compared with the old version' : 'Ends at', 'First rule'].map((t) => {
    const th = el('th', '', t);
    th.setAttribute('scope', 'col');
    return th;
  }))), el('tbody', '', ...rows));
  const words = [...counts].map(([k, n]) => `${n} ${k in CHANGE_NAMES ? CHANGE_NAMES[k as Change].toLowerCase() : k}`).join(', ');
  $('table').replaceChildren(el('p', 'count', `${urls.length} URL${urls.length === 1 ? '' : 's'}: ${words}${urls.length > MAX_ROWS ? `. The first ${MAX_ROWS} are shown; the command line checks them all` : ''}`), table);
}

const CHANGE_NAMES: Record<Change, string> = { broken: 'Broken', fixed: 'Fixed', moved: 'Moved', status: 'Other status', redirects: 'Other number of redirects', same: 'The same' };

function render(): void {
  let setup: Setup | undefined;
  const parts: HTMLElement[] = [];
  try {
    setup = readForm();
    const { set, options, request, diagnostics } = setup;
    const result = trace(set, { url: field('url').value.trim() || '/', ...request }, options);
    const tone = ['loop', 'too-many-redirects', 'unsupported'].includes(result.outcome) ? 'bad' : result.warnings.length ? 'warn' : '';
    const text = [el('p', '', result.summary)];
    if (tone !== 'bad') text.push(el('p', '', 'Final URL ', el('code', '', result.finalUrl), result.finalStatus ? `, status ${result.finalStatus}` : ''));
    for (const w of result.warnings) text.push(el('p', '', w));
    showVerdict(tone, TITLES[result.outcome], ...text);
    $('route').replaceChildren(journeyList(result), ...(set.rules.length ? [leverFrame(set, result)] : []));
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
    if (!set.rules.length) parts.push(el('p', 'empty', `No rules to follow yet. Paste your ${$('rules-label').textContent} file, and each rule gets a lever on the board.`));
    if (result.hops.length) parts.push(el('h2', '', 'Step by step'), el('ol', 'hops', ...result.hops.map(hopCard)));
  } catch (error) {
    showVerdict('bad', 'Cannot trace this request', el('p', '', (error as Error).message));
    $('route').replaceChildren();
  }
  output.replaceChildren(...parts);
  renderTable(setup);
}

function load(name: Platform): void {
  const sample = SAMPLES[name];
  for (const id of ['rules', 'url', 'files', 'country'] as const) field(id).value = sample[id];
  for (const id of ['headersfile', 'tomlfile', 'bulk', 'roles']) field(id).value = '';
  field('urls').value = URLS[name];
  box('toml').checked = false;
}

/** The text of a bulk file says which of the three formats it is in. */
const bulkName = (text: string) => (text.trimStart().startsWith('[') ? 'bulk.json' : text.trimStart().startsWith('{') ? 'bulk.jsonl' : 'bulk.csv');

const edited = new Map<Platform, Record<string, string>>();
const KEPT = ['rules', 'url', 'files', 'country', 'headersfile', 'tomlfile', 'bulk', 'urls', 'roles'];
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
    old = undefined;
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
  $('roles-row').hidden = current !== 'netlify';
  $('tomlfile-row').hidden = current !== 'netlify' || box('toml').checked;
  $('bulk-row').hidden = current !== 'vercel';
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
    else node.value = state[id] ?? (id === 'html-handling' ? 'auto' : '');
  }
  // A link with an unknown setting falls back to the first choice.
  for (const id of ['html-handling', 'not-found', 'method']) {
    const list = $<HTMLSelectElement>(id);
    if (list.selectedIndex === -1) list.selectedIndex = 0;
  }
  wasToml = box('toml').checked;
  for (const id of ['headersfile', 'tomlfile', 'bulk']) $<HTMLDetailsElement>(`${id}-row`).open = !!state[id];
}

field('urls').addEventListener('input', render);

$('keep').addEventListener('click', () => {
  if (old) old = undefined;
  else {
    try {
      old = readForm();
    } catch {
      $('many-status').textContent = 'These rules cannot be read, so there is nothing to keep.';
      return;
    }
  }
  $('many-status').textContent = old ? 'The old version is kept on this page until you forget it, switch platform or reload. Now edit the rules.' : 'The old version is forgotten.';
  render();
});

/** What the rules do now, as a test file for the command line. */
$('save').addEventListener('click', () => {
  const status = $('many-status');
  try {
    const { set, options, request } = readForm();
    const { headerRules: _headers, format, ...settings } = options;
    if (settings.htmlHandling === 'auto') delete settings.htmlHandling;
    const urls = parseUrlList(field('urls').value);
    if (!urls.length) urls.push(field('url').value.trim() || '/');
    const file = {
      platform: platform(),
      rules: platform() === 'vercel' ? './vercel.json' : format === 'toml' ? './netlify.toml' : './_redirects',
      ...(field('headersfile').value.trim() && platform() !== 'vercel' ? { headersFile: './_headers' } : {}),
      ...(!$('tomlfile-row').hidden && field('tomlfile').value.trim() ? { netlifyToml: './netlify.toml' } : {}),
      ...settings,
      tests: starterTests(urls, urls.map((url) => trace(set, { url, ...request }, options)), { ...request, method: request.method === 'GET' ? undefined : request.method }),
    };
    const link = el('a', '') as HTMLAnchorElement;
    link.href = URL.createObjectURL(new Blob([`${JSON.stringify(file, null, 2)}\n`], { type: 'application/json' }));
    link.download = 'redirects.test.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    status.textContent = `Saved ${urls.length} test${urls.length === 1 ? '' : 's'}. Put the file next to ${file.rules.slice(2)} and run: edgetrace test redirects.test.json`;
  } catch (error) {
    status.textContent = `Not saved: ${(error as Error).message}`;
  }
});

box('open').addEventListener('change', async () => {
  const file = box('open').files?.[0];
  const status = $('open-status');
  if (!file) return;
  box('open').value = '';
  if (file.size > 5_000_000) return void (status.textContent = `${file.name} is larger than 5 MB, so it was not opened.`);
  const text = await file.text();
  if (text.includes('\u0000')) return void (status.textContent = `${file.name} is not a text file, so it was not opened.`);
  status.textContent = '';
  // The name only says which of the two Netlify files this is. You still choose the platform.
  if (platform() === 'netlify') box('toml').checked = file.name.toLowerCase().endsWith('.toml');
  wasToml = box('toml').checked;
  field('rules').value = text;
  form.dispatchEvent(new Event('input'));
});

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
