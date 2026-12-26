import type { Diagnostic, RuleCheck, TraceResult } from './types.ts';

const MARK: Record<RuleCheck['result'], string> = {
  matched: '✓', near: '~', 'no-match': '·', later: '-', unsupported: '?', header: '+',
};

export function formatDiagnostics(list: Diagnostic[]): string {
  return list.map((d) => `${d.severity}: ${d.where ? `${d.where}: ` : ''}${d.message}${d.source ? `\n  ${d.source}` : ''}`).join('\n');
}

export function formatTrace(result: TraceResult, all = false): string {
  const out: string[] = [];
  result.hops.forEach((hop, i) => {
    out.push(`${i + 1}. ${hop.method} ${hop.url}`);
    const shown = hop.checks.filter((c) => all || c.result !== 'no-match');
    for (const c of shown) out.push(`   ${MARK[c.result]} ${c.where}: ${c.raw}`, `       ${c.reason}`);
    const hidden = hop.checks.length - shown.length;
    if (hidden) out.push(`   · ${hidden} other rule${hidden > 1 ? 's do' : ' does'} not match (--all shows them)`);
    const answer = hop.location ?? hop.target;
    out.push(`   => ${hop.action}${hop.status ? ` ${hop.status}` : ''}${answer ? ` ${answer}` : ''}${hop.rule ? ` (${hop.rule})` : ''}`);
    for (const [key, value] of Object.entries(hop.headers)) out.push(`   header ${key}: ${value}`);
    for (const note of hop.notes) out.push(`   note: ${note}`);
    out.push('');
  });
  out.push(`Outcome: ${result.outcome}. ${result.summary}`);
  out.push(`Final URL: ${result.finalUrl}`);
  out.push(`Final status: ${result.finalStatus ?? 'not known from the rules alone'}`);
  for (const w of result.warnings) out.push(`warning: ${w}`);
  return out.join('\n');
}
