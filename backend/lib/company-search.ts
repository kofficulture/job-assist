/**
 * Free company-name typeahead backed by Wikidata.
 *
 * The side panel calls this while the user types. It never touches Serper and
 * never spends a lookup: only picking a suggestion (or searching the raw text)
 * starts the paid diligence request.
 *
 * Two Wikidata calls are needed. `wbsearchentities` is a fast prefix/alias
 * search; `wbgetentities` supplies the claims used to tell companies apart from
 * people, albums, games and places. A third, small call resolves the labels for
 * the country and industry claim IDs. Results are cached in-process so repeated
 * prefixes in a session are cheap.
 */

import { countryCodeFromLabel, normalizeDomain } from './company-hints';

export interface CompanySuggestion {
  id: string;
  label: string;
  description: string;
  aliases: string[];
  industry: string | null;
  country: string | null;
  countryCode: string | null;
  domain: string | null;
}

export interface CompanySearchResult {
  query: string;
  results: CompanySuggestion[];
}

export class CompanySearchError extends Error {
  readonly status: number;

  constructor(message: string, status = 502) {
    super(message);
    this.name = 'CompanySearchError';
    this.status = status;
  }
}

const WIKIDATA_API = 'https://www.wikidata.org/w/api.php';
const WIKIDATA_TIMEOUT_MS = 7_000;
const USER_AGENT = 'JobDiligenceCopilot/1.3 (company search; local extension backend)';
const SEARCH_LIMIT = 30;
const MAX_CANDIDATES = 14;
const MAX_RESULTS = 6;
const MAX_ALIASES = 8;
const MAX_ALIAS_LENGTH = 80;
const SEARCH_CACHE_TTL_MS = 10 * 60 * 1000;
const EMPTY_CACHE_TTL_MS = 2 * 60 * 1000;
const ENTITY_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const LABEL_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * P31 values that mean "this is a company". Subclasses are not expanded, so the
 * claim checks below also accept the business properties most company items use.
 */
const COMPANY_CLASSES = new Set([
  'Q4830453', // business
  'Q783794', // company
  'Q6881511', // enterprise
  'Q891723', // public company
  'Q1589009', // privately held company
  'Q658255', // subsidiary company
  'Q270791', // state-owned enterprise
  'Q778575', // conglomerate
  'Q1058914', // software company
  'Q210167', // video game developer
  'Q22687', // bank
  'Q46970', // airline
  'Q507619', // retail chain
  'Q167037', // corporation
  'Q431289' // brand
]);

/** P31 values that are definitely not a company. Checked before the positives. */
const NON_COMPANY_CLASSES = new Set([
  'Q5', // human
  'Q4167410', // disambiguation page
  'Q4167836', // category
  'Q11266439', // template
  'Q13406463', // list
  'Q482994', // album
  'Q7366', // song
  'Q11424', // film
  'Q7889', // video game
  'Q5398426', // television series
  'Q571', // book
  'Q7725634', // literary work
  'Q8261', // novel
  'Q41298', // magazine
  'Q11032', // newspaper
  'Q515', // city
  'Q3957', // town
  'Q532', // village
  'Q6256', // country
  'Q486972', // human settlement
  'Q56061', // administrative territorial entity
  'Q747074', // comune
  'Q3918', // university
  'Q3914', // school
  'Q7278', // political party
  'Q215380', // musical group
  'Q12973014', // sports team
  'Q163740', // nonprofit organization
  'Q157031', // foundation
  'Q31855', // research institute
  'Q16917', // hospital
  'Q327333', // government agency
  'Q33506', // museum
  'Q16970', // church building
  'Q176799', // military unit
  'Q178790', // labor union
  'Q7187', // gene
  'Q8054', // protein
  'Q16521', // taxon
  'Q101352', // family name
  'Q202444', // given name
  'Q12308941', // male given name
  'Q11879590', // female given name
  'Q95074', // character
  'Q15632617' // fictional human
]);

const ORG_LEXICON =
  /\b(company|companies|corporation|business|enterprise|firm|organisation|organization|manufacturer|maker|retailer|retail chain|bank|airline|airways|carrier|insurer|software company|developer|publisher|startup|conglomerate|subsidiary|holding company|brand|chain|marketplace|studio|group|cooperative)\b/i;

