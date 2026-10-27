/**
 * Layoff intelligence engine (Milestone 4)
 *
 * Combines two signals for a company:
 *   1. Historical record — bundled Layoffs.fyi snapshot (data/layoffs.json).
 *      Data © Layoffs.fyi (https://layoffs.fyi), free to use with attribution.
 *   2. Live news — Google News RSS search for "<company> layoffs".
 *
 * Classification (6-month lookback by default):
 *   CONFIRMED         — a Layoffs.fyi record for this company inside the window
 *   RECENT_HEADLINES  — no confirmed record, but credible news headlines inside the window
 *   NONE_REPORTED     — neither
 */

import dataset from '@/data/layoffs.json';
import { newsLocaleFor, type CompanyHints } from './company-hints';
import { companyNamesMatch, findMention } from './company-name';

export type LayoffStatus = 'NONE_REPORTED' | 'RECENT_HEADLINES' | 'CONFIRMED';

export interface LayoffRecord {
  company: string;
  date: string; // YYYY-MM-DD
  laidOff: number | null;
  percentage: number | null; // 0..100
  industry: string | null;
  location: string | null;
  country: string | null;
  stage: string | null;
  source: string | null;
}

export interface NewsHeadline {
  title: string;
  publisher: string | null;
  publishedAt: string; // ISO
  url: string;
  /** true when the company is the subject of the headline, not a passing mention */
  strong: boolean;
}

export interface CompanyLayoffsResponse {
  company: string;
  status: LayoffStatus;
  lookbackDays: number;
  summary: string;
  dataset: {
    attribution: string;
    snapshotDate: string | null;
    /** Records inside the lookback window (drive CONFIRMED). */
    matches: LayoffRecord[];
    /** Older records for context; do not affect status. */
    olderMatches: LayoffRecord[];
    totalLaidOff: number | null;
    latestDate: string | null;
  };
  news: {
    headlines: NewsHeadline[];
    fetchedAt: string;
    error: string | null;
  };
  timestamp: number;
}

export const DEFAULT_LOOKBACK_DAYS = 183; // ~6 months
const NEWS_TIMEOUT_MS = 8_000;
const MAX_HEADLINES = 8;
const DAY_MS = 86_400_000;

// ---------------------------------------------------------------------------
// Dataset matching
// ---------------------------------------------------------------------------

interface LayoffDataset {
  attribution: string;
  source: string;
  generatedAt: string;
  dateRange: { start: string | null; end: string | null };
  count: number;
  records: LayoffRecord[];
}

const DATASET = dataset as LayoffDataset;

export function matchDatasetRecords(companyName: string, aliases: string[] = []): LayoffRecord[] {
  const names = [companyName, ...aliases];
  return DATASET.records.filter((record) => names.some((name) => companyNamesMatch(name, record.company)));
}

// ---------------------------------------------------------------------------
// Google News RSS
// ---------------------------------------------------------------------------

const LAYOFF_KEYWORDS =
  /\b(lay[- ]?offs?|lays? off|laid off|laying off|job cuts?|cuts? jobs|cutting jobs|cut(?:s|ting)? \d[\d,]* (?:jobs|roles|positions|staff|employees|workers)|slash(?:es|ing)? (?:jobs|workforce|headcount)|workforce reduction|reduc(?:e|es|ing) (?:its )?(?:workforce|headcount)|redundanc(?:y|ies)|retrench(?:es|ment|ing)?|downsiz(?:es|ing)|pink slips?|fires? \d[\d,]*|firing \d[\d,]*|let go \d[\d,]*|let(?:s|ting)? go of|trims? (?:its )?(?:workforce|headcount|staff)|shuts? down|shutting down|winds? down)\b/i;

/**
 * Headlines that *deny* or *contrast with* layoffs. These are excluded outright:
 * "Infosys focusses on upskilling, not job cuts", "will not do layoffs: Infosys CEO",
 * "TCS, Infosys plan 80,000 hires amid global layoffs".
 */
