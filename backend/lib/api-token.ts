/**
 * Per-machine API token. Created once on disk and never sent except by the
 * local extension. The file is gitignored.
 */

import { randomBytes, timingSafeEqual } from 'crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname, resolve } from 'path';

const TOKEN_FILE = resolve(process.cwd(), 'data', 'api-token');

let cached: string | null = null;

function readExisting(): string {
  return readFileSync(TOKEN_FILE, 'utf8').trim();
}

export function ensureApiToken(): string {
  if (cached) return cached;

  try {
    const existing = readExisting();
    if (existing) {
      cached = existing;
      return cached;
    }
  } catch {
    /* file is missing; create it below */
  }

  const token = randomBytes(32).toString('hex');
  mkdirSync(dirname(TOKEN_FILE), { recursive: true });
  try {
    writeFileSync(TOKEN_FILE, `${token}\n`, { flag: 'wx', mode: 0o600 });
    cached = token;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'EEXIST') throw error;
    cached = readExisting();
  }
  return cached;
}

export function tokensEqual(presented: string, expected: string): boolean {
  const left = Buffer.from(presented);
  const right = Buffer.from(expected);
  if (left.length !== right.length) {
    timingSafeEqual(right, right);
    return false;
  }
  return timingSafeEqual(left, right);
}
