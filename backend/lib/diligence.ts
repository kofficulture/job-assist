/**
 * Unified company diligence (Milestone 5)
 *
 * Runs the review aggregator and the layoff engine together, caches the combined
 * payload in Upstash Redis for 14 days, and rate-limits fresh (cache-miss) lookups.
 */

import { fetchCompanyLayoffs, type CompanyLayoffsResponse, type LayoffStatus } from './layoffs';
import { isRedisConfigured, redisCommand, redisPipeline } from './redis';
import { fetchCompanyReviews, type ReviewPlatformResult } from './reviews';

export const CACHE_TTL_SECONDS = 14 * 24 * 60 * 60;
/** Fresh (uncached) lookups allowed per IP per window. Cache hits are free. */
export const DEFAULT_FRESH_LIMIT = 30;
export const DEFAULT_FRESH_WINDOW_SECONDS = 60 * 60;

export class RateLimitError extends Error {
  readonly limit: number;
  readonly retryAfterSeconds: number;

  constructor(limit: number, retryAfterSeconds: number) {
    super(`Rate limit exceeded: ${limit} fresh company lookups per window`);
    this.name = 'RateLimitError';
    this.limit = limit;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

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
}

export function cacheKey(companyName: string): string {
  return `diligence:v1:${companyName.toLowerCase()}`;
}

function freshLimit(): number {
  const n = Number(process.env.DILIGENCE_FRESH_LIMIT);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_FRESH_LIMIT;
}

function freshWindowSeconds(): number {
  const n = Number(process.env.DILIGENCE_FRESH_WINDOW_SECONDS);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_FRESH_WINDOW_SECONDS;
}

function rateLimitKey(ip: string, windowSeconds: number): string {
  const safeIp = ip.replace(/[^a-zA-Z0-9.:]/g, '_').slice(0, 80) || 'unknown';
  const bucket = Math.floor(Date.now() / 1000 / windowSeconds);
  return `rl:diligence:v1:${safeIp}:${bucket}`;
}

async function readCache(key: string): Promise<DiligencePayload | null> {
  if (!isRedisConfigured()) return null;
  try {
    const raw = await redisCommand(['GET', key]);
    if (typeof raw !== 'string' || !raw) return null;
    return JSON.parse(raw) as DiligencePayload;
  } catch (error) {
    console.error('[Diligence] Cache read failed, fetching fresh:', error);
    return null;
  }
}

async function writeCache(key: string, payload: DiligencePayload): Promise<void> {
  if (!isRedisConfigured()) return;
  try {
    await redisCommand(['SET', key, JSON.stringify(payload), 'EX', CACHE_TTL_SECONDS]);
  } catch (error) {
    console.error('[Diligence] Cache write failed:', error);
  }
}

/**
 * Fixed-window counter of fresh lookups for this IP.
 * Fails open: a Redis outage must not take the endpoint down.
 */
async function consumeFreshLookup(ip: string): Promise<void> {
  if (!isRedisConfigured()) return;

  const limit = freshLimit();
  const windowSeconds = freshWindowSeconds();
  const key = rateLimitKey(ip, windowSeconds);

  try {
    const [count] = await redisPipeline([
      ['INCR', key],
      ['EXPIRE', key, windowSeconds]
    ]);
    const used = typeof count === 'number' ? count : Number(count);
    if (!Number.isFinite(used) || used <= limit) return;

    const elapsed = Math.floor(Date.now() / 1000) % windowSeconds;
    throw new RateLimitError(limit, Math.max(1, windowSeconds - elapsed));
  } catch (error) {
    if (error instanceof RateLimitError) throw error;
    console.error('[Diligence] Rate limit check failed, allowing request:', error);
  }
}

export async function fetchCompanyDiligence(companyName: string, ip: string): Promise<DiligenceResponse> {
  const key = cacheKey(companyName);

  // One lookup is two Serper searches plus a Google News fetch, so the result is
  // cached for 14 days under the lower-cased company name ("Nielsen" and "nielsen"
  // share an entry). Only cache misses spend that budget:
  //
  //   Cache hit    returned as-is with cached: true. Does not count toward the limit.
  //   Cache miss   counts as one fresh lookup. Default 30 per IP per hour
  //                (DILIGENCE_FRESH_LIMIT / DILIGENCE_FRESH_WINDOW_SECONDS).
  //                Over the limit -> RateLimitError, before any upstream call.
  //   Redis down   both the cache and the limiter fail open: the request is served
  //                live and just isn't stored.
  //
  // A payload is stored only when both upstreams succeeded. A Google News failure
  // (layoffs.news.error) is returned but not cached, so a blip can't freeze a
  // dataset-only layoff status for 14 days. Serper failures throw and aren't cached.
  const cached = await readCache(key);
  if (cached) {
    return { ...cached, company: companyName, cached: true };
  }

  await consumeFreshLookup(ip);

  const [reviews, layoffs] = await Promise.all([
    fetchCompanyReviews(companyName),
    fetchCompanyLayoffs(companyName)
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

  if (!layoffs.news.error) {
    await writeCache(key, payload);
  }

  return { ...payload, cached: false };
}

export interface CompanyBadge {
  company: string;
  /** True when this batch stopped before fetching it. The client should ask again. */
  pending: boolean;
  limited: boolean;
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
export async function fetchCompanyBadges(names: string[], ip: string): Promise<{ results: CompanyBadge[]; limited: boolean }> {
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

  const fresh = misses.slice(0, FRESH_BADGES_PER_REQUEST);
  const deferred = misses.slice(FRESH_BADGES_PER_REQUEST);
  let limited = false;

  const freshRows = await Promise.all(
    fresh.map(async (name): Promise<CompanyBadge | null> => {
      try {
        const diligence = await fetchCompanyDiligence(name, ip);
        return badgeFromPayload(name, diligence, diligence.cached);
      } catch (error) {
        if (error instanceof RateLimitError) {
          limited = true;
          return {
            company: name,
            pending: false,
            limited: true,
            ambitionBox: null,
            glassdoor: null,
            layoff: null,
            cached: false
          };
        }
        throw error;
      }
    })
  );

  for (const row of freshRows) {
    if (row) results.push(row);
  }
  for (const name of deferred) {
    results.push({
      company: name,
      pending: !limited,
      limited,
      ambitionBox: null,
      glassdoor: null,
      layoff: null,
      cached: false
    });
  }

  return { results, limited };
}
