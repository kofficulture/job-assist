/**
 * Side panel for the active LinkedIn job, plus a free-text company search.
 *
 * Search is a two-tier flow: Wikidata-backed suggestions while typing, then the
 * existing diligence lookup only when a suggestion (or the raw query) is picked.
 * Typeahead never calls Serper and never spends a daily lookup.
 */

async function apiFetch(path, init) {
  if (typeof JASettings !== 'undefined' && JASettings.apiFetch) {
    return JASettings.apiFetch(path, init);
  }
  return fetch(`http://127.0.0.1:3000${path}`, init);
}

const LAYOFF_BADGE = {
  NONE_REPORTED: { label: 'No recent layoffs', tone: 'green' },
  RECENT_HEADLINES: { label: 'Recent layoff headlines', tone: 'amber' },
  CONFIRMED: { label: 'Layoffs reported', tone: 'red' }
};

const LAYOFF_TAG = {
  CONFIRMED: { label: 'Layoffs reported', tone: 'red' },
  RECENT_HEADLINES: { label: 'Recent layoff news', tone: 'amber' }
};

const app = document.getElementById('app');

// Recently viewed companies live only in this browser profile. Nothing is sent
// to the backend: every successful lookup is snapshotted locally so the list
// renders instantly, costs no quota, and is unaffected by the shared cache.
const RECENT_KEY = 'jaRecent';
const LEGACY_RECENT_KEY = 'jdRecent';
const RECENT_STORED = 20;
const RECENT_SHOWN = 5;
const RECENT_MAX_AGE_MS = 48 * 60 * 60 * 1000;

const SEARCH_DEBOUNCE_MS = 180;
const SEARCH_MIN_LENGTH = 2;

let shownKey = null;
let phase = 'idle';
let requestSeq = 0;
let recent = [];
let signedIn = true;
let viewState = { phase: 'idle' };
let previewMode = false;

let searchQuery = '';
let searchResults = [];
let searchActive = 0;
let searchBusy = false;
let searchFailed = false;
let searchSeq = 0;
let searchTimer = null;
let selectedCompany = null;

function isExtensionPage() {
  return typeof chrome !== 'undefined' && !!chrome.runtime && !!chrome.runtime.id;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

const ICON_PATHS = {
  search: '<circle cx="11" cy="11" r="7"></circle><path d="m16.5 16.5 4.5 4.5"></path>',
  x: '<path d="M18 6 6 18"></path><path d="m6 6 12 12"></path>',
  'chevron-right': '<path d="m9 18 6-6-6-6"></path>',
  'arrow-right': '<path d="M5 12h14"></path><path d="m13 6 6 6-6 6"></path>',
  globe: '<circle cx="12" cy="12" r="9"></circle><path d="M3 12h18"></path><path d="M12 3a14 14 0 0 1 0 18a14 14 0 0 1 0-18"></path>',
  loader: '<path d="M21 12a9 9 0 1 1-6.219-8.56"></path>'
};

function icon(name, size, className) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size || 16));
  svg.setAttribute('height', String(size || 16));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  if (className) svg.setAttribute('class', className);
  svg.innerHTML = ICON_PATHS[name] || '';
  return svg;
}

function formatRating(value) {
  if (value == null || Number.isNaN(Number(value))) return null;
  return Number(value).toFixed(1);
}

function formatCount(value) {
  if (value == null || Number.isNaN(Number(value))) return null;
  return `${Number(value).toLocaleString('en-IN')} reviews`;
}

