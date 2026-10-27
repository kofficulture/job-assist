/**
 * Company review aggregator (Milestone 3)
 *
 * Queries Serper.dev (Google SERP API) for AmbitionBox + Glassdoor and picks the
 * single best-matching company page per platform, extracting the structured
 * ratingValue / reviewCount that Google surfaces as rich-snippet data.
 */

import { glassdoorDomainFor, type CompanyHints } from './company-hints';
import { findMention } from './company-name';

export interface ReviewPlatformResult {
  rating: number | null;
  reviews: number | null;
  url: string | null;
}

export interface CompanyReviewsResponse {
  company: string;
  ambitionBox: ReviewPlatformResult;
  glassdoor: ReviewPlatformResult;
  timestamp: number;
}

export type Platform = 'ambitionBox' | 'glassdoor';

interface SerperOrganicResult {
  title?: string;
  link?: string;
  snippet?: string;
  rating?: number;
  ratingCount?: number;
  position?: number;
}

interface SerperSearchResponse {
  searchParameters?: { q?: string };
  organic?: SerperOrganicResult[];
}

export class SerperError extends Error {
  status: number;
  details: string;
  constructor(status: number, details: string) {
    super(`Serper API failed with status ${status}`);
    this.name = 'SerperError';
    this.status = status;
    this.details = details;
  }
}

const EMPTY: ReviewPlatformResult = { rating: null, reviews: null, url: null };
const SERPER_ENDPOINT = 'https://google.serper.dev/search';
const SERPER_TIMEOUT_MS = 10_000;

export function buildQueries(companyName: string, hints?: CompanyHints): Record<Platform, string> {
  const quoted = `"${companyName.replace(/"/g, '')}"`;
  return {
    ambitionBox: `site:ambitionbox.com/overview ${quoted} reviews`,
    glassdoor: `site:${glassdoorDomainFor(hints?.countryCode)}/Reviews ${quoted} reviews`
  };
}

// ---------------------------------------------------------------------------
// Snippet fallbacks (only used when Google did not return structured rating data)
// ---------------------------------------------------------------------------

/**
 * Only accept an *overall* rating from prose. AmbitionBox snippets frequently
 * lead with sub-scores ("work-life balance rating of 3.4") which must not be
 * mistaken for the company score.
 */
