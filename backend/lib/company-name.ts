/**
 * Company-name normalisation and matching helpers shared by the review
 * aggregator (lib/reviews.ts) and the layoff engine (lib/layoffs.ts).
 */

// Tokens that carry no identity information when matching a company name.
export const CORPORATE_NOISE = new Set([
  'inc', 'ltd', 'limited', 'pvt', 'private', 'llc', 'llp', 'plc', 'co', 'corp',
  'corporation', 'company', 'group', 'holdings', 'the', 'and', 'of', 'india',
  'technologies', 'technology', 'solutions', 'services', 'software', 'systems',
  'global', 'international', 'labs', 'consulting'
]);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[’']/g, '') // "TCS' layoffs" -> "tcs layoffs", "Domino's" -> "dominos"
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter(Boolean);
}

export function significantTokens(companyName: string): string[] {
  const all = tokenize(companyName);
  const sig = all.filter((t) => t.length >= 2 && !CORPORATE_NOISE.has(t));
  // If the name is entirely "noise" words (e.g. "The Company"), fall back to all tokens.
  return sig.length ? sig : all;
}

export function acronym(companyName: string): string | null {
  const words = tokenize(companyName).filter((t) => !CORPORATE_NOISE.has(t) || t === 'india');
  if (words.length < 2) return null;
  return words.map((w) => w[0]).join('');
}

/** Lower-cased, noise-free, whitespace-free key: "Tata Consultancy Services Ltd" -> "tataconsultancy". */
export function compactKey(companyName: string): string {
  return significantTokens(companyName).join('');
}

export interface NameMention {
  /** 0..1 — fraction of significant tokens found (or 1 for compact / 0.9 for acronym match). */
  score: number;
  /** Character offset of the first matched token in `text`, or -1. */
  index: number;
}

/**
 * How strongly does free text mention `companyName`, and where?
 * Used for SERP relevance and headline subject detection.
 */
export function findMention(companyName: string, text: string): NameMention {
  const lower = text.toLowerCase();
  const textTokens = tokenize(text);
  const tokenSet = new Set(textTokens);
  const joined = textTokens.join('');

  const tokens = significantTokens(companyName);
  const hits = tokens.filter((t) => tokenSet.has(t));
  let score = tokens.length ? hits.length / tokens.length : 0;

  const compact = tokens.join('');
  if (compact.length >= 4 && joined.includes(compact)) score = Math.max(score, 1);

  const acr = acronym(companyName);
  if (acr && acr.length >= 3 && tokenSet.has(acr)) {
    score = Math.max(score, 0.9);
    if (!hits.length) hits.push(acr);
  }

  let index = -1;
  for (const h of hits) {
    const i = lower.search(new RegExp(`\\b${h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i'));
    if (i >= 0 && (index === -1 || i < index)) index = i;
  }

  return { score, index };
}

/**
 * Do two company names refer to the same organisation?
 * Conservative on purpose — false positives here would wrongly flag a company.
 */
export function companyNamesMatch(a: string, b: string): boolean {
  const ta = significantTokens(a);
  const tb = significantTokens(b);
  if (!ta.length || !tb.length) return false;

  const ca = ta.join('');
  const cb = tb.join('');
  if (ca === cb) return true;

  // Acronym equivalence: "Tata Consultancy Services" <-> "TCS"
  const aa = acronym(a);
  const ab = acronym(b);
  if (aa && aa.length >= 3 && aa === cb) return true;
  if (ab && ab.length >= 3 && ab === ca) return true;

  // Subset: "Amazon" <-> "Amazon Web Services", "Microsoft India" <-> "Microsoft".
  // The shorter side must be meaningful (no 2–3 letter fragments) to stay conservative.
  const [short, long] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  if (short.length === 1 && short[0].length < 4) return false;
  const longSet = new Set(long);
  return short.every((t) => longSet.has(t));
}
