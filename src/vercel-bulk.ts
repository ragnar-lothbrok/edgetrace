import type { Diagnostic, Rule, RuleSet } from './types.ts';
import { DOCS } from './docs.ts';

const FIELDS = ['source', 'destination', 'permanent', 'statusCode', 'caseSensitive', 'preserveQueryParams'];
const CODES = new Set([301, 302, 303, 307, 308]);
const MAX_LENGTH = 2048;
const MAX_FILES = 100;
const MAX_RULES = 1_000_000;

export interface BulkFile {
  /** File name. Its ending says how to read it: .csv, .json or .jsonl. */
  name: string;
  text: string;
}

interface Row { where: string; line?: number; entry: Record<string, unknown> }

/** Split CSV text into rows, with quoted cells. Each row keeps the line it starts on. */
function readCsv(text: string): { line: number; cells: string[] }[] {
  const rows: { line: number; cells: string[] }[] = [];
  let cells: string[] = [], cell = '', quoted = false, line = 1, start = 1;
  const endRow = () => {
    cells.push(cell);
    if (cells.length > 1 || cells[0]!.trim()) rows.push({ line: start, cells });
    cells = []; cell = '';
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '\n') line++;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (c === '"' && !cell.trim()) { quoted = true; cell = ''; }
    else if (c === ',') { cells.push(cell); cell = ''; }
    else if (c === '\n') { endRow(); start = line; }
    else cell += c;
  }
  if (quoted) throw new Error(`The quoted cell that starts on line ${start} is never closed.`);
  endRow();
  return rows;
}

function readRows(file: BulkFile): Row[] {
  const text = file.text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const name = file.name.toLowerCase();
  const object = (v: unknown, where: string): Record<string, unknown> => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error(`${where} is not an object.`);
    return v as Record<string, unknown>;
  };
  if (name.endsWith('.json')) {
    const list: unknown = JSON.parse(text);
    if (!Array.isArray(list)) throw new Error('A .json file must hold a list of redirects.');
    return list.map((v, i) => ({ where: `${file.name}[${i}]`, entry: object(v, `Entry ${i}`) }));
  }
  if (name.endsWith('.jsonl')) {
    return text.split('\n').flatMap((line, i) => {
      if (!line.trim()) return [];
      let value: unknown;
      try { value = JSON.parse(line); } catch (error) { throw new Error(`Line ${i + 1} is not valid JSON: ${(error as Error).message}`); }
      return [{ where: `${file.name} line ${i + 1}`, line: i + 1, entry: object(value, `Line ${i + 1}`) }];
    });
  }
  if (!name.endsWith('.csv')) throw new Error('Only .csv, .json and .jsonl files are read.');
  const [head, ...rows] = readCsv(text);
  if (!head) return [];
  const names = head.cells.map((c) => c.trim());
  for (const need of ['source', 'destination']) if (!names.includes(need)) throw new Error(`The first line has no "${need}" column.`);
  return rows.map(({ line, cells }) => ({
    where: `${file.name} line ${line}`, line,
    // An empty cell is a field that was left out.
    entry: Object.fromEntries(cells.flatMap((c, i) => (c.trim() ? [[names[i] ?? `column ${i + 1}`, c.trim()]] : []))),
  }));
}

const flag = (v: unknown): boolean | undefined => ({ true: true, t: true, false: false, f: false })[String(v).toLowerCase()];