function formatUpdated(timestamp) {
  if (!timestamp) return null;
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function ratingValue(value) {
  if (value == null || Number.isNaN(Number(value))) return null;
  return Number(value);
}

function relativeTime(at) {
  const seconds = Math.max(0, Math.round((Date.now() - Number(at || 0)) / 1000));
  if (seconds < 60) return 'Just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function updatePlanChrome() {
  const badge = document.getElementById('pro-badge');
  if (badge) badge.hidden = true;
  const settingsBtn = document.getElementById('settings');
  if (!settingsBtn) return;
  const label = 'Settings';
  settingsBtn.title = label;
  settingsBtn.setAttribute('aria-label', label);
}

function monogram(label) {
  const words = String(label || '')
    .replace(/[^a-zA-Z0-9 ]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return '?';
  if (words.length === 1) return words[0].slice(0, 1).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

function companyMetaText(company) {
  if (!company) return '';
  const parts = [company.industry, company.country].filter(Boolean);
  if (parts.length) return parts.join(' · ');
  return company.description || '';
}

function lookupFootnote() {
  return 'Runs on your local backend. Results are cached for 14 days. Wikidata suggestions are free.';
}

// ---------------------------------------------------------------------------
// Recent companies
// ---------------------------------------------------------------------------

function readRecent() {
  return new Promise((resolve) => {
    if (!isExtensionPage()) {
      resolve(recent);
      return;
    }
    chrome.storage.local.get([RECENT_KEY, LEGACY_RECENT_KEY], (data) => {
      let list = Array.isArray(data?.[RECENT_KEY]) ? data[RECENT_KEY] : [];
      if (!list.length && Array.isArray(data?.[LEGACY_RECENT_KEY])) {
        list = data[LEGACY_RECENT_KEY];
        chrome.storage.local.set({ [RECENT_KEY]: list });
      }
      resolve(list);
    });
  });
}

function writeRecent(list) {
  return new Promise((resolve) => {
    if (!isExtensionPage()) {
      resolve();
      return;
    }
    chrome.storage.local.set({ [RECENT_KEY]: list }, resolve);
  });
}

async function recordRecent(companyName, reviews, layoffs, company) {
  const key = companyName.trim().toLowerCase();
  const now = Date.now();
  const kept = (await readRecent()).filter((item) => {
    if (!item || !item.name) return false;
    if (now - Number(item.at || 0) >= RECENT_MAX_AGE_MS) return false;
    return String(item.name).trim().toLowerCase() !== key;
  });
  recent = [
    {
      name: companyName,
      at: now,
      ambitionBox: ratingValue(reviews?.ambitionBox?.rating),
      glassdoor: ratingValue(reviews?.glassdoor?.rating),
      layoff: layoffs?.status || null,
      id: company?.id || null,
      aliases: Array.isArray(company?.aliases) ? company.aliases.slice(0, 4) : [],
      industry: company?.industry || null,
      country: company?.country || null,
      countryCode: company?.countryCode || null,
      domain: company?.domain || null
    },
    ...kept
  ].slice(0, RECENT_STORED);
  await writeRecent(recent);
}

function recentToday() {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const from = start.getTime();
  return recent
    .filter((item) => item && item.name && Number(item.at || 0) >= from)
    .sort((a, b) => Number(b.at) - Number(a.at));
}

function recentSource(tone, label, value) {
  const group = el('span', `recent-source ${tone}`);
  group.appendChild(el('span', 'recent-dot'));
  group.appendChild(document.createTextNode(value == null ? `${label} n/a` : `${label} ${Number(value).toFixed(1)}`));
  return group;
}

function companyFromRecent(item) {
  return {
    id: item.id || null,
    label: item.name,
    aliases: Array.isArray(item.aliases) ? item.aliases : [],
    industry: item.industry || null,
    country: item.country || null,
    countryCode: item.countryCode || null,
    domain: item.domain || null
  };
}

function recentRow(item) {
  const row = el('div', 'recent-row');

  const top = el('div', 'recent-top');
  const identity = el('div', 'recent-identity');
  const name = el('button', 'recent-name', item.name);
  name.type = 'button';
  name.addEventListener('click', () => loadCompany(item.name, true, companyFromRecent(item), { entryPoint: 'recent_company' }));
  identity.appendChild(name);
  const tag = LAYOFF_TAG[item.layoff];
  if (tag) identity.appendChild(el('span', `recent-tag ${tag.tone}`, tag.label));
  top.appendChild(identity);
  top.appendChild(el('span', 'recent-time', relativeTime(item.at)));
  row.appendChild(top);

  const meta = el('div', 'recent-meta');
  meta.appendChild(recentSource('ambitionbox', 'AmbitionBox', item.ambitionBox));
  meta.appendChild(recentSource('glassdoor', 'Glassdoor', item.glassdoor));
  row.appendChild(meta);

  return row;
}

function recentBlock(excludeName) {
  const ignore = String(excludeName || '').trim().toLowerCase();
  const items = recentToday()
    .filter((item) => String(item.name).trim().toLowerCase() !== ignore)
    .slice(0, RECENT_SHOWN);
  if (!items.length) return null;

  const section = el('section', 'recent');
  const head = el('div', 'recent-head');
  head.appendChild(el('h2', 'section-label', 'Recently viewed'));
  head.appendChild(el('span', 'scale', 'Today'));
  section.appendChild(head);

  const list = el('div', 'recent-list');
  for (const item of items) list.appendChild(recentRow(item));
  section.appendChild(list);

  return section;
}

// ---------------------------------------------------------------------------
// Search field and search states
// ---------------------------------------------------------------------------

function captureSearchFocus() {
  const active = document.activeElement;
  if (!active || !active.classList || !active.classList.contains('search-input')) return null;
  return {
    start: active.selectionStart,
    end: active.selectionEnd,
    direction: active.selectionDirection
  };
}

function focusSearch(snapshot) {
  const input = app.querySelector('.search-input');
  if (!input) return;
  input.focus({ preventScroll: true });
  if (snapshot && snapshot.start != null) {
    try {
      input.setSelectionRange(snapshot.start, snapshot.end, snapshot.direction || 'none');
    } catch {
      /* Some input types refuse a selection; focus is enough. */
    }
  }
}

function searchField(options) {
  const variant = options.variant || 'large';
  const field = el('div', `search-field ${variant}`);
  if (options.active) field.classList.add('active');

  field.appendChild(icon('search', variant === 'compact' ? 15 : 18, 'search-icon'));

  const input = document.createElement('input');
  input.className = 'search-input';
  input.type = 'search';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.placeholder = options.placeholder || 'Search a company name';
  input.setAttribute('aria-label', 'Search a company');
  input.value = options.value || '';
  input.addEventListener('input', () => options.onInput && options.onInput(input.value));
  input.addEventListener('keydown', (event) => options.onKeyDown && options.onKeyDown(event));
  input.addEventListener('focus', () => {
    if (variant === 'compact' && !input.dataset.selected) {
      input.dataset.selected = '1';
      input.select();
    }
  });
  input.addEventListener('blur', () => {
    delete input.dataset.selected;
  });
  field.appendChild(input);

  if (options.loading) {
    field.appendChild(icon('loader', 14, 'search-spinner'));
  } else if (options.value) {
    const clear = el('button', 'search-clear');
    clear.type = 'button';
    clear.setAttribute('aria-label', 'Clear search');
    clear.appendChild(icon('x', 14));
    clear.addEventListener('mousedown', (event) => event.preventDefault());
    clear.addEventListener('click', () => options.onClear && options.onClear());
    field.appendChild(clear);
  }

  return field;
}

function metaRow(label, source) {
  const row = el('div', 'search-meta');
  row.appendChild(el('span', 'search-meta-label', label));
  row.appendChild(el('span', 'search-meta-source', source));
  return row;
}

function suggestionRows() {
  if (phase === 'suggest' || phase === 'searchError') {
    return searchResults.length + 1;
  }
  if (phase === 'nomatch') return 1;
  return 0;
}

function moveSearchActive(delta) {
  const count = suggestionRows();
  if (!count) return;
  searchActive = (searchActive + delta + count) % count;
  render({ ...viewState, keepFocus: true });
}

function handleSearchKeyDown(event) {
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    moveSearchActive(1);
    return;
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault();
    moveSearchActive(-1);
    return;
  }
  if (event.key === 'Escape') {
    event.preventDefault();
    clearSearch();
    return;
  }
  if (event.key !== 'Enter') return;
  event.preventDefault();

  if (phase === 'suggest' || phase === 'searchError') {
    if (searchActive < searchResults.length) chooseSuggestion(searchResults[searchActive]);
    else chooseRawQuery(searchQuery);
    return;
  }
  if (phase === 'nomatch') chooseRawQuery(searchQuery);
}

function clearSearch() {
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = null;
  searchSeq += 1;
  requestSeq += 1;
  searchQuery = '';
  searchResults = [];
  searchActive = 0;
  searchBusy = false;
  searchFailed = false;
  selectedCompany = null;
  shownKey = null;
  phase = 'idle';
  render({ phase: 'idle', focusSearch: true });
}

function handleSearchInput(value) {
  searchQuery = value;
  const key = value.trim();

  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = null;
  requestSeq += 1;

  if (key.length < SEARCH_MIN_LENGTH) {
    searchSeq += 1;
    searchResults = [];
    searchActive = 0;
    searchBusy = false;
    searchFailed = false;
    selectedCompany = null;
    shownKey = null;
    phase = 'idle';
    render({ phase: 'idle', keepFocus: true });
    return;
  }

  const seq = ++searchSeq;
  searchResults = [];
  searchActive = 0;
  searchBusy = true;
  searchFailed = false;
  selectedCompany = null;
  phase = 'suggest';
  render({ phase: 'suggest', keepFocus: true });

  if (previewMode) {
    searchTimer = setTimeout(() => {
      searchResults = previewSearch(key);
      searchBusy = false;
      phase = searchResults.length ? 'suggest' : 'nomatch';
      render({ phase, keepFocus: true });
    }, SEARCH_DEBOUNCE_MS);
    return;
  }

  searchTimer = setTimeout(() => fetchSuggestions(key, seq), SEARCH_DEBOUNCE_MS);
}

async function fetchSuggestions(query, seq) {
  try {
    const res = await apiFetch(`/api/company/search?q=${encodeURIComponent(query)}`, {
      headers: { Accept: 'application/json' }
    });
    if (seq !== searchSeq) return;

    if (!res.ok) {
      searchBusy = false;
      searchFailed = true;
      phase = 'searchError';
      render({ phase: 'searchError', keepFocus: true });
      return;
    }

    const data = await res.json();
    if (seq !== searchSeq) return;
    searchResults = Array.isArray(data.results) ? data.results : [];
    searchBusy = false;
    searchFailed = false;
    searchActive = 0;
    phase = searchResults.length ? 'suggest' : 'nomatch';
    render({ phase, keepFocus: true });
  } catch {
    if (seq !== searchSeq) return;
    searchBusy = false;
    searchFailed = true;
    phase = 'searchError';
    render({ phase: 'searchError', keepFocus: true });
  }
}

function normalizeCompany(result) {
  return {
    id: result.id || null,
    label: result.label || '',
    description: result.description || '',
    aliases: Array.isArray(result.aliases) ? result.aliases : [],
    industry: result.industry || null,
    country: result.country || null,
    countryCode: result.countryCode || null,
    domain: result.domain || null
  };
}

function chooseSuggestion(result) {
  if (!result || !result.label) return;
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = null;
  searchSeq += 1;
  searchBusy = false;
  searchFailed = false;
  selectedCompany = normalizeCompany(result);
  searchQuery = result.label;
  searchResults = [];
  searchActive = 0;
  loadCompany(result.label, true, selectedCompany, { entryPoint: 'manual_search', q: searchQuery });
}

function chooseRawQuery(value) {
  const query = String(value || '').replace(/\s+/g, ' ').trim();
  if (!query) return;
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = null;
  searchSeq += 1;
  searchBusy = false;
  searchFailed = false;
  selectedCompany = { label: query, aliases: [], industry: null, country: null, countryCode: null, domain: null, id: null };
  searchQuery = query;
  searchResults = [];
  searchActive = 0;
  loadCompany(query, true, selectedCompany, { entryPoint: 'manual_search', q: query });
}

function suggestionRow(result, index) {
  const row = el('button', `suggestion-row${index === searchActive ? ' is-active' : ''}`);
  row.type = 'button';

  const tile = el('span', 'suggestion-tile');
  tile.appendChild(el('span', 'suggestion-monogram', monogram(result.label)));
  row.appendChild(tile);

  const text = el('span', 'suggestion-text');
  text.appendChild(el('span', 'suggestion-name', result.label));
  const meta = [result.industry, result.country].filter(Boolean).join(' · ');
  text.appendChild(el('span', 'suggestion-meta', meta || result.description || 'Company'));
  row.appendChild(text);

  row.appendChild(icon('chevron-right', 14, 'suggestion-arrow'));
  row.addEventListener('click', () => chooseSuggestion(result));
  row.addEventListener('mouseenter', () => {
    searchActive = index;
    const panel = row.parentElement;
    if (panel) {
      panel.querySelectorAll('.suggestion-row').forEach((item) => item.classList.remove('is-active'));
    }
    row.classList.add('is-active');
  });
  return row;
}

function webSearchRow(query, index, active) {
  const row = el('button', `suggestion-row web${active ? ' is-active' : ''}`);
  row.type = 'button';

  const tile = el('span', 'suggestion-tile web');
  tile.appendChild(icon('search', 14));
  row.appendChild(tile);

  const text = el('span', 'suggestion-text');
  text.appendChild(el('span', 'suggestion-name', `Search the web for “${query}”`));
  text.appendChild(el('span', 'suggestion-meta', 'Glassdoor and AmbitionBox reviews'));
  row.appendChild(text);

  row.appendChild(icon('arrow-right', 14, 'suggestion-arrow'));
  row.addEventListener('click', () => chooseRawQuery(query));
  row.addEventListener('mouseenter', () => {
    searchActive = index;
    const panel = row.parentElement;
    if (panel) {
      panel.querySelectorAll('.suggestion-row').forEach((item) => item.classList.remove('is-active'));
    }
    row.classList.add('is-active');
  });
  return row;
}

function statusRow(message, tone) {
  const row = el('div', `search-status${tone ? ` ${tone}` : ''}`);
  if (tone === 'busy') row.appendChild(icon('loader', 14, 'search-spinner'));
  else row.appendChild(icon('search', 14, 'status-icon'));
  row.appendChild(el('span', null, message));
  return row;
}

function renderSearchFields(options) {
  return searchField({
    value: options.value,
    placeholder: 'Search a company name',
    variant: 'large',
    active: true,
    onInput: handleSearchInput,
    onClear: clearSearch,
    onKeyDown: handleSearchKeyDown
  });
}

function renderIdle(state) {
  const screen = el('div', 'screen search-screen idle');
  const intro = el('div', 'search-intro');
  intro.appendChild(el('h2', 'section-label', 'Find a company'));
  intro.appendChild(el('h3', 'search-intro-title', 'Search any employer'));
  intro.appendChild(
    el('p', 'search-intro-copy', 'Look up reviews, layoffs, and recent news for a company you’re considering.')
  );
  screen.appendChild(intro);

  screen.appendChild(
    searchField({
      value: searchQuery,
      placeholder: 'Search a company name',
      variant: 'large',
      onInput: handleSearchInput,
      onClear: clearSearch,
      onKeyDown: handleSearchKeyDown
    })
  );

  const hint = el('div', 'search-hint');
  hint.appendChild(el('span', 'search-hint-lead', 'Try'));
  hint.appendChild(el('span', 'search-hint-names', 'Atlassian · Infosys · Flipkart'));
  screen.appendChild(hint);

  const recents = recentBlock();
  if (recents) screen.appendChild(recents);

  screen.appendChild(
    el('p', 'search-footnote', 'Company names come from Wikidata. Lookups only run when you pick a result.')
  );
  screen.appendChild(
    el(
      'p',
      'search-footnote',
      'Already on LinkedIn Jobs? Use Detect job in the header — no tab refresh needed.'
    )
  );
  app.appendChild(screen);

  if (state && state.focusSearch) focusSearch();
}

function renderSuggest(state) {
  const screen = el('div', 'screen search-screen narrow');
  screen.appendChild(renderSearchFields({ value: searchQuery }));
  screen.appendChild(metaRow('Company matches', 'Wikidata'));

  const panel = el('div', 'suggestion-panel');
  if (searchFailed) {
    panel.appendChild(statusRow('Company search is unavailable. Search the web instead.', 'error'));
  } else if (searchBusy && !searchResults.length) {
    panel.appendChild(statusRow('Searching companies…', 'busy'));
  }

  searchResults.forEach((result, index) => panel.appendChild(suggestionRow(result, index)));
  if (searchResults.length) panel.appendChild(el('div', 'suggestion-divider'));

  const webIndex = searchResults.length;
  panel.appendChild(webSearchRow(searchQuery.trim(), webIndex, searchActive === webIndex));
  screen.appendChild(panel);

  screen.appendChild(
    el('p', 'search-footnote', 'Search runs only when you pick a result. Typeahead suggestions are free.')
  );
  app.appendChild(screen);
}

function renderNoMatch() {
  const query = searchQuery.trim();
  const screen = el('div', 'screen search-screen narrow');
  screen.appendChild(renderSearchFields({ value: searchQuery }));
  screen.appendChild(metaRow('No company match', 'Wikidata'));
  screen.appendChild(
    el(
      'p',
      'no-match-copy',
      `We couldn’t find “${query}” in our company list. Search the web to look it up directly.`
    )
  );

  const panel = el('div', 'suggestion-panel');
  panel.appendChild(webSearchRow(query, 0, searchActive === 0));
  screen.appendChild(panel);

  screen.appendChild(el('p', 'search-footnote', lookupFootnote()));

  const recents = recentBlock();
  if (recents) screen.appendChild(recents);
  app.appendChild(screen);
}

function renderSearchError() {
  searchFailed = true;
  renderSuggest({ phase: 'searchError', keepFocus: true });
}

// ---------------------------------------------------------------------------
// Company result
// ---------------------------------------------------------------------------

function ratingRow(name, result, tone) {
  const row = el('article', 'rating-row');
  const rating = formatRating(result?.rating);
  const count = formatCount(result?.reviews);

  const top = el('div', 'rating-top');
  const identity = el('div', 'rating-identity');
  identity.appendChild(el('span', `rating-dot ${tone}`));

  const text = el('div', 'rating-text');
  const title = result?.url ? el('a', 'rating-name', name) : el('span', 'rating-name', name);
  if (result?.url) {
    title.href = result.url;
    title.target = '_blank';
    title.rel = 'noopener noreferrer';
  }
  text.appendChild(title);
  if (count) text.appendChild(el('div', 'rating-count', count));
  identity.appendChild(text);
  top.appendChild(identity);

  if (rating) {
    const score = el('div', 'score');
    score.appendChild(el('span', 'star', '★'));
    score.appendChild(document.createTextNode(rating));
    top.appendChild(score);
  } else {
    top.appendChild(el('div', 'score missing', 'No rating'));
  }
  row.appendChild(top);

  const track = el('div', 'rating-track');
  const bar = el('div', 'rating-bar');
  const pct = rating ? Math.max(0, Math.min(100, (Number(rating) / 5) * 100)) : 0;
  bar.style.width = `${pct}%`;
  track.appendChild(bar);
  row.appendChild(track);

  return row;
}

function sourceNote() {
  const note = el('p', 'attribution');
  note.appendChild(document.createTextNode('Source: '));
  const link = el('a', null, 'layoffs.fyi');
  link.href = 'https://layoffs.fyi/';
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  note.appendChild(link);
  return note;
}

function recordDate(iso) {
  const [year, month, day] = String(iso || '').split('-').map(Number);
  if (!year || !month || !day) return iso || '';
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC'
  });
}

