import type { Diagnostic, Rule, TraceResult } from '../src/index.ts';

export interface Lever {
  /** Rule label, such as "line 3". */
  where: string;
  /** What is on the number plate: the line, or the place in the file. */
  plate: string;
  state: 'pulled' | 'near' | 'spare' | 'unsupported' | 'rest';
  /** The whole story in words, for the tooltip and for screen readers. */
  label: string;
}

/** One lever per rule: pulled when it decided a step, spare when no request can reach it. */
export function levers(rules: Rule[], diagnostics: Diagnostic[], result: TraceResult): Lever[] {
  return rules.map((rule, i) => {
    const steps = result.hops.flatMap((hop, n) => (hop.checks.some((c) => c.where === rule.where && (c.result === 'matched' || c.result === 'header')) ? [n + 1] : []));
    const seen = (kind: string) => result.hops.some((hop) => hop.checks.some((c) => c.where === rule.where && c.result === kind));
    const [state, words]: [Lever['state'], string] = steps.length ? ['pulled', `used in step ${steps.join(', ')}`]
      : seen('unsupported') ? ['unsupported', 'not supported']
      : seen('near') ? ['near', 'a near miss']
      : diagnostics.some((d) => d.code === 'unreachable' && d.where === rule.where) ? ['spare', 'never used']
      : ['rest', 'not used for this request'];
    return { where: rule.where, plate: String(rule.line ?? i + 1), state, label: `${rule.where}, ${rule.source}: ${words}` };
  });
}

export interface Stop { name: string; via: string; code: string; end?: boolean; dark?: boolean }

const short = (url: string) => {
  const u = new URL(url);
  return u.host === 'example.com' ? u.pathname + u.search : url;
};

/** The journey as stops on a line. Long journeys keep their first and last stops. */
export function stops(result: TraceResult): Stop[] {
  const all: Stop[] = result.hops.map((hop) => ({
    name: short(hop.url), code: hop.status === null ? '?' : String(hop.status),
    via: hop.rule ?? { redirect: 'redirect', rewrite: 'rewrite', 'pass-through': 'no rule', unsupported: 'not supported' }[hop.action],
    ...(hop.action === 'unsupported' ? { dark: true } : {}),
  }));
  const last = result.hops.at(-1);
  const end = (name: string, via: string): Stop => ({ name, via, code: '', end: true });
  if (last) {
    if (result.outcome === 'loop') all.push(end(short(result.finalUrl), 'back where it has been'));
    else if (result.outcome === 'too-many-redirects') all.push(end('Gives up', `after ${result.redirects} redirects`));
    else if (result.outcome === 'unsupported') all.push(end('Not known', 'edgetrace does not guess'));
    else if (last.action === 'redirect') all.push(end(short(result.finalUrl), 'another site'));
    else if (last.action === 'rewrite') all.push(end(last.target ?? 'The site answers', 'served here'));
    else if (last.status === 404) all.push(end('Nothing found', 'no rule and no file'));
    else all.push(end(last.status === null ? 'The site answers' : last.target ?? 'The site answers', 'end of the line'));
  }
  return all.length > 7 ? [...all.slice(0, 3), { name: `${all.length - 6} more stops`, via: 'listed below', code: '', dark: true }, ...all.slice(-3)] : all;
}
