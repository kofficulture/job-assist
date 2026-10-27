/**
 * Locale and identity hints for a company lookup.
 *
 * The side panel can pass what Wikidata knows about a company — aliases, its
 * country, and its official domain — so review and news searches resolve the
 * right organisation. Every hint is optional: a lookup from a LinkedIn job has
 * none, and keeps the historical India-first behaviour.
 */

export interface CompanyHints {
  aliases: string[];
  /** Display label from Wikidata, e.g. "India". */
  country: string;
  /** ISO 3166-1 alpha-2, e.g. "IN". Empty for the default (India) lookup. */
  countryCode: string;
  /** Official website host, e.g. "flipkart.com". */
  domain: string;
}

const MAX_ALIASES = 6;
const MAX_ALIAS_LENGTH = 80;
const MAX_COUNTRY_LENGTH = 60;
const MAX_DOMAIN_LENGTH = 120;

const COUNTRY_CODE_BY_LABEL: Record<string, string> = {
  india: 'IN',
  'united states': 'US',
  'united states of america': 'US',
  usa: 'US',
  'united kingdom': 'GB',
  uk: 'GB',
  'great britain': 'GB',
  canada: 'CA',
  australia: 'AU',
  'new zealand': 'NZ',
  singapore: 'SG',
  ireland: 'IE',
  germany: 'DE',
  france: 'FR',
  netherlands: 'NL',
  'the netherlands': 'NL',
  belgium: 'BE',
  switzerland: 'CH',
  austria: 'AT',
  spain: 'ES',
  italy: 'IT',
  portugal: 'PT',
  sweden: 'SE',
  denmark: 'DK',
  norway: 'NO',
  finland: 'FI',
  poland: 'PL',
  'czech republic': 'CZ',
  czechia: 'CZ',
  hungary: 'HU',
  romania: 'RO',
  greece: 'GR',
  turkey: 'TR',
  russia: 'RU',
  ukraine: 'UA',
  israel: 'IL',
  'united arab emirates': 'AE',
  'saudi arabia': 'SA',
  'south africa': 'ZA',
  nigeria: 'NG',
  kenya: 'KE',
  egypt: 'EG',
  japan: 'JP',
  'south korea': 'KR',
  china: 'CN',
  'hong kong': 'HK',
  taiwan: 'TW',
  indonesia: 'ID',
  malaysia: 'MY',
  philippines: 'PH',
  thailand: 'TH',
  vietnam: 'VN',
  pakistan: 'PK',
  bangladesh: 'BD',
  'sri lanka': 'LK',
  brazil: 'BR',
  mexico: 'MX',
  argentina: 'AR',
  chile: 'CL',
  colombia: 'CO'
};

/**
 * Glassdoor's country sites. Unknown countries use the global .com site; an
 * empty country keeps the India site so existing LinkedIn lookups are unchanged.
 */
const GLASSDOOR_DOMAIN_BY_CODE: Record<string, string> = {
  IN: 'glassdoor.co.in',
  US: 'glassdoor.com',
  GB: 'glassdoor.co.uk',
  CA: 'glassdoor.ca',
  AU: 'glassdoor.com.au',
  NZ: 'glassdoor.co.nz',
  SG: 'glassdoor.sg',
  IE: 'glassdoor.ie',
  DE: 'glassdoor.de',
  FR: 'glassdoor.fr',
  NL: 'glassdoor.nl',
  BE: 'glassdoor.be',
  CH: 'glassdoor.ch',
  AT: 'glassdoor.at',
  ES: 'glassdoor.es',
  IT: 'glassdoor.it',
  JP: 'glassdoor.co.jp',
  HK: 'glassdoor.com.hk',
  ZA: 'glassdoor.co.za',
  AE: 'glassdoor.ae',
  PL: 'glassdoor.pl'
};

const ENGLISH_NEWS_LOCALE_BY_CODE: Record<string, string> = {
  IN: 'en-IN',
  US: 'en-US',
  GB: 'en-GB',
  CA: 'en-CA',
  AU: 'en-AU',
  NZ: 'en-NZ',
  SG: 'en-SG',
  IE: 'en-IE',
  ZA: 'en-ZA',
  NG: 'en-NG',
  KE: 'en-KE',
  PH: 'en-PH',
  PK: 'en-PK',
  BD: 'en-BD',
  LK: 'en-LK'
};

function clean(value: string | null | undefined): string {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeCountryCode(raw: string | null | undefined): string {
  const value = clean(raw).toUpperCase();
  return /^[A-Z]{2}$/.test(value) ? value : '';
}

export function countryCodeFromLabel(label: string): string {
  return COUNTRY_CODE_BY_LABEL[clean(label).toLowerCase()] || '';
}

export function normalizeDomain(raw: string | null | undefined): string {
  let value = clean(raw).toLowerCase();
  if (!value) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//.test(value)) value = `https://${value}`;
  try {
    const host = new URL(value).hostname.replace(/^www\./i, '').toLowerCase();
    if (!host || host.length > MAX_DOMAIN_LENGTH) return '';
    return /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(host)
      ? host
      : '';
  } catch {
    return '';
  }
}

export function parseCompanyHints(params: URLSearchParams): CompanyHints {
  const aliases: string[] = [];
  const seen = new Set<string>();
  for (const raw of [...params.getAll('aliases'), ...params.getAll('alias')]) {
    for (const part of raw.split(',')) {
      const alias = clean(part).slice(0, MAX_ALIAS_LENGTH);
      const key = alias.toLowerCase();
      if (!alias || seen.has(key)) continue;
      seen.add(key);
      aliases.push(alias);
      if (aliases.length >= MAX_ALIASES) break;
    }
    if (aliases.length >= MAX_ALIASES) break;
  }

  const country = clean(params.get('country')).slice(0, MAX_COUNTRY_LENGTH);
  const countryCode =
    normalizeCountryCode(params.get('countryCode')) ||
    countryCodeFromLabel(country);

  return {
    aliases,
    country,
    countryCode,
    domain: normalizeDomain(params.get('domain'))
  };
}

export function glassdoorDomainFor(countryCode: string | null | undefined): string {
  const code = normalizeCountryCode(countryCode);
  if (!code) return GLASSDOOR_DOMAIN_BY_CODE.IN;
  return GLASSDOOR_DOMAIN_BY_CODE[code] || 'glassdoor.com';
}

export function newsLocaleFor(countryCode: string | null | undefined): {
  hl: string;
  gl: string;
  ceid: string;
} {
  const code = normalizeCountryCode(countryCode) || 'IN';
  return {
    hl: ENGLISH_NEWS_LOCALE_BY_CODE[code] || 'en',
    gl: code,
    ceid: `${code}:en`
  };
}