export function parseRatingFromSnippet(snippet: string): number | null {
  if (!snippet) return null;
  const patterns = [
    /overall rating of\s*([1-5](?:\.\d+)?)\s*(?:out of|\/)\s*5/i,
    /(?:given|rated)\s+[A-Za-z0-9&.' -]{1,60}?\s+(?:a\s+)?rating of\s*([1-5](?:\.\d+)?)\s*(?:out of|\/)\s*5/i,
    /\brated\s*([1-5](?:\.\d+)?)\s*(?:out of|\/)\s*5\b/i
  ];
  for (const re of patterns) {
    const m = snippet.match(re);
    if (m?.[1]) {
      const val = parseFloat(m[1]);
      if (!Number.isNaN(val) && val >= 1 && val <= 5) return val;
    }
  }
  return null;
}

export function parseReviewsFromSnippet(snippet: string): number | null {
  if (!snippet) return null;
  const m = snippet.match(/based on\s*(?:over\s*)?([0-9][0-9,]*)\+?\s*(?:company\s*|employee\s*)?reviews/i);
  if (m?.[1]) {
    const count = parseInt(m[1].replace(/,/g, ''), 10);
    if (!Number.isNaN(count) && count > 0) return count;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Result selection
// ---------------------------------------------------------------------------

function namesForMatch(companyName: string, hints?: CompanyHints): string[] {
  const names = [companyName, ...(hints?.aliases || [])]
    .map((name) => name.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const seen = new Set<string>();
  return names
    .filter((name) => {
      const key = name.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 5);
}

const SECOND_LEVEL_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'com.au', 'net.au', 'co.nz', 'co.in', 'com.br',
  'com.mx', 'co.jp', 'com.sg', 'com.hk', 'co.za', 'com.tr', 'com.cn', 'com.tw'
]);

function domainRoot(domain: string): string {
  const labels = domain.toLowerCase().replace(/^www\./i, '').split('.').filter(Boolean);
  if (labels.length <= 2) return labels[0] || '';
  const lastTwo = labels.slice(-2).join('.');
  return (SECOND_LEVEL_SUFFIXES.has(lastTwo) ? labels[labels.length - 3] : labels[labels.length - 2]) || labels[0] || '';
}

function relevance(names: string[], domain: string | undefined, r: SerperOrganicResult): number {
  let slug = r.link ?? '';
  try {
    slug = decodeURIComponent(slug);
  } catch {
    /* keep raw link */
  }
  const haystack = `${r.title ?? ''} ${r.snippet ?? ''} ${slug.replace(/[-_/.]/g, ' ')}`;
  let score = 0;
  for (const name of names) score = Math.max(score, findMention(name, haystack).score);

  // The official domain is a cheap disambiguator ("flipp.com" vs "flipkart").
  // It only nudges an already-relevant hit, never creates one on its own.
  const root = domainRoot(String(domain || '')).replace(/[^a-z0-9]/gi, '');
  if (score > 0 && root.length >= 4 && haystack.toLowerCase().includes(root)) {
    score = Math.min(1, score + 0.1);
  }
  return score;
}

/** Shape-based preference: canonical company pages beat filtered / single-review pages. */
function urlShapeScore(platform: Platform, link: string): { score: number; canonical: boolean } {
  let path = '';
  try {
    path = new URL(link).pathname;
  } catch {
    return { score: -5, canonical: false };
  }

  if (platform === 'glassdoor') {
    // Main company page: /Reviews/Nielsen-Reviews-E3776.htm
    if (/^\/Reviews\/[^/]+-Reviews-E\d+\.htm$/i.test(path)) return { score: 3, canonical: true };
    // Single employee review
    if (/Employee-Review|RVW\d+/i.test(path)) return { score: -4, canonical: false };
    // Location / keyword filtered views: ...-EI_IE3776.0,7_IL.8,13_IN115.htm
    if (/EI_IE\d+/i.test(path)) return { score: -2, canonical: false };
    if (/^\/Reviews\//i.test(path)) return { score: 0, canonical: false };
    return { score: -3, canonical: false };
  }

  // AmbitionBox main page: /overview/nielsen-overview
  if (/^\/overview\/[^/]+-overview\/?$/i.test(path)) return { score: 3, canonical: true };
  if (/^\/overview\//i.test(path)) return { score: 0, canonical: false };
  return { score: -3, canonical: false };
}

export function selectBestResult(
  platform: Platform,
  companyName: string,
  organic: SerperOrganicResult[] | undefined,
  hints?: CompanyHints
): ReviewPlatformResult {
  if (!organic?.length) return EMPTY;

  let best: { result: SerperOrganicResult; score: number } | null = null;
  const names = namesForMatch(companyName, hints);

  for (const r of organic) {
    if (!r.link) continue;
    const rel = relevance(names, hints?.domain, r);
    if (rel <= 0) continue; // must mention the company at all

    const shape = urlShapeScore(platform, r.link);
    const hasRating = typeof r.rating === 'number';

    // Require at least one strong signal: a canonical company URL or structured rating.
    if (!shape.canonical && !hasRating) continue;

    const score =
      rel * 4 +
      shape.score +
      (hasRating ? 2 : 0) +
      // Mild preference for earlier Google positions.
      Math.max(0, 1 - (r.position ?? organic.indexOf(r) + 1) * 0.1);

    if (!best || score > best.score) best = { result: r, score };
  }

  if (!best) return EMPTY;

  const r = best.result;
  const snippet = r.snippet ?? '';
  const rating = typeof r.rating === 'number' ? r.rating : parseRatingFromSnippet(snippet);
  const reviews = typeof r.ratingCount === 'number' ? r.ratingCount : parseReviewsFromSnippet(snippet);

  return {
    rating: rating !== null ? Number(rating.toFixed(1)) : null,
    reviews: reviews ?? null,
    url: r.link ?? null
  };
}

// ---------------------------------------------------------------------------
// Serper transport
// ---------------------------------------------------------------------------

async function serperBatch(queries: string[], apiKey: string): Promise<SerperSearchResponse[]> {
  const res = await fetch(SERPER_ENDPOINT, {
    method: 'POST',
    headers: { 'X-API-KEY': apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(queries.map((q) => ({ q, num: 10 }))),
    cache: 'no-store',
    signal: AbortSignal.timeout(SERPER_TIMEOUT_MS)
  });

  if (!res.ok) {
    throw new SerperError(res.status, await res.text());
  }

  const data = (await res.json()) as SerperSearchResponse[] | SerperSearchResponse;
  return Array.isArray(data) ? data : [data];
}

export async function fetchCompanyReviews(
  companyName: string,
  hints?: CompanyHints
): Promise<CompanyReviewsResponse> {
  const apiKey = process.env.SERPER_API_KEY;
  if (!apiKey) {
    throw new Error('SERPER_API_KEY is not configured in backend environment');
  }

  const queries = buildQueries(companyName, hints);
  const [ambitionData, glassdoorData] = await serperBatch([queries.ambitionBox, queries.glassdoor], apiKey);

  // Each Serper `organic[]` entry is one Google result (title, snippet, link, and the
  // rich-snippet rating/ratingCount when the page publishes AggregateRating markup).
  // Google ranks by query relevance, not by "is this the company's main page", so
  // selectBestResult re-ranks the hits for that purpose. Key layers:
  //
  //   Relevance (0..1, must be > 0), computed against title + snippet + link slug via
  //   findMention() in lib/company-name.ts:
  //     - remove corporate noise words (inc, ltd, services, ...) from the company
  //       name, then whole-word match the remaining tokens; score = fraction found
  //     - combine the remaining tokens into one string and substring-match it, for
  //       slugs like "ernstyoung-overview"
  //     - take the first letter of each token and whole-word match the acronym
  //       (e.g. "TCS"), scoring 0.9
  //     The three are alternatives, so the max is taken, not the sum.
  //
  //   URL shape: canonical company page (+3) beats filtered views (-2) and single
  //   employee reviews (-4). Structured rating present: +2. Small position tiebreak.
  //   A hit must be canonical or carry a structured rating to be considered.
  //
  //   Final = relevance * 4 + shape + rating bonus + position; highest wins.
  //   Rating/reviews come from the structured fields, falling back to a conservative
  //   snippet parse that only accepts an *overall* rating.
  return {
    company: companyName,
    ambitionBox: selectBestResult('ambitionBox', companyName, ambitionData?.organic, hints),
    glassdoor: selectBestResult('glassdoor', companyName, glassdoorData?.organic, hints),
    timestamp: Date.now()
  };
}
