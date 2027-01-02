/** Pages the matching rules were taken from. Read between 26 December 2026 and 2 January 2027. */
export const DOCS = {
  cfRedirects: 'https://developers.cloudflare.com/pages/configuration/redirects/',
  cfServing: 'https://developers.cloudflare.com/pages/configuration/serving-pages/',
  cfHtmlHandling:
    'https://developers.cloudflare.com/workers/static-assets/routing/advanced/html-handling/',
  cfNotFound: 'https://developers.cloudflare.com/workers/static-assets/routing/single-page-application/',
  cfWorkersAssets:
    'https://github.com/cloudflare/workers-sdk/blob/main/packages/workers-shared/asset-worker/src/handler.ts',
  cfParser:
    'https://github.com/cloudflare/workers-sdk/blob/main/packages/workers-shared/utils/configuration/parseRedirects.ts',
  cfHandler:
    'https://github.com/cloudflare/workers-sdk/blob/main/packages/pages-shared/asset-server/handler.ts',
  cfIndexIssue: 'https://github.com/cloudflare/workers-sdk/issues/11824',
  nlOverview: 'https://docs.netlify.com/manage/routing/redirects/overview/',
  nlOptions: 'https://docs.netlify.com/manage/routing/redirects/redirect-options/',
  nlRoles: 'https://docs.netlify.com/manage/security/secure-access-to-sites/role-based-access-control/',
  nlRewrites: 'https://docs.netlify.com/manage/routing/redirects/rewrites-proxies/',
  nlParser: 'https://github.com/netlify/build/tree/main/packages/redirect-parser',
  nlDevProxy: 'https://github.com/netlify/cli/blob/main/src/utils/proxy.ts',
  cfHeaders: 'https://developers.cloudflare.com/pages/configuration/headers/',
  cfWorkersHeaders: 'https://developers.cloudflare.com/workers/static-assets/headers/',
  cfHeadersParser:
    'https://github.com/cloudflare/workers-sdk/blob/main/packages/workers-shared/utils/configuration/parseHeaders.ts',
  cfHeadersBuild:
    'https://github.com/cloudflare/workers-sdk/blob/main/packages/workers-shared/utils/configuration/constructConfiguration.ts',
  nlHeaders: 'https://docs.netlify.com/manage/routing/headers/',
  nlHeadersParser: 'https://github.com/netlify/build/tree/main/packages/headers-parser',
  nlConfigFile: 'https://docs.netlify.com/manage/routing/redirects/overview/#syntax-for-the-netlify-configuration-file',
  vcConfig: 'https://vercel.com/docs/project-configuration/vercel-json',
  vcRedirects: 'https://vercel.com/docs/routing/redirects/configuration-redirects',
  vcBulk: 'https://vercel.com/docs/routing/redirects/bulk-redirects',
  vcRouting: 'https://vercel.com/docs/routing',
  vcRoutingUtils:
    'https://github.com/vercel/vercel/blob/main/packages/routing-utils/src/superstatic.ts',
} as const;