function recordLabel(record) {
  const count = record.laidOff
    ? `${Number(record.laidOff).toLocaleString('en-GB')} laid off`
    : record.percentage
      ? `${record.percentage}% of staff`
      : 'layoff recorded';
  return `${recordDate(record.date)} · ${count}`;
}

function layoffRecords(dataset) {
  const recentMatches = Array.isArray(dataset?.matches) ? dataset.matches : [];
  const older = Array.isArray(dataset?.olderMatches) ? dataset.olderMatches : [];
  const chosen = (recentMatches.length ? recentMatches : older)
    .slice()
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));
  return chosen.slice(0, 3);
}

function errorMessage(status) {
  if (status === 502) return 'Review lookup failed. Check SERPER_API_KEY in backend/.env.local.';
  if (status === 500) return 'Backend misconfigured. Check the terminal running npm run dev.';
  return 'Could not load company diligence. Is the backend running at the URL in Settings?';
}

function companyBlock(companyName, company) {
  const block = el('div', 'company-block');
  block.appendChild(el('h2', 'section-label', 'Company'));
  block.appendChild(el('h1', 'company', companyName));

  const metaText = companyMetaText(company);
  if (metaText) {
    const meta = el('div', 'company-meta');
    meta.appendChild(icon('globe', 12, 'company-meta-icon'));
    meta.appendChild(el('span', 'company-meta-text', metaText));
    if (company?.id) meta.appendChild(el('span', 'wikidata-tag', 'Wikidata'));
    block.appendChild(meta);
  }

  return block;
}