const NEGATION_PATTERNS = [
  /\b(?:no|not|without|never|zero)\b[^,.:]{0,25}?\b(?:lay[- ]?offs?|job cuts?|laying off|lay off|cut jobs|retrench\w*)\b/i,
  /\b(?:den(?:y|ies|ied)|rules? out|ruled out|dismiss(?:es|ed)?|refutes?|won'?t|will not|isn'?t|aren'?t|not planning|no plans?|unlikely to|avoid(?:s|ed|ing)?|avert(?:s|ed|ing)?|instead of|rather than)\b[^,.:]{0,40}?\b(?:lay[- ]?offs?|job cuts?|laying off|lay off|cut jobs|retrench\w*)\b/i,
  /\b(?:lay[- ]?offs?|job cuts?)\b[^,.:]{0,30}?\b(?:not|no|denied|ruled out|unlikely|off the table|unfounded|rumou?rs?)\b/i,
  /\b(?:despite|amid|amidst|even as|while|in spite of)\b[^,.:]{0,40}?\b(?:lay[- ]?offs?|job cuts?)\b/i,
  /\b(?:hir(?:e|es|ing)|to add|adds?|creat(?:e|es|ing))\b[^,.:]{0,20}?\b\d[\d,.]*\s*(?:k|lakh|crore)?\s*(?:jobs|roles|hires|employees|people)\b/i,
  /\b\d[\d,.]*\s*(?:k|lakh|crore)?\s*(?:new\s+)?(?:hires|hirings|jobs?\s+(?:added|created))\b/i,
  /\bplans?\s+(?:to\s+)?hire\b/i,
  /\b(?:lay[- ]?offs?|job cuts?)\b[^.]{0,40}?\b(?:yet|but|however|while)\b/i,
  /\b(?:upskill\w*|reskill\w*|no job losses?)\b/i
];

/**
 * Headlines that are commentary, opinion or legal news *about* layoffs rather than
 * a report of layoffs happening. Kept, but downgraded to weak evidence.
 */
const COMMENTARY_PATTERN =
  /\b(?:says|said|warns?|warned|explains?|opinion|reacts?|responds?|slams?|defends?|predicts?|expects?|inevitable|sues?|lawsuit|court|tribunal|petition|protest\w*|union)\b/i;

/** Social / UGC sources that Google News sometimes surfaces as "publishers". */
const UGC_PUBLISHERS = /^(?:instagram|facebook|reddit|youtube|x|twitter|linkedin|threads|quora|medium)$/i;
const MAX_TITLE_LENGTH = 180;

export function buildNewsUrl(companyName: string, lookbackDays: number, hints?: CompanyHints): string {
  const q = `${companyName} layoffs when:${lookbackDays}d`;
  const locale = newsLocaleFor(hints?.countryCode);
  const params = new URLSearchParams({ q, ...locale });
  return `https://news.google.com/rss/search?${params.toString()}`;
}

function decodeEntities(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .trim();
}

function tag(xml: string, name: string): string | null {
  const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? decodeEntities(m[1]) : null;
}

interface RawItem {
  title: string;
  publisher: string | null;
  publishedAt: Date;
  url: string;
}

export function parseRssItems(xml: string): RawItem[] {
  const items: RawItem[] = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    const chunk = m[1];
    const rawTitle = tag(chunk, 'title');
    const link = tag(chunk, 'link');
    const pub = tag(chunk, 'pubDate');
    const publisher = tag(chunk, 'source');
    if (!rawTitle || !link || !pub) continue;

    const publishedAt = new Date(pub);
    if (Number.isNaN(publishedAt.getTime())) continue;

    // Google appends " - Publisher" to every title; strip it so the publisher
    // name can't be mistaken for a mention of the company.
    let title = rawTitle;
    if (publisher && title.endsWith(` - ${publisher}`)) {
      title = title.slice(0, -(publisher.length + 3)).trim();
    } else {
      const idx = title.lastIndexOf(' - ');
      if (idx > 20) title = title.slice(0, idx).trim();
    }

    items.push({ title, publisher, publishedAt, url: link });
  }
  return items;
}

/**
 * 0-based word position of `charIndex` within its clause. Clauses are split on
 * ":", "|", "—", "–" and " - " so that "IT Jobs: Infosys cuts 500 roles" treats
 * "Infosys" as word 0.
 */
export function wordPositionInClause(title: string, charIndex: number): number {
  let clauseStart = 0;
  for (const m of title.matchAll(/[:|—–]|\s-\s/g)) {
    const end = (m.index ?? 0) + m[0].length;
    if (end <= charIndex) clauseStart = end;
    else break;
  }
  const before = title.slice(clauseStart, charIndex).trim();
  return before ? before.split(/\s+/).length : 0;
}

