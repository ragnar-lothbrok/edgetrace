import type { MockRequest, Outcome, Platform, RuleSet, TraceOptions, TraceResult } from './types.ts';
import { HTML_HANDLING, NOT_FOUND_HANDLING, OUTCOMES } from './types.ts';
import { trace } from './trace.ts';

export interface Expectation {
  outcome?: Outcome;
  /** Status of the first response. */
  status?: number;
  /** First Location header, or null for no redirect. */
  location?: string | null;
  /** Rule that decides the first response, such as "line 3" or "redirects[0]", or null for none. */
  rule?: string | null;
  finalUrl?: string;
  finalStatus?: number | null;
  /** File, path or URL that answers the last request. */
  target?: string;
  /** Number of redirects the visitor goes through. */
  redirects?: number;
  /** Response headers set by vercel.json, a _headers file or netlify.toml on the last response. */
  headers?: Record<string, string | null>;
}

export interface TestCase extends MockRequest {
  name?: string;
  expect: Expectation;
}

export interface TestFile extends TraceOptions {
  platform: Platform;
  /** Path of the rules file, relative to the test file. A name that ends in .toml is read as netlify.toml. */
  rules: string;
  /** Path of a `_headers` file, relative to the test file. Cloudflare and Netlify. */
  headersFile?: string;
  /** Path of a netlify.toml that is used next to a `_redirects` file, relative to the test file. */
  netlifyToml?: string;
  tests: TestCase[];
}

export interface CaseReport {
  name: string;
  ok: boolean;
  failures: string[];
  result?: TraceResult;
}

export interface TestReport {
  passed: number;
  failed: number;
  cases: CaseReport[];
}

export const FILE_KEYS = ['$schema', 'platform', 'rules', 'headersFile', 'netlifyToml', 'files', 'hosts', 'htmlHandling', 'notFoundHandling', 'maxRedirects', 'longChain', 'tests'];
export const CASE_KEYS = ['name', 'url', 'method', 'headers', 'cookies', 'country', 'roles', 'expect'];
export const EXPECT_KEYS = ['outcome', 'status', 'location', 'rule', 'finalUrl', 'finalStatus', 'target', 'redirects', 'headers'];

/** Check the shape of a test file, so that a typo fails instead of passing quietly. */
export function validateTestFile(data: unknown): TestFile {
  const fail = (message: string): never => {
    throw new Error(`Bad test file: ${message}`);
  };
  const object = (v: unknown, what: string): Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : fail(`${what} must be an object.`);
  const known = (o: Record<string, unknown>, keys: string[], what: string) => {
    const odd = Object.keys(o).find((k) => !keys.includes(k));
    if (odd) fail(`${what} has an unknown field "${odd}". Use ${keys.filter((k) => k !== '$schema').join(', ')}.`);
  };
  const file = object(data, 'the file');
  known(file, FILE_KEYS, 'the file');
  if (typeof file.platform !== 'string') fail('"platform" is missing.');
  if (typeof file.rules !== 'string') fail('"rules" is missing.');
  for (const key of ['headersFile', 'netlifyToml']) if (file[key] !== undefined && typeof file[key] !== 'string') fail(`"${key}" must be a path.`);
  const oneOf = (key: string, allowed: readonly string[]) => {
    if (file[key] !== undefined && !allowed.includes(file[key] as string)) fail(`"${key}" is "${String(file[key])}". Use ${allowed.join(', ')}.`);
  };
  oneOf('htmlHandling', HTML_HANDLING);
  oneOf('notFoundHandling', NOT_FOUND_HANDLING);
  if (!Array.isArray(file.tests) || !file.tests.length) return fail('"tests" must be a non-empty list.');
  file.tests.forEach((t: unknown, i) => {
    const test = object(t, `tests[${i}]`);
    known(test, CASE_KEYS, `tests[${i}]`);
    if (typeof test.url !== 'string') fail(`tests[${i}] has no "url".`);
    if (test.roles !== undefined && !(Array.isArray(test.roles) && test.roles.every((r) => typeof r === 'string'))) fail(`tests[${i}].roles must be a list of names.`);
    const expect = object(test.expect, `tests[${i}].expect`);
    known(expect, EXPECT_KEYS, `tests[${i}].expect`);
    if (!Object.keys(expect).length) fail(`tests[${i}].expect is empty, so it would always pass.`);
    if (expect.outcome !== undefined && !OUTCOMES.includes(expect.outcome as Outcome)) {
      fail(`tests[${i}].expect.outcome is "${String(expect.outcome)}". Use ${OUTCOMES.join(', ')}.`);
    }
  });
  return file as unknown as TestFile;
}

/** Compare a URL with an expected one. An expected value that starts with "/" ignores the host. */
function sameUrl(actual: string, expected: string): boolean {
  if (!expected.startsWith('/')) return actual === expected;
  const url = new URL(actual, 'https://example.com');
  return url.pathname + url.search + url.hash === expected;
}

function compare(result: TraceResult, expect: Expectation): string[] {
  const failures: string[] = [];
  const first = result.hops[0];
  const last = result.hops.at(-1);
  const test = (field: string, want: unknown, got: unknown, same = want === got) => {
    if (want !== undefined && !same) failures.push(`${field}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got ?? null)}`);
  };
  test('outcome', expect.outcome, result.outcome);
  test('status', expect.status, first?.status);
  test('location', expect.location, first?.location ?? null);
  test('rule', expect.rule, first?.rule ?? null);
  test('finalUrl', expect.finalUrl, result.finalUrl, expect.finalUrl !== undefined && sameUrl(result.finalUrl, expect.finalUrl));
  test('finalStatus', expect.finalStatus, result.finalStatus);
  test('target', expect.target, last?.target);
  test('redirects', expect.redirects, result.redirects);
  // null says the header must not be set.
  for (const [key, want] of Object.entries(expect.headers ?? {})) test(`header ${key}`, want, last?.headers[key.toLowerCase()] ?? null);
  // An unsupported trace proves nothing, so it only passes when asked for.
  if (result.outcome === 'unsupported' && expect.outcome !== 'unsupported') failures.push(result.summary);
  return failures;
}

export function runTests(set: RuleSet, file: Pick<TestFile, 'tests'> & TraceOptions): TestReport {
  const cases = file.tests.map((test): CaseReport => {
    const name = test.name ?? `${test.method ?? 'GET'} ${test.url}`;
    try {
      const result = trace(set, test, file);
      const failures = compare(result, test.expect);
      return { name, ok: !failures.length, failures, result };
    } catch (error) {
      return { name, ok: false, failures: [(error as Error).message] };
    }
  });
  const failed = cases.filter((c) => !c.ok).length;
  return { passed: cases.length - failed, failed, cases };
}
