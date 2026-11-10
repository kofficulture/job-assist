/**
 * Unified company diligence (Milestone 5)
 *
 * Runs the review aggregator and the layoff engine together, caches the combined
 * payload in Upstash Redis for 14 days, and rate-limits fresh (cache-miss) lookups.
 */

import { normalizeCountryCode, type CompanyHints } from './company-hints';
import type { Plan, ServedFrom } from './events';
import { fetchCompanyLayoffs, type CompanyLayoffsResponse, type LayoffStatus } from './layoffs';
import {
  consumeDailyCompany,
  consumeHourlyLookup,
  isPro,
  QuotaError,
  RateLimitError,
  readEntitlement,
  remainingDaily
} from './quota';
import { isRedisConfigured, redisCommand } from './redis';
import { fetchCompanyReviews, type ReviewPlatformResult } from './reviews';
import { readSnapshot, recordSnapshot, type SnapshotRef } from './snapshots';

export const CACHE_TTL_SECONDS = 14 * 24 * 60 * 60;
export { RateLimitError };

export interface DiligencePayload {
  company: string;
  reviews: {
    ambitionBox: ReviewPlatformResult;
    glassdoor: ReviewPlatformResult;
  };
  layoffs: Omit<CompanyLayoffsResponse, 'company' | 'timestamp'>;
  /** When this payload was fetched from upstream, preserved across cache hits. */
  timestamp: number;
}

export interface DiligenceResponse extends DiligencePayload {
  cached: boolean;
  /** Which layer served this result. */
  servedFrom: ServedFrom;
  snapshotId: string | null;
  companyId: string | null;
  plan: Plan;
  /** Distinct companies used today after this lookup. Null for Pro. */
  quotaUsed: number | null;
}

/** Cache envelope. The extra keys are volatile and excluded from the hash. */
interface CachedDiligence extends DiligencePayload {
  snapshotId?: string | null;
  companyId?: string | null;
}

export function cacheKey(companyName: string, hints?: CompanyHints): string {
  const name = companyName.toLowerCase();
  const countryCode = normalizeCountryCode(hints?.countryCode);
  // An empty hint and India share the historical key, so LinkedIn lookups keep
  // their cache. A company known to be elsewhere gets a region-specific key
  // because its Glassdoor site and Google News edition differ.
  return countryCode && countryCode !== 'IN'
    ? `diligence:v3:${name}:${countryCode.toLowerCase()}`
    : `diligence:v2:${name}`;
}

async function readCache(key: string): Promise<CachedDiligence | null> {
  if (!isRedisConfigured()) return null;
  try {
    const raw = await redisCommand(['GET', key]);
    if (typeof raw !== 'string' || !raw) return null;
    return JSON.parse(raw) as CachedDiligence;
  } catch (error) {
    console.error('[Diligence] Cache read failed, fetching fresh:', error);
    return null;
  }
}

async function writeCache(key: string, payload: CachedDiligence): Promise<void> {
  if (!isRedisConfigured()) return;
  try {
    await redisCommand(['SET', key, JSON.stringify(payload), 'EX', CACHE_TTL_SECONDS]);
  } catch (error) {
    console.error('[Diligence] Cache write failed:', error);
  }
}

export async function fetchCompanyDiligence(
  companyName: string,
  ip: string,
  userId: string,
  hints?: CompanyHints
): Promise<DiligenceResponse> {
  const key = cacheKey(companyName, hints);

  // One lookup is two Serper searches plus a Google News fetch, so the result is
  // cached for 14 days under the lower-cased company name ("Nielsen" and "nielsen"
  // share an entry).
  //
  //   Free account  every search spends one of 5 distinct companies for the UTC
  //                 day, including a cache hit. A company already counted today is
  //                 free. Pro skips that counter. The daily counter fails closed
  //                 when Postgres is down.
  //   Cache hit     returned as-is with cached: true. No upstream call and no
  //                 hourly slot.
  //   Cache miss    also counts toward 30 fresh lookups per IP per hour
  //                 (DILIGENCE_FRESH_LIMIT / DILIGENCE_FRESH_WINDOW_SECONDS).
  //                 That hourly brake fails open.
  //
  // A payload is stored only when both upstreams succeeded. A Google News failure
  // (layoffs.news.error) is returned but not cached, so a blip can't freeze a
  // dataset-only layoff status for 14 days. Serper failures throw and aren't cached.
  const entitlement = await readEntitlement(userId);
  const pro = isPro(entitlement);
  const plan: Plan = pro ? 'pro' : 'free';
  // A repeat company on the same UTC day is free, so the returned count is the
  // quota usage after this lookup rather than an increment.
  const quotaUsed = pro ? null : await consumeDailyCompany(userId, companyName);

  const cached = await readCache(key);
  if (cached) {
    return {
      ...cached,
      company: companyName,
      cached: true,
      servedFrom: 'redis',
      snapshotId: cached.snapshotId ?? null,
      companyId: cached.companyId ?? null,
      plan,
      quotaUsed
    };
  }

  // L2: a snapshot verified within the last 14 days answers the miss without
  // touching Serper, then repopulates Redis so the next hit is L1.
  const stored = await readSnapshot(companyName, hints);
  if (stored) {
    const envelope: CachedDiligence = {
      ...stored.payload,
      company: companyName,
      snapshotId: stored.snapshotId,
      companyId: stored.companyId
    };
    await writeCache(key, envelope);
    return {
      ...envelope,
      cached: true,
      servedFrom: 'postgres_snapshot',
      snapshotId: stored.snapshotId,
      companyId: stored.companyId,
      plan,
      quotaUsed
    };
  }

  await consumeHourlyLookup(ip);

  const [reviews, layoffs] = await Promise.all([
    fetchCompanyReviews(companyName, hints),
    fetchCompanyLayoffs(companyName, undefined, hints)
  ]);

  const payload: DiligencePayload = {
    company: companyName,
    reviews: {
      ambitionBox: reviews.ambitionBox,
      glassdoor: reviews.glassdoor
    },
    layoffs: {
      status: layoffs.status,
      lookbackDays: layoffs.lookbackDays,
      summary: layoffs.summary,
      dataset: layoffs.dataset,
      news: layoffs.news
    },
    timestamp: Date.now()
  };

  // A Google News failure is returned but never persisted, so a blip cannot
  // freeze a dataset-only layoff status for 14 days in either cache layer.
  let snapshot: SnapshotRef | null = null;
  if (!layoffs.news.error) {
    snapshot = await recordSnapshot(companyName, payload, hints);
    await writeCache(key, {
      ...payload,
      snapshotId: snapshot?.snapshotId ?? null,
      companyId: snapshot?.companyId ?? null
    });
  }

  return {
    ...payload,
    cached: false,
    servedFrom: 'fresh',
    snapshotId: snapshot?.snapshotId ?? null,
    companyId: snapshot?.companyId ?? null,
    plan,
    quotaUsed
  };
}