function reviewsSection(reviews) {
  const section = el('section', 'reviews');
  const head = el('div', 'reviews-head');
  head.appendChild(el('h2', 'section-label', 'Reviews'));
  head.appendChild(el('span', 'scale', 'out of 5'));
  section.appendChild(head);
  section.appendChild(ratingRow('AmbitionBox', reviews?.ambitionBox, 'ambitionbox'));
  section.appendChild(ratingRow('Glassdoor', reviews?.glassdoor, 'glassdoor'));
  return section;
}

function layoffsSection(state) {
  const layoffs = state.layoffs || {};
  const badge = LAYOFF_BADGE[layoffs.status] || { label: 'Layoff status unknown', tone: 'amber' };
  const section = el('section', 'layoffs');
  section.appendChild(el('h2', 'section-label', 'Layoffs'));

  const statusSection = el('div', 'layoff-block');
  statusSection.appendChild(el('h3', 'sub-label', 'Status'));
  statusSection.appendChild(el('p', `badge ${badge.tone}`, badge.label));
  section.appendChild(statusSection);

  const recordsSection = el('div', 'layoff-block');
  recordsSection.appendChild(el('h3', 'sub-label', 'Layoffs.fyi'));
  const records = layoffRecords(layoffs.dataset);
  if (records.length) {
    const list = el('ul', 'records');
    for (const record of records) {
      const li = el('li');
      const label = recordLabel(record);
      if (record.source) {
        const link = el('a', null, label);
        link.href = record.source;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        li.appendChild(link);
      } else {
        li.textContent = label;
      }
      list.appendChild(li);
    }
    recordsSection.appendChild(list);
  } else {
    recordsSection.appendChild(el('p', 'empty-records', 'No records in the last 6 months.'));
  }
  recordsSection.appendChild(sourceNote());
  section.appendChild(recordsSection);

  const headlines = (layoffs.news?.headlines || []).slice(0, 2);
  if (headlines.length) {
    const newsSection = el('div', 'layoff-block');
    newsSection.appendChild(el('h3', 'sub-label', 'News'));
    const list = el('ul', 'headlines');
    for (const item of headlines) {
      const li = el('li');
      if (item.url) {
        const link = el('a', null, item.title);
        link.href = item.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        li.appendChild(link);
      } else {
        li.textContent = item.title;
      }
      list.appendChild(li);
    }
    newsSection.appendChild(list);
    section.appendChild(newsSection);
  }

  const updated = formatUpdated(state.timestamp);
  if (updated) {
    const wrap = el('div', 'updated-wrap');
    wrap.appendChild(el('p', 'updated', `Updated ${updated}`));
    section.appendChild(wrap);
  }

  return section;
}

