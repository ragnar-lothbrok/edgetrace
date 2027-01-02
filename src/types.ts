export type Platform = 'cloudflare' | 'netlify' | 'vercel';
export const PLATFORMS: Platform[] = ['cloudflare', 'netlify', 'vercel'];

/**
 * How Cloudflare serves HTML files. "auto" is Cloudflare Pages. The others are
 * the values of `html_handling` for Workers static assets.
 */
export const HTML_HANDLING = ['auto', 'auto-trailing-slash', 'force-trailing-slash', 'drop-trailing-slash', 'none'] as const;
export type HtmlHandling = (typeof HTML_HANDLING)[number];
/** The values of `not_found_handling` for Workers static assets. */
export const NOT_FOUND_HANDLING = ['none', '404-page', 'single-page-application'] as const;
export type NotFoundHandling = (typeof NOT_FOUND_HANDLING)[number];

export type Severity = 'error' | 'warning' | 'info';

export interface Diagnostic {
  severity: Severity;
  code: string;
  message: string;
  /** Rule label, such as "line 3" or "redirects[0]". */
  where?: string;
  /** Page this statement is based on. */
  source?: string;
}

export interface ValueTest {
  eq?: string | number;
  neq?: string | number;
  inc?: (string | number)[];
  ninc?: (string | number)[];
  pre?: string;
  suf?: string;
  re?: string;
  gt?: number;
  gte?: number;
  lt?: number;
  lte?: number;
}

export type Condition =
  /** Netlify query parameters: all listed, and no others. ":name" captures. */
  | { type: 'query-exact'; params: Record<string, string> }
  | { type: 'country'; values: string[] }
  | { type: 'language'; values: string[] }
  /** Netlify: any one of these cookies is present. */
  | { type: 'cookie-any'; names: string[] }
  /** Netlify: the visitor's token has any one of these roles. */
  | { type: 'role'; values: string[] }
  /** Vercel has / missing entries. */
  | {
      type: 'has' | 'missing';
      field: 'header' | 'cookie' | 'host' | 'query';
      key?: string;
      value?: string | ValueTest;
    };

export interface Rule {
  /** Short label shown to people: "line 3", "rewrites[1]", "cleanUrls". */
  where: string;
  line?: number;
  kind: 'redirect' | 'rewrite' | 'header';
  source: string;
  /** Host and scheme limits, from domain-level Netlify rules. */
  sourceOrigin?: { scheme: string; host: string };
  destination: string;
  status: number;
  /** Netlify "!": apply even when a file exists at the path. */
  force: boolean;
  conditions: Condition[];
  headers?: { key: string; value: string }[];
  /** Set for a Vercel bulk redirect, which matches one plain path. */
  bulk?: { host?: string; caseSensitive: boolean; preserveQuery: boolean };
  /** Set when edgetrace can read the rule but cannot say how it behaves. */
  unsupported?: string;
  raw: string;
}

/** One block of a `_headers` file, or one `[[headers]]` table of netlify.toml. */
export interface HeaderRule {
  /** Short label shown to people: "_headers line 3", "headers[0]". */
  where: string;
  line?: number;
  /** Path or URL pattern the headers are for. */
  source: string;
  /** Headers to add. Names are lower-case. */
  set: { key: string; value: string }[];
  /** Cloudflare "! Name": headers to take away. Names are lower-case. */
  unset: string[];
  raw: string;
}

export interface HeaderSet {
  platform: Platform;
  rules: HeaderRule[];
  diagnostics: Diagnostic[];
}

export interface RuleSet {
  platform: Platform;
  rules: Rule[];
  diagnostics: Diagnostic[];
  /** Header rules that came in the same file: `[[headers]]` in netlify.toml. */
  headerRules?: HeaderRule[];
  /** Set when the whole file cannot be simulated. */
  unsupported?: string;
  cleanUrls?: boolean;
  trailingSlash?: boolean;
  /** Vercel: the file or folder of bulk redirects that vercel.json points to. See addBulkRedirects. */
  bulkRedirectsPath?: string;
}

export interface ParseOptions {
  /** "auto" (the default) for Cloudflare Pages, or the `html_handling` value of a Worker. */
  htmlHandling?: HtmlHandling;
  /** The `not_found_handling` value of a Worker. Setting it means Workers, not Pages. */
  notFoundHandling?: NotFoundHandling;
  /** Netlify only: "redirects" for a `_redirects` file (the default), "toml" for netlify.toml. */
  format?: 'redirects' | 'toml';
}

export interface MockRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  cookies?: Record<string, string>;
  /** Two-letter country code of the visitor. */
  country?: string;
  /** Netlify: roles in the visitor's access token. Leave out for a visitor who is not logged in. */
  roles?: string[];
}

export interface TraceOptions extends ParseOptions {
  /** Paths of the deployed files, such as "/index.html". Leave out if unknown. */
  files?: string[];
  /** Other hosts served by the same rules. */
  hosts?: string[];
  /** Stop after this many redirects. Fetch gives up after 20. */
  maxRedirects?: number;
  /** Warn when a visitor goes through more redirects than this. */
  longChain?: number;
  /** A parsed `_headers` file. See parseHeaders. */
  headerRules?: HeaderSet;
}

export type CheckResult = 'matched' | 'near' | 'no-match' | 'later' | 'unsupported' | 'header';

export interface RuleCheck {
  where: string;
  raw: string;
  result: CheckResult;
  reason: string;
}

export interface Hop {
  method: string;
  url: string;
  checks: RuleCheck[];
  action: 'redirect' | 'rewrite' | 'pass-through' | 'unsupported';
  /** Label of the rule or platform behaviour that decided this hop. */
  rule?: string;
  status: number | null;
  /** Location header for a redirect. */
  location?: string;
  /** Internal path, external URL or file that answers the request. */
  target?: string;
  external: boolean;
  headers: Record<string, string>;
  notes: string[];
}

export const OUTCOMES = ['pass-through', 'rewrite', 'redirect', 'loop', 'too-many-redirects', 'unsupported'] as const;
export type Outcome = (typeof OUTCOMES)[number];

export interface TraceResult {
  platform: Platform;
  outcome: Outcome;
  /** True when the last step leaves the hosts covered by these rules. */
  external: boolean;
  finalUrl: string;
  /** null when it depends on something outside the rules. */
  finalStatus: number | null;
  redirects: number;
  summary: string;
  hops: Hop[];
  warnings: string[];
}

/** What one platform decides for one request. */
export type HopDecision = Omit<Hop, 'method' | 'url'>;

export interface HopRequest {
  method: string;
  url: URL;
  headers: Record<string, string>;
  cookies: Record<string, string>;
  country?: string;
  roles?: string[];
}
