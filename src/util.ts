import type { RuleCheck, CheckResult, Rule } from './types.ts';

export function escapeRegex(text: string): string {
  return text.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
}

export function isAbsolute(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

export function check(rule: Rule, result: CheckResult, reason: string): RuleCheck {
  return { where: rule.where, raw: rule.raw, result, reason };
}

export function normaliseFiles(files: string[] | undefined): Set<string> | undefined {
  return files && new Set(files.map((f) => (f.startsWith('/') ? f : `/${f}`)));
}

export function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Case-insensitive lookup in a header bag. */
export function getHeader(headers: Record<string, string>, name: string): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) return value;
  }
  return undefined;
}

/**
 * Say why a path did not match, and whether it was close. `matches` tests the
 * same pattern against a different path; `matchesAnyCase` ignores letter case.
 */
export function explainPathMiss(
  source: string,
  path: string,
  matches: (path: string) => boolean,
  matchesAnyCase: (path: string) => boolean,
): { near: boolean; reason: string } {
  if (path !== '/') {
    const toggled = path.endsWith('/') ? path.slice(0, -1) : `${path}/`;
    if (matches(toggled)) {
      return {
        near: true,
        reason: path.endsWith('/')
          ? `Matches "${toggled}" but not "${path}": the request has a trailing slash and the rule does not allow one.`
          : `Matches "${toggled}" but not "${path}": the rule needs the slash after the last segment.`,
      };
    }
  }
  if (matchesAnyCase(path)) {
    return { near: true, reason: 'Differs only in letter case, and paths are case-sensitive.' };
  }
  const want = source.split('/').slice(1);
  const got = path.split('/').slice(1);
  let i = 0;
  while (i < want.length && i < got.length && want[i] === got[i] && want[i] !== '') i++;
  if (i === 0) return { near: false, reason: 'Path does not match.' };
  const shared = `/${want.slice(0, i).join('/')}`;
  if (i >= got.length) {
    return { near: true, reason: `Shares "${shared}", but the rule goes on with "/${want.slice(i).join('/')}".` };
  }
  if (i >= want.length) {
    return { near: true, reason: `Stops at "${shared}", but the request goes on with "/${got.slice(i).join('/')}". The rule has no wildcard.` };
  }
  return {
    near: true,
    reason: `Shares "${shared}", then the rule has "/${want.slice(i).join('/')}" and the request has "/${got.slice(i).join('/')}".`,
  };
}