const NON_ORG_LEXICON =
  /\b(given name|family name|surname|male|female|album|song|single|film|video game|television series|novel|book|painter|musician|singer|actor|actress|record producer|basketball player|footballer|politician|gene|protein|taxon|commune|city|town|village|museum|band|musical group|nonprofit|ngo|foundation|university|school|hospital|church|disambiguation|character|fictional|species|genus|airport|railway station|river|lake|mountain|asteroid|galaxy|enzyme|jump|trick|device)\b/i;

/** A product/app item can have a founder and a headquarters too. */
const PRODUCT_LEXICON =
  /\b(device|smartphone|video game|software|operating system|multi-tool|tool|model|vehicle|aircraft|drug|medication|food product|beverage)\b/i;

/** A fictional in-universe company is not a real employer. */
const FICTIONAL_LEXICON = /\b(fictional|fictional character|fictional company|fictional organization|fictional organisation)\b/i;

/** Charities and foundations can be "publishing companies" without being employers we can review. */
const NON_PROFIT_LEXICON = /\b(non-?profit|not-for-profit|charity|charitable)\b/i;

/** Business properties that only a real trading organisation tends to carry. */
const STRONG_COMPANY_CLAIMS = ['P452', 'P1454', 'P414', 'P1128', 'P2139'];
const WEAK_COMPANY_CLAIMS = ['P112', 'P159', 'P749', 'P355'];

interface WbSearchItem {
  id?: string;
  label?: string;
  description?: string;
  match?: { type?: string; language?: string; text?: string };
}

interface WbSearchResponse {
  search?: WbSearchItem[];
}

interface WbEntity {
  id: string;
  missing?: string;
  labels?: Record<string, { value?: string }>;
  descriptions?: Record<string, { value?: string }>;
  aliases?: Record<string, Array<{ value?: string }>>;
  claims?: Record<string, Array<{ mainsnak?: { datavalue?: { value?: unknown } } }>>;
}

interface WbEntitiesResponse {
  entities?: Record<string, WbEntity>;
}

interface CachedEntity {
  expires: number;
  entity: WbEntity | null;
}

interface CachedLabels {
  expires: number;
  label: string;
  countryCode: string;
}

interface CachedSearch {
  expires: number;
  results: CompanySuggestion[];
}

const searchCache = new Map<string, CachedSearch>();
const entityCache = new Map<string, CachedEntity>();
const labelCache = new Map<string, CachedLabels>();

