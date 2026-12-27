import { parse as parseToml } from 'smol-toml';
import type { Diagnostic, HeaderRule, Rule, RuleSet } from './types.ts';
import { DOCS } from './docs.ts';
import { NETLIFY_RESERVED } from './headers.ts';
import { buildRule, type RawCondition, type Report } from './netlify.ts';
import { isAbsolute } from './util.ts';

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const REDIRECT_KEYS = ['from', 'to', 'status', 'force', 'query', 'conditions', 'headers', 'signed'];

/** Read the `[[redirects]]` and `[[headers]]` tables of a netlify.toml file. */
export function parseNetlifyToml(text: string): RuleSet {
  const rules: Rule[] = [];
  const headerRules: HeaderRule[] = [];
  const diagnostics: Diagnostic[] = [];
  const set: RuleSet = { platform: 'netlify', rules, diagnostics, headerRules };

  let config: Record<string, unknown>;
  try {
    config = parseToml(text) as Record<string, unknown>;
  } catch (error) {
    const message = `netlify.toml cannot be read: ${(error as Error).message.split('\n')[0]}`;
    diagnostics.push({ severity: 'error', code: 'bad-toml', message, source: DOCS.nlConfigFile });
    return { ...set, unsupported: message };
  }

  const list = (name: 'redirects' | 'headers'): unknown[] => {
    const value = config[name];
    if (value === undefined) return [];
    if (Array.isArray(value)) return value;
    diagnostics.push({ severity: 'error', code: 'bad-table', message: `Ignored: "${name}" must be a list of tables, written as [[${name}]].`, source: DOCS.nlConfigFile });
    return [];
  };

  for (const [index, entry] of list('redirects').entries()) {
    const where = `redirects[${index}]`;
    const report: Report = (severity, code, message, source = DOCS.nlOptions) => diagnostics.push({ severity, code, message, where, source });
    if (!isObject(entry)) {
      report('error', 'bad-rule', 'Ignored: a redirect must be a table.', DOCS.nlConfigFile);
      continue;
    }
    const from = entry.from;
    if (typeof from !== 'string' || !from) {
      report('error', 'bad-rule', 'Ignored: "from" is missing.', DOCS.nlConfigFile);
      continue;
    }
    const status = entry.status === undefined ? 301 : Number.parseInt(String(entry.status), 10);
    if (!Number.isInteger(status)) {
      report('error', 'bad-status', `Ignored: "${String(entry.status)}" is not a status code.`, DOCS.nlConfigFile);
      continue;
    }
    let to = entry.to;
    if (to === undefined) {
      // Short form: the destination is the same path.
      if (!from.endsWith('/*') || status < 200 || status > 299) {
        report('error', 'bad-rule', 'Ignored: "to" is missing. Only a "/*" source with a 2xx status may leave it out.', DOCS.nlParser);
        continue;
      }
      to = from.replace(/\/\*$/, '/:splat');
    }
    if (typeof to !== 'string' || !(to.startsWith('/') || isAbsolute(to))) {
      report('error', 'bad-rule', 'Ignored: "to" must start with "/", "http://" or "https://".', DOCS.nlConfigFile);
      continue;
    }
    if (entry.force !== undefined && typeof entry.force !== 'boolean') {
      report('error', 'bad-rule', 'Ignored: "force" must be true or false.', DOCS.nlConfigFile);
      continue;
    }
    if (/!$/.test(String(entry.status ?? ''))) {
      report('warning', 'force-in-status', 'The "!" after the status is for _redirects files. In netlify.toml, use force = true.', DOCS.nlConfigFile);
    }

    let params: Record<string, string> | undefined;
    if (entry.query !== undefined) {
      if (!isObject(entry.query) || Object.values(entry.query).some((v) => typeof v !== 'string')) {
        report('error', 'bad-query', 'Ignored: "query" must be a table of text values, such as {id = ":id"}.', DOCS.nlConfigFile);
        continue;
      }
      if (Object.keys(entry.query).length) params = entry.query as Record<string, string>;
    }

    const conditions: RawCondition[] = [];
    let odd: string | undefined;
    if (entry.conditions !== undefined) {
      if (!isObject(entry.conditions)) {
        report('error', 'bad-conditions', 'Ignored: "conditions" must be a table, such as {Country = ["US"]}.', DOCS.nlConfigFile);
        continue;
      }
      for (const [name, value] of Object.entries(entry.conditions)) {
        const values = typeof value === 'string' ? value.trim().split(/\s*,\s*/).filter(Boolean)
          : Array.isArray(value) && value.every((v) => typeof v === 'string') ? (value as string[]) : undefined;
        if (values) conditions.push({ name, values, text: name });
        else odd = name;
      }
    }
    if (odd) {
      report('error', 'bad-conditions', `Ignored: the condition "${odd}" must be a list of text values.`, DOCS.nlConfigFile);
      continue;
    }
    if (entry.signed !== undefined) conditions.push({ name: 'signed', values: [], text: 'signed' });
    if (entry.headers !== undefined) report('info', 'proxy-headers', '"headers" here are sent with a proxied request. They do not change matching and are not simulated.', DOCS.nlRewrites);
    const unknown = Object.keys(entry).filter((key) => !REDIRECT_KEYS.includes(key));
    if (unknown.length) report('warning', 'unknown-field', `The docs do not describe "${unknown.join('", "')}". edgetrace leaves ${unknown.length > 1 ? 'them' : 'it'} out.`, DOCS.nlConfigFile);

    const force = entry.force === true;
    const queryText = params ? ` ${Object.entries(params).map(([k, v]) => `${k}=${v}`).join(' ')}` : '';
    const raw = `${from}${queryText} → ${to} ${status}${force ? ' force' : ''}`;
    const rule = buildRule({ where, raw, from, to, status, force, params, conditions }, report);
    if (rule) rules.push(rule);
  }

  for (const [index, entry] of list('headers').entries()) {
    const where = `headers[${index}]`;
    const report: Report = (severity, code, message, source = DOCS.nlHeaders) => diagnostics.push({ severity, code, message, where, source });
    if (!isObject(entry) || typeof entry.for !== 'string') {
      report('error', 'bad-rule', 'Ignored: a headers table needs "for", the path the headers are for.');
      continue;
    }
    if (entry.values === undefined) continue;
    if (!isObject(entry.values)) {
      report('error', 'bad-rule', 'Ignored: "values" must be a table of header names and values.');
      continue;
    }
    const found: HeaderRule['set'] = [];
    let bad = false;
    for (const [name, value] of Object.entries(entry.values)) {
      const key = name.trim().toLowerCase();
      // A multi-line text value is a list: line breaks around the commas are dropped.
      const text = typeof value === 'string' ? value.trim().split(/\s*,\s*/).join(', ')
        : Array.isArray(value) && value.every((v) => typeof v === 'string') ? value.map((v) => (v as string).trim()).join(', ') : undefined;
      if (!key || text === undefined) {
        report('error', 'bad-rule', `Ignored: the header "${name}" must have a text value.`, DOCS.nlHeadersParser);
        bad = true;
        break;
      }
      if (NETLIFY_RESERVED.has(key)) {
        report('warning', 'reserved-header', `Netlify sets "${key}" itself, so a custom value is usually ignored. edgetrace leaves it out.${key === 'location' ? ' Use a redirect rule.' : ''}`);
        continue;
      }
      found.push({ key, value: text });
    }
    if (bad || !found.length) continue;
    headerRules.push({ where, source: entry.for.trim(), set: found, unset: [], raw: `for ${entry.for.trim()}` });
  }
  return set;
}
