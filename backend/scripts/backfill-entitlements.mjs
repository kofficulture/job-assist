#!/usr/bin/env node
/**
 * Backfill user_subscriptions from the old Redis entitlement keys.
 *
 * Run once, after the 0001 migration exists and before deploying the build that
 * reads Postgres. Safe to re-run: grant_pro keeps the later period_end.
 *
 *   cd backend
 *   node scripts/backfill-entitlements.mjs --dry-run
 *   node scripts/backfill-entitlements.mjs
 *
 * Requires NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SECRET_KEY, and the Upstash
 * UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN variables.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));

function loadEnv() {
  const candidates = [
    path.resolve(process.cwd(), '.env.local'),
    path.resolve(scriptDir, '..', '.env.local')
  ];
  for (const file of candidates) {
    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const index = trimmed.indexOf('=');
      if (index === -1) continue;
      const key = trimmed.slice(0, index).trim();
      if (!key || process.env[key] !== undefined) continue;
      let value = trimmed.slice(index + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      process.env[key] = value;
    }
    return file;
  }
  return null;
}

const loadedFrom = loadEnv();
const dryRun = process.argv.includes('--dry-run');
const showHelp = process.argv.includes('--help') || process.argv.includes('-h');

if (showHelp) {
  console.log(`Usage: node scripts/backfill-entitlements.mjs [--dry-run]

Copies entitlement:v1:<user> records from Redis into public.user_subscriptions.
The Redis key is deleted after a successful write so the next read is a cache
miss and the new Postgres row is loaded.`);
  process.exit(0);
}

const supabaseUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/$/, '');
const serviceKey = process.env.SUPABASE_SECRET_KEY || '';
const redisUrl = (process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/$/, '');
const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN || '';

if (!supabaseUrl || !serviceKey) {
  console.error('Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SECRET_KEY.');
  process.exit(1);
}
if (!redisUrl || !redisToken) {
  console.error('Missing UPSTASH_REDIS_REST_URL or UPSTASH_REDIS_REST_TOKEN.');
  process.exit(1);
}

if (loadedFrom) console.log(`Environment: ${loadedFrom}`);
if (dryRun) console.log('DRY RUN: no Postgres writes and no Redis deletes.\n');

async function redis(command) {
  const response = await fetch(redisUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${redisToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(command),
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000)
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.error) {
    throw new Error(body.error || `Redis HTTP ${response.status}`);
  }
  return body.result;
}

async function grantPro(userId, entitlement) {
  const response = await fetch(`${supabaseUrl}/rest/v1/rpc/grant_pro`, {
    method: 'POST',
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      p_user: userId,
      p_provider: entitlement.provider,
      p_product: entitlement.product,
      p_period_end: new Date(entitlement.periodEnd).toISOString(),
      p_subscription_id: entitlement.subscriptionId ?? null,
      p_cancel_at_period_end:
        typeof entitlement.cancelAtPeriodEnd === 'boolean'
          ? entitlement.cancelAtPeriodEnd
          : null
    }),
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000)
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`grant_pro HTTP ${response.status}: ${text.slice(0, 300)}`);
  }
}

async function main() {
  let cursor = '0';
  const keys = [];
  do {
    const [next, batch] = await redis(['SCAN', cursor, 'MATCH', 'entitlement:v1:*', 'COUNT', '100']);
    cursor = String(next);
    if (Array.isArray(batch)) keys.push(...batch);
  } while (cursor !== '0');

  console.log(`Found ${keys.length} entitlement key(s) in Redis.\n`);

  let migrated = 0;
  let skipped = 0;
  let failed = 0;

  for (const key of keys) {
    const userId = String(key).replace(/^entitlement:v1:/, '');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) {
      console.warn(`SKIP  ${key}: not a user id`);
      skipped += 1;
      continue;
    }

    let entitlement;
    try {
      const raw = await redis(['GET', key]);
      if (typeof raw !== 'string' || !raw) {
        console.warn(`SKIP  ${key}: missing value`);
        skipped += 1;
        continue;
      }
      entitlement = JSON.parse(raw);
    } catch (error) {
      console.warn(`SKIP  ${key}: ${error.message}`);
      skipped += 1;
      continue;
    }

    if (
      entitlement?.plan !== 'pro' ||
      (entitlement.provider !== 'razorpay' && entitlement.provider !== 'paddle') ||
      (entitlement.product !== 'monthly' && entitlement.product !== 'pass') ||
      !Number.isFinite(entitlement.periodEnd)
    ) {
      console.warn(`SKIP  ${key}: not a Pro record`);
      skipped += 1;
      continue;
    }

    const end = new Date(entitlement.periodEnd).toISOString();
    if (dryRun) {
      console.log(`WOULD ${userId} -> ${entitlement.product} until ${end}`);
      migrated += 1;
      continue;
    }

    try {
      await grantPro(userId, entitlement);
      await redis(['DEL', key]);
      console.log(`OK    ${userId} -> ${entitlement.product} until ${end}`);
      migrated += 1;
    } catch (error) {
      console.error(`FAIL  ${userId}: ${error.message}`);
      failed += 1;
    }
  }

  console.log(`\nMigrated: ${migrated}  Skipped: ${skipped}  Failed: ${failed}`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
