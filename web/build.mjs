import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { build } from 'esbuild';

rmSync('site', { recursive: true, force: true });
mkdirSync('site');
for (const file of ['index.html', 'style.css', 'robots.txt', 'sitemap.xml']) cpSync(`web/${file}`, `site/${file}`);
// The docs are plain files. They are served next to the page, under /docs/.
cpSync('docs', 'site/docs', { recursive: true });
await build({
  entryPoints: ['web/main.ts'], outfile: 'site/main.js',
  bundle: true, minify: true, format: 'esm', target: 'es2022', legalComments: 'inline',
});