function skeletonReview() {
  const row = el('div', 'skeleton-review');
  row.appendChild(el('span', 'skeleton-dot'));
  const lines = el('span', 'skeleton-lines');
  lines.appendChild(el('span', 'skeleton-line one'));
  lines.appendChild(el('span', 'skeleton-line two'));
  row.appendChild(lines);
  row.appendChild(el('span', 'skeleton-score'));
  return row;
}

function loadingCard() {
  const card = el('div', 'loading-card');
  const top = el('div', 'loading-card-top');
  top.appendChild(icon('loader', 18, 'search-spinner'));
  top.appendChild(el('span', 'loading-card-title', 'Looking up reviews and layoff news…'));
  card.appendChild(top);
  card.appendChild(
    el('p', 'loading-card-copy', 'This usually takes a few seconds. Results are cached for 14 days.')
  );
  return card;
}

function loadingReviews() {
  const section = el('section', 'reviews loading-reviews');
  const head = el('div', 'reviews-head');
  head.appendChild(el('h2', 'section-label', 'Reviews'));
  head.appendChild(el('span', 'scale', 'out of 5'));
  section.appendChild(head);
  section.appendChild(skeletonReview());
  section.appendChild(skeletonReview());
  return section;
}

function loadingLayoffs() {
  const section = el('section', 'layoffs loading-layoffs');
  section.appendChild(el('h2', 'section-label', 'Layoffs'));
  const skeleton = el('div', 'skeleton-layoffs');
  skeleton.appendChild(el('span', 'skeleton-badge'));
  skeleton.appendChild(el('span', 'skeleton-line short'));
  section.appendChild(skeleton);
  return section;
}

function loadingNews() {
  const section = el('section', 'loading-news');
  section.appendChild(el('h2', 'section-label', 'News'));
  section.appendChild(el('span', 'skeleton-line wide'));
  section.appendChild(el('span', 'skeleton-line narrow'));
  return section;
}

function renderCompany(state) {
  const screen = el('div', 'screen result-screen');
  screen.appendChild(
    searchField({
      value: state.companyName,
      placeholder: 'Search a company name',
      variant: 'compact',
      loading: state.phase === 'loading',
      onInput: handleSearchInput,
      onClear: clearSearch,
      onKeyDown: handleSearchKeyDown
    })
  );
  screen.appendChild(companyBlock(state.companyName, state.company));

  if (state.phase === 'loading') {
    screen.appendChild(loadingCard());
    screen.appendChild(loadingReviews());
    screen.appendChild(loadingLayoffs());
    screen.appendChild(loadingNews());
    app.appendChild(screen);
    return;
  }

  if (state.phase === 'error') {
    const error = el('div', 'result-error');
    error.appendChild(el('p', 'error', state.message));
    const retry = el('button', 'retry', 'Try again');
    retry.type = 'button';
    retry.addEventListener('click', () => {
      loadCompany(state.companyName, true, state.company, lastLookupMeta);
    });
    error.appendChild(retry);
    screen.appendChild(error);
    const recents = recentBlock(state.companyName);
    if (recents) screen.appendChild(recents);
    app.appendChild(screen);
    return;
  }

  screen.appendChild(reviewsSection(state.reviews));
  screen.appendChild(layoffsSection(state));

  const recents = recentBlock(state.companyName);
  if (recents) screen.appendChild(recents);

  app.appendChild(screen);
}

