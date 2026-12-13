#!/usr/bin/env node
/**
 * Bundle job-site detection + host into dist/content.js for the MV3 content script.
 *
 *   npm run build        — one-off
 *   npm run build:watch  — rebuild on src/ changes
 */

import * as esbuild from 'esbuild';
import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const extensionRoot = resolve(__dirname, '..');
const outfile = resolve(extensionRoot, 'dist/content.js');
const watch = process.argv.includes('--watch');

const buildOptions = {
  entryPoints: [resolve(extensionRoot, 'src/content-entry.js')],
  bundle: true,
  outfile,
  format: 'iife',
  platform: 'browser',
  target: 'chrome109',
  sourcemap: true,
  logLevel: 'info'
};

await mkdir(dirname(outfile), { recursive: true });

if (watch) {
  const ctx = await esbuild.context(buildOptions);
  await ctx.watch();
  console.log('[extension] Watching src/ — reload the extension in chrome://extensions after rebuilds.');
} else {
  await esbuild.build(buildOptions);
  console.log('[extension] Wrote dist/content.js');
}