/**
 * Unified company diligence — reviews + layoffs, SQLite cache (local mode).
 */

import { normalizeCountryCode, type CompanyHints } from './company-hints';
import { fetchCompanyLayoffs, type CompanyLayoffsResponse, type LayoffStatus } from './layoffs';
import { fetchCompanyReviews, type ReviewPlatformResult } from './reviews';
import {
  getDiligenceCache,
  getDiligenceCacheMany,
  pruneDiligenceCache,
  setDiligenceCache,
  type CachedDiligenceEnvelope
} from './sqlite';

export const CACHE_TTL_SECONDS = 14 * 24 * 60 * 60;

export interface DiligencePayload {
  company: string;
  reviews: {
    ambitionBox: ReviewPlatformResult;
    glassdoor: ReviewPlatformResult;
  };
  layoffs: Omit<CompanyLayoffsResponse, 'company' | 'timestamp'>;
  timestamp: number;
}

export type ServedFrom = 'cache' | 'fresh';

export interface DiligenceResponse extends DiligencePayload {
  cached: boolean;
  servedFrom: ServedFrom;
}

export function cacheKey(companyName: string, hints?: CompanyHints): string {
  const name = companyName.toLowerCase();
  const countryCode = normalizeCountryCode(hints?.countryCode);
  return countryCode && countryCode !== 'IN'
    ? `diligence:v3:${name}:${countryCode.toLowerCase()}`
    : `diligence:v2:${name}`;
}

export async function fetchCompanyDiligence(
  companyName: string,
  hints?: CompanyHints
): Promise<DiligenceResponse> {
  pruneDiligenceCache();
  const key = cacheKey(companyName, hints);

  const cached = getDiligenceCache(key);
  if (cached) {
    return {
      ...cached,
      company: companyName,
      cached: true,
      servedFrom: 'cache'
    };
  }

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

  if (!layoffs.news.error) {
    const envelope: CachedDiligenceEnvelope = { ...payload, company: companyName };
    setDiligenceCache(key, envelope, CACHE_TTL_SECONDS);
  }

  return {
    ...payload,
    cached: false,
    servedFrom: 'fresh'
  };
}

export interface CompanyBadge {
  company: string;
  pending: boolean;
  ambitionBox: number | null;
  glassdoor: number | null;
  layoff: LayoffStatus | null;
  cached: boolean;
}

const MAX_BADGE_NAMES = 40;
const FRESH_BADGES_PER_REQUEST = 4;

function badgeFromPayload(company: string, payload: DiligencePayload, cached: boolean): CompanyBadge {
  return {
    company,
    pending: false,
    ambitionBox: payload.reviews.ambitionBox.rating,
    glassdoor: payload.reviews.glassdoor.rating,
    layoff: payload.layoffs.status,
    cached
  };
}

/**
 * Feed badges — shared SQLite cache; up to 4 uncached names resolved per call.
 */
export async function fetchCompanyBadges(names: string[]): Promise<{ results: CompanyBadge[] }> {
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

  const keys = unique.map((name) => cacheKey(name));
  const cachedRows = getDiligenceCacheMany(keys);
  const results: CompanyBadge[] = [];
  const misses: string[] = [];

  unique.forEach((name, index) => {
    const hit = cachedRows[index];
    if (hit) results.push(badgeFromPayload(name, hit, true));
    else misses.push(name);
  });

  const fresh = misses.slice(0, FRESH_BADGES_PER_REQUEST);
  const deferred = misses.slice(FRESH_BADGES_PER_REQUEST);

  for (const name of fresh) {
    const diligence = await fetchCompanyDiligence(name);
    results.push(badgeFromPayload(name, diligence, diligence.cached));
  }

  for (const name of deferred) {
    results.push({
      company: name,
      pending: true,
      ambitionBox: null,
      glassdoor: null,
      layoff: null,
      cached: false
    });
  }

  return { results };
}