function render(state) {
  viewState = state;
  updatePlanChrome();
  const focus = state && state.keepFocus ? captureSearchFocus() : null;
  app.replaceChildren();

  if (!state || state.phase === 'signedOut') {
    signedIn = true;
    phase = 'idle';
    renderIdle({ phase: 'idle', focusSearch: state?.focusSearch, keepFocus: state?.keepFocus });
    if (focus) focusSearch(focus);
    else if (state?.focusSearch) focusSearch();
    return;
  }

  if (state.phase === 'idle' || state.phase === 'empty') {
    renderIdle(state);
  } else if (state.phase === 'suggest') {
    renderSuggest(state);
  } else if (state.phase === 'nomatch') {
    renderNoMatch(state);
  } else if (state.phase === 'searchError') {
    renderSearchError();
  } else {
    renderCompany(state);
  }

  if (focus) focusSearch(focus);
  else if (state.focusSearch) focusSearch();
}

// ---------------------------------------------------------------------------
// Lookup
// ---------------------------------------------------------------------------

let detectJobInFlight = false;

function detectJobMessage(reason) {
  switch (reason) {
    case 'not_jobs_tab':
      return 'Open a LinkedIn Jobs page (URL contains /jobs), select a listing, then tap Detect job.';
    case 'no_job':
      return 'No company found. Click a job card in the list, then tap Detect job again.';
    case 'not_jobs_page':
      return 'This LinkedIn tab is not on Jobs. Go to Jobs search and try again.';
    case 'inject_failed':
      return 'Could not reach the page. Refresh the LinkedIn tab, then try again.';
    case 'timeout':
      return 'Detect timed out. Refresh the LinkedIn tab or reload the extension, then try again.';
    case 'busy':
      return 'Already detecting — wait a moment.';
    default:
      return 'Could not detect a job on this tab.';
  }
}

function messageWithTimeout(message, ms) {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error('timeout')), ms);
    try {
      chrome.runtime.sendMessage(message, (result) => {
        window.clearTimeout(timer);
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message || 'message_failed'));
          return;
        }
        resolve(result);
      });
    } catch (error) {
      window.clearTimeout(timer);
      reject(error);
    }
  });
}

async function detectJobOnActiveTab(options) {
  const silent = options && options.silent;
  const button = document.getElementById('detect-job');
  if (!isExtensionPage() || !chrome.runtime?.sendMessage) return false;
  if (detectJobInFlight) {
    if (!silent) showDetectNote(detectJobMessage('busy'));
    return false;
  }
  detectJobInFlight = true;
  if (!silent && button) {
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
  }
  try {
    const result = await messageWithTimeout({ type: 'DETECT_LINKEDIN_JOB' }, 12000);
    if (result?.ok && result.job?.companyName) {
      onActiveJob(result.job);
      return true;
    }
    if (!silent) showDetectNote(detectJobMessage(result?.reason));
    return false;
  } catch (error) {
    if (!silent) {
      const reason = error?.message === 'timeout' ? 'timeout' : 'inject_failed';
      showDetectNote(detectJobMessage(reason));
    }
    return false;
  } finally {
    detectJobInFlight = false;
    if (!silent && button) {
      button.disabled = false;
      button.removeAttribute('aria-busy');
    }
  }
}

function showDetectNote(text) {
  const note = el('p', 'detect-note', text);
  app.prepend(note);
  window.setTimeout(() => note.remove(), 6000);
}

function installDetectJobButton() {
  const button = document.getElementById('detect-job');
  if (!button || !isExtensionPage()) return;
  button.addEventListener('click', () => detectJobOnActiveTab());
}

function openSettingsPage() {
  if (typeof chrome === 'undefined') return;
  if (chrome.runtime?.openOptionsPage) {
    chrome.runtime.openOptionsPage();
    return;
  }
  if (chrome.tabs?.create && chrome.runtime?.getURL) {
    chrome.tabs.create({ url: chrome.runtime.getURL('options.html') });
  }
}

function installSettingsButton() {
  const button = document.getElementById('settings');
  if (!button) return;
  button.addEventListener('click', openSettingsPage);
}

async function loadCompany(companyName, force, company, meta) {
  const displayName = String(companyName || '').replace(/\s+/g, ' ').trim();
  if (!displayName) return;

  const key = displayName.toLowerCase();
  if (!force && key === shownKey && (phase === 'loading' || phase === 'ready')) return;

  shownKey = key;
  phase = 'loading';
  selectedCompany = company || { label: displayName, aliases: [], industry: null, country: null, countryCode: null, domain: null, id: null };
  searchQuery = displayName;
  searchResults = [];
  searchBusy = false;
  searchFailed = false;
  lastLookupMeta = meta && typeof meta === 'object' ? meta : {};
  const seq = ++requestSeq;

  render({ phase: 'loading', companyName: displayName, company: selectedCompany });

  const params = new URLSearchParams({ name: displayName });
  if (selectedCompany.aliases?.length) params.set('aliases', selectedCompany.aliases.slice(0, 6).join(','));
  if (selectedCompany.country) params.set('country', selectedCompany.country);
  if (selectedCompany.countryCode) params.set('countryCode', selectedCompany.countryCode);
  if (selectedCompany.domain) params.set('domain', selectedCompany.domain);
  // Telemetry only: which surface started the lookup and, for a job, which
  // job_views row it came from. The backend logs the completed search.
  // The diligence endpoint returns reviews and layoffs together, from a 14-day
  // cache when one exists. This panel shows the company, the two ratings, the
  // layoff status, and the fetch date — nothing else from the payload.
  try {
    const res = await apiFetch(`/api/company/diligence?${params.toString()}`);
    if (seq !== requestSeq) return;
    if (!res.ok) {
      phase = 'error';
      render({
        phase: 'error',
        companyName: displayName,
        company: selectedCompany,
        message: errorMessage(res.status)
      });
      return;
    }
    const data = await res.json();
    if (seq !== requestSeq) return;
    await recordRecent(displayName, data.reviews, data.layoffs, selectedCompany);
    if (seq !== requestSeq) return;
    phase = 'ready';
    render({
      phase: 'ready',
      companyName: displayName,
      company: selectedCompany,
      reviews: data.reviews,
      layoffs: data.layoffs,
      timestamp: data.timestamp
    });
  } catch {
    if (seq !== requestSeq) return;
    phase = 'error';
    render({
      phase: 'error',
      companyName: displayName,
      company: selectedCompany,
      message: errorMessage(0)
    });
  }
}

