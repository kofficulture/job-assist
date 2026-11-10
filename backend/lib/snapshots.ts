/**
 * Company result snapshots in Postgres.
 *
 * A snapshot is immutable: a fresh fetch either reuses the row with the same
 * `payload_hash` (and only moves `last_verified_at`) or inserts a new row.
 * That answers "what did the user see on this date?" without re-running Serper.
 *
 * Postgres snapshots also act as an L2 cache: on a Redis miss, a snapshot
 * verified within the last 14 days is served and written back to Redis.
 */

import { createHash } from 'node:crypto';
import { dbInsert, dbSelect, dbUpdate, isDbConfigured } from './db';
import { companyKey, snapshotCountry } from './company-key';
import type { CompanyHints } from './company-hints';
import type { DiligencePayload } from './diligence';

/** Must match the Redis diligence TTL. */
const SNAPSHOT_FRESH_MS = 14 * 24 * 60 * 60 * 1000;

export interface SnapshotRef {
  snapshotId: string;
  companyId: string | null;
}

interface SnapshotRow {
  snapshotId: string;
  companyId: string | null;
  payload: DiligencePayload;
}

/** Volatile keys are excluded so a refetch with unchanged content reuses the row. */
const VOLATILE_KEYS = new Set(['timestamp', 'fetchedAt', 'snapshotId', 'companyId']);

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => !VOLATILE_KEYS.has(key))
      .sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function payloadHash(payload: DiligencePayload): string {
  return createHash('sha256').update(stableStringify(payload)).digest('hex');
}

async function ensureCompany(companyName: string, hints?: CompanyHints): Promise<string | null> {
  if (!isDbConfigured()) return null;

  const row: Record<string, unknown> = {
    company_key: companyKey(companyName),
    canonical_name: companyName.replace(/\s+/g, ' ').trim()
  };
  const country = snapshotCountry(hints?.countryCode);
  if (country) row.country_code = country;
  if (hints?.domain) row.domain = hints.domain;

  try {
    const rows = await dbInsert<{ id: string }>('companies', row, { onConflict: 'company_key' });
    return rows[0]?.id ?? null;
  } catch (error) {
    console.error('[Snapshots] Company upsert failed:', error);
    return null;
  }
}

async function insertRatings(snapshotId: string, payload: DiligencePayload): Promise<void> {
  const entries: { source: string; value: DiligencePayload['reviews']['ambitionBox'] }[] = [
    { source: 'ambitionbox', value: payload.reviews?.ambitionBox },
    { source: 'glassdoor', value: payload.reviews?.glassdoor }
  ];

  const rows = entries.map(({ source, value }) => ({
    snapshot_id: snapshotId,
    source,
    rating: value?.rating ?? null,
    review_count: value?.reviews ?? null,
    source_url: value?.url ?? null
  }));

  try {
    await dbInsert('company_rating_snapshots', rows, {
      onConflict: 'snapshot_id,source',
      ignoreDuplicates: true,
      returnRows: false
    });
  } catch (error) {
    // The snapshot itself is valid; a missing rating row is recoverable.
    console.error('[Snapshots] Rating insert failed:', error);
  }
}

/**
 * Persist the result the user is about to see. Returns null on any failure so a
 * logging problem never blocks the lookup.
 */
export async function recordSnapshot(
  companyName: string,
  payload: DiligencePayload,
  hints?: CompanyHints
): Promise<SnapshotRef | null> {
  if (!isDbConfigured()) return null;

  const name = companyName.replace(/\s+/g, ' ').trim();
  const key = companyKey(name);
  const country = snapshotCountry(hints?.countryCode);
  const hash = payloadHash(payload);
  const now = new Date().toISOString();
  const capturedAt = Number.isFinite(payload.timestamp)
    ? new Date(payload.timestamp).toISOString()
    : now;

  const companyId = await ensureCompany(name, hints);

  let snapshotId: string | null = null;
  try {
    const inserted = await dbInsert<{ id: string }>(
      'company_snapshots',
      {
        company_id: companyId,
        company_key: key,
        company_name: name,
        country_code: country,
        layoff_status: payload.layoffs?.status ?? null,
        layoff_summary: payload.layoffs?.summary ?? null,
        payload,
        payload_hash: hash,
        captured_at: capturedAt,
        last_verified_at: now
      },
      {
        onConflict: 'company_key,country_code,payload_hash',
        ignoreDuplicates: true
      }
    );
    snapshotId = inserted[0]?.id ?? null;
  } catch (error) {
    console.error('[Snapshots] Snapshot insert failed:', error);
    return null;
  }

  if (!snapshotId) {
    // Identical content already exists. Reuse it and record the re-verification.
    try {
      const rows = await dbSelect<{ id: string }>(
        'company_snapshots',
        `select=id&company_key=eq.${encodeURIComponent(key)}&country_code=eq.${encodeURIComponent(
          country
        )}&payload_hash=eq.${hash}&limit=1`
      );
      snapshotId = rows[0]?.id ?? null;
      if (snapshotId) {
        await dbUpdate('company_snapshots', `id=eq.${snapshotId}`, { last_verified_at: now });
      }
    } catch (error) {
      console.error('[Snapshots] Snapshot lookup failed:', error);
      return null;
    }
  }

  if (!snapshotId) return null;

  await insertRatings(snapshotId, payload);
  return { snapshotId, companyId };
}

/** Serve a snapshot verified within the last 14 days, if one exists. */
export async function readSnapshot(
  companyName: string,
  hints?: CompanyHints
): Promise<SnapshotRow | null> {
  if (!isDbConfigured()) return null;

  const key = companyKey(companyName);
  const country = snapshotCountry(hints?.countryCode);
  const since = new Date(Date.now() - SNAPSHOT_FRESH_MS).toISOString();

  try {
    const rows = await dbSelect<{
      id: string;
      company_id: string | null;
      payload: DiligencePayload;
    }>(
      'company_snapshots',
      `select=id,company_id,payload&company_key=eq.${encodeURIComponent(
        key
      )}&country_code=eq.${encodeURIComponent(
        country
      )}&last_verified_at=gte.${encodeURIComponent(since)}&order=last_verified_at.desc&limit=1`
    );

    const row = rows[0];
    if (!row?.payload) return null;
    return {
      snapshotId: row.id,
      companyId: row.company_id ?? null,
      payload: row.payload
    };
  } catch (error) {
    console.error('[Snapshots] Snapshot read failed:', error);
    return null;
  }
}