function prune<T>(map: Map<string, T>, max: number): void {
  while (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

async function requestWikidata(params: Record<string, string>): Promise<Response> {
  const url = new URL(WIKIDATA_API);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  url.searchParams.set('format', 'json');

  try {
    return await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(WIKIDATA_TIMEOUT_MS)
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'network error';
    throw new CompanySearchError(`Wikidata request failed: ${message}`);
  }
}

async function wikidata(params: Record<string, string>): Promise<unknown> {
  let response = await requestWikidata(params);

  // A short burst of prefixes can hit Wikidata's rate limit. One quick retry is
  // enough for the typeahead; anything longer should surface as a search error.
  if (response.status === 429 || response.status === 503) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    response = await requestWikidata(params);
  }

  if (!response.ok) {
    throw new CompanySearchError(`Wikidata returned HTTP ${response.status}`);
  }

  try {
    return await response.json();
  } catch {
    throw new CompanySearchError('Wikidata returned an unreadable response');
  }
}

function statementValues(entity: WbEntity, property: string): unknown[] {
  const statements = entity.claims?.[property];
  if (!Array.isArray(statements)) return [];
  return statements
    .map((statement) => statement?.mainsnak?.datavalue?.value)
    .filter((value) => value !== undefined && value !== null);
}

function entityIds(entity: WbEntity, property: string): string[] {
  return statementValues(entity, property)
    .map((value) => {
      if (value && typeof value === 'object' && 'id' in value) return String((value as { id?: unknown }).id || '');
      return '';
    })
    .filter((id) => /^Q\d+$/.test(id));
}

function stringValues(entity: WbEntity, property: string): string[] {
  return statementValues(entity, property).filter((value): value is string => typeof value === 'string');
}

function entityLabel(entity: WbEntity): string {
  return String(entity.labels?.en?.value || '').replace(/\s+/g, ' ').trim();
}

function entityDescription(entity: WbEntity): string {
  return String(entity.descriptions?.en?.value || '').replace(/\s+/g, ' ').trim();
}

function isCompany(entity: WbEntity): boolean {
  const description = entityDescription(entity);
  if (FICTIONAL_LEXICON.test(description) || NON_PROFIT_LEXICON.test(description)) return false;

  const p31 = entityIds(entity, 'P31');
  if (p31.some((id) => NON_COMPANY_CLASSES.has(id))) return false;
  if (p31.some((id) => COMPANY_CLASSES.has(id))) return true;
  if (STRONG_COMPANY_CLAIMS.some((property) => statementValues(entity, property).length > 0)) return true;

  if (ORG_LEXICON.test(description)) return true;

  const weakSignal = WEAK_COMPANY_CLAIMS.some((property) => statementValues(entity, property).length > 0);
  return weakSignal && !PRODUCT_LEXICON.test(description);
}

function compact(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function candidateKey(query: string): string {
  return query.toLowerCase().replace(/\s+/g, ' ').trim();
}

function isCandidate(item: WbSearchItem, query: string): boolean {
  const label = String(item.label || '').trim();
  if (!label) return false;
  const description = String(item.description || '');
  if (ORG_LEXICON.test(description)) return true;
  if (NON_ORG_LEXICON.test(description)) return false;
  return label.toLowerCase().startsWith(query.toLowerCase());
}

async function searchEntities(query: string): Promise<WbSearchItem[]> {
  const data = (await wikidata({
    action: 'wbsearchentities',
    search: query,
    language: 'en',
    uselang: 'en',
    type: 'item',
    limit: String(SEARCH_LIMIT)
  })) as WbSearchResponse;

  const search = Array.isArray(data.search) ? data.search : [];
  const seen = new Set<string>();
  return search.filter((item) => {
    const id = String(item.id || '');
    if (!/^Q\d+$/.test(id) || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

async function getEntities(ids: string[]): Promise<Map<string, WbEntity>> {
  const now = Date.now();
  const result = new Map<string, WbEntity>();
  const missing: string[] = [];

  for (const id of ids) {
    const cached = entityCache.get(id);
    if (cached && cached.expires > now) {
      if (cached.entity) result.set(id, cached.entity);
    } else {
      missing.push(id);
    }
  }

  if (missing.length) {
    const data = (await wikidata({
      action: 'wbgetentities',
      ids: missing.join('|'),
      props: 'labels|descriptions|aliases|claims',
      languages: 'en'
    })) as WbEntitiesResponse;

    const entities = data.entities || {};
    for (const id of missing) {
      const entity = entities[id] && !entities[id].missing ? entities[id] : null;
      entityCache.set(id, { expires: now + ENTITY_CACHE_TTL_MS, entity });
      if (entity) result.set(id, entity);
    }
    prune(entityCache, 300);
  }

  return result;
}

async function getLabels(ids: string[]): Promise<Map<string, CachedLabels>> {
  const now = Date.now();
  const result = new Map<string, CachedLabels>();
  const unique = [...new Set(ids.filter((id) => /^Q\d+$/.test(id)))];
  const missing: string[] = [];

  for (const id of unique) {
    const cached = labelCache.get(id);
    if (cached && cached.expires > now) result.set(id, cached);
    else missing.push(id);
  }

  if (!missing.length) return result;

  try {
    const data = (await wikidata({
      action: 'wbgetentities',
      ids: missing.join('|'),
      props: 'labels|claims',
      languages: 'en'
    })) as WbEntitiesResponse;

    const entities = data.entities || {};
    for (const id of missing) {
      const entity = entities[id] && !entities[id].missing ? entities[id] : null;
      if (!entity) continue;
      const label = entityLabel(entity);
      if (!label) continue;
      const countryCode = stringValues(entity, 'P297')[0]?.toUpperCase() || '';
      const entry: CachedLabels = {
        expires: now + LABEL_CACHE_TTL_MS,
        label,
        countryCode: /^[A-Z]{2}$/.test(countryCode) ? countryCode : ''
      };
      labelCache.set(id, entry);
      result.set(id, entry);
    }
    prune(labelCache, 1000);
  } catch (error) {
    // Metadata is a nice-to-have; the suggestion still works without it.
    console.error('[CompanySearch] Label lookup failed:', error);
  }

  return result;
}

function resultScore(label: string, aliases: string[], query: string): number {
  const labelKey = compact(label);
  const queryKey = compact(query);
  if (labelKey === queryKey) return 0;
  if (label.toLowerCase().startsWith(query.toLowerCase())) return 1;
  if (aliases.some((alias) => compact(alias) === queryKey)) return 2;
  if (aliases.some((alias) => alias.toLowerCase().startsWith(query.toLowerCase()))) return 3;
  return 4;
}

function buildSuggestion(
  entity: WbEntity,
  rank: number,
  query: string,
  labels: Map<string, CachedLabels>
): (CompanySuggestion & { rank: number; score: number }) | null {
  const label = entityLabel(entity);
  if (!label) return null;

  const aliases = (entity.aliases?.en || [])
    .map((alias) => String(alias.value || '').replace(/\s+/g, ' ').trim())
    .filter((alias) => alias && alias.length <= MAX_ALIAS_LENGTH && alias.toLowerCase() !== label.toLowerCase())
    .filter((alias, index, list) => list.findIndex((other) => other.toLowerCase() === alias.toLowerCase()) === index)
    .slice(0, MAX_ALIASES);

  // Only surface items whose English name actually contains the typed text.
  // Wikidata can match a label in another language, which would give an
  // unrelated English display name.
  const queryKey = compact(query);
  if (queryKey && ![label, ...aliases].some((name) => compact(name).includes(queryKey))) return null;

  const description = entityDescription(entity).slice(0, 200);
  const industryId = entityIds(entity, 'P452')[0] || '';
  const countryId = entityIds(entity, 'P17')[0] || '';
  const websites = stringValues(entity, 'P856');

  // Bare "legal entity in X" items are usually registry shells with no reviews
  // or news. Keep them only when there is something a lookup can use.
  if (
    /^legal entity\b/i.test(description) &&
    !websites.length &&
    !industryId &&
    !statementValues(entity, 'P1128').length
  ) {
    return null;
  }

  const industry = industryId ? labels.get(industryId)?.label || null : null;
  const country = countryId ? labels.get(countryId)?.label || null : null;
  const countryCode =
    (countryId ? labels.get(countryId)?.countryCode : '') ||
    countryCodeFromLabel(country || '') ||
    null;
  const domain = websites.map((url) => normalizeDomain(url)).find(Boolean) || null;

  return {
    id: entity.id,
    label,
    description,
    aliases,
    industry,
    country,
    countryCode,
    domain,
    rank,
    score: resultScore(label, aliases, query)
  };
}

export async function searchCompanies(rawQuery: string): Promise<CompanySuggestion[]> {
  const query = String(rawQuery || '').replace(/\s+/g, ' ').trim();
  if (query.length < 2) return [];

  const cacheKey = candidateKey(query);
  const cached = searchCache.get(cacheKey);
  if (cached && cached.expires > Date.now()) return cached.results;

  const found = await searchEntities(query);
  const candidates = found.filter((item) => isCandidate(item, query)).slice(0, MAX_CANDIDATES);
  const pool = candidates.length ? candidates : found.slice(0, 8);

  const entities = await getEntities(pool.map((item) => String(item.id)));
  const companies = pool
    .map((item, rank) => {
      const entity = entities.get(String(item.id));
      return entity && isCompany(entity) ? { entity, rank } : null;
    })
    .filter((entry): entry is { entity: WbEntity; rank: number } => Boolean(entry));

  const labelIds: string[] = [];
  for (const { entity } of companies) {
    labelIds.push(...entityIds(entity, 'P452').slice(0, 1));
    labelIds.push(...entityIds(entity, 'P17').slice(0, 1));
  }
  const labels = await getLabels(labelIds);

  const seen = new Set<string>();
  const results = companies
    .map(({ entity, rank }) => buildSuggestion(entity, rank, query, labels))
    .filter((item): item is CompanySuggestion & { rank: number; score: number } => Boolean(item))
    .filter((item) => {
      const key = `${compact(item.label)}|${item.countryCode || ''}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => a.score - b.score || a.rank - b.rank)
    .slice(0, MAX_RESULTS)
    .map(({ rank: _rank, score: _score, ...suggestion }) => suggestion);

  searchCache.set(cacheKey, {
    expires: Date.now() + (results.length ? SEARCH_CACHE_TTL_MS : EMPTY_CACHE_TTL_MS),
    results
  });
  prune(searchCache, 100);

  return results;
}
