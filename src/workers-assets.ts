import type { HtmlHandling, NotFoundHandling } from './types.ts';

type Mode = Exclude<HtmlHandling, 'auto'>;

export type WorkersAnswer =
  | { type: 'file'; file: string; status: number }
  | { type: 'redirect'; path: string }
  | { type: 'none' };

/** The file that a path serves without any redirect, or nothing. */
function direct(path: string, files: Set<string>, mode: Mode): string | undefined {
  if (files.has(path)) return path;
  if (mode === 'none') return undefined;
  const options: string[] = [];
  if (path.endsWith('/')) {
    if (mode !== 'drop-trailing-slash' || path === '/') options.push(`${path}index.html`);
    if (mode === 'force-trailing-slash') options.push(`${path.slice(0, -1)}.html`);
  }
  if (mode !== 'force-trailing-slash') options.push(`${path}.html`);
  if (mode === 'drop-trailing-slash') options.push(`${path}/index.html`);
  return options.find((f) => files.has(f));
}

/** The one address each page should have: where "stem.html" or "stem/index.html" is served. */
function canonical(stem: string, folder: boolean, mode: Mode): string {
  const slash = mode === 'force-trailing-slash' || (mode === 'auto-trailing-slash' && folder);
  return slash ? `${stem}/` : stem || '/';
}

/**
 * Which file answers a path on Workers static assets, following the
 * `html_handling` and `not_found_handling` settings. `path` is decoded.
 */
export function findWorkersAsset(path: string, files: Set<string>, mode: Mode, notFound: NotFoundHandling): WorkersAnswer {
  const serve = (file: string): WorkersAnswer => ({ type: 'file', file, status: 200 });
  if (mode !== 'none') {
    const ending = ['/index.html', '/index', '.html', '/'].find((e) => path.endsWith(e)) ?? '';
    const now = direct(path, files, mode);
    // A file called just "index", or a path that is already the page's address, is served as it is.
    if (now && ((ending === '/' && now !== `${path}.html`) || (ending === '/index' && now === path))) return serve(now);

    /** Redirect to the page's own address, but only when that address really serves this page. */
    const move = (stem: string, folderFirst: boolean): WorkersAnswer | undefined => {
      const pages = [{ page: `${stem}.html`, folder: false }, { page: `${stem}/index.html`, folder: true }];
      for (const { page, folder } of folderFirst ? pages.reverse() : pages) {
        const to = canonical(stem, folder, mode);
        if (files.has(page) && !files.has(to) && direct(to, files, mode) === page) return { type: 'redirect', path: to };
        if (page === path && files.has(page) && mode !== 'auto-trailing-slash') return undefined;
      }
      return undefined;
    };
    const moved = ending ? move(path.slice(0, path.length - ending.length), ending.startsWith('/index')) : undefined;
    if (moved) return moved;
    if (now) return serve(now);
    const added = move(path, false);
    if (added) return added;
  } else if (files.has(path)) {
    return serve(path);
  }

  if (notFound === 'single-page-application' && files.has('/index.html')) return serve('/index.html');
  if (notFound === '404-page') {
    for (let folder = path; folder;) {
      folder = folder.slice(0, folder.lastIndexOf('/'));
      if (files.has(`${folder}/404.html`)) return { type: 'file', file: `${folder}/404.html`, status: 404 };
    }
  }
  return { type: 'none' };
}