export interface CompanyBadge {
  company: string;
  /** True when this batch stopped before fetching it. The client should ask again. */
  pending: boolean;
  limited: boolean;
  /** True when the daily free quota stopped this name. `limited` is the hourly brake. */
  quota: boolean;
  ambitionBox: number | null;
  glassdoor: number | null;
  layoff: LayoffStatus | null;
  cached: boolean;
}

const MAX_BADGE_NAMES = 40;
/** Uncached companies resolved inline. The rest come back `pending` so one feed paint cannot spend the whole hourly budget. */
const FRESH_BADGES_PER_REQUEST = 4;

function badgeFromPayload(company: string, payload: DiligencePayload, cached: boolean): CompanyBadge {
  return {
    company,
    pending: false,
    limited: false,
    quota: false,
    ambitionBox: payload.reviews.ambitionBox.rating,
    glassdoor: payload.reviews.glassdoor.rating,
    layoff: payload.layoffs.status,
    cached
  };
}

async function readMany(names: string[]): Promise<(DiligencePayload | null)[]> {
  if (!names.length) return [];
  if (!isRedisConfigured()) return names.map(() => null);
  try {
    const raw = await redisCommand(['MGET', ...names.map((name) => cacheKey(name))]);
    const list = Array.isArray(raw) ? raw : [];
    return names.map((_, index) => {
      const value = list[index];
      if (typeof value !== 'string' || !value) return null;
      try {
        return JSON.parse(value) as DiligencePayload;
      } catch {
        return null;
      }
    });
  } catch (error) {
    console.error('[Diligence] Batch cache read failed:', error);
    return names.map(() => null);
  }
}

/**
 * Compact ratings + layoff status for a set of companies, backed by the same
 * 14-day diligence cache. Cached names return immediately. At most
 * FRESH_BADGES_PER_REQUEST misses are fetched (and rate-limited) per call.
 */
function blockedBadge(company: string, quota: boolean, limited: boolean): CompanyBadge {
  return {
    company,
    pending: false,
    limited,
    quota,
    ambitionBox: null,
    glassdoor: null,
    layoff: null,
    cached: false
  };
}

export async function fetchCompanyBadges(
  names: string[],
  ip: string,
  userId: string
): Promise<{ results: CompanyBadge[]; limited: boolean; quota: boolean }> {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of names) {
    const name = raw.replace(/\s+/g, ' ').trim();
    const key = name.toLowerCase();
    if (!name || name.length > 120 || seen.has(key)) continue;
    seen.add(key);
    unique.push(name);
    if (unique.length >= MAX_BADGE_NAMES) break;
  }

  const cachedRows = await readMany(unique);
  const results: CompanyBadge[] = [];
  const misses: string[] = [];
  unique.forEach((name, index) => {
    const hit = cachedRows[index];
    if (hit) results.push(badgeFromPayload(name, hit, true));
    else misses.push(name);
  });

  let allowance = Math.min(misses.length, FRESH_BADGES_PER_REQUEST);
  if (misses.length) {
    const entitlement = await readEntitlement(userId);
    if (!isPro(entitlement)) allowance = Math.min(allowance, await remainingDaily(userId));
  }

  const fresh = misses.slice(0, allowance);
  const deferred = misses.slice(allowance);
  let limited = false;
  let quota = allowance < misses.length && fresh.length < FRESH_BADGES_PER_REQUEST;

  const freshRows = await Promise.all(
    fresh.map(async (name): Promise<CompanyBadge | null> => {
      try {
        const diligence = await fetchCompanyDiligence(name, ip, userId);
        return badgeFromPayload(name, diligence, diligence.cached);
      } catch (error) {
        if (error instanceof QuotaError) {
          quota = true;
          return blockedBadge(name, true, false);
        }
        if (error instanceof RateLimitError) {
          limited = true;
          return blockedBadge(name, false, true);
        }
        throw error;
      }
    })
  );

  for (const row of freshRows) {
    if (row) results.push(row);
  }
  for (const name of deferred) {
    const stop = limited || quota;
    results.push({
      company: name,
      pending: !stop,
      limited,
      quota,
      ambitionBox: null,
      glassdoor: null,
      layoff: null,
      cached: false
    });
  }

  return { results, limited, quota };
}