let lastLookupMeta = {};

function onActiveJob(job) {
  if (!job?.companyName) return;
  const active = document.activeElement;
  if (active && active.classList && active.classList.contains('search-input')) return;
  if (phase === 'suggest' || phase === 'nomatch' || phase === 'searchError') return;
  loadCompany(job.companyName, false, { label: job.companyName }, { entryPoint: 'job_context' });
}

function refreshView() {
  if (phase === 'loading') return;
  render({ ...viewState, keepFocus: true });
}

function watchExtension() {
  chrome.storage.local.get('activeJob', (data) => {
    updatePlanChrome();
    if (data.activeJob?.companyName) {
      onActiveJob(data.activeJob);
    } else {
      detectJobOnActiveTab({ silent: true });
    }
  });

  if (chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((message) => {
      if (message?.type === 'COMPANY_DETECTED' && message.payload?.companyName) {
        onActiveJob(message.payload);
      }
    });
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.activeJob) onActiveJob(changes.activeJob.newValue);
    if (changes.jaRecent || changes.jdRecent) {
      const next = changes.jaRecent?.newValue ?? changes.jdRecent?.newValue;
      recent = Array.isArray(next) ? next : [];
      refreshView();
    }
  });
}

// ---------------------------------------------------------------------------
// Preview harness (loaded when sidepanel.html is opened as a normal page)
// ---------------------------------------------------------------------------

const PREVIEW_COMPANIES = [
  {
    id: 'Q1381966',
    label: 'Flipkart',
    description: 'Indian electronic commerce company',
    aliases: ['Flipkart India Private Limited', 'flipkart.com'],
    industry: 'E-commerce',
    country: 'India',
    countryCode: 'IN',
    domain: 'flipkart.com'
  },
  {
    id: 'Q108265993',
    label: 'Flipkart Health+',
    description: 'Online pharmacy',
    aliases: [],
    industry: 'Online pharmacy',
    country: 'India',
    countryCode: 'IN',
    domain: 'flipkarthealth.com'
  },
  {
    id: 'Q99295666',
    label: 'Flipp',
    description: 'Retail technology',
    aliases: ['Wishabi'],
    industry: 'Retail technology',
    country: 'Canada',
    countryCode: 'CA',
    domain: 'flipp.com'
  }
];

function previewSearch(query) {
  const key = String(query || '').toLowerCase();
  return PREVIEW_COMPANIES.filter((company) =>
    [company.label, ...(company.aliases || [])].some((name) => name.toLowerCase().includes(key))
  );
}

function previewLayoffs() {
  return {
    status: 'RECENT_HEADLINES',
    summary:
      '2 recent news headlines mention layoffs at Flipkart. No Layoffs.fyi record in the last 6 months.',
    dataset: { attribution: 'Data from Layoffs.fyi', matches: [], olderMatches: [] },
    news: {
      headlines: [
        {
          title: 'Flipkart restructures quick-commerce arm, roles cut across operations',
          url: 'https://example.com/flipkart-1'
        },
        {
          title: 'Flipkart rejigs operations as quick commerce race intensifies',
          url: 'https://example.com/flipkart-2'
        }
      ]
    }
  };
}