/**
 * Decide whether a headline is credible evidence of layoffs *at this company*.
 * Google News matching is loose — a search for "Swiggy layoffs" returns Netflix
 * layoff stories and Swiggy stories about anything — so we require both signals
 * in the title itself, then judge whether the company is the subject.
 */
export function classifyHeadline(
  companyName: string,
  item: RawItem,
  since: Date,
  aliases: string[] = []
): NewsHeadline | null {
  if (item.publishedAt < since) return null;
  if (item.title.length > MAX_TITLE_LENGTH) return null; // social captions, not headlines
  if (item.publisher && UGC_PUBLISHERS.test(item.publisher.trim())) return null;

  let mention = findMention(companyName, item.title);
  for (const alias of aliases) {
    const candidate = findMention(alias, item.title);
    if (
      candidate.score > mention.score ||
      (candidate.score === mention.score && candidate.index >= 0 && (mention.index < 0 || candidate.index < mention.index))
    ) {
      mention = candidate;
    }
  }
  if (mention.score < 1) return null; // every significant token (or acronym/compact) must appear

  const kw = item.title.match(LAYOFF_KEYWORDS);
  if (!kw || kw.index === undefined) return null;

  // Denials and contrasts ("not job cuts", "plan 80,000 hires amid layoffs") are not evidence.
  if (NEGATION_PATTERNS.some((re) => re.test(item.title))) return null;

  // Subject heuristic: the company should be one of the first few words of the
  // headline (or of the clause after a "Label:" / "|" prefix). Listicles
  // ("Oracle Layoffs: ... Amazon, TCS, Intel In List") and third-party stories
  // ("Oracle Investors Weigh Fresh Wipro Deal Against Layoffs") name the company
  // late — those count only as weak evidence.
  const early = mention.index >= 0 && wordPositionInClause(item.title, mention.index) < 4;
  // Commentary / legal news about layoffs is weaker than a report of layoffs.
  const commentary = COMMENTARY_PATTERN.test(item.title);
  const strong = early && !commentary;

  return {
    title: item.title,
    publisher: item.publisher,
    publishedAt: item.publishedAt.toISOString(),
    url: item.url,
    strong
  };
}

