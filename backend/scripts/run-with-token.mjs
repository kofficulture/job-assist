/**
 * Print the local API token, then run a Next.js command.
 * Usage: node scripts/run-with-token.mjs dev --hostname 127.0.0.1
 *        node scripts/run-with-token.mjs --print-only
 */

import { execFileSync, spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const backendRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const token = execFileSync(
  process.execPath,
  [
    '--experimental-strip-types',
    '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
    '--eval',
    "import { ensureApiToken } from './lib/api-token.ts'; process.stdout.write(ensureApiToken())"
  ],
  { cwd: backendRoot, encoding: 'utf8' }
);

console.log(`[Job Assist] API token (paste into extension Settings):\n${token}`);

const args = process.argv.slice(2);
if (args[0] === '--print-only') process.exit(0);

const child = spawn(process.execPath, [resolve(backendRoot, 'node_modules/next/dist/bin/next'), ...args], {
  cwd: backendRoot,
  stdio: 'inherit'
});

child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 0);
});