function installPreview() {
  previewMode = true;
  signedIn = true;
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const withinToday = (offset) => Math.max(startOfToday.getTime(), Date.now() - offset);
  recent = [
    { name: 'Atlassian', at: withinToday(60000), ambitionBox: 3.7, glassdoor: 4.0, layoff: 'RECENT_HEADLINES' },
    { name: 'Infosys', at: withinToday(2 * 3600000), ambitionBox: 3.7, glassdoor: 4.0, layoff: 'NONE_REPORTED' },
    { name: 'Zomato', at: withinToday(3 * 3600000), ambitionBox: 3.5, glassdoor: 3.5, layoff: 'CONFIRMED' },
    { name: 'Nielsen', at: withinToday(5 * 3600000), ambitionBox: 3.9, glassdoor: 3.8, layoff: 'NONE_REPORTED' },
    { name: 'Flipkart', at: withinToday(6 * 3600000), ambitionBox: 3.9, glassdoor: 4.0, layoff: 'NONE_REPORTED' }
  ];

  const bar = el('div', 'preview');
  bar.appendChild(el('p', null, 'Preview'));
  const samples = {
    Search: () => {
      signedIn = true;
      searchQuery = '';
      searchResults = [];
      searchActive = 0;
      searchBusy = false;
      searchFailed = false;
      selectedCompany = null;
      shownKey = null;
      phase = 'idle';
      render({ phase: 'idle' });
    },
    Suggestions: () => {
      signedIn = true;
      searchQuery = 'flip';
      searchResults = PREVIEW_COMPANIES;
      searchActive = 0;
      searchBusy = false;
      searchFailed = false;
      selectedCompany = null;
      shownKey = null;
      phase = 'suggest';
      render({ phase: 'suggest' });
    },
    'No match': () => {
      signedIn = true;
      searchQuery = 'acme corp';
      searchResults = [];
      searchActive = 0;
      searchBusy = false;
      searchFailed = false;
      selectedCompany = null;
      shownKey = null;
      phase = 'nomatch';
      render({ phase: 'nomatch' });
    },
    Loading: () => {
      signedIn = true;
      searchQuery = 'Flipkart';
      searchResults = [];
      searchBusy = false;
      searchFailed = false;
      selectedCompany = PREVIEW_COMPANIES[0];
      shownKey = 'flipkart';
      phase = 'loading';
      render({ phase: 'loading', companyName: 'Flipkart', company: PREVIEW_COMPANIES[0] });
    },
    Result: () => {
      signedIn = true;
      searchQuery = 'Flipkart';
      searchResults = [];
      searchBusy = false;
      searchFailed = false;
      selectedCompany = PREVIEW_COMPANIES[0];
      shownKey = 'flipkart';
      phase = 'ready';
      render({
        phase: 'ready',
        companyName: 'Flipkart',
        company: PREVIEW_COMPANIES[0],
        timestamp: Date.UTC(2026, 9, 27),
        reviews: {
          ambitionBox: { rating: 4.0, reviews: 1842, url: 'https://www.ambitionbox.com/' },
          glassdoor: { rating: 4.1, reviews: 2317, url: 'https://www.glassdoor.co.in/' }
        },
        layoffs: previewLayoffs()
      });
    },
    'Empty (signed out)': () => {
      signedIn = true;
      phase = 'idle';
      render({ phase: 'idle' });
    },
    Clear: () => {
      signedIn = true;
      searchQuery = 'Infosys';
      searchResults = [];
      searchBusy = false;
      searchFailed = false;
      selectedCompany = { label: 'Infosys' };
      shownKey = 'infosys';
      phase = 'ready';
      render({
        phase: 'ready',
        companyName: 'Infosys',
        company: { label: 'Infosys' },
        timestamp: Date.UTC(2026, 9, 18),
        reviews: {
          ambitionBox: { rating: 3.7, reviews: 112, url: 'https://www.ambitionbox.com/' },
          glassdoor: { rating: 4.0, reviews: 237, url: 'https://www.glassdoor.co.in/' }
        },
        layoffs: {
          status: 'NONE_REPORTED',
          summary: 'No layoffs reported at Infosys in the last 6 months.',
          dataset: { attribution: 'Data from Layoffs.fyi', matches: [], olderMatches: [] },
          news: { headlines: [] }
        }
      });
    },
    Headlines: () => {
      signedIn = true;
      searchQuery = 'Atlassian';
      selectedCompany = { label: 'Atlassian' };
      shownKey = 'atlassian';
      phase = 'ready';
      render({
        phase: 'ready',
        companyName: 'Atlassian',
        company: { label: 'Atlassian' },
        timestamp: Date.UTC(2026, 9, 18),
        reviews: {
          ambitionBox: { rating: 3.7, reviews: 112, url: 'https://www.ambitionbox.com/' },
          glassdoor: { rating: 4.0, reviews: 237, url: 'https://www.glassdoor.co.in/' }
        },
        layoffs: {
          status: 'RECENT_HEADLINES',
          summary:
            '4 recent news headlines mention layoffs at Atlassian (latest: 17 Oct 2026). No Layoffs.fyi record in the last 6 months. Last Layoffs.fyi record: 1,600 employees on 11 Mar 2026.',
          dataset: {
            attribution: 'Data from Layoffs.fyi',
            matches: [],
            olderMatches: [
              { date: '2026-03-11', laidOff: 1600, source: 'https://layoffs.fyi/' },
              { date: '2025-09-10', laidOff: 200, source: 'https://layoffs.fyi/' },
              { date: '2025-07-30', laidOff: 150, source: 'https://layoffs.fyi/' }
            ]
          },
          news: {
            headlines: [
              {
                title:
                  "Atlassian Layoffs: 1,600 Jobs Cut as Software Firm Behind 'Jira' and 'Confluence' Shifts Focus to AI",
                url: 'https://example.com/atlassian-1'
              },
              { title: 'Atlassian worker laid off, shares 40-min clip', url: 'https://example.com/atlassian-2' }
            ]
          }
        }
      });
    },
    Confirmed: () => {
      signedIn = true;
      searchQuery = 'Zomato';
      selectedCompany = { label: 'Zomato' };
      shownKey = 'zomato';
      phase = 'ready';
      render({
        phase: 'ready',
        companyName: 'Zomato',
        company: { label: 'Zomato' },
        timestamp: Date.UTC(2026, 7, 31),
        reviews: {
          ambitionBox: { rating: 3.5, reviews: 3376, url: 'https://www.ambitionbox.com/' },
          glassdoor: { rating: 3.5, reviews: 3725, url: 'https://www.glassdoor.co.in/' }
        },
        layoffs: {
          status: 'CONFIRMED',
          summary: 'Zomato laid off 250 employees in the last 6 months (latest: 31 Aug 2026), per Layoffs.fyi.',
          dataset: {
            attribution: 'Data from Layoffs.fyi',
            matches: [{ date: '2026-08-31', laidOff: 250, source: 'https://layoffs.fyi/' }],
            olderMatches: []
          },
          news: { headlines: [] }
        }
      });
    },
    'Signed out': () => {
      signedIn = true;
      phase = 'idle';
      render({ phase: 'idle' });
    },
    Pro: () => {
      signedIn = true;
      render({ phase: 'idle' });
    },
    Free: () => {
      render({ phase: 'idle' });
    },
    Quota: () => {
      signedIn = true;
      searchQuery = 'Nielsen';
      selectedCompany = { label: 'Nielsen' };
      shownKey = 'nielsen';
      phase = 'error';
      render({
        phase: 'error',
        companyName: 'Nielsen',
        company: { label: 'Nielsen' },
        message: 'You have checked 5 companies today. Upgrade to keep going.',
        upgrade: true
      });
    },
    Error: () => {
      signedIn = true;
      searchQuery = 'Nielsen';
      selectedCompany = { label: 'Nielsen' };
      shownKey = 'nielsen';
      phase = 'error';
      render({
        phase: 'error',
        companyName: 'Nielsen',
        company: { label: 'Nielsen' },
        message: 'Could not load company diligence. Is the backend running?'
      });
    }
  };

  for (const [label, run] of Object.entries(samples)) {
    const button = el('button', null, label);
    button.type = 'button';
    button.addEventListener('click', run);
    bar.appendChild(button);
  }
  document.body.appendChild(bar);
  render({ phase: 'idle' });
}

// ---------------------------------------------------------------------------

installSettingsButton();
installDetectJobButton();

if (isExtensionPage()) {
  readRecent().then((list) => {
    recent = list;
    signedIn = true;
    phase = 'idle';
    render({ phase: 'idle' });
    watchExtension();
  });
} else {
  installPreview();
}
