import { build } from 'esbuild';
import { copyFile } from 'node:fs/promises';
await build({
  entryPoints: ['web/main.tsx', 'web/app.css'],
  outdir: 'dist/web/assets',
  bundle: true,
  minify: true,
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
  loader: { '.woff2': 'file' },
  logLevel: 'info',
  define: { 'process.env.NODE_ENV': '"production"' },
});
await copyFile('web/index.html', 'dist/web/index.html');