/** The host (if any) and path of a bulk redirect's source. */
function splitSource(source: string): { host?: string; path: string; query: boolean } | undefined {
  const full = /^https?:\/\//i.test(source);
  if (!full && !source.startsWith('/')) return undefined;
  const [bare, ...rest] = source.split(/[?#]/);
  const query = rest.length > 0;
  if (!full) return { path: bare!, query };
  try {
    const url = new URL(bare!);
    return { host: url.host, path: url.pathname, query };
  } catch {
    return undefined;
  }
}

/**
 * Add the files that "bulkRedirectsPath" in vercel.json points to. Vercel
 * checks these redirects before everything else in the deployment.
 */
export function addBulkRedirects(set: RuleSet, files: BulkFile[]): RuleSet {
  if (set.platform !== 'vercel') throw new Error('Only Vercel has bulk redirects.');
  const diagnostics: Diagnostic[] = [];
  const report = (severity: Diagnostic['severity'], code: string, message: string, where?: string) => diagnostics.push({ severity, code, message, where, source: DOCS.vcBulk });
  const rules: Rule[] = [];
  if (files.length > MAX_FILES) report('error', 'too-many', `There are ${files.length} files. Vercel reads up to ${MAX_FILES}.`);

  for (const file of files) {
    let rows: Row[];
    try {
      rows = readRows(file);
    } catch (error) {
      report('error', 'bad-file', `Left out: ${(error as Error).message}`, file.name);
      continue;
    }
    if (!rows.length) report('warning', 'empty-file', 'This file has no redirects.', file.name);
    for (const { where, line, entry } of rows) {
      const problem = (message: string) => report('error', 'bad-rule', `Left out: ${message}`, where);
      const { source, destination } = entry;
      const odd = Object.keys(entry).find((k) => !FIELDS.includes(k));
      if (odd) { problem(`"${odd}" is not a field of a bulk redirect. Use ${FIELDS.join(', ')}.`); continue; }
      const from = typeof source === 'string' ? splitSource(source) : undefined;
      if (!from) { problem('"source" must be a path that starts with "/", or a full URL.'); continue; }
      if (typeof destination !== 'string' || !/^(\/|https?:\/\/)/i.test(destination)) { problem('"destination" must be a path that starts with "/", or a full URL.'); continue; }
      const bad = ['permanent', 'caseSensitive', 'preserveQueryParams'].find((k) => entry[k] !== undefined && flag(entry[k]) === undefined);
      if (bad) { problem(`"${bad}" must be true or false.`); continue; }
      const status = entry.statusCode === undefined ? (flag(entry.permanent) ? 308 : 307) : Number(entry.statusCode);
      if (!CODES.has(status)) { problem(`${String(entry.statusCode)} is not one of ${[...CODES].join(', ')}.`); continue; }
      if ((source as string).length > MAX_LENGTH || destination.length > MAX_LENGTH) report('error', 'too-long', `"source" and "destination" may have at most ${MAX_LENGTH} characters.`, where);
      if (from.query) report('warning', 'source-query', 'Vercel ignores the query string in "source".', where);
      if (/\*|\/:[A-Za-z]/.test(from.path)) report('warning', 'bulk-wildcard', 'Bulk redirects have no wildcards, so this only matches the same characters in the address. Put it under "redirects" in vercel.json.', where);
      rules.push({
        where, line, kind: 'redirect', source: from.path, destination, status, force: true, conditions: [],
        bulk: { ...(from.host ? { host: from.host } : {}), caseSensitive: flag(entry.caseSensitive) ?? false, preserveQuery: flag(entry.preserveQueryParams) ?? false },
        raw: `${source as string} → ${destination} ${status}`,
      });
    }
  }
  if (rules.length > MAX_RULES) report('error', 'too-many', `There are ${rules.length} bulk redirects. The limit is ${MAX_RULES}.`);

  const same = (r: Rule) => `${r.bulk!.host ?? ''} ${r.bulk!.caseSensitive ? r.source : r.source.toLowerCase()}`;
  const first = new Map<string, Rule>();
  for (const rule of rules) {
    const earlier = first.get(same(rule));
    if (!earlier) first.set(same(rule), rule);
    else report('warning', 'duplicate-source', `The same source as ${earlier.where}. The Vercel docs do not say which one is used.`, rule.where);
  }
  // A plain path in vercel.json never gets its turn when a bulk redirect has it for every host.
  const open = new Map(rules.filter((r) => !r.bulk!.host && !r.unsupported).map((r) => [r.bulk!.caseSensitive ? r.source : r.source.toLowerCase(), r]));
  for (const rule of set.rules) {
    if (rule.kind === 'header' || rule.bulk || !/^[\w./-]+$/.test(rule.source)) continue;
    const by = open.get(rule.source) ?? open.get(rule.source.toLowerCase());
    if (by && (!by.bulk!.caseSensitive || by.source === rule.source)) report('warning', 'unreachable', `Never used: ${by.where} (${by.raw}) has the same path, and bulk redirects come first.`, rule.where);
  }
  return {
    ...set,
    rules: [...rules, ...set.rules],
    diagnostics: [...set.diagnostics.filter((d) => d.code !== 'bulk-not-read'), ...diagnostics],
  };
}
