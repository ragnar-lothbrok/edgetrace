import { parse } from 'path-to-regexp';
import type { Condition, Diagnostic, Rule, RuleSet } from './types.ts';
import { DOCS } from './docs.ts';
import { compile } from './vercel.ts';

/**
 * Find rules that can never be reached because an earlier one always wins.
 * This only reports cases it can prove, so an empty result is not a guarantee.
 */
export function findUnreachable(set: RuleSet): Diagnostic[] {
  const found: Diagnostic[] = [];
  const order = { redirect: 0, rewrite: 1, header: 2 };
  const rules = set.rules
    .filter((r) => r.kind !== 'header' && !r.bulk)
    .sort((a, b) => (set.platform === 'vercel' ? order[a.kind] - order[b.kind] : 0));
  const source = { cloudflare: DOCS.cfRedirects, netlify: DOCS.nlOverview, vercel: DOCS.vcConfig }[set.platform];
  rules.forEach((rule, i) => {
    const blocker = rules.slice(0, i).find((earlier) => !earlier.unsupported && !rule.unsupported && blocks(set, earlier, rule));
    if (blocker) {
      found.push({
        severity: 'warning', code: 'unreachable', where: rule.where, source,
        message: `Never used: ${blocker.where} (${blocker.raw}) matches everything this rule matches and comes first.`,
      });
    }
  });
  return found;
}

function blocks(set: RuleSet, a: Rule, b: Rule): boolean {
  if (!conditionsCover(a.conditions, b.conditions)) return false;
  if (set.platform === 'vercel') return vercelCovers(a.source, b.source);
  if (set.platform === 'netlify') {
    if (a.sourceOrigin && (a.sourceOrigin.host !== b.sourceOrigin?.host || a.sourceOrigin.scheme !== b.sourceOrigin.scheme)) return false;
    // An unforced rule steps aside for a file, so leave a later forced one alone.
    if (b.force && !a.force) return false;
    // Netlify skips a rewrite to the same path, which lets the later rule through.
    if (a.status === 200 && (a.destination === b.source || a.destination.includes(':'))) return false;
  }
  return segmentsCover(a.source, b.source, set.platform === 'netlify');
}

/** Every request that satisfies `b` also satisfies `a`. */
function conditionsCover(a: Condition[], b: Condition[]): boolean {
  return a.every((need) => b.some((have) => {
    if (JSON.stringify(need) === JSON.stringify(have)) return true;
    if (need.type === 'country' && have.type === 'country') {
      const wide = need.values.map((v) => v.toLowerCase());
      return have.values.every((v) => wide.includes(v.toLowerCase()));
    }
    if (need.type === 'role' && have.type === 'role') return have.values.every((v) => need.values.includes(v));
    if (need.type === 'cookie-any' && have.type === 'cookie-any') return have.names.every((n) => need.names.includes(n));
    return false;
  }));
}

const isName = (segment: string): boolean => /^:[A-Za-z]\w*$/.test(segment);

function segmentsCover(a: string, b: string, looseSlash: boolean): boolean {
  if (a === b) return true;
  const split = (s: string) => {
    const parts = s.split('/').slice(1);
    if (looseSlash && parts.length > 1 && parts.at(-1) === '') parts.pop();
    return parts;
  };
  const as = split(a);
  const bs = split(b);
  for (let i = 0; i < as.length; i++) {
    const x = as[i]!;
    const y = bs[i];
    if (x === '*' && i === as.length - 1) return y !== undefined || looseSlash;
    if (x.includes('*') || y === undefined) return false;
    if (isName(x)) {
      if (y === '' || y.includes('*')) return false;
    } else if (x.includes(':') || x !== y) return false;
  }
  return as.length === bs.length;
}

function vercelCovers(a: string, b: string): boolean {
  if (a === b) return true;
  const tokens = parse(b);
  if (tokens.every((t) => typeof t === 'string')) return compile(a).regex.test(tokens.join(''));
  // "/docs/:path*" and "/docs/(.*)" cover anything that starts with "/docs/".
  const open = /^((?:\/[\w.-]+)*)\/(?::\w+\*|(?::\w+)?\(\.\*\))$/.exec(a);
  if (!open) return false;
  const lead = tokens[0];
  const prefix = typeof lead === 'string' ? lead : '';
  const next = tokens[typeof lead === 'string' ? 1 : 0];
  if (!open[1]) return a.includes('(.*)') || isPlain(b);
  return isPlain(b) && (prefix.startsWith(`${open[1]}/`) || (prefix === open[1] && typeof next === 'object' && next.prefix === '/' && next.modifier === ''));
}

/** Only literal segments and one-segment names, whose matches always have non-empty segments. */
const isPlain = (source: string): boolean => /^(?:\/(?::\w+|[\w.-]+))+$/.test(source);
