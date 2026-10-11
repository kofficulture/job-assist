/**
 * Company review aggregator (Milestone 3)
 *
 * Queries Serper.dev (Google SERP API) for AmbitionBox + Glassdoor and picks the
 * single best-matching company page per platform, extracting the structured
 * ratingValue / reviewCount that Google surfaces as rich-snippet data.
 */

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

// Tokens that carry no identity information when matching a company name.
const CORPORATE_NOISE = new Set([
  'inc', 'ltd', 'limited', 'pvt', 'private', 'llc', 'llp', 'plc', 'co', 'corp',
  'corporation', 'company', 'group', 'holdings', 'the', 'and', 'of', 'india',
  'technologies', 'technology', 'solutions', 'services', 'software', 'systems',
  'global', 'international', 'labs', 'consulting'
]);

export function buildQueries(companyName: string): Record<Platform, string> {
  const quoted = `"${companyName.replace(/"/g, '')}"`;
  return {
    ambitionBox: `site:ambitionbox.com/overview ${quoted} reviews`,
    glassdoor: `site:glassdoor.co.in/Reviews ${quoted} reviews`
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

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter(Boolean);
}

function significantTokens(companyName: string): string[] {
  const all = tokenize(companyName);
  const sig = all.filter((t) => t.length >= 2 && !CORPORATE_NOISE.has(t));
  // If the name is entirely "noise" words (e.g. "The Company"), fall back to all tokens.
  return sig.length ? sig : all;
}

function acronym(companyName: string): string | null {
  const words = tokenize(companyName).filter((t) => !CORPORATE_NOISE.has(t) || t === 'india');
  if (words.length < 2) return null;
  return words.map((w) => w[0]).join('');
}

/**
 * 0..1 score for how plausibly this SERP result refers to `companyName`.
 */
function relevance(companyName: string, r: SerperOrganicResult): number {
  const haystackText = `${r.title ?? ''} ${r.snippet ?? ''} ${decodeURIComponent(r.link ?? '').replace(/[-_/.]/g, ' ')}`;
  const hayTokens = new Set(tokenize(haystackText));
  const hayJoined = tokenize(haystackText).join('');

  const tokens = significantTokens(companyName);
  const hits = tokens.filter((t) => hayTokens.has(t)).length;
  let score = tokens.length ? hits / tokens.length : 0;

  // Compact match ("tataconsultancyservices" inside slug) or acronym ("tcs").
  const compact = tokens.join('');
  if (compact.length >= 4 && hayJoined.includes(compact)) score = Math.max(score, 1);
  const acr = acronym(companyName);
  if (acr && acr.length >= 3 && hayTokens.has(acr)) score = Math.max(score, 0.9);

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
  organic: SerperOrganicResult[] | undefined
): ReviewPlatformResult {
  if (!organic?.length) return EMPTY;

  let best: { result: SerperOrganicResult; score: number } | null = null;

  for (const r of organic) {
    if (!r.link) continue;
    const rel = relevance(companyName, r);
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

export async function fetchCompanyReviews(companyName: string): Promise<CompanyReviewsResponse> {
  const apiKey = process.env.SERPER_API_KEY;
  if (!apiKey) {
    throw new Error('SERPER_API_KEY is not configured in backend environment');
  }

  const queries = buildQueries(companyName);
  const [ambitionData, glassdoorData] = await serperBatch([queries.ambitionBox, queries.glassdoor], apiKey);

  return {
    company: companyName,
    ambitionBox: selectBestResult('ambitionBox', companyName, ambitionData?.organic),
    glassdoor: selectBestResult('glassdoor', companyName, glassdoorData?.organic),
    timestamp: Date.now()
  };
}
