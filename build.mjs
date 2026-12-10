import * as esbuild from 'esbuild';
import { cpSync, mkdirSync } from 'node:fs';

mkdirSync('dist/renderer', { recursive: true });
await esbuild.build({
  entryPoints: ['src/renderer/app.ts'],
  bundle: true,
  format: 'iife',
  target: 'chrome140',
  outfile: 'dist/renderer/renderer.js',
  minify: true,
  sourcemap: false,
  logLevel: 'info',
});
cpSync('src/renderer/index.html', 'dist/renderer/index.html');
cpSync('src/renderer/styles.css', 'dist/renderer/styles.css');