async function fetchNewsHeadlines(
  companyName: string,
  since: Date,
  lookbackDays: number,
  hints?: CompanyHints
): Promise<{ headlines: NewsHeadline[]; error: string | null }> {
  try {
    const res = await fetch(buildNewsUrl(companyName, lookbackDays, hints), {
      headers: { 'User-Agent': 'Mozilla/5.0 (JobDiligenceCopilot/1.0)' },
      cache: 'no-store',
      signal: AbortSignal.timeout(NEWS_TIMEOUT_MS)
    });
    if (!res.ok) return { headlines: [], error: `Google News RSS returned HTTP ${res.status}` };

    const xml = await res.text();
    const seen = new Set<string>();
    const headlines: NewsHeadline[] = [];

    for (const item of parseRssItems(xml)) {
      const h = classifyHeadline(companyName, item, since, hints?.aliases);
      if (!h) continue;
      const key = h.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      if (seen.has(key)) continue;
      seen.add(key);
      headlines.push(h);
    }

    // Strong first, then newest.
    headlines.sort((a, b) => Number(b.strong) - Number(a.strong) || b.publishedAt.localeCompare(a.publishedAt));
    return { headlines: headlines.slice(0, MAX_HEADLINES), error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    return { headlines: [], error: `Google News RSS fetch failed: ${message}` };
  }
}

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

export function classify(matches: LayoffRecord[], headlines: NewsHeadline[]): LayoffStatus {
  if (matches.length > 0) return 'CONFIRMED';
  const strong = headlines.filter((h) => h.strong).length;
  // One headline where the company is clearly the subject, or several corroborating weak mentions.
  if (strong >= 1 || headlines.length >= 3) return 'RECENT_HEADLINES';
  return 'NONE_REPORTED';
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function buildSummary(
  companyName: string,
  status: LayoffStatus,
  matches: LayoffRecord[],
  olderMatches: LayoffRecord[],
  headlines: NewsHeadline[],
  lookbackDays: number
): string {
  const months = Math.round(lookbackDays / 30.4);
  if (status === 'CONFIRMED') {
    const latest = matches[0];
    const total = matches.reduce((sum, m) => sum + (m.laidOff ?? 0), 0);
    const partial = matches.some((m) => m.laidOff === null);
    const size =
      total > 0
        ? `${partial ? 'at least ' : ''}${total.toLocaleString()} employees`
        : latest.percentage
          ? `${latest.percentage}% of staff`
          : 'an undisclosed number of employees';
    const rounds = matches.length > 1 ? ` across ${matches.length} rounds` : '';
    return `${companyName} laid off ${size}${rounds} in the last ${months} months (latest: ${formatDate(latest.date)}), per Layoffs.fyi.`;
  }
  if (status === 'RECENT_HEADLINES') {
    const news = `${headlines.length} recent news headline${headlines.length === 1 ? '' : 's'} mention layoffs at ${companyName} (latest: ${formatDate(headlines[0].publishedAt)}). No Layoffs.fyi record in the last ${months} months.`;
    if (!olderMatches.length) return news;
    const prior = olderMatches[0];
    const count = prior.laidOff ? `${prior.laidOff.toLocaleString('en-GB')} employees` : prior.percentage ? `${prior.percentage}% of staff` : 'an undisclosed number';
    return `${news} Last Layoffs.fyi record: ${count} on ${formatDate(prior.date)}.`;
  }
  if (olderMatches.length) {
    return `No layoffs reported at ${companyName} in the last ${months} months. Last Layoffs.fyi record: ${formatDate(olderMatches[0].date)}.`;
  }
  return `No layoffs reported at ${companyName} in the last ${months} months.`;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export async function fetchCompanyLayoffs(
  companyName: string,
  lookbackDays: number = DEFAULT_LOOKBACK_DAYS,
  hints?: CompanyHints
): Promise<CompanyLayoffsResponse> {
  const now = new Date();
  const since = new Date(now.getTime() - lookbackDays * DAY_MS);
  const sinceIso = since.toISOString().slice(0, 10);

  const all = matchDatasetRecords(companyName, hints?.aliases);
  const byDateDesc = (a: LayoffRecord, b: LayoffRecord) => b.date.localeCompare(a.date);
  const matches = all.filter((r) => r.date >= sinceIso).sort(byDateDesc);
  const olderMatches = all.filter((r) => r.date < sinceIso).sort(byDateDesc);

  const news = await fetchNewsHeadlines(companyName, since, lookbackDays, hints);

  // Two sources with opposite strengths, combined so that the costly mistake —
  // a red badge on a job listing that isn't warranted — is the hard one to make:
  //
  //   Layoffs.fyi (bundled snapshot): one row per sourced layoff event. High
  //   precision, tech-skewed. Matched by normalised company name (noise words
  //   stripped; exact, acronym "TCS", or conservative subset "Microsoft India").
  //   Any record inside the lookback window => CONFIRMED. Older records are
  //   returned for context only.
  //
  //   Google News RSS (`<company> layoffs when:Nd`): fresh but loosely matched,
  //   so each headline must earn its place. In order: inside the window, not a
  //   social caption; publisher suffix stripped; title names the company AND
  //   contains a layoff term; not a denial/contrast ("not job cuts", "plan 80k
  //   hires amid layoffs"). Survivors are *strong* if the company is one of the
  //   first four words of its clause and the headline isn't commentary/legal
  //   news (says, warns, sues), otherwise *weak*.
  //
  //   CONFIRMED         dataset record in window
  //   RECENT_HEADLINES  no record, but >=1 strong or >=3 weak headlines
  //   NONE_REPORTED     neither; RSS failure falls back to the dataset alone
  const status = classify(matches, news.headlines);

  const totalLaidOff = matches.reduce<number | null>((sum, m) => {
    if (m.laidOff === null) return sum;
    return (sum ?? 0) + m.laidOff;
  }, null);

  return {
    company: companyName,
    status,
    lookbackDays,
    summary: buildSummary(companyName, status, matches, olderMatches, news.headlines, lookbackDays),
    dataset: {
      attribution: DATASET.attribution,
      snapshotDate: DATASET.dateRange.end,
      matches,
      olderMatches,
      totalLaidOff,
      latestDate: matches[0]?.date ?? null
    },
    news: {
      headlines: news.headlines,
      fetchedAt: now.toISOString(),
      error: news.error
    },
    timestamp: now.getTime()
  };
}